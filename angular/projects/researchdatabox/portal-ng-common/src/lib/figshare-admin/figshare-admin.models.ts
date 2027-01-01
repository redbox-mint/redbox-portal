// Web projections from redbox-core/services/figshare-v2/admin-panel.
// Provider objects and local sync documents never enter the client contract.
export type FigshareAdminAction =
  | 'inspect'
  | 'reconcile'
  | 'resume'
  | 'confirm-publication-return'
  | 'confirm-metadata-settlement'
  | 'link'
  | 'relink'
  | 'bind-file'
  | 'resume-upload';
export type FigshareBlock =
  | 'configuration_unavailable'
  | 'lease_active'
  | 'no_unresolved_create'
  | 'account_mismatch'
  | 'owner_mismatch'
  | 'evidence_unmet'
  | 'missing_sync_policy'
  | 'no_publication'
  | 'metadata_mismatch'
  | 'unresolved_create'
  | 'relink_required'
  | 'no_binding'
  | 'pending_metadata'
  | 'uncertain_publication'
  | 'active_receipts_block_relink'
  | 'receipt_mismatch'
  | 'pending_file_delete'
  | 'file_identity_unknown'
  | 'uncertain_legacy_create';
export type FigshareWaitingReason =
  | 'eligibility'
  | 'cleanup_eligibility'
  | 'workflow_eligibility'
  | 'replacement_access'
  | 'uploads'
  | 'curation'
  | 'newer_save'
  | 'newer_sync'
  | 'configuration_changed'
  | 'record_changed'
  | 'review'
  | 'manual_publication'
  | 'publication_confirmation'
  | 'uncertain_legacy_create'
  | 'duplicate_binding';
export type FigshareWorkerStatus =
  'queued' | 'running' | 'waiting' | 'retrying' | 'synced' | 'failed' | 'repair_required' | 'cancelled';

export interface FigshareAdminRecordSummary {
  oid: string;
  title: string | null;
  hasSyncRow: boolean;
  status: FigshareWorkerStatus | 'no_row' | 'configuration_error';
  articleId: string | null;
  ownerId: string | null;
  ownerIdRequiredForLink: boolean;
  publication: 'private' | 'pending' | 'published' | 'unknown';
  embargoed: boolean | null;
  accessible: boolean | null;
  observedAt: string | null;
  nextCheckAt: string | null;
  leaseActive: boolean;
  leaseUntil: string | null;
  sourceIntent: 'none' | 'initialising' | 'queued' | 'imported';
  sourceGeneration: number | null;
  blockingReason:
    | FigshareBlock
    | FigshareWaitingReason
    | 'no_row'
    | 'interrupted_upload'
    | 'source_pending'
    | 'failed'
    | 'repair_required'
    | null;
  nextAction: FigshareAdminAction;
}

export type FigshareFileAction = 'bind-file' | 'resume-upload';

export interface FigshareReceipt {
  receiptRef: string;
  name: string | null;
  kind: 'hosted' | 'link';
  size: number | null;
  fileId: string | null;
  state: 'initialising' | 'uploading' | 'completing' | 'available' | 'deleting' | 'removed';
  resumeApproved: boolean;
  availableActions: FigshareFileAction[];
  actionBlocks: Record<FigshareFileAction, FigshareBlock | null>;
}

export interface FigshareInspection {
  snapshot: string;
  summary: FigshareAdminRecordSummary;
  publish: {
    generation: number;
    submittedAt: string | null;
    previousVersion: number;
    confirmationRequired: boolean;
    observedVersion: number | null;
    outcome: 'submitted' | 'accepted' | 'uncertain' | 'rejected' | 'observed';
  } | null;
  pendingMetadata: boolean;
  metadata: { articleId: string; startedAt: string | null; generation: number | null } | null;
  actionBlocks: Record<FigshareAdminAction, FigshareBlock | null>;
  availableActions: FigshareAdminAction[];
  receipts: FigshareReceipt[];
  history: {
    limit: number;
    corrections: {
      at: string | null;
      actor: string | null;
      action: FigshareAdminAction | null;
      result: 'recorded' | 'sync_queued' | 'publication_cleared' | 'article_bound';
      correctionRef: string | null;
      reason: string | null;
      legacy: boolean;
    }[];
    workerObservation: {
      observedAt: string | null;
      status: FigshareWorkerStatus;
      waitingReason: FigshareWaitingReason | null;
      errorCategory: 'repair' | 'configuration_or_operation' | 'permissions' | 'http' | 'transport' | null;
    } | null;
  };
}

