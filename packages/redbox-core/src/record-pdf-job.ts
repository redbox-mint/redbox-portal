import type { RecordPdfJobKey, RecordPdfJobRow, RecordPdfJobState } from './waterline-models/RecordPdfJob';

export type { RecordPdfJobKey } from './waterline-models/RecordPdfJob';

export function recordPdfJobKey(oid: string, record: { revision?: unknown; metaMetadata?: { brandId?: unknown } }): RecordPdfJobKey {
  const { revision } = record;
  const brandId = String(record.metaMetadata?.brandId ?? '');
  if (!oid || !brandId || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('A committed record revision is required to generate a versioned PDF.');
  }
  return { oid, brandId, revision };
}

const indexReady = new WeakMap<object, Promise<unknown>>();

async function ensureRecordPdfJobIndex(): Promise<void> {
  const { manager } = RecordPdfJob.getDatastore();
  let pending = indexReady.get(manager);
  if (!pending) {
    // Waterline safe mode does not create compound indexes from the model.
    pending = manager.collection(RecordPdfJob.tableName)
      .createIndex({ brandId: 1, oid: 1, revision: 1 }, { unique: true })
      .catch(error => {
        indexReady.delete(manager);
        throw error;
      });
    indexReady.set(manager, pending);
  }
  await pending;
}

export async function registerRecordPdfJob(key: RecordPdfJobKey): Promise<boolean> {
  await ensureRecordPdfJobIndex();
  return new Promise((resolve, reject) => {
    RecordPdfJob.findOrCreate(key, { ...key, status: 'queued' }).exec((error, _job, created) => {
      // An overlapping submission may have inserted the same version.
      if (error && (error as Error & { code?: string }).code !== 'E_UNIQUE') reject(error);
      else resolve(!error && created);
    });
  });
}

export async function getRecordPdfJob(key: RecordPdfJobKey): Promise<RecordPdfJobRow | undefined> {
  return (await RecordPdfJob.find(key))[0];
}

export async function updateRecordPdfJob(
  key: RecordPdfJobKey,
  status: RecordPdfJobState,
  fileId?: string
): Promise<void> {
  // Late failure/retry notifications must not overwrite a published result.
  await RecordPdfJob.update({ ...key, status: ['queued', 'running', 'retrying'] })
    .set({ status, ...(fileId ? { fileId } : {}) });
}

type PdfFile = { fileId: string; generatedAt: string };
type PdfStatus = {
  status: RecordPdfJobState | 'untracked' | 'unavailable';
  file?: PdfFile;
  previous?: PdfFile;
};

export function resolveRecordPdfStatus(
  jobs: readonly RecordPdfJobRow[],
  attachments: readonly Record<string, unknown>[],
  oid: string,
  prefix: string,
  requestedRevision: number,
  currentRevision: number
): PdfStatus {
  const fileStart = `${prefix}-${oid}-`;
  const versions = new Map(jobs.filter(job => job.fileId).map(job => [job.fileId, job.revision]));
  const files = attachments.flatMap(attachment => {
    const fileId = attachment.fileId ?? attachment.label;
    if (typeof fileId !== 'string' || !fileId.startsWith(fileStart)) return [];
    const suffix = /^(\d{13})(-[a-f0-9-]{36})?\.pdf$/.exec(fileId.slice(fileStart.length));
    if (!suffix || (suffix[2] && !versions.has(fileId))) return [];
    const timestamp = Number(suffix[1]);
    return [{ fileId, timestamp, generatedAt: new Date(timestamp).toISOString() }];
  }).sort((a, b) => b.timestamp - a.timestamp);
  const job = jobs.find(candidate => candidate.revision === requestedRevision);
  const status = currentRevision > requestedRevision ? 'superseded' : job?.status ?? 'untracked';
  const file = status === 'ready' ? files.find(candidate => candidate.fileId === job?.fileId) : undefined;
  const previous = files.find(candidate => {
    const revision = versions.get(candidate.fileId);
    return candidate !== file && (revision === undefined || revision <= requestedRevision);
  });
  const describe = ({ fileId, generatedAt }: PdfFile) => ({ fileId, generatedAt });
  return {
    status: status === 'ready' && !file ? 'unavailable' : status,
    ...(file ? { file: describe(file) } : {}),
    ...(previous ? { previous: describe(previous) } : {}),
  };
}
