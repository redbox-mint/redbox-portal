import { auditPaths, moveSort } from './ConsumerPaths';
import { parsed, reportPath, reportTemplate, verifyConsumerOutput } from './ConsumerOutput';
import { renderTemplate } from './LegacyTemplate';
import { createHash } from 'node:crypto';
import { ObjectId, type Db, type Document } from 'mongodb';
import type { RedboxMigration } from './MigrationRunner';

export interface UpgradeRule {
  from: [string, string, string];
  to: [string, string, string];
  moves: { source: string; target: string; shape: string }[];
  known: string[];
  destination?: { packageType: string; workflow: { stage: string; stageLabel: string; [key: string]: unknown } };
}
export interface ConsumerPatch {
  model: 'report' | 'namedquery';
  key: string;
  field: 'columns' | 'resultObjectMapping' | 'mongoQuery' | 'queryParams' | 'sort';
  before: string;
  after: string;
  source: string;
  target: string;
}

// Copy only JSON branches we change. Preserve native BSON in unrelated fields.
export function transformReviewedRecord(record: Document, rules: UpgradeRule[]) {
  const { metaMetadata: meta, workflow, metadata } = record;
  const rule = rules.find(
    ({ from }) => from[0] === meta?.type && from[1] === workflow?.stage && from[2] === meta?.form
  );
  if (!rule) {
    const alreadyMigrated = rules.some(
      r =>
        r.to[0] === meta?.type &&
        r.to[1] === workflow?.stage &&
        r.to[2] === meta?.form &&
        r.destination?.packageType === meta.packageType &&
        r.destination?.workflow.stageLabel === workflow.stageLabel &&
        metadata &&
        !r.moves.some(m => Object.hasOwn(metadata, m.source))
    );
    if (!alreadyMigrated && rules.some(r => r.from[0] === meta?.type)) throw Error('UNREVIEWED_RECORD_CONTEXT');
    return record;
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw Error('INVALID_RECORD');
  const next = { ...metadata };
  for (const { source, target, shape } of rule.moves) {
    if (!Object.hasOwn(metadata, source)) continue;
    if (Object.hasOwn(next, target) || (metadata[source] !== null && typeof metadata[source] !== shape))
      throw Error('RECORD_MOVE_REVIEW');
    next[target] = metadata[source];
    delete next[source];
  }
  if (Object.keys(next).some(k => k !== '@context' && !rule.known.includes(k) && next[k] != null))
    throw Error('UNKNOWN_POPULATED_FIELD');
  const [type, stage, form] = rule.to;
  if (
    type === meta.type &&
    stage === workflow.stage &&
    form === meta.form &&
    !rule.moves.some(m => Object.hasOwn(metadata, m.source))
  )
    return record;
  const renamed = type !== meta.type || stage !== workflow.stage || form !== meta.form;
  const destination = renamed ? rule.destination : undefined;
  if (
    renamed &&
    (!destination?.packageType || !destination.workflow.stageLabel || destination.workflow.stage !== stage)
  )
    throw Error('UNREVIEWED_RECORD_CONTEXT');
  return {
    ...record,
    metadata: next,
    metaMetadata: { ...meta, type, form, ...(destination ? { packageType: destination.packageType } : {}) },
    workflow: { ...workflow, ...destination?.workflow, stage },
  };
}

function prepare(row: Document, patch: ConsumerPatch, aliases: Document) {
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const old = JSON.stringify(row[patch.field]);
  if (!old) throw Error('CONSUMER_REVIEW');
  if (digest(old) === patch.after) return;
  let next: string;
  if (digest(old) !== patch.before) throw Error('CONSUMER_REVIEW');
  if (patch.field === 'columns') {
    // Columns address the response, so an unchanged alias wins over a storage move.
    const move = Object.keys(aliases).length ? undefined : patch;
    const columns = JSON.parse(old);
    for (const column of columns) {
      column.property = reportPath(column.property, move);
      for (const key of ['template', 'exportTemplate']) {
        if (column[key]) column[key] = reportTemplate(column[key], key === 'exportTemplate', move);
      }
    }
    next = JSON.stringify(columns);
  } else if (patch.field === 'sort') {
    next = JSON.stringify(moveSort(row.sort, patch));
  } else {
    next = old.replace(
      new RegExp('(?<![\\w.])((?:record\\.)?metadata)\\.' + patch.source + '(?![\\w-])', 'g'),
      '$1.' + patch.target
    );
  }
  if (patch.field === 'resultObjectMapping') {
    const value = JSON.parse(next);
    const mapping = typeof value === 'string' ? JSON.parse(value) : value;
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw Error('CONSUMER_REVIEW');
    for (const [key, template] of Object.entries(mapping)) {
      if (typeof template !== 'string') throw Error('CONSUMER_REVIEW');
      mapping[key] = renderTemplate(template, { plain: true });
    }
    next = JSON.stringify(typeof value === 'string' ? JSON.stringify(mapping) : mapping);
  }
  if (digest(next) !== patch.after || old === next) throw Error('CONSUMER_REVIEW');
  return JSON.parse(next);
}

async function patchConsumers(db: Db, storage: Db, table: string, patches: ConsumerPatch[], rules: UpgradeRule[]) {
  const changes: { row: Document; patch: ConsumerPatch; value: unknown }[] = [];
  const groups = new Map<
    string,
    { original: Document; query: Document; reports: { before: Document; after: Document }[]; patch: ConsumerPatch }
  >();
  try {
    for (const patch of patches) {
      const row = await db.collection(patch.model).findOne({ key: patch.key });
      if (!row) continue;
      const key = patch.model === 'report' ? row.branding + '_' + parsed(row.databaseQuery).queryName : patch.key;
      if (!groups.has(key)) {
        const original = await db.collection('namedquery').findOne({ key });
        if (!original) throw Error();
        groups.set(key, { original, query: { ...original }, reports: [], patch });
      }
      const group = groups.get(key)!;
      if (group.patch.source !== patch.source || group.patch.target !== patch.target) throw Error();
      const value = prepare(row, patch, parsed(group.original.resultObjectMapping));
      if (value === undefined) continue;
      if (patch.model === 'namedquery') group.query[patch.field] = value;
      else group.reports.push({ before: row, after: { ...row, columns: value } });
      changes.push({ row, patch, value });
    }
    // Include definitions omitted from the plan. Inspect the staged version
    // of each row, before publishing any changes, even on an interrupted run.
    if (groups.size || rules.some(rule => rule.moves.length)) {
      const scopes = new Map<string, { sources: Set<string>; aliases: Document }>();
      const stagedReports = new Map<string, Document>();
      for (const group of groups.values()) {
        for (const report of group.reports) stagedReports.set(report.after.key, report.after);
      }
      for await (const stored of db.collection('namedquery').find({ collectionName: 'record' })) {
        const group = groups.get(stored.key);
        const query = group?.query ?? stored;
        const type = parsed(query.mongoQuery)['metaMetadata.type'];
        const sources = new Set(
          rules
            .filter(rule => typeof type !== 'string' || rule.from[0] === type || rule.to[0] === type)
            .flatMap(rule => rule.moves.map(m => m.source))
        );
        if (group) sources.add(group.patch.source);
        for (const source of sources) auditPaths(query, source);
        scopes.set(stored.key, { sources, aliases: parsed(query.resultObjectMapping) });
      }
      for await (const stored of db.collection('report').find({})) {
        const report = stagedReports.get(stored.key) ?? stored;
        const name = parsed(report.databaseQuery).queryName;
        const scope = scopes.get(report.branding + '_' + name);
        if (!scope) continue;
        for (const source of scope.sources) auditPaths(report, source, Object.hasOwn(scope.aliases, source));
      }
    }
    for (const { original, query, reports, patch } of groups.values()) {
      if (!reports.length && !changes.some(c => c.patch.key === query.key)) continue;
      await verifyConsumerOutput(storage, table, query, original, reports, patch);
    }
  } catch {
    throw Error('CONSUMER_REVIEW');
  }
  for (const { row, patch, value } of changes) {
    const result = await db
      .collection(patch.model)
      .updateOne({ _id: row._id, [patch.field]: { $eq: row[patch.field] } }, { $set: { [patch.field]: value } });
    if (!result.modifiedCount) throw Error('CONCURRENT_CONSUMER_EDIT');
  }
}

export function reviewedUpgrade(
  name: string,
  transforms: Map<string, (record: Document) => Document>,
  patches: ConsumerPatch[],
  rules: UpgradeRule[] = []
): RedboxMigration {
  return {
    name,
    async up(params) {
      const models = params?.context.models;
      if (!models?.record || !models.deletedrecord || !models.recordaudit || !models.brandingconfig)
        throw Error('MISSING_PORTAL_MODELS');
      const db = models.record.getDatastore().manager as Db;
      const audits = db.collection(models.recordaudit.tableName);
      try {
        for (const model of [models.record, models.deletedrecord]) {
          const deleted = model === models.deletedrecord;
          const collection = db.collection(model.tableName);
          const cursor = collection.find({}).sort({ _id: 1 }).batchSize(100);
          for await (const row of cursor) {
            const record = deleted ? row.deletedRecordMetadata : row;
            const transform = transforms.get(record?.metaMetadata?.type);
            if (Object.hasOwn(row, '_pendingUpgrade') && row._pendingUpgrade !== name) throw Error('PENDING_UPGRADE');
            if (!row._pendingUpgrade) {
              if (!transform) continue;
              const next = transform(record);
              if (next === record) continue;
              const fields = (r: Document) =>
                deleted
                  ? { deletedRecordMetadata: r }
                  : { metadata: r.metadata, metaMetadata: r.metaMetadata, workflow: r.workflow };
              const match = Object.fromEntries(
                Object.entries(fields(record)).map(([key, value]) => [key, { $eq: value }])
              );
              const result = await collection.updateOne(
                { _id: row._id, _pendingUpgrade: { $exists: false }, ...match },
                { $set: { ...fields(next), _pendingUpgrade: name } }
              );
              if (!result.modifiedCount) throw Error('CONCURRENT_RECORD_EDIT');
            }
            // A crash on either side of the upsert leaves a recoverable marker.
            const now = new Date();
            // Use the indexed primary key even on a standalone Mongo server.
            const id = createHash('sha256')
              .update(JSON.stringify([name, model.tableName, row._id]))
              .digest('hex')
              .slice(0, 24);
            await audits.updateOne(
              { _id: new ObjectId(id), migration: name, collection: model.tableName, rowId: row._id },
              {
                $setOnInsert: {
                  redboxOid: row.redboxOid,
                  action: 'migration',
                  createdAt: now.getTime(),
                  dateCreated: now.toISOString(),
                  occurredAt: now.toISOString(),
                  user: { username: 'migration' },
                },
              },
              { upsert: true }
            );
            await collection.updateOne({ _id: row._id, _pendingUpgrade: name }, { $unset: { _pendingUpgrade: '' } });
          }
        }
        await patchConsumers(
          models.brandingconfig.getDatastore().manager as Db,
          db,
          models.record.tableName,
          patches,
          rules
        );
      } catch (error) {
        // Database exceptions may contain the entire document.
        const message = error instanceof Error ? error.message : '';
        const safe = [
          'CONSUMER_REVIEW',
          'CONCURRENT_CONSUMER_EDIT',
          'UNREVIEWED_RECORD_CONTEXT',
          'INVALID_RECORD',
          'RECORD_MOVE_REVIEW',
          'UNKNOWN_POPULATED_FIELD',
          'PENDING_UPGRADE',
          'CONCURRENT_RECORD_EDIT',
        ];
        throw Error(safe.includes(message) ? message : 'RECORD_UPGRADE_FAILED');
      }
    },
  };
}