export type DraftReconciliation =
  { outcome: 'none' } | { outcome: 'unique'; articleId: string } | { outcome: 'ambiguous'; count: number };

export interface FigshareQueueRow extends Pick<
  FigshareAdminRecordSummary,
  'oid' | 'title' | 'hasSyncRow' | 'status' | 'articleId' | 'publication' | 'observedAt'
> {
  blockingReason: FigshareAdminRecordSummary['blockingReason'] | 'rejected';
  operation: 'publication' | 'metadata' | 'files' | 'binding' | null;
  errorCategory: 'repair' | 'configuration' | 'provider' | 'permissions' | null;
}

export interface FigshareQueueFilters {
  query?: string;
  status?: FigshareWorkerStatus | 'configuration_error' | 'needs_repair';
  operation?: NonNullable<FigshareQueueRow['operation']>;
  publication?: FigshareQueueRow['publication'];
  errorCategory?: NonNullable<FigshareQueueRow['errorCategory']>;
}

export interface FigshareQueuePage {
  rows: FigshareQueueRow[];
  nextCursor: string | null;
  partial: boolean;
  total?: number;
  counts?: { all: number; needsRepair: number; waiting: number; synced: number };
}

export type FigshareCorrection = Exclude<FigshareAdminAction, 'inspect' | 'reconcile'>;
export type FigshareArgument = 'articleId' | 'ownerId' | 'receiptRef' | 'fileId';
export type FigshareAcknowledgement =
  'permanentReturn' | 'workerStopped' | 'providerConfirmed' | 'changeBinding' | 'uploaderStopped';

export interface FigsharePreviewInput {
  snapshot: string;
  action: FigshareCorrection;
  arguments: Partial<Record<FigshareArgument, string>>;
  acknowledgements: Partial<Record<FigshareAcknowledgement, true>>;
  reason: string;
}

export interface FigshareReviewState {
  status: FigshareAdminRecordSummary['status'];
  syncRequested: number;
  articleId?: string | null;
  ownerId?: string | null;
  publication?: FigshareAdminRecordSummary['publication'];
  embargoed?: boolean | null;
  observeRequested?: number;
  pendingCreation?: boolean;
  pendingPublication?: boolean;
  pendingMetadata?: boolean;
  fileReceipts?: number;
  name?: string | null;
  size?: number;
  fileId?: string;
  state?: FigshareReceipt['state'];
  resumeApproved?: boolean;
  publish?: FigshareInspection['publish'];
  metadata?: FigshareInspection['metadata'];
}

export interface FigsharePreview {
  previewId: string;
  expiresAt: string;
  action: FigshareCorrection;
  actor: string;
  target: Pick<FigshareAdminRecordSummary, 'oid' | 'title' | 'articleId'>;
  before: FigshareReviewState;
  after: FigshareReviewState;
  checks: string[];
  warnings: string[];
  work: { kind: 'sync'; increment: 1 } | { kind: 'none'; increment: 0 } | { kind: 'observe'; increment: 0 | 1 };
  nextStep: 'await_worker' | 'resume_separately';
}

export interface FigshareApplied {
  state: 'applied';
  effect: 'sync_queued' | 'publication_cleared' | 'article_bound';
  correctionRef: string;
  refresh: true;
}

export type FigshareOutcome =
  FigshareApplied | { state: 'pending' | 'unresolved' | 'expired' } | { state: 'rejected'; code: string };
