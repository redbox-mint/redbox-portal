import type { GenerationRunPhase, GenerationRunStatus } from '@researchdatabox/sails-ng-common';
import type { GenerationSourceReference, GenerationTargetDescriptor } from './types';
export interface GenerationRunAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  bindingId: string;
  profileVersionId: string;
  modelDeploymentId: string;
  knowledgeCollectionVersionIds: string[];
  initiatedByUserId: string;
  initiatedByUsername: string;
  sourceRefs: GenerationSourceReference[];
  targetDescriptor: GenerationTargetDescriptor;
  status: GenerationRunStatus;
  phase: GenerationRunPhase;
  attemptCount: number;
  queueJobId?: string;
  cancelRequestedAt?: string;
  inputDigest?: string;
  candidateDigest?: string;
  candidateSummary?: Record<string, number>;
  requestedProvider?: string;
  requestedModel?: string;
  actualProvider?: string;
  actualModel?: string;
  routerMetadata?: Record<string, unknown>;
  usage?: Record<string, number>;
  errorCode?: string;
  errorSummary?: string;
  retryable: boolean;
  admissionPending?: boolean | null;
  submissionToken?: string | null;
  submissionExpiresAt?: string | null;
  queuedAt?: string;
  startedAt?: string;
  completedAt?: string;
  committedAt?: string;
  commitToken?: string | null;
  commitLeaseExpiresAt?: string | null;
  commitStartedAt?: string;
  commitReviewedFieldIds?: string[];
  commitAppliedFieldIds?: string[];
  lastHeartbeatAt?: string;
  artifactExpiresAt: string;
  diagnosticRetentionDays: number;
}
export interface GenerationRunArtifactAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  runId: string;
  expiresAt: string;
  expiresAtDate?: Date;
  encryptionKeyId: string;
  iv: string;
  authTag: string;
  ciphertext: string;
  payloadVersion: number;
  contentKinds: string[];
}
export const GENERATION_RUN_TRANSITIONS: Readonly<Record<GenerationRunStatus, readonly GenerationRunStatus[]>> = {
  draft: ['queued', 'cancelled', 'expired'],
  queued: ['running', 'cancelRequested', 'failed', 'expired'],
  running: ['validating', 'cancelRequested', 'failed'],
  validating: ['completed', 'failed', 'cancelRequested'],
  completed: ['committing', 'expired'],
  failed: ['queued', 'expired'],
  cancelRequested: ['cancelled', 'failed'],
  cancelled: [],
  committing: ['committed', 'completed'],
  committed: [],
  expired: [],
};
