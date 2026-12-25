import { consumerSnapshot, type ConsumerSnapshot } from './ConsumerSnapshot';
import { ConsumerDifference, verifyResults } from './ConsumerResults';
import { consumerImpact } from './ConsumerImpact';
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
  sourcePackageType?: string;
  destination?: { packageType: string; workflow: { stage: string; stageLabel: string; [key: string]: unknown } };
}
export interface ConsumerPatch {
  model: 'report' | 'namedquery';
  key: string;
  field: 'columns' | 'resultObjectMapping' | 'mongoQuery' | 'queryParams' | 'sort' | 'titleMetadataKey';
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
  if (rule.sourcePackageType && meta.packageType != null && meta.packageType !== rule.sourcePackageType)
    throw Error('UNREVIEWED_RECORD_CONTEXT');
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

function prepare(
  row: Document,
  patch: ConsumerPatch,
  aliases: Document,
  replacements: Map<string, string>,
  contextOnly: boolean
) {
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const old = JSON.stringify(patch.field === 'titleMetadataKey' ? (row[patch.field] ?? null) : row[patch.field]);
  if (!old) throw Error('CONSUMER_REVIEW');
  if (digest(old) === patch.after) return;
  let next: string;
  if (digest(old) !== patch.before) throw Error('CONSUMER_REVIEW');
  if (patch.field === 'titleMetadataKey') {
    if (patch.source !== 'title' || old !== 'null') throw Error();
    next = JSON.stringify(patch.target);
  } else if (patch.field === 'columns') {
    // Columns address the response, so an unchanged alias wins over a storage move.
    const move = contextOnly || Object.keys(aliases).length ? undefined : patch;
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
    next = contextOnly
      ? old
      : old.replace(
          new RegExp('(?<![\\w.])((?:record\\.)?metadata)\\.' + patch.source + '(?![\\w-])', 'g'),
          '$1.' + patch.target
        );
  }
  if (patch.field === 'mongoQuery' && replacements.size) {
    const value = JSON.parse(next);
    const criteria = parsed(value);
    for (const [key, target] of replacements) criteria[key] = target;
    next = JSON.stringify(typeof value === 'string' ? JSON.stringify(criteria) : criteria);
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

async function patchConsumers(
  db: Db,
  storage: Db,
  table: string,
  patches: ConsumerPatch[],
  rules: UpgradeRule[],
  snapshot: ConsumerSnapshot
) {
  if (!rules.some(r => r.moves.length || r.from.some((v, i) => v !== r.to[i]))) return;
  const changes: { row: Document; patch: ConsumerPatch; value: unknown }[] = [];
  let skippedQueries = 0,
    skippedReports = 0;
  try {
    const linked = new Map<string, Document[]>();
    for await (const report of db.collection('report').find({})) {
      const key = report.branding + '_' + parsed(report.databaseQuery).queryName;
      const list = linked.get(key) ?? [];
      list.push(report);
      linked.set(key, list);
    }
    for await (const original of db.collection('namedquery').find({})) {
      const reports = linked.get(original.key) ?? [];
      linked.delete(original.key);
      const { affected, replacements } =
        original.collectionName === 'record'
          ? consumerImpact(parsed(original.mongoQuery), rules)
          : { affected: [], replacements: new Map<string, string>() };
      if (!affected.length) {
        skippedQueries++;
        skippedReports += reports.length;
        continue;
      }
      const aliases = parsed(original.resultObjectMapping);
      const moves = affected.flatMap(r => r.moves);
      function stage(row: Document, model: ConsumerPatch['model']) {
        const staged = { ...row };
        for (const patch of patches.filter(p => p.model === model && p.key === row.key)) {
          const contextOnly = !moves.some(m => m.source === patch.source && m.target === patch.target);
          if (
            contextOnly &&
            !affected.some(r =>
              [...r.from, r.sourcePackageType].some(
                (v, i) =>
                  v === patch.source && (r.to[i] ?? r.destination?.packageType) === patch.target && v !== patch.target
              )
            )
          )
            throw Error();
          const value = prepare(row, patch, aliases, replacements, contextOnly);
          if (value === undefined) continue;
          staged[patch.field] = value;
          changes.push({ row, patch, value });
        }
        return staged;
      }
      const query = stage(original, 'namedquery');
      const beforeRow = (model: ConsumerPatch['model'], row: Document) =>
        snapshot.capture(
          model,
          row,
          patches.some(
            p =>
              p.model === model &&
              p.key === row.key &&
              createHash('sha256')
                .update(JSON.stringify(row[p.field] ?? null))
                .digest('hex') === p.after
          )
        );
      const baseline = await beforeRow('namedquery', original);
      const staged = [];
      for (const report of reports) {
        const after = stage(report, 'report');
        staged.push({ before: await beforeRow('report', report), after });
      }
      for (const move of moves) if (move.source === 'title' && query.titleMetadataKey !== move.target) throw Error();
      if (consumerImpact(parsed(query.mongoQuery), rules).replacements.size) throw Error();
      for (const { source } of moves) {
        auditPaths(query, source);
        for (const { after } of staged) auditPaths(after, source, Object.hasOwn(aliases, source));
      }
      for (const { after } of staged) {
        for (const column of after.columns) {
          if ([column.template, column.exportTemplate].some(t => t && /<%|\$\{/.test(t))) throw Error();
        }
      }
      const compare = await verifyResults(
        storage,
        table,
        query,
        baseline,
        staged.map(r => r.after),
        affected,
        snapshot.records
      );
      for (const rule of affected) {
        await verifyConsumerOutput(storage, table, query, baseline, staged, rule, snapshot.records, compare);
      }
    }
    for (const reports of linked.values()) {
      if (reports.some(row => parsed(row.databaseQuery).queryName)) throw Error();
      skippedReports += reports.length;
    }
  } catch (error) {
    if (error instanceof ConsumerDifference) throw error;
    throw Error('CONSUMER_REVIEW');
  }
  for (const { row, patch, value } of changes) {
    const result = await db
      .collection(patch.model)
      .updateOne(
        { _id: row._id, [patch.field]: { $eq: row[patch.field] ?? null } },
        { $set: { [patch.field]: value } }
      );
    if (!result.modifiedCount) throw Error('CONCURRENT_CONSUMER_EDIT');
  }
  return { skippedQueries, skippedReports };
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
      const snapshot = consumerSnapshot(db, rules);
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
            if (!deleted && rules.length) {
              const migrated = rules.some(
                r =>
                  r.to[0] === record.metaMetadata?.type &&
                  r.to[1] === record.workflow?.stage &&
                  r.to[2] === record.metaMetadata?.form &&
                  (r.from.some((v, i) => v !== r.to[i]) ||
                    r.moves.some(m => Object.hasOwn(record.metadata ?? {}, m.target)))
              );
              if (row._pendingUpgrade || migrated) await snapshot.capture('record', row, true);
            }
            if (!row._pendingUpgrade) {
              if (!transform) continue;
              const next = transform(record);
              if (next === record) continue;
              if (!deleted) await snapshot.capture('record', row);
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
        const skipped = await patchConsumers(
          models.brandingconfig.getDatastore().manager as Db,
          db,
          models.record.tableName,
          patches,
          rules,
          snapshot
        );
        if (skipped) params?.context.log?.info('Record migration skipped unrelated consumers', skipped);
      } catch (error) {
        if (error instanceof ConsumerDifference) throw error;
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
