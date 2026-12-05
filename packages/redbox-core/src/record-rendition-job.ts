import { randomUUID } from 'node:crypto';
import type { RecordRenditionJobKey, RecordRenditionJobRow, RecordRenditionJobState } from './waterline-models/RecordRenditionJob';

export type { RecordRenditionJobKey, RecordRenditionJobRow, RecordRenditionJobState } from './waterline-models/RecordRenditionJob';

export function recordRenditionJobKey(rendition: string, oid: string, record: { revision?: unknown; metaMetadata?: { brandId?: unknown } }): RecordRenditionJobKey {
  const { revision } = record;
  const brandId = String(record.metaMetadata?.brandId ?? '');
  if (!rendition || !oid || !brandId || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('A committed record revision is required to generate a versioned rendition.');
  }
  return { oid, brandId, revision, rendition };
}

const activeStatuses: RecordRenditionJobState[] = ['queued', 'running', 'retrying'];
const leaseMs = 120_000;

function renditionJobs() {
  const { manager } = RecordRenditionJob.getDatastore();
  return manager.collection<RecordRenditionJobRow>(RecordRenditionJob.tableName);
}

const indexReady = new WeakMap<object, Promise<unknown>>();

async function ensureRecordRenditionJobIndex(): Promise<void> {
  const { manager } = RecordRenditionJob.getDatastore();
  let pending = indexReady.get(manager);
  if (!pending) {
    // Waterline safe mode does not create compound indexes from the model.
    const collection = manager.collection(RecordRenditionJob.tableName);
    pending = Promise.all([
      collection.createIndex({ brandId: 1, oid: 1, rendition: 1, revision: 1 }, { unique: true }),
      collection.createIndex({ leaseUntil: 1, rendition: 1 }, { partialFilterExpression: { leaseUntil: { $exists: true } } }),
    ]).catch(error => {
      indexReady.delete(manager);
      throw error;
    });
    indexReady.set(manager, pending);
  }
  await pending;
}

export async function registerRecordRenditionJob(
  key: RecordRenditionJobKey, renderOptions: Record<string, unknown>
): Promise<boolean> {
  await ensureRecordRenditionJobIndex();
  return new Promise((resolve, reject) => {
    RecordRenditionJob.findOrCreate(key, { ...key, status: 'queued', renderOptions, leaseUntil: 0 }).exec((error, _job, created) => {
      // An overlapping submission may have inserted the same version.
      if (error && (error as Error & { code?: string }).code !== 'E_UNIQUE') reject(error);
      else resolve(!error && created);
    });
  });
}

export async function getRecordRenditionJob(key: RecordRenditionJobKey): Promise<RecordRenditionJobRow | undefined> {
  return (await RecordRenditionJob.find(key))[0];
}

/** The rendition row is the durable work item. Queue messages only wake workers. */
export async function claimRecordRenditionJob(worker: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(worker)) throw new Error('Invalid rendition worker name.');
  const now = Date.now();
  const leaseId = randomUUID();
  const job = await renditionJobs().findOneAndUpdate(
    { rendition: new RegExp(`^${worker}:`), status: { $in: activeStatuses }, leaseUntil: { $lte: now } },
    { $set: { status: 'running', leaseId, leaseUntil: now + leaseMs } },
    { sort: { leaseUntil: 1 }, returnDocument: 'after', includeResultMetadata: false }
  );
  if (!job) return undefined;
  const { oid, brandId, revision, rendition } = job;
  const key = { oid, brandId, revision, rendition };
  const ownership = () => ({ ...key, leaseId, leaseUntil: { $gt: Date.now() } });
  return {
    key,
    renderOptions: job.renderOptions ?? {},
    async renew() {
      await renditionJobs().updateOne(ownership(), { $set: { leaseUntil: Date.now() + leaseMs } });
    },
    async update(status: RecordRenditionJobState, fileId?: string) {
      const result = await renditionJobs().updateOne(ownership(), {
        $set: { status, ...(fileId ? { fileId } : {}) },
        ...(!activeStatuses.includes(status) ? { $unset: { leaseId: '', leaseUntil: '', renderOptions: '' } } : {}),
      });
      return result.matchedCount === 1;
    },
  };
}

export function listPreviousRecordRenditions(key: RecordRenditionJobKey): AsyncIterable<RecordRenditionJobRow> {
  const { revision, ...scope } = key;
  return renditionJobs().find({ ...scope, revision: { $lt: revision }, status: 'ready' })
    .sort({ revision: -1 }).batchSize(5);
}
