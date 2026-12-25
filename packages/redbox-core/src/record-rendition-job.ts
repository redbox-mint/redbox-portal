import { randomUUID } from 'node:crypto';
import { getRenditionJobRepository } from './persistence/rendition-job/runtime';
import { historyBatchSize } from './persistence/rendition-job/RenditionJobRepository';
import type { RecordRenditionJobKey, RecordRenditionJobRow, RecordRenditionJobState } from './model/storage/RecordRenditionJob';

export type { RecordRenditionJobKey, RecordRenditionJobRow, RecordRenditionJobState } from './model/storage/RecordRenditionJob';

export function recordRenditionJobKey(rendition: string, oid: string, record: { revision?: unknown; metaMetadata?: { brandId?: unknown } }): RecordRenditionJobKey {
  const { revision } = record;
  const brandId = String(record.metaMetadata?.brandId ?? '');
  if (!rendition || !oid || !brandId || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('A committed record revision is required to generate a versioned rendition.');
  }
  return { oid, brandId, revision, rendition };
}

export async function registerRecordRenditionJob(
  key: RecordRenditionJobKey, renderOptions: Record<string, unknown>, owner?: import('./persistence/owner').PersistenceOwner): Promise<boolean> {
  return getRenditionJobRepository(owner).register({ ...key, status: 'queued', renderOptions, leaseUntil: 0 });
}

export async function getRecordRenditionJob(key: RecordRenditionJobKey, owner?: import('./persistence/owner').PersistenceOwner): Promise<RecordRenditionJobRow | undefined> {
  return getRenditionJobRepository(owner).get(key);
}

/** The rendition row is the durable work item. Queue messages only wake workers. */
export async function claimRecordRenditionJob(worker: string, owner?: import('./persistence/owner').PersistenceOwner) {
  const repository = getRenditionJobRepository(owner);
  const leaseId = randomUUID();
  const job = await repository.claim(worker, leaseId);
  if (!job) return undefined;
  const { oid, brandId, revision, rendition } = job;
  const key = { oid, brandId, revision, rendition };
  let artifactId = job.artifactId || undefined;
  const retiredArtifactIds = [...(job.retiredArtifactIds ?? [])];
  return {
    key,
    renderOptions: job.renderOptions ?? {},
    attempts: job.attempts ?? 0,
    get artifactId() { return artifactId; },
    retiredArtifactIds,
    async startAttempt() {
      return repository.mutate(key, leaseId, { action: 'attempt' });
    },
    async reserveArtifact(fileId: string) {
      const retired = artifactId && artifactId !== fileId ? artifactId : undefined;
      if (!await repository.mutate(key, leaseId, { action: 'reserve', fileId, retired })) return false;
      if (retired && !retiredArtifactIds.includes(retired)) retiredArtifactIds.push(retired);
      artifactId = fileId;
      return true;
    },
    async retryAt(nextAttemptAt: number) {
      await repository.mutate(key, leaseId, { action: 'retry', at: nextAttemptAt });
    },
    async renew() {
      return repository.mutate(key, leaseId, { action: 'renew' });
    },
    async update(status: RecordRenditionJobState, fileId?: string) {
      return repository.mutate(key, leaseId, { action: 'publish', status, fileId });
    },
  };
}

export async function* listPreviousRecordRenditions(key: RecordRenditionJobKey, owner?: import('./persistence/owner').PersistenceOwner): AsyncIterable<RecordRenditionJobRow> {
  // Each page is admitted separately. Never hold a cursor or block drain while a caller checks storage.
  const repository = getRenditionJobRepository(owner);
  let before = key;
  for (;;) {
    const page = await repository.previous(before);
    yield* page;
    if (page.length < historyBatchSize) return;
    before = { ...key, revision: page[page.length - 1].revision };
  }
}
