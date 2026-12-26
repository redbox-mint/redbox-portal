import { dashboardProof } from './dashboard-proof';
import { sailsPath } from './sails-path';
import { seeds } from './seed-inventory';
import { validRoleName, isRoleName } from './role-name';
import { isDeepStrictEqual as equal } from 'node:util';
import { shipped, indexOwner, oidIndex, oidName } from './portal-indexes';
import { sensitive } from './static-config';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { hash } from './files';

// PathRule segments from the shipped auth rules and supported route patterns.
const routeWords = `:action :appConfigId :branding :id :integration :portal :reportName :userId
    action admin adminReportTemplates ai-models ai-profiles api api-docs app appconfig asynch audit authorizedDomainsEmails
    branding bulk cancel candidates collection dashboard dashboard-config dashboard-view data-grids delete deletedRecords
    default description destroy disable downloadReportCSV dynamicAsset email-templates enable export external figshare figshare-admin
    figshare-crosswalks figshare-vocabularies find genKey generation getReport getReportResults graphql harvest-runs home
    i18n import integration-audit integrations jobs link links listDeletedRecords listRecords mint named-query options
    parties profile query read record recordmeta remove report report-config reporting reports researcher reset revokeKey
    roles service summary test test-connection translation update user users vocab vocabulary webhook workspaces`.split(
  /\s+/
);

