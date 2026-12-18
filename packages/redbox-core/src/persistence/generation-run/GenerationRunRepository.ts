import type {
  GenerationRunAttributes as Run,
  GenerationRunArtifactAttributes as Artifact,
} from '../../model/generation/GenerationRuns';

export type Draft = Pick<
  Run,
  | 'brandId'
  | 'initiatedByUserId'
  | 'initiatedByUsername'
  | 'profileVersionId'
  | 'bindingId'
  | 'modelDeploymentId'
  | 'knowledgeCollectionVersionIds'
  | 'sourceRefs'
  | 'targetDescriptor'
  | 'artifactExpiresAt'
  | 'diagnosticRetentionDays'
>;
export type RunChanges = Partial<
  Pick<
    Run,
    | 'phase'
    | 'attemptCount'
    | 'retryable'
    | 'admissionPending'
    | 'errorCode'
    | 'errorSummary'
    | 'inputDigest'
    | 'queuedAt'
    | 'sourceRefs'
    | 'targetDescriptor'
    | 'cancelRequestedAt'
    | 'startedAt'
    | 'lastHeartbeatAt'
    | 'candidateDigest'
    | 'candidateSummary'
    | 'requestedProvider'
    | 'requestedModel'
    | 'actualProvider'
    | 'actualModel'
    | 'routerMetadata'
    | 'usage'
    | 'completedAt'
  >
>;
export type Envelope = Pick<
  Artifact,
  'payloadVersion' | 'encryptionKeyId' | 'iv' | 'authTag' | 'ciphertext' | 'contentKinds'
>;
type Scope = Pick<Run, 'brandId' | 'id'>;
type Attempt = Scope & Pick<Run, 'attemptCount'>;
type Key = Pick<Artifact, 'brandId' | 'runId'>;
type Snapshot = Key & Pick<Artifact, 'id' | 'ciphertext'>;
type Owner = Attempt & { commitToken: string };
export interface GenerationRunRepository {
  draft(input: Draft): Promise<Run>;
  run(scope: Scope & { initiatedByUserId?: string }): Promise<Run | null>;
  abandon(scope: Scope): Promise<boolean>;
  profileUsage(brandId: string, ids: string[]): Promise<number>;
  count(brandId: string, userId?: string, since?: string): Promise<number>;
  transition(
    scope: Scope,
    expected: Run['status'][],
    next: Run['status'],
    changes: RunChanges,
    attempt?: number,
    submissionToken?: string
  ): Promise<Run | null>;
  acknowledge(scope: Attempt, jobId: string): Promise<void>;
  reserve(run: Run, token: string, executing: boolean): Promise<boolean>;
  release(run: Run, token: string): Promise<void>;
  revokeCancelled(run: Run): Promise<void>;
  ownsSubmission(run: Run, token: string): Promise<boolean>;
  expired(before: string): Promise<Run[]>;
  settle(run: Run, before: string, next: 'failed' | 'completed' | 'expired' | 'cancelled'): Promise<Run | null>;
  claim(
    run: Run,
    receipt: {
      commitToken: string;
      commitStartedAt: string;
      commitLeaseExpiresAt: string;
      commitReviewedFieldIds: string[];
      commitAppliedFieldIds: string[];
    },
    targetOid: string
  ): Promise<Run | null>;
  renew(owner: Owner, deadline: string): Promise<Run | null>;
  finish(owner: Owner, committedAt?: string): Promise<Run | null>;
  artifact(key: Key): Promise<Artifact | null>;
  createArtifact(input: Key & Envelope & { expiresAt: string }): Promise<void>;
  replace(snapshot: Snapshot, input: Envelope & { expiresAt?: string }, submissionToken?: string): Promise<boolean>;
  remove(snapshot: Snapshot): Promise<void>;
  repairRetention(): Promise<void>;
}
