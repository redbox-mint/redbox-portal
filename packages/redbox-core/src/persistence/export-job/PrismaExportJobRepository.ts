import { ObjectId, type Db, type Collection } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import type { ExportJobModel as Job } from '../../model/storage/ExportJobModel';
import type { ExportJobRepository } from './ExportJobRepository';

const terminal: Job['status'][] = ['failed', 'expired', 'deleted', 'cancelled'];
const projection = { _id: 0 };
const after = { returnDocument: 'after', includeResultMetadata: false, projection } as const;
const recentOrder = { createdAt: -1, jobId: -1 } as const;

interface JobDocuments extends Pick<ExportJobRepository, 'create' | 'acknowledge'> {
  read(match: Record<string, unknown>, recent?: boolean): Promise<Job[]>;
}

export function prismaExportJobRepository(client: CorePrismaClient, db: Db): ExportJobRepository {
  const jobs = client.orm.exportjob;
  return exportJobOperations(db.collection<Job>('exportjob'), {
    async create(row) {
      await jobs.create({ ...row, _id: new ObjectId().toHexString() });
    },
    async acknowledge(jobId, enqueuedAt) {
      await jobs.where({ jobId }).update({ enqueuedAt });
    },
    async read(match, recent = false) {
      // The model decoder fills absent optional fields with null. Preserve
      // the physical shape for legacy jobs and strip the internal ObjectId.
      const plan = client.raw
        .collection('exportjob')
        .aggregate<Job>([
          { $match: match },
          ...(recent ? [{ $sort: recentOrder }] : []),
          { $limit: recent ? 20 : 1 },
          { $project: projection },
        ])
        .build();
      return (await client.runtime()).query(plan).toArray();
    },
  });
}

// Keep physical null/missing semantics, atomic post-images and matched counts
// on the same borrowed pool. Never return a cursor or a BSON id to callers.
export function exportJobOperations(collection: Collection<Job>, documents: JobDocuments): ExportJobRepository {
  return {
    create: documents.create,
    acknowledge: documents.acknowledge,
    recent(scope) {
      return documents.read({ ...scope, status: { $ne: 'deleted' } }, true);
    },
    async owned(scope, jobId, includeDeleted = false) {
      return (
        (await documents.read({ ...scope, jobId, ...(includeDeleted ? {} : { status: { $ne: 'deleted' } }) }))[0] ??
        null
      );
    },
    async references(diskName, objectKey) {
      return (await documents.read({ diskName, objectKey })).length !== 0;
    },
    cancel(scope, jobId, now, cleanupAfter) {
      return collection.findOneAndUpdate(
        { ...scope, jobId, status: { $in: ['queued', 'running'] } },
        {
          $set: {
            status: 'cancelled',
            completedAt: now,
            expiresAt: now,
            cleanupAfter,
            errorCode: null,
            errorMessage: null,
          },
        },
        after
      );
    },
    tombstone(scope, jobId, now, cleanupAfter) {
      return collection.findOneAndUpdate(
        { ...scope, jobId, status: { $in: ['ready', 'failed', 'expired', 'cancelled'] } },
        { $set: { status: 'deleted', expiresAt: now, cleanupAfter } },
        after
      );
    },
    async fail(jobId, target, now, expiresAt, cleanupAfter, errorCode, errorMessage) {
      await collection.updateOne(
        { jobId, ...target },
        { $set: { status: 'failed', completedAt: now, expiresAt, cleanupAfter, errorCode, errorMessage } }
      );
    },
    claim(jobId, attemptId, now, deadlineAt, objectKey) {
      return collection.findOneAndUpdate(
        { jobId, status: 'queued' },
        { $set: { status: 'running', attemptId, startedAt: now, heartbeatAt: now, deadlineAt, objectKey } },
        after
      );
    },
    async attempt(jobId, attemptId, status) {
      return (await documents.read({ jobId, attemptId, ...(status ? { status } : {}) }))[0] ?? null;
    },
    async renew(jobId, attemptId, now, staleMs) {
      const result = await collection.updateOne(
        { jobId, status: 'running', attemptId, heartbeatAt: { $gt: now - staleMs } },
        { $set: { heartbeatAt: now } }
      );
      return result.matchedCount === 1;
    },
    async publish(jobId, attemptId, completedAt, staleMs, expiresAt, byteLength, authorizationContext) {
      const result = await collection.updateOne(
        {
          jobId,
          status: 'running',
          attemptId,
          heartbeatAt: { $gt: completedAt - staleMs },
          deadlineAt: { $gt: completedAt },
        },
        { $set: { status: 'ready', completedAt, expiresAt, byteLength, authorizationContext } }
      );
      return result.matchedCount === 1;
    },
    async markCleaned(jobId, attemptId, cleanedAt) {
      await collection.updateOne({ jobId, attemptId, status: { $in: terminal } }, { $set: { cleanedAt } });
    },
    async expire(now, staleMs, queueMs, retentionMs) {
      await collection.updateMany(
        { status: 'queued', enqueuedAt: null, createdAt: { $lte: now - staleMs } },
        {
          $set: {
            status: 'failed',
            completedAt: now,
            expiresAt: now + retentionMs,
            cleanupAfter: now,
            errorCode: 'export-enqueue-failed',
            errorMessage: 'Export submission was interrupted. Prepare it again.',
          },
        }
      );
      // An acknowledged delivery may be lost by the queue backend. Bound its wait
      // separately from the short unacknowledged-submission and running-worker timeouts.
      await collection.updateMany(
        { status: 'queued', enqueuedAt: { $ne: null, $lte: now - queueMs } },
        {
          $set: {
            status: 'failed',
            completedAt: now,
            expiresAt: now + retentionMs,
            cleanupAfter: now,
            errorCode: 'export-queue-timed-out',
            errorMessage: 'Export preparation did not start within its queue time limit. Prepare it again.',
          },
        }
      );
      await collection.updateMany(
        { status: 'running', $or: [{ heartbeatAt: { $lte: now - staleMs } }, { deadlineAt: { $lte: now } }] },
        {
          $set: {
            status: 'failed',
            completedAt: now,
            expiresAt: now + retentionMs,
            cleanupAfter: now + staleMs,
            errorCode: 'export-worker-interrupted',
            errorMessage: 'Export preparation was interrupted. Prepare it again.',
          },
        }
      );
      await collection.updateMany(
        { status: 'ready', expiresAt: { $lte: now } },
        { $set: { status: 'expired', cleanupAfter: now } }
      );
    },
    async visitCleanup(now, visit) {
      const cursor = collection
        .find({ status: { $in: terminal }, cleanedAt: null, cleanupAfter: { $lte: now } }, { projection })
        .batchSize(100);
      for await (const row of cursor) await visit(row);
    },
    async prune(cutoff) {
      await collection.deleteMany({ status: { $in: terminal }, cleanedAt: { $ne: null }, expiresAt: { $lte: cutoff } });
    },
    disks() {
      return collection.distinct('diskName');
    },
  };
}