// Self-contained mongosh program. Do not serialize documents, index filter
// literals, server errors, connection settings or arbitrary job payloads.
async function capture(
  portal: any,
  storage: any,
  sourceVersion: string,
  credentials: RegExp,
  allowed: string[],
  noInput: string[],
  known: string[],
  validRole: typeof validRoleName,
  queueCollection: string,
  proof: typeof dashboardProof, owner: typeof indexOwner
) {
  const missing: string[] = [];
  function label(value: unknown) {
    if (typeof value === 'string' && /^[\w.-]{1,160}$/.test(value) && !credentials.test(value)) return value;
    missing.push('redacted');
    return 'redacted';
  }
  const roleLabel = (value: unknown) => (validRole(value, credentials) ? value : label(null));
  const words = new Set(allowed);
  function route(value: unknown) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.length > 255) return label(null);
    const suffix = value.endsWith('(/*)') ? '(/*)' : '';
    const result =
      value
        .slice(0, value.length - suffix.length)
        .split('/')
        .map(word => {
          if (!word || (words.has(word) && !credentials.test(word))) return word;
          missing.push('path-redacted');
          return 'redacted';
        })
        .join('/') + suffix;
    return result.length <= 255 ? result : label(null);
  }
  const digest = (value: unknown) =>
    require('crypto')
      .createHash('sha256')
      .update((globalThis as any).EJSON.stringify(value, { relaxed: false }))
      .digest('hex');
  const views: { store: string; name: string }[] = [];
  async function read(code: string, fn: () => Promise<any[]>): Promise<any[]> {
    try {
      return await fn();
    } catch {
      missing.push(code);
      return [];
    }
  }
  let inspectOids = false;
  async function scan(database: any, store: string, required: string[]) {
    const namespaces = await read(store + '.namespaces', async () => database.getCollectionInfos({}, true, true));
    const names: string[] = [];
    for (const info of namespaces) {
      if (info.name === 'system.views') continue; // Internal catalog, often unreadable by a read-only account.
      if (info.type === 'view') views.push({ store, name: label(info.name) });
      else names.push(info.name);
    }
    for (const name of required) if (!names.includes(name)) missing.push(store + '.' + name);
    const rows = [];
    for (const name of names.sort()) {
      try {
        const collection = database.getCollection(name);
        const indexes = (await collection.getIndexes()).map((i: any) => {
          if (store === 'storage' && name === 'record' && i.name === 'redboxOid_1') inspectOids = true;
          const checksum = (v: unknown) =>
            require('crypto').createHash('sha256').update(JSON.stringify(v)).digest('hex');
          const filterHash = i.partialFilterExpression && checksum(i.partialFilterExpression);
          const managed =
            filterHash &&
            i.v === 2 &&
            Object.keys(i).every(k =>
              ['key', 'name', 'v', 'unique', 'expireAfterSeconds', 'partialFilterExpression'].includes(k)
            ) &&
            known.includes(
              checksum([
                store,
                owner(store, name, i.name, queueCollection),
                Object.entries(i.key),
                i.name,
                !!i.unique,
                i.expireAfterSeconds ?? null,
                filterHash,
              ])
            );
          return {
            ...(managed ? { managed: true, filterHash } : {}),
            name: managed ? i.name : label(i.name),
            definitionHash: digest(i),
            keys: Object.entries(i.key).map(([field, order]) => [
              managed ? field : label(field),
              typeof order === 'number' ? order : label(order),
            ]),
            unique: !!i.unique,
            sparse: !!i.sparse,
            hidden: !!i.hidden,
            ttl: i.expireAfterSeconds === undefined ? null : Number(i.expireAfterSeconds),
            partial: !!i.partialFilterExpression,
            // Only export an exact, reconstructible definition for the simple legacy index.
            // Never serialize arbitrary filter literals, collation documents or storage options.
            ...(store === 'portal' &&
            name === 'form' &&
            i.unique &&
            Object.keys(i.key).length === 1 &&
            [1, -1].includes(i.key.name) &&
            Object.keys(i).every(k => ['name', 'key', 'v', 'unique', 'sparse', 'hidden'].includes(k))
              ? {
                  definition: {
                    name: label(i.name),
                    key: { name: i.key.name },
                    unique: true,
                    v: Number(i.v),
                    ...(i.hidden === undefined ? {} : { hidden: !!i.hidden }),
                    ...(i.sparse === undefined ? {} : { sparse: !!i.sparse }),
                  },
                }
              : {}),
            collation: !!i.collation,
          };
        });
        if (indexes.some((i: any) => (i.partial && !i.managed) || i.collation)) missing.push('index-options-review');
        rows.push({ store, name: label(name), count: await collection.countDocuments({}), indexes });
      } catch {
        missing.push(store + '.collection-read');
        rows.push({ store, name: label(name), error: 'collection-read' });
      }
    }
    return rows;
  }
  const collections = await scan(portal, 'portal', [
    'brandingconfig',
    'pathrule',
    'role',
    queueCollection,
    'recordtype',
    'workflowstep',
  ]);
  collections.push(...(await scan(storage, 'storage', ['record', 'fs.files', 'fs.chunks'])));
  const brands = (await read('brands', async () => portal.brandingconfig.distinct('name'))).map((v: unknown) =>
    label(v)
  );
  if (!brands.length) missing.push('brands');
  const brandIds = new Map(
    (await read('brand-ids', async () => portal.brandingconfig.find({}, { name: 1 }).toArray())).map(b => [
      String(b._id),
      b.name,
    ])
  );
  const roles = new Map(
    (await read('roles', async () => portal.role.find({}, { name: 1, branding: 1 }).toArray())).map(r => [
      String(r._id),
      r,
    ])
  );
  const grants: any[] = [];
  const rules = (await read('rules', async () => portal.pathrule.find({}).toArray())).map(r => {
    const role = roles.get(String(r.role));
    const row = { path: route(r.path), role: roleLabel(role?.name) };
    const brand = brandIds.get(String(r.branding));
    if (brand && String(role?.branding) === String(r.branding)) {
      grants.push({
        ...row,
        brand: label(brand),
        can_read: r.can_read === true,
        can_update: r.can_update === true,
        fingerprint: digest([r._id, r.branding, r.role, r.path, r.can_read, r.can_update, r.can_write, r.custom]),
      });
    }
    return row;
  });
  const legacyForms = (
    await read('legacy-forms', async () => portal.form.find({ branding: null }, { _id: 1 }).toArray())
  ).map(r => digest(r._id));
  // Group labels must come from definitions. Arbitrary strings in a corrupted
  // record's type or stage are still record data.
  const types = new Set(await read('types', async () => portal.recordtype.distinct('name')));
  const steps = new Set(await read('steps', async () => portal.workflowstep.distinct('name')));
  const stages = async (collection: any, prefix: string) =>
    (
      await read('records', async () =>
        collection
          .aggregate([
            {
              $group: {
                _id: { type: prefix + 'metaMetadata.type', step: prefix + 'workflow.stage' },
                count: { $sum: 1 },
              },
            },
          ])
          .toArray()
      )
    ).map((r: any) => ({
      type: label(types.has(r._id.type) ? r._id.type : null),
      step: label(steps.has(r._id.step) ? r._id.step : null),
      count: r.count,
    }));
  const records = await stages(storage.record, '$');
  const deleted = await stages(storage.deletedrecord, '$deletedRecordMetadata.');
  const files = await read('attachments', async () =>
    storage
      .getCollection('fs.files')
      .aggregate([{ $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: '$length' } } }])
      .toArray()
  );
  const attachments = { store: 'fs', count: Number(files[0]?.count ?? 0), bytes: Number(files[0]?.bytes ?? 0) };
  // Group inside MongoDB so no file names, IDs or chunk contents leave the capture.
  const buckets = [];
  const bucketNames = new Set(
    collections
      .filter(c => c.store === 'storage' && /\.(files|chunks)$/.test(c.name))
      .map(c => c.name.replace(/\.(files|chunks)$/, ''))
  );
  for (const bucket of bucketNames) {
    const sum = require('crypto').createHash('sha256');
    let chunks = 0,
      count = 0,
      bytes = 0;
    const cursor = storage
      .getCollection(bucket + '.files')
      .aggregate([
        { $sort: { _id: 1 } },
        { $project: { length: 1, chunkSize: 1 } },
        {
          $lookup: {
            from: bucket + '.chunks',
            let: { file: '$_id', size: '$chunkSize', length: '$length' },
            pipeline: [
              { $match: { $expr: { $eq: ['$files_id', '$$file'] } } },
              {
                $project: {
                  n: 1,
                  bytes: {
                    $cond: [
                      { $and: [{ $eq: [{ $type: '$data' }, 'binData'] }, { $eq: [{ $type: '$n' }, 'int'] }] },
                      { $binarySize: '$data' },
                      -1,
                    ],
                  },
                  expected: { $min: ['$$size', { $subtract: ['$$length', { $multiply: ['$n', '$$size'] }] }] },
                },
              },
              {
                $group: {
                  _id: '$n',
                  copies: { $sum: 1 },
                  bytes: { $sum: '$bytes' },
                  invalid: { $sum: { $cond: [{ $ne: ['$bytes', '$expected'] }, 1, 0] } },
                },
              },
              {
                $group: {
                  _id: null,
                  count: { $sum: 1 },
                  min: { $min: '$_id' },
                  max: { $max: '$_id' },
                  copies: { $sum: '$copies' },
                  bytes: { $sum: '$bytes' },
                  invalid: { $sum: '$invalid' },
                },
              },
            ],
            as: 'summary',
          },
        },
      ]);
    while (await cursor.hasNext()) {
      const row = await cursor.next();
      const length = Number(row.length),
        size = Number(row.chunkSize);
      const stats = row.summary[0];
      const n = Number(stats?.count ?? 0);
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        n !== Math.ceil(length / size) ||
        Number(stats?.bytes ?? 0) !== length ||
        (stats && (stats.invalid || stats.copies !== n || stats.min !== 0 || stats.max !== n - 1))
      )
        if (!missing.includes('gridfs-layout')) missing.push('gridfs-layout');
      sum.update(digest([row._id, length, size, n, stats?.bytes]));
      chunks += n;
      count++;
      bytes += length;
    }
    const total = (suffix: string) => collections.find(c => c.store === 'storage' && c.name === bucket + suffix)?.count;
    if (total('.chunks') !== chunks || total('.files') !== count) missing.push('gridfs-totals');
    buckets.push({ bucket: label(bucket), chunks, count, bytes, fingerprint: sum.digest('hex') });
  }
  const disabled = {
    disabled: true,
    lockedAt: null,
    $or: [
      { repeatInterval: { $type: 'string', $regex: /\S/ } },
      { repeatInterval: { $gt: 0 } },
      { repeatAt: { $type: 'string', $regex: /\S/ } },
    ],
  };
  const disabledSchedules = (
    await read('disabled-schedules', async () => portal.getCollection(queueCollection).distinct('name', disabled))
  ).map(label);
  const pending = { $nor: [disabled], $or: [{ nextRunAt: { $ne: null } }, { lockedAt: { $ne: null } }] };
  const jobs = (await read('jobs', async () => portal.getCollection(queueCollection).distinct('name', pending))).map(
    (v: unknown) => label(v)
  );
  // Only these stock scheduled handlers have a no-input contract. Compare
  // payloads inside MongoDB, never bring queued records into the report.
  const unverifiedJobs = (
    await read('job-contracts', async () =>
      portal
        .getCollection(queueCollection)
        .aggregate([
          { $match: pending },
          {
            $match: {
              $expr: { $not: [{ $and: [{ $in: ['$name', noInput] }, { $eq: [{ $ifNull: ['$data', {}] }, {}] }] }] },
            },
          },
          { $group: { _id: '$name', count: { $sum: 1 } } },
        ])
        .toArray()
    )
  ).map(job => ({ name: label(job._id), count: job.count }));
  // Retain only one-way fingerprints of IDs and full stored rows, including administrator edits.
  // V4 dashboard editor overrides live outside the dashboard collections.
  // Hash only these rows: migration creates unrelated AppConfig snapshots.
  const dashboardOverrides = (
    await read('dashboard-overrides', async () =>
      portal.appconfig.find({ configKey: 'dashboardTableConfig' }).toArray()
    )
  ).map(row => digest([row._id, row.branding, row.configData]));
  const dashboards = [];
  for (const name of ['dashboardtype', 'dashboardconfiguration']) {
    const rows = await read('dashboards', async () => portal.getCollection(name).find({}).toArray());
    for (const row of rows) {
      dashboards.push({ collection: name, id: digest(row._id), contents: digest(row),
        ...(name === 'dashboardconfiguration' && row.provenance?.migration?.migratedAt ? {
          migration: proof(brandIds.get(String(row.branding))!, String(row.branding), row.configData, row.provenance.migration)
        } : {}) });
    }
  }
  // Keep the OIDs server-side. Missing and null values share a unique index key.
  const oidGroups = inspectOids
    ? await read('oid-summary', async () => storage.record.aggregate([
        { $group: { _id: { $ifNull: ['$redboxOid', null] }, n: { $sum: 1 } } },
        { $match: { n: { $gt: 1 } } }, { $count: 'groups' }
      ], { allowDiskUse: true }).toArray())
    : undefined;
  const forms = await read('form-summary', async () => [
    await portal.form.countDocuments({ branding: null }),
    ...(await portal.form
      .aggregate([{ $group: { _id: '$name', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $count: 'groups' }])
      .toArray()),
  ]);
  return {
    ...(oidGroups && !missing.includes('oid-summary') ? { duplicateOidGroups: oidGroups[0]?.groups ?? 0 } : {}),
    ...(forms.length ? { unbrandedForms: forms[0], duplicateFormNames: forms[1]?.groups ?? 0 } : {}),
    version: 1,
    sourceVersion,
    capturedAt: new Date().toISOString(),
    server: await portal.version(),
    collections,
    views,
    dashboards,
    dashboardOverrides,
    grants,
    legacyForms,
    deleted,
    brandRoles: [...roles.values()]
      .filter(r => brandIds.has(String(r.branding)))
      .map(r => ({ brand: label(brandIds.get(String(r.branding))), role: roleLabel(r.name) })),
    brands,
    rules,
    records,
    attachments,
    buckets,
    disabledSchedules,
    queueCollection,
    jobs,
    unverifiedJobs,
    missing,
  };
}

