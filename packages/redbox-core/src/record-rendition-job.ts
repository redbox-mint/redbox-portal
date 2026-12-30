import { randomUUID } from 'node:crypto';
export type RecordRenditionJobState = 'queued' | 'running' | 'retrying' | 'ready' | 'failed' | 'superseded';

export interface RecordRenditionJobKey {
  brandId: string;
  oid: string;
  revision: number;
  rendition: string;
}

export interface RecordRenditionJobRow extends RecordRenditionJobKey {
  status: RecordRenditionJobState;
  fileId?: string;
  artifactId?: string;
  retiredArtifactIds?: string[];
  attempts?: number;
  renderOptions?: Record<string, unknown>;
  leaseId?: string;
  leaseUntil?: number;
}

export function recordRenditionJobKey(
  rendition: string,
  oid: string,
  record: { revision?: unknown; metaMetadata?: { brandId?: unknown } }
): RecordRenditionJobKey {
  const { revision } = record;
  const brandId = record.metaMetadata?.brandId;

  if (
    !rendition ||
    !oid ||
    typeof brandId !== 'string' ||
    !brandId ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    throw new Error('A committed record revision is required to generate a versioned rendition.');
  }
  return { oid, brandId, revision, rendition };
}

export const PDF_PREFIX_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
export const PDF_RENDITION_WORKER = 'pdf';
export function pdfRendition(prefix: string): string {
  return PDF_RENDITION_WORKER + ':' + prefix;
}

export type RenditionChange =
  | { kind: 'renew' }
  | { kind: 'start' }
  | { kind: 'reserve'; fileId: string; retiredArtifactIds: string[] }
  | { kind: 'retry'; at: number }
  | { kind: 'finish'; status: 'failed' | 'superseded' }
  | { kind: 'finish'; status: 'ready'; fileId: string };

export interface RecordRenditionRepository {
  register(key: RecordRenditionJobKey, options: Record<string, unknown>): Promise<boolean>;
  get(key: RecordRenditionJobKey): Promise<RecordRenditionJobRow | undefined>;
  previous(key: RecordRenditionJobKey): Promise<RecordRenditionJobRow[]>;
  claim(worker: string, leaseId: string): Promise<RecordRenditionJobRow | undefined>;
  change(key: RecordRenditionJobKey, leaseId: string, change: RenditionChange): Promise<boolean>;
}

/** Keep lease operations on the guarded repository, including heartbeat and publication. */
export async function claimRecordRenditionJob(repository: RecordRenditionRepository, worker: string) {
  const leaseId = randomUUID();
  const job = await repository.claim(worker, leaseId);
  if (!job) return;
  const { oid, brandId, revision, rendition } = job;
  const key = { oid, brandId, revision, rendition };
  const change = (value: RenditionChange) => repository.change(key, leaseId, value);
  let artifactId = job.artifactId || undefined;
  const retiredArtifactIds = [...(job.retiredArtifactIds ?? [])];
  return {
    key,
    renderOptions: job.renderOptions ?? {},
    attempts: job.attempts ?? 0,
    get artifactId() {
      return artifactId;
    },
    retiredArtifactIds,
    startAttempt: () => change({ kind: 'start' }),
    renew: () => change({ kind: 'renew' }),
    retryAt: (at: number) => change({ kind: 'retry', at }),
    async reserveArtifact(fileId: string) {
      const retired = artifactId && artifactId !== fileId ? artifactId : undefined;
      const reserved = await change({
        kind: 'reserve',
        fileId,
        retiredArtifactIds: retired ? [...retiredArtifactIds, retired] : retiredArtifactIds,
      });
      if (!reserved) return false;
      if (retired) retiredArtifactIds.push(retired);
      artifactId = fileId;
      return true;
    },
    update(status: 'ready' | 'failed' | 'superseded', fileId?: string) {
      if (status !== 'ready') return change({ kind: 'finish', status });
      if (!fileId) throw new Error('A ready rendition must identify its reserved artifact.');
      return change({ kind: 'finish', status, fileId });
    },
  };
}
