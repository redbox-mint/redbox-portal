import type { ExportJobModel as Job } from '../../model/storage/ExportJobModel';

export type ExportScope = Pick<Job, 'brandId' | 'portal' | 'requestedByUserId'>;
export type ExportFailureTarget = { status: 'queued' } | { status: 'running'; attemptId: string };

export interface ExportJobRepository {
  create(row: Job): Promise<void>;
  acknowledge(jobId: string, enqueuedAt: number): Promise<void>;
  recent(scope: ExportScope): Promise<Job[]>;
  owned(scope: ExportScope, jobId: string, includeDeleted?: boolean): Promise<Job | null>;
  cancel(scope: ExportScope, jobId: string, now: number, cleanupAfter: number): Promise<Job | null>;
  tombstone(scope: ExportScope, jobId: string, now: number, cleanupAfter: number): Promise<Job | null>;
  fail(
    jobId: string,
    target: ExportFailureTarget,
    now: number,
    expiresAt: number,
    cleanupAfter: number,
    errorCode: string,
    errorMessage: string
  ): Promise<void>;
  claim(jobId: string, attemptId: string, now: number, deadlineAt: number, objectKey: string): Promise<Job | null>;
  attempt(jobId: string, attemptId: string | null, status?: 'ready' | 'running'): Promise<Job | null>;
  renew(jobId: string, attemptId: string, now: number, staleMs: number): Promise<boolean>;
  publish(
    jobId: string,
    attemptId: string,
    completedAt: number,
    staleMs: number,
    expiresAt: number,
    byteLength: number,
    authorizationContext: string
  ): Promise<boolean>;
  markCleaned(jobId: string, attemptId: string | null, cleanedAt: number): Promise<void>;
  expire(now: number, staleMs: number, queueMs: number, retentionMs: number): Promise<void>;
  visitCleanup(now: number, visit: (job: Job) => Promise<void>): Promise<void>;
  prune(cutoff: number): Promise<void>;
  references(diskName: string, objectKey: string): Promise<boolean>;
  disks(): Promise<string[]>;
}