export function inventoryScript() {
  const { agendaQueue } = require('@researchdatabox/redbox-core/dist/config/agendaQueue.config');
  const noInput = [
    'MoveCompletedJobsToHistory',
    'ExportService-Maintenance',
    'HarvestRunService-PruneHistory',
    'RecordsService-DispatchSavedRevisionHooks',
  ].filter(name => Object.hasOwn(agendaQueue.jobs, name));

  return `// Connect to the portal DB with read-only privileges on both stores.
(async () => {
try {
  const version = process.env.REDBOX_SOURCE_VERSION;
  const direct = ${JSON.stringify(seeds.direct)};
  const aliases = Object.keys(process.env).filter(k => k === 'REDBOX_QUEUE_COLLECTION' ||
    (${sailsPath.toString()})(k,direct).join('.') === 'agendaQueue.options.collection');
  const choices = [...new Set(aliases.map(k=>process.env[k]))];
  const queue = choices[0] ?? 'agendaJobs';
  if (choices.length > 1 || !/^[\\w.-]{1,160}$/.test(queue) || ${sensitive.toString()}.test(queue)) throw Error();
  if (!/^4\\.\\d+\\.\\d+$/.test(version)) throw Error();
  print(JSON.stringify(await (${capture.toString()})(db,db.getSiblingDB(process.env.REDBOX_STORAGE_DB || 'redbox-storage'),version,${sensitive.toString()},${JSON.stringify(routeWords)},${JSON.stringify(noInput)},${JSON.stringify(shipped)},${validRoleName.toString()},queue,${dashboardProof.toString()},${indexOwner.toString()})));
} catch { print('Inventory failed. Check source version and read permissions.'); quit(1); }
})();
`;
}

