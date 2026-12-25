import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { hash } from './files';

// Self-contained mongosh program. Do not serialize documents, index filter
// literals, server errors, connection settings or arbitrary job payloads.
async function capture(portal: any, storage: any, sourceVersion: string) {
  const missing: string[] = [];
  function label(value: unknown, route = false) {
    if (
      typeof value === 'string' &&
      (route ? /^\/[\w/:.*()?+-]{0,255}$/ : /^[\w.-]{1,160}$/).test(value) &&
      !/password|secret|api.?token|private.?key|credential/i.test(value)
    )
      return value;
    if (!missing.includes('redacted')) missing.push('redacted');
    return 'redacted';
  }
  async function scan(database: any, store: string, required: string[]) {
    const names: string[] = await database.getCollectionNames();
    for (const name of required) if (!names.includes(name)) missing.push(store + '.' + name);
    const rows = [];
    for (const name of names.sort()) {
      const collection = database.getCollection(name);
      const indexes = (await collection.getIndexes()).map((i: any) => ({
        name: label(i.name),
        keys: Object.entries(i.key).map(([field, order]) => [
          label(field),
          typeof order === 'number' ? order : label(order),
        ]),
        unique: !!i.unique,
        sparse: !!i.sparse,
        hidden: !!i.hidden,
        ttl: i.expireAfterSeconds === undefined ? null : Number(i.expireAfterSeconds),
        partial: !!i.partialFilterExpression,
        collation: !!i.collation,
      }));
      if (indexes.some((i: any) => i.partial || i.collation)) missing.push('index-options-review');
      rows.push({ store, name: label(name), count: await collection.countDocuments({}), indexes });
    }
    return rows;
  }
  const collections = await scan(portal, 'portal', [
    'brandingconfig',
    'pathrule',
    'role',
    'agendaJobs',
    'recordtype',
    'workflowstep',
  ]);
  collections.push(...(await scan(storage, 'storage', ['record', 'fs.files', 'fs.chunks'])));
  const brands = (await portal.brandingconfig.distinct('name')).map((v: unknown) => label(v));
  if (!brands.length) missing.push('brands');
  const roles = new Map((await portal.role.find({}, { name: 1 }).toArray()).map((r: any) => [String(r._id), r.name]));
  const rules = (await portal.pathrule.find({}, { path: 1, role: 1 }).toArray()).map((r: any) => ({
    path: label(r.path, true),
    role: label(roles.get(String(r.role))),
  }));
  // Group labels must come from definitions. Arbitrary strings in a corrupted
  // record's type or stage are still record data.
  const types = new Set(await portal.recordtype.distinct('name'));
  const steps = new Set(await portal.workflowstep.distinct('name'));
  const records = (
    await storage.record
      .aggregate([{ $group: { _id: { type: '$metaMetadata.type', step: '$workflow.stage' }, count: { $sum: 1 } } }])
      .toArray()
  ).map((r: any) => ({
    type: label(types.has(r._id.type) ? r._id.type : null),
    step: label(steps.has(r._id.step) ? r._id.step : null),
    count: r.count,
  }));
  const files = await storage
    .getCollection('fs.files')
    .aggregate([{ $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: '$length' } } }])
    .toArray();
  const attachments = { store: 'fs', count: Number(files[0]?.count ?? 0), bytes: Number(files[0]?.bytes ?? 0) };
  const jobs = (
    await portal.agendaJobs.distinct('name', { $or: [{ nextRunAt: { $ne: null } }, { lockedAt: { $ne: null } }] })
  ).map((v: unknown) => label(v));
  return {
    version: 1,
    sourceVersion,
    capturedAt: new Date().toISOString(),
    server: await portal.version(),
    collections,
    brands,
    rules,
    records,
    attachments,
    jobs,
    missing,
  };
}

export function inventoryScript() {
  return `// Connect to the portal DB with read-only privileges on both stores.
(async () => {
try {
  const version = process.env.REDBOX_SOURCE_VERSION;
  if (!/^4\\.\\d+\\.\\d+$/.test(version)) throw Error();
  print(JSON.stringify(await (${capture.toString()})(db,db.getSiblingDB(process.env.REDBOX_STORAGE_DB || 'redbox-storage'),version)));
} catch { print('Inventory failed. Check source version and read permissions.'); quit(1); }
})();
`;
}

const name = z.string().regex(/^[\w.-]{1,160}$/);
const count = z.number().int().nonnegative();
const index = z.strictObject({
  name,
  keys: z.array(z.tuple([name, z.union([name, z.number()])])),
  unique: z.boolean(),
  sparse: z.boolean(),
  hidden: z.boolean(),
  ttl: count.nullable(),
  partial: z.boolean(),
  collation: z.boolean(),
});
const schema = z.strictObject({
  version: z.literal(1),
  sourceVersion: z.string().regex(/^4\.\d+\.\d+$/),
  capturedAt: z.iso.datetime(),
  server: z.string().regex(/^\d+\.\d+\.\d+[\w.-]*$/),
  collections: z.array(z.strictObject({ store: z.enum(['portal', 'storage']), name, count, indexes: z.array(index) })),
  brands: z.array(name),
  rules: z.array(z.strictObject({ path: z.string().regex(/^(?:redacted|\/[\w/:.*()?+-]{0,255})$/), role: name })),
  records: z.array(z.strictObject({ type: name, step: name, count })),
  attachments: z.strictObject({ store: z.literal('fs'), count, bytes: count }),
  jobs: z.array(name),
  missing: z.array(name),
});

export function liveEvidence(file: string, expected?: string, now = Date.now()) {
  try {
    const bytes = readFileSync(file);
    const data = schema.parse(JSON.parse(bytes.toString()));
    const age = now - Date.parse(data.capturedAt);
    const issues: string[] = [];
    if (age < 0 || age > 86400000) issues.push('STALE_INVENTORY');
    if (expected !== data.sourceVersion) issues.push('SOURCE_VERSION_REVIEW');
    const required = [
      'portal.brandingconfig',
      'portal.role',
      'portal.pathrule',
      'portal.agendaJobs',
      'portal.recordtype',
      'portal.workflowstep',
      'storage.record',
      'storage.fs.files',
      'storage.fs.chunks',
    ];
    if (!data.brands.length || required.some(key => !data.collections.some(c => c.store + '.' + c.name === key)))
      issues.push('MISSING_STORE');
    const storageCount = (name: string) => data.collections.find(c => c.store === 'storage' && c.name === name)?.count;
    if (
      data.missing.length ||
      data.attachments.count !== storageCount('fs.files') ||
      data.records.reduce((n, row) => n + row.count, 0) !== storageCount('record') ||
      data.collections.some(c => c.indexes.some(i => i.partial || i.collation))
    )
      issues.push('INCOMPLETE_INVENTORY');
    return {
      digest: hash(bytes),
      capturedAt: data.capturedAt,
      sourceVersion: data.sourceVersion,
      server: data.server,
      issues,
    };
  } catch {
    throw Error('Invalid live inventory');
  }
}
