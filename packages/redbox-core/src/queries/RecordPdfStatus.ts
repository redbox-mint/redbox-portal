import type { RecordRenditionJobRow, RecordRenditionJobState } from '../record-rendition-job.js';
import { PDF_PREFIX_PATTERN, pdfRendition } from '../record-rendition-job.js';
import { recordRepresentationRevision } from '../RecordHttpConcurrency.js';
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { DatastreamService } from '../DatastreamService.js';
import type { StorageService } from '../StorageService.js';
import type { Services } from '../records/Records.js';
import type { UserModel } from '../model/storage/UserModel.js';
import type { RecordModel } from '../model/storage/RecordModel.js';

type PdfFile = { fileId: string; generatedAt: string };
type PdfStatus = {
  status: RecordRenditionJobState | 'untracked' | 'unavailable';
  file?: PdfFile;
  previous?: PdfFile;
};

export function resolveRecordPdfStatus(
  jobs: readonly Omit<RecordRenditionJobRow, 'rendition'>[],
  attachments: readonly Record<string, unknown>[],
  oid: string,
  prefix: string,
  requestedRevision: number,
  currentRevision: number
): PdfStatus {
  const fileStart = `${prefix}-${oid}-`;
  const versions = new Map(jobs.filter(job => job.fileId).map(job => [job.fileId, job.revision]));
  const files = attachments
    .flatMap(attachment => {
      const fileId = attachment.fileId ?? attachment.label;
      if (typeof fileId !== 'string' || !fileId.startsWith(fileStart)) return [];
      const suffix = /^(\d{13})(-[a-f0-9-]{36})?\.pdf$/.exec(fileId.slice(fileStart.length));
      if (!suffix || (suffix[2] && !versions.has(fileId))) return [];
      const timestamp = Number(suffix[1]);
      return [{ fileId, timestamp, generatedAt: new Date(timestamp).toISOString() }];
    })
    .sort((a, b) => b.timestamp - a.timestamp);
  const job = jobs.find(candidate => candidate.revision === requestedRevision);
  const status = currentRevision > requestedRevision ? 'superseded' : (job?.status ?? 'untracked');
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

interface StatusDependencies {
  records: Pick<Services.Records, 'getMeta' | 'hasViewAccess' | 'getAttachments'>;
  datastreams: Pick<DatastreamService, 'listDatastreams'>;
  storage: Pick<StorageService, 'renditions'>;
}

export async function recordPdfStatus(
  { records, datastreams, storage }: StatusDependencies,
  input: { brand: BrandingModel; user: UserModel; oid: unknown; prefix: unknown; revision: unknown }
): Promise<{ status: 400 | 403 | 404 } | { status: 200; data: { pdf: PdfStatus } }> {
  const oid = typeof input.oid === 'string' ? input.oid.trim() : '';
  const { brand, prefix, revision } = input;
  if (
    !oid ||
    typeof revision !== 'string' ||
    !/^\d+$/.test(revision) ||
    !Number.isSafeInteger(Number(revision)) ||
    typeof prefix !== 'string' ||
    !PDF_PREFIX_PATTERN.test(prefix)
  )
    return { status: 400 };
  if (!brand?.id) return { status: 404 };
  const brandId = String(brand.id);
  const user = input.user;
  const roles = Array.isArray(user.roles) ? user.roles : [];
  const authorize = async (): Promise<403 | 404 | RecordModel> => {
    const record = await records.getMeta(oid);
    if (!record || String(record.metaMetadata?.brandId) !== brandId) return 404;
    if (!records.hasViewAccess(brand, user, roles, record)) return 403;
    return record;
  };
  const record = await authorize();
  if (typeof record === 'number') return { status: record };
  const repository = storage.renditions;
  if (!repository) return { status: 404 };
  const key = { oid, brandId, rendition: pdfRendition(prefix), revision: Number(revision) };
  const current = await repository.get(key);
  const jobs = current ? [current] : [];
  const context = {
    username: typeof user.username === 'string' ? user.username : undefined,
    actorId: typeof user.id === 'string' ? user.id : undefined,
    brandId,
  };
  const available = async (fileId: string) => (await datastreams.listDatastreams(oid, fileId, context)).length > 0;
  let attachments: Record<string, unknown>[] = [];
  if (current?.status === 'ready' && current.fileId && (await available(current.fileId))) {
    attachments.push({ fileId: current.fileId });
  } else if (recordRepresentationRevision(record) <= key.revision) {
    let cursor = key;
    while (!attachments.length) {
      const page = await repository.previous(cursor);
      if (!page.length) break;
      for (const candidate of page) {
        if (candidate.fileId && (await available(candidate.fileId))) {
          jobs.push(candidate);
          attachments.push({ fileId: candidate.fileId });
          break;
        }
      }
      cursor = { ...key, revision: page[page.length - 1].revision };
    }
    if (!attachments.length) attachments = await records.getAttachments(oid, undefined, context);
  }
  // Storage I/O can race a new revision or a permission change.
  const latest = await authorize();
  if (typeof latest === 'number') return { status: latest };
  return {
    status: 200,
    data: {
      pdf: resolveRecordPdfStatus(jobs, attachments, oid, prefix, key.revision, recordRepresentationRevision(latest)),
    },
  };
}