const name = z.string().regex(/^[\w.-]{1,160}$/);
const roleName = z.string().refine(isRoleName);
const count = z.number().int().nonnegative();
const index = z.strictObject({
  definitionHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  name,
  keys: z.array(z.tuple([name, z.union([name, z.number()])])),
  unique: z.boolean(),
  sparse: z.boolean(),
  hidden: z.boolean(),
  ttl: count.nullable(),
  partial: z.boolean(),
  filterHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  managed: z.literal(true).optional(),
  definition: z
    .strictObject({
      name,
      unique: z.literal(true),
      v: count,
      key: z.strictObject({ name: z.union([z.literal(1), z.literal(-1)]) }),
      hidden: z.boolean().optional(),
      sparse: z.boolean().optional(),
    })
    .optional(),
  collation: z.boolean(),
});
export const inventorySchema = z.strictObject({
  brandRoles: z.array(z.strictObject({ brand: name, role: roleName })).optional(),
  grants: z
    .array(
      z.strictObject({
        brand: name,
        path: z.string().max(255),
        role: roleName,
        can_read: z.boolean(),
        can_update: z.boolean(),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      })
    )
    .optional(),
  legacyForms: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
  deleted: z.array(z.strictObject({ type: name, step: name, count })).optional(),
  dashboardOverrides: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
  dashboards: z
    .array(
      z.strictObject({
        collection: z.enum(['dashboardtype', 'dashboardconfiguration']),
        id: z.string().regex(/^[a-f0-9]{64}$/),
        migration: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        contents: z.string().regex(/^[a-f0-9]{64}$/),
      })
    )
    .optional(),
  version: z.literal(1),
  sourceVersion: z.string().regex(/^4\.\d+\.\d+$/),
  capturedAt: z.iso.datetime(),
  server: z.string().regex(/^\d+\.\d+\.\d+[\w.-]*$/),
  views: z.array(z.strictObject({ store: z.enum(['portal', 'storage']), name })).optional(),
  collections: z.array(
    z.union([
      z.strictObject({ store: z.enum(['portal', 'storage']), name, count, indexes: z.array(index) }),
      z.strictObject({ store: z.enum(['portal', 'storage']), name, error: z.literal('collection-read') }),
    ])
  ),
  brands: z.array(name),
  rules: z.array(z.strictObject({ path: z.string().regex(/^(?:redacted|\/[\w/:.*()?+-]{0,255})$/), role: roleName })),
  records: z.array(z.strictObject({ type: name, step: name, count })),
  attachments: z.strictObject({ store: z.literal('fs'), count, bytes: count }),
  buckets: z
    .array(
      z.strictObject({
        bucket: name,
        chunks: count,
        count,
        bytes: count,
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      })
    )
    .optional(),
  disabledSchedules: z.array(name).optional(),
  queueCollection: name.optional(),
  jobs: z.array(name),
  unverifiedJobs: z.array(z.strictObject({ name, count })).optional(),
  unbrandedForms: count.optional(),
  duplicateFormNames: count.optional(),
  duplicateOidGroups: count.optional(),
  missing: z.array(name),
});

