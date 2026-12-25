import type { RecordRenditionJobRow, RecordRenditionJobState } from '@researchdatabox/redbox-core/extensions/storage';

export const PDF_RENDITION_WORKER = 'pdf';
export const PDF_PREFIX_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
export function pdfRendition(prefix: string): string {
  return `${PDF_RENDITION_WORKER}:${prefix}`;
}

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
