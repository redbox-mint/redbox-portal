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
  let artifactId = job.artifactId || undefined;
  const retiredArtifactIds = [...(job.retiredArtifactIds ?? [])];
  const ownership = () => ({ ...key, leaseId, leaseUntil: { $gt: Date.now() } });
  return {
    key,
    renderOptions: job.renderOptions ?? {},
    attempts: job.attempts ?? 0,
    get artifactId() { return artifactId; },
    retiredArtifactIds,
    async startAttempt() {
      const result = await renditionJobs().updateOne(ownership(), { $inc: { attempts: 1 } });
      return result.matchedCount === 1;
    },
    async reserveArtifact(fileId: string) {
      const retired = artifactId && artifactId !== fileId ? artifactId : undefined;
      const result = await renditionJobs().updateOne(ownership(), {
        $set: { artifactId: fileId },
        ...(retired ? { $addToSet: { retiredArtifactIds: retired } } : {}),
      });
      if (!result.matchedCount) return false;
      if (retired) retiredArtifactIds.push(retired);
      artifactId = fileId;
      return true;
    },
    async retryAt(nextAttemptAt: number) {
      // With no owner, leaseUntil is the earliest time a worker can claim the job.
      await renditionJobs().updateOne(ownership(), {
        $set: { status: 'retrying', leaseUntil: nextAttemptAt },
        $unset: { leaseId: '' },
      });
    },
    async renew() {
      const result = await renditionJobs().updateOne(ownership(), { $set: { leaseUntil: Date.now() + leaseMs } });
      return result.matchedCount === 1;
    },
    async update(status: RecordRenditionJobState, fileId?: string) {
      if (status === 'ready' && !fileId) throw new Error('A ready rendition must identify its reserved artifact.');
      const result = await renditionJobs().updateOne({
        ...ownership(), ...(status === 'ready' ? { artifactId: fileId } : {}),
      }, {
        $set: { status, ...(fileId ? { fileId } : {}) },
        ...(!activeStatuses.includes(status) ? { $unset: { leaseId: '', leaseUntil: '', renderOptions: '', artifactId: '', retiredArtifactIds: '' } } : {}),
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
