import { isDeepStrictEqual } from 'node:util';
import type { Collection, Db } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import type { RecordRenditionJobRow as Job } from '../../model/storage/RecordRenditionJob';
import { activeStatuses, historyBatchSize, leaseMs, type RenditionJobRepository } from './RenditionJobRepository';

const projection = { _id: 0 };

export function prismaRenditionJobRepository(client: CorePrismaClient, db: Db): RenditionJobRepository {
  return renditionJobOperations(db.collection<Job>('recordrenditionjob'), async (match, history) => {
    // Preserve missing optional keys and arbitrary nested render options.
    const plan = client.raw.collection('recordrenditionjob').aggregate<Job>([
      { $match: match },
      ...(history ? [{ $sort: { revision: -1 } }] : []),
      { $limit: history ? historyBatchSize : 1 },
      { $project: projection },
    ]).build();
    return (await client.runtime()).query(plan).toArray();
  });
}

export function renditionJobOperations(
  jobs: Collection<Job>,
  read: (match: Record<string, unknown>, history?: boolean) => Promise<Job[]>
): RenditionJobRepository {
  return {
    async register(row) {
      try {
        await jobs.insertOne({ ...row });
        return true;
      } catch (error) {
        // Other unique constraints and write failures must reach the submitter.
        if (error instanceof Error && 'code' in error && error.code === 11000 &&
            'keyPattern' in error && isDeepStrictEqual(error.keyPattern,
              { brandId: 1, oid: 1, rendition: 1, revision: 1 })) return false;
        throw error;
      }
    },
    async get(key) {
      return (await read({ ...key }))[0];
    },
    previous({ revision, ...scope }) {
      return read({ ...scope, revision: { $lt: revision }, status: 'ready' }, true);
    },
    claim(worker, leaseId) {
      if (!/^[a-zA-Z0-9_-]+$/.test(worker)) throw new Error('Invalid rendition worker name.');
      const now = Date.now();
      return jobs.findOneAndUpdate(
        { rendition: new RegExp(`^${worker}:`), status: { $in: activeStatuses }, leaseUntil: { $lte: now } },
        { $set: { status: 'running', leaseId, leaseUntil: now + leaseMs } },
        { sort: { leaseUntil: 1 }, returnDocument: 'after', includeResultMetadata: false, projection }
      );
    },
    async mutate(key, leaseId, mutation) {
      const now = Date.now();
      const owner = { ...key, leaseId, leaseUntil: { $gt: now } };
      const update = async (change: Parameters<typeof jobs.updateOne>[1], artifactId?: string) =>
        (await jobs.updateOne(artifactId ? { ...owner, artifactId } : owner, change)).matchedCount === 1;
      switch (mutation.action) {
        case 'attempt':
          return update({ $inc: { attempts: 1 } });
        case 'renew':
          return update({ $set: { leaseUntil: now + leaseMs } });
        case 'retry':
          return update({ $set: { status: 'retrying', leaseUntil: mutation.at }, $unset: { leaseId: '' } });
        case 'reserve': {
          const { fileId, retired } = mutation;
          if (!retired) return update({ $set: { artifactId: fileId } });
          // Waterline stored null on new rows. Normalize only on a fenced retirement.
          return update([{ $set: {
            artifactId: { $literal: fileId },
            retiredArtifactIds: { $setUnion: [
              { $ifNull: ['$retiredArtifactIds', []] }, { $literal: [retired] },
            ] },
          } }]);
        }
        case 'publish': {
          const { status, fileId } = mutation;
          if (status === 'ready' && !fileId) throw new Error('A ready rendition must identify its reserved artifact.');
          return update({
            $set: { status, ...(fileId ? { fileId } : {}) },
            ...(!activeStatuses.includes(status) ? {
              $unset: { leaseId: '', leaseUntil: '', renderOptions: '', artifactId: '', retiredArtifactIds: '' },
            } : {}),
          }, status === 'ready' ? fileId : undefined);
        }
      }
    },
  };
}
