import { isDeepStrictEqual } from 'node:util';
import type { PersistenceIndexInspection } from '../persistence/indexes.js';
import type { Db } from '@agendajs/mongo-backend';
import { mongoDatastoreResource, mongoResourceDatabase } from '../persistence/runtime.js';
import type { PersistenceOwner } from '../persistence/owner.js';
import type { AgendaQueueBackend, AgendaQueueConfig, AgendaQueueOptions } from '../config/agendaQueue.config.js';

/** Workers, maintenance and payload migration must select the same owned pool. */
export function agendaMongoDatabase(owner: PersistenceOwner, options: AgendaQueueOptions) {
  const mongoOptions = {
    socketTimeoutMS: options.mongoOptions?.socketTimeoutMS ?? 30000,
    waitQueueTimeoutMS: options.mongoOptions?.waitQueueTimeoutMS ?? 30000,
  };
  return options.db
    ? mongoResourceDatabase(owner, 'agenda', { mongoUrl: options.db, mongoOptions })
    : mongoDatastoreResource(owner, 'mongodb', 'agenda', mongoOptions);
}

/** SQS cannot atomically coalesce existing deliveries. Follow the Mongo
 * dispatcher default when the general queue is SQS, unless explicitly set. */
export function effectiveAgendaBackend(
  name: string,
  override: AgendaQueueBackend | undefined,
  fallback: AgendaQueueBackend
) {
  return override ?? (name === 'Figshare-SyncRecord' && fallback === 'sqs' ? 'mongodb' : fallback);
}

/** Maintenance inspects only backends selected by the effective job configuration. */
export function selectedAgendaMongoOptions(config: AgendaQueueConfig): AgendaQueueOptions | undefined {
  return selectedAgendaBackendOptions(config, 'mongodb');
}

export function selectedAgendaPostgresqlOptions(config: AgendaQueueConfig): AgendaQueueOptions | undefined {
  return selectedAgendaBackendOptions(config, 'postgresql');
}

function selectedAgendaBackendOptions(
  config: AgendaQueueConfig,
  backend: AgendaQueueBackend
): AgendaQueueOptions | undefined {
  const options = config.options ?? {};
  const jobs = Object.entries(config.jobs);
  const selected = options.backend ?? 'mongodb';
  const usesBackend = jobs.length
    ? jobs.some(([name, job]) => effectiveAgendaBackend(name, job.backend, selected) === backend)
    : selected === backend;
  return usesBackend ? options : undefined;
}

const definitions = [
  { name: 'findAndLockNextJobIndex', keys: { name: 1, nextRunAt: 1, priority: -1, lockedAt: 1, disabled: 1 } },
  { name: 'name_1_disabled_1_lockedAt_1_nextRunAt_1', keys: { name: 1, disabled: 1, lockedAt: 1, nextRunAt: 1 } },
  {
    name: 'name_-1_disabled_-1_lockedAt_-1_nextRunAt_-1',
    keys: { name: -1, disabled: -1, lockedAt: -1, nextRunAt: -1 },
  },
  {
    name: 'agenda_pending_delivery',
    keys: { name: 1, 'data.deliveryKey': 1 },
    unique: true,
    partialFilterExpression: { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } },
  },
] as const;

/** Same pinned Agenda and historical queue indexes; no job bodies or backend connection. */
export async function inspectAgendaIndexes(
  db: Db,
  collection = 'agendaJobs'
): Promise<Omit<PersistenceIndexInspection, 'datastore'>[]> {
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
      !!index.unique === ('unique' in definition && definition.unique) &&
      !index.sparse &&
      !index.hidden &&
      isDeepStrictEqual(
        index.partialFilterExpression,
        'partialFilterExpression' in definition ? definition.partialFilterExpression : undefined
      ) &&
      index.expireAfterSeconds === undefined &&
      (!index.collation || index.collation.locale === 'simple');
    const index = relevant.some(index => !equivalent(index)) ? 'conflicting' : relevant.length ? 'ready' : 'missing';
    return { collection, name: definition.name, index };
  });
}
export async function requireAgendaIndexes(db: Db, collection?: string): Promise<void> {
  if ((await inspectAgendaIndexes(db, collection)).some(report => report.index !== 'ready'))
    throw new Error('Agenda indexes are not ready. Stop writers and run explicit persistence:indexes maintenance.');
}
export async function prepareAgendaIndexes(
  owner: PersistenceOwner,
  options: AgendaQueueOptions,
  mode: 'inspect' | 'ensure'
) {
  const db = await agendaMongoDatabase(owner, options);
  const collection = options.collection ?? 'agendaJobs';
  const before = await inspectAgendaIndexes(db, collection);
  if (mode === 'ensure') {
    if (before.some(report => report.index === 'conflicting'))
      throw new Error('Conflicting Agenda indexes; review before ensure.');
    const indexBuildOptions = { socketTimeoutMS: 0, maxTimeMS: 0 };
    for (const [position, definition] of definitions.entries())
      if (before[position].index === 'missing')
        await db.collection(collection).createIndex(definition.keys, {
          name: definition.name,
          ...indexBuildOptions,
          ...('unique' in definition
            ? { unique: true, partialFilterExpression: definition.partialFilterExpression }
            : {}),
        });
  }
  return mode === 'ensure' ? inspectAgendaIndexes(db, collection) : before;
}
