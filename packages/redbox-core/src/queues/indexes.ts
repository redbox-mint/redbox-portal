import { createHash } from 'node:crypto';
import type { PersistenceIndexInspection } from '../persistence/indexes';
import { isDeepStrictEqual } from 'node:util';
import type { Db, Document } from 'mongodb';
import { mongoDatabase, mongoResourceDatabase } from '../persistence/runtime';
import type { PersistenceOwner } from '../persistence/owner';
import type { AgendaQueueConfig, AgendaQueueOptions } from '../config/agendaQueue.config';

/** Maintenance inspects only backends selected by the effective job configuration. */
export function selectedAgendaMongoOptions(config: AgendaQueueConfig): AgendaQueueOptions | undefined {
  const options = config.options ?? {};
  const jobs = Object.values(config.jobs);
  const usesMongo = jobs.length
    ? jobs.some(job => (job.backend ?? options.backend ?? 'mongodb') === 'mongodb')
    : (options.backend ?? 'mongodb') === 'mongodb';
  return usesMongo ? options : undefined;
}

type AgendaIndexInspection = Omit<PersistenceIndexInspection, 'datastore'> & {
  /** Only supplied for a verified index. Duplicate-key handling must use the actual name. */
  physicalName?: string;
};

interface Definition {
  name: string;
  keys: Record<string, 1 | -1>;
  partialFilterExpression?: Document;
}

const definitions: Definition[] = [
  { name: 'findAndLockNextJobIndex', keys: { name: 1, nextRunAt: 1, priority: -1, lockedAt: 1, disabled: 1 } },
  { name: 'name_1_disabled_1_lockedAt_1_nextRunAt_1', keys: { name: 1, disabled: 1, lockedAt: 1, nextRunAt: 1 } },
  {
    name: 'name_-1_disabled_-1_lockedAt_-1_nextRunAt_-1',
    keys: { name: -1, disabled: -1, lockedAt: -1, nextRunAt: -1 },
  },
  {
    name: 'agenda_pending_delivery',
    keys: { name: 1, 'data.deliveryKey': 1 },
    partialFilterExpression: { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } },
  },
  {
    name: 'agenda_registered_single',
    keys: { name: 1, type: 1 },
    partialFilterExpression: { type: 'single', redboxRegistered: true },
  },
];

/** Same pinned Agenda and historical queue indexes; no job bodies or backend connection. */
export async function inspectAgendaIndexes(db: Db, collection = 'agendaJobs'): Promise<AgendaIndexInspection[]> {
  const info = await db.listCollections({ name: collection }).next();
  if (((info && 'options' in info ? info.options?.collation?.locale : undefined) ?? 'simple') !== 'simple')
    throw new Error('Agenda requires simple collection collation.');
  const indexes = info ? await db.collection(collection).listIndexes().toArray() : [];
  return definitions.map(definition => {
    const relevant = indexes.filter(
      index => index.name === definition.name || JSON.stringify(index.key) === JSON.stringify(definition.keys)
    );
    const equivalent = (index: (typeof indexes)[number]) =>
      JSON.stringify(index.key) === JSON.stringify(definition.keys) &&
      Boolean(index.unique) === Boolean(definition.partialFilterExpression) &&
      !index.prepareUnique &&
      !index.sparse &&
      !index.hidden &&
      isDeepStrictEqual(index.partialFilterExpression, definition.partialFilterExpression) &&
      index.expireAfterSeconds === undefined &&
      (!index.collation || index.collation.locale === 'simple');
    if (relevant.some(index => !equivalent(index))) return { collection, name: definition.name, index: 'conflicting' };
    const physicalName = relevant[0]?.name;
    return physicalName
      ? { collection, name: definition.name, index: 'ready', physicalName }
      : { collection, name: definition.name, index: 'missing' };
  });
}

export async function requireAgendaIndexes(db: Db, collection?: string): Promise<AgendaIndexInspection[]> {
  const reports = await inspectAgendaIndexes(db, collection);
  if (reports.some(report => report.index !== 'ready'))
    throw new Error('Agenda indexes are not ready. Stop writers and prepare the queue indexes before startup.');
  return reports;
}

// Run every check before the first createIndex. Writers must remain stopped throughout maintenance.
async function preflight(db: Db, collection: string, missing: Definition[]) {
  const jobs = db.collection(collection);
  for (const { name, keys, partialFilterExpression } of missing) {
    const fields = Object.keys(keys);
    // Multikey expansion cannot be checked by grouping whole arrays. Reject malformed queue keys.
    const paths = fields.flatMap(field => (field.includes('.') ? [field.split('.')[0], field] : [field]));
    const malformed = await jobs.findOne(
      {
        ...partialFilterExpression,
        $or: paths.map(field => ({ [field]: { $type: 'array' } })),
      },
      { projection: { _id: 1 } }
    );
    if (malformed) throw new Error('Array-valued Agenda index keys require review before ensure: ' + name);
    if (!partialFilterExpression) continue;
    const key = fields.map(field => ({ $ifNull: ['$' + field, null] }));
    const duplicate = await jobs
      .aggregate([
        { $match: partialFilterExpression },
        { $group: { _id: key, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $limit: 1 },
      ])
      .toArray();
    if (duplicate.length) throw new Error('Duplicate Agenda keys require review before ensure: ' + name);
  }
}

/** Shared queue transport for maintenance and runtime readiness. */
export async function agendaDatabase(owner: PersistenceOwner, options: AgendaQueueOptions): Promise<Db> {
  const datastore = owner.config.datastores?.mongodb as { url?: unknown } | undefined;
  const address = options.db || (typeof datastore?.url === 'string' ? datastore.url : undefined);
  if (!address) return mongoDatabase(owner, 'mongodb');
  const configured = Number(options.connectionTimeoutMs);
  const timeout = Number.isFinite(configured) && configured > 0 ? Math.ceil(configured) : 30000;
  const mongoOptions = {
    socketTimeoutMS: 30000,
    waitQueueTimeoutMS: 30000,
    ...options.mongoOptions,
    serverSelectionTimeoutMS: timeout,
    connectTimeoutMS: timeout,
  };
  // Native handles are cached by resource name before pool resolution. Include the database
  // URI and effective limits without exposing credentials or tying the handle to a collection.
  const binding = createHash('sha256')
    .update(JSON.stringify([address, mongoOptions]))
    .digest('hex');
  return mongoResourceDatabase(owner, 'agenda:' + binding, { mongoUrl: address, mongoOptions });
}

export async function prepareAgendaIndexes(
  owner: PersistenceOwner,
  options: AgendaQueueOptions,
  mode: 'inspect' | 'preflight' | 'ensure'
) {
  const db = await agendaDatabase(owner, options);
  const collection = options.collection || 'agendaJobs';
  const before = await inspectAgendaIndexes(db, collection);
  if (mode === 'inspect') return before;
  if (before.some(report => report.index === 'conflicting'))
    throw new Error('Conflicting Agenda indexes; review before ensure.');
  const missing = definitions.filter((_, position) => before[position].index === 'missing');
  await preflight(db, collection, missing);
  if (mode !== 'ensure') return before;
  for (const { keys, name, partialFilterExpression } of missing) {
    await db.collection(collection).createIndex(keys, {
      name,
      ...(partialFilterExpression && { unique: true, partialFilterExpression }),
    });
  }
  return requireAgendaIndexes(db, collection);
}
