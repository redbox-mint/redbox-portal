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

const indexReady = new WeakMap<object, Promise<unknown>>();

async function ensureRecordRenditionJobIndex(): Promise<void> {
  const { manager } = RecordRenditionJob.getDatastore();
  let pending = indexReady.get(manager);
  if (!pending) {
    // Waterline safe mode does not create compound indexes from the model.
    pending = manager.collection(RecordRenditionJob.tableName)
      .createIndex({ brandId: 1, oid: 1, revision: 1, rendition: 1 }, { unique: true })
      .catch(error => {
        indexReady.delete(manager);
        throw error;
      });
    indexReady.set(manager, pending);
  }
  await pending;
}

export async function registerRecordRenditionJob(key: RecordRenditionJobKey): Promise<boolean> {
  await ensureRecordRenditionJobIndex();
  return new Promise((resolve, reject) => {
    RecordRenditionJob.findOrCreate(key, { ...key, status: 'queued' }).exec((error, _job, created) => {
      // An overlapping submission may have inserted the same version.
      if (error && (error as Error & { code?: string }).code !== 'E_UNIQUE') reject(error);
      else resolve(!error && created);
    });
  });
}

export async function getRecordRenditionJob(key: RecordRenditionJobKey): Promise<RecordRenditionJobRow | undefined> {
  return (await RecordRenditionJob.find(key))[0];
}

export async function updateRecordRenditionJob(
  key: RecordRenditionJobKey,
  status: RecordRenditionJobState,
  fileId?: string
): Promise<void> {
  // Late failure/retry notifications must not overwrite a published result.
  await RecordRenditionJob.update({ ...key, status: ['queued', 'running', 'retrying'] })
    .set({ status, ...(fileId ? { fileId } : {}) });
}

export async function listRecordRenditionJobs(
  criteria: Pick<RecordRenditionJobKey, 'oid' | 'brandId' | 'rendition'>
): Promise<RecordRenditionJobRow[]> {
  return RecordRenditionJob.find(criteria);
}
