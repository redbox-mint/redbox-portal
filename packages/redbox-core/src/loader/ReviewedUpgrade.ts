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
  field: 'columns' | 'resultObjectMapping' | 'mongoQuery' | 'queryParams';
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

async function patchConsumer(db: Db, patch: ConsumerPatch) {
  const collection = db.collection(patch.model);
  const row = await collection.findOne({ key: patch.key });
  if (!row) return; // Empty installations use bootstrap defaults.
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  const old = JSON.stringify(row[patch.field]);
  if (!old) throw Error('CONSUMER_REVIEW');
  if (digest(old) === patch.after) return;
  let next = old.replace(
    new RegExp('(?<![\\w.])((?:record\\.)?metadata)\\.' + patch.source + '(?![\\w-])', 'g'),
    '$1.' + patch.target
  );
  if (digest(old) !== patch.before || old === next) throw Error('CONSUMER_REVIEW');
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
  const result = await collection.updateOne(
    { _id: row._id, [patch.field]: { $eq: row[patch.field] } },
    { $set: { [patch.field]: JSON.parse(next) } }
  );
  if (!result.modifiedCount) throw Error('CONCURRENT_CONSUMER_EDIT');
}

export function reviewedUpgrade(
  name: string,
  transforms: Map<string, (record: Document) => Document>,
  patches: ConsumerPatch[]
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
        for (const patch of patches) await patchConsumer(models.brandingconfig.getDatastore().manager as Db, patch);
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