export function liveEvidence(file: string, expected?: string, now = Date.now()) {
  try {
    const bytes = readFileSync(file);
    const data = inventorySchema.parse(JSON.parse(bytes.toString()));
    const age = now - Date.parse(data.capturedAt);
    const issues: string[] = [];
    if (age < 0 || age > 86400000) issues.push('STALE_INVENTORY');
    if (expected !== data.sourceVersion) issues.push('SOURCE_VERSION_REVIEW');
    const required = [
      'portal.brandingconfig',
      'portal.role',
      'portal.pathrule',
      'portal.' + (data.queueCollection ?? 'agendaJobs'),
      'portal.recordtype',
      'portal.workflowstep',
      'storage.record',
      'storage.fs.files',
      'storage.fs.chunks',
    ];
    if (!data.brands.length || required.some(key => !data.collections.some(c => c.store + '.' + c.name === key)))
      issues.push('MISSING_STORE');
    const storageCount = (name: string) =>
      data.collections.flatMap(c => (c.store === 'storage' && c.name === name && 'count' in c ? [c.count] : []))[0];
    if (
      data.missing.length ||
      // Old captures may contain unredacted custom paths. Never echo them.
      data.rules.some(({ path }) =>
        path
          .replace(/\(\/\*\)$/, '')
          .split('/')
          .some(word => word && (!routeWords.includes(word) || sensitive.test(word)))
      ) ||
      data.attachments.count !== storageCount('fs.files') ||
      data.records.reduce((n, row) => n + row.count, 0) !== storageCount('record') ||
      data.collections.some(
        c =>
          'error' in c ||
          c.indexes.some(
            i =>
              i.collation ||
              (i.partial &&
                (!i.managed ||
                  i.sparse ||
                  i.hidden ||
                  !shipped.includes(
                    hash(
                      JSON.stringify([
                        c.store,
                        indexOwner(c.store, c.name, i.name, data.queueCollection ?? 'agendaJobs'),
                        i.keys,
                        i.name,
                        i.unique,
                        i.ttl,
                        i.filterHash,
                      ])
                    )
                  )))
          )
      )
    )
      issues.push('INCOMPLETE_INVENTORY');
    const [major, minor] = data.server.split('.').map(Number);
    const blockers = ['RESTORED_ACCESS_CHECK_REQUIRED'];
    if (major < 4 || (major === 4 && minor < 4)) blockers.push('MONGODB_BELOW_4_4');
    if (data.unbrandedForms === undefined || data.duplicateFormNames === undefined)
      blockers.push('FORM_CAPTURE_REQUIRED');
    if (data.brands.length > 1) blockers.push('OTHER_BRAND_DEFINITIONS_REVIEW');
    if (data.jobs.length) blockers.push('DRAIN_PENDING_JOBS');
    const unverified = data.unverifiedJobs?.length ?? data.jobs.length;
    if (unverified) blockers.push('PENDING_JOB_REVIEW');
    const candidates = data.collections.flatMap(c =>
      c.store === 'portal' && c.name === 'form' && 'indexes' in c
        ? c.indexes.filter(i => i.unique && !i.partial && i.keys.length === 1 && i.keys[0][0] === 'name')
        : []
    );
    const oid = data.collections.flatMap(c => c.store === 'storage' && c.name === 'record' && 'indexes' in c
      ? c.indexes.filter(i => i.name === oidName) : [])[0];
    if (oid && !equal(oid, oidIndex(true))) {
      if (equal(oid, oidIndex(false))) blockers.push('REPLACE_STORAGE_OID_INDEX');
      else issues.push('STORAGE_OID_INDEX_REVIEW');
      if (data.duplicateOidGroups !== 0) issues.push('STORAGE_OID_DUPLICATES_OR_UNCHECKED');
    }
    if (candidates.length) blockers.push('REPRODUCE_FORM_INDEX_ON_COPY');
    return {
      portal: {
        blockers,
        brandCount: data.brands.length,
        unbrandedForms: data.unbrandedForms,
        duplicateFormNames: data.duplicateFormNames,
        pendingUnverifiedJobNames: unverified,
        formIndexCandidates: candidates.length,
        ...(oid ? { storageOidIndex: oid.unique ? 'unique' : 'review', duplicateOidGroups: data.duplicateOidGroups } : {}),
      },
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

export const portalGuidance = [
  'On a restored copy verify boolean appmode.portalUpgrade=true, refreshConfiguredDefinitions=true and bootstrapAlways=false before migrations. The string "false" is unsafe.',
  'Block access until every brand passes anonymous and per-role path checks. Retain unbranded forms through rollback. Refresh default definitions in place. For each other brand in the private inventory separately review and refresh record types, workflows and forms. Core fills missing rules and dashboards per brand. Review dashboard edits in place by ID.',
  'Follow support/wiki/Concurrent-Record-Modifications.md (Storage adapters and hooks). Reproduce MongoDB error 86 on a restored copy. Drain every writer, stop all instances and back up both stores. Resolve duplicate active redboxOid values and recapture zero duplicate groups. With explicit approval, remove only the exact non-unique storage.record redboxOid_1 (v2, redboxOid ascending, no other options). Lift one v5 instance and verify the same definition with unique true. Keep redboxOid_-1.',
  'Test rollback with writers stopped. Restore the full backup and v4 images, compare getIndexes() with the original non-unique definition and verify v4 reads before reopening access.',
  'Preserve every other index including refresh_managed_definition. A unique form.name may reject the new branded row. Only an E11000 for that exact index during restored refresh confirms the conflict. Compare getIndexes() with the definition in the private inventory. Require explicit operator approval to remove it or replace it with reviewed scoped uniqueness.',
  'Rollback before opening access by restoring the pre-upgrade backup and v4 images. Verify getIndexes() against the saved definition. For index-only recovery first check duplicateFormNames (including null and missing names). Any duplicates block recreation. Restore original rows before recreating the exact saved index and verifying it.',
  'Drain agendaJobs first. Review names in the private inventory unverifiedJobs list and payloads locally against v5 handlers. Upgrade MongoDB separately through each major version to at least 4.4. Rebuild Solr from scratch.',
  'Time one instance on a full-size copy and raise health check limits beyond the migration time (default about 3.5 minutes). Rehearse interruption and repeat the lift.',
];
