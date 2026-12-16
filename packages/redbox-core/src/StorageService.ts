import type { GridStorageRequest, GridStoragePage } from './record-graphql/grid-types';
import type { RelatedRecordReadContext } from './related-records/types';
import type { RecordFieldWriteResult, SavedRevisionHookWork } from './RecordWriteOptions';
import { Readable } from 'node:stream';
import { DeletedRecordModel, RecordModel } from './model';
import { StorageMutationResponse, StorageServiceResponse } from './StorageServiceResponse';
import { RecordRelationshipExpandOptions, RecordRelationshipGraph } from './RecordsService';
import type { RecordStorageMutationOptions, StorageServiceCapabilities } from './RecordStorageConcurrency';
import type {
  RecordSchemaArtifactInput,
  RecordSchemaArtifactModel,
  RecordSchemaArtifactQuery,
  RecordSchemaArtifactSummary,
  RecordSchemaAuthorizationGrantQuery,
  RecordSchemaReferenceInput,
  RecordSchemaReferenceModel,
  RecordSchemaReferenceQuery,
} from './model/storage/record-schema';

export const RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS = [
  'putRecordSchemaArtifact',
  'getRecordSchemaArtifact',
  'listRecordSchemaArtifacts',
  'touchRecordSchemaArtifact',
  'putRecordSchemaReference',
  'findRecordSchemaGrantForAuthorization',
  'listRecordSchemaReferences',
] as const;

export type RecordSchemaStorageCapabilityMethod = (typeof RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS)[number];

/** Server-configured legacy mirrors, including checks for records whose brand is no longer configured. */
export type FigshareArticleScope = { path: string } & ({ brandId: string } | { excludeBrandIds: readonly string[] });

/** Trusted server configuration only; never populate this query from HTTP input. */
export interface RecordRelationQuery {
  context: RelatedRecordReadContext;
  recordType: string;
  foreignField: string;
  /** Already extracted, validated and deduplicated references. */
  values: readonly string[];
  /** Positive integer, at most 1,000; per-operation smaller bounds are resolver-owned. */
  limit: number;
}

export interface RecordRelationQueryResult {
  records: RecordModel[];
  /** False means the result must not be presented as a complete relation. */
  complete: boolean;
  overflow: boolean;
}

/** Validate a dotted field path before using it as a record filter key. */
export function isRecordFilterFieldPath(field: unknown): field is string {
  return (
    typeof field === 'string' &&
    /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)*$/.test(field) &&
    !field.split('.').some(segment => ['__proto__', 'prototype', 'constructor'].includes(segment))
  );
}

/** Opt-in record queries; omitted options preserve legacy filtering and pagination. */
export interface RecordQueryOptions {
  /** Additional OR predicates, ANDed with brand, ACL, type and existing field filters. */
  anyOf?: Array<{ field: string; value: string; match: 'contains' | 'exact' }>;
  /** Present (including null for the first batch): binary OID order, no offset, 1–100 rows, no internal IDs. */
  afterOid?: string | null;
  /** Defaults to true. False avoids the count query and leaves totalItems at zero. */
  count?: boolean;
  /** Resolve canonical brand role IDs and legacy ACLs as RecordsService.hasViewAccess does. */
  authorization?: 'record-view';
}

/**
 * Service interface for Storage operations.
 * Note: This interface uses `unknown` types extensively for backward compatibility.
 * Type safety will be improved incrementally in future phases.
 */
export interface StorageService {
  /** Bounded collections over trusted readable contracts and authenticated server context. */
  executeRecordCollection?(request: GridStorageRequest): Promise<GridStoragePage>;
  create(
    brand: unknown,
    record: unknown,
    recordType: unknown,
    user?: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageMutationResponse>;
  updateMeta(
    brand: unknown,
    oid: unknown,
    record: unknown,
    user?: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageMutationResponse>;
  /** An absent declaration is unsupported for strict concurrency. */
  getCapabilities?(): StorageServiceCapabilities;
  /** Atomic active removal primitive used by staged lifecycle orchestration. */
  removeActiveRecord?(
    brand: unknown,
    oid: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageMutationResponse>;
  /** Idempotently persist a durable lifecycle intent before active removal. */
  createTombstone?(
    brand: unknown,
    oid: unknown,
    record: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageMutationResponse>;
  /** Atomic tombstone claim/update primitive used by restore and purge. */
  updateTombstone?(
    brand: unknown,
    oid: unknown,
    record: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageMutationResponse>;
  /** Atomic tombstone finalization/removal primitive used by restore and purge. */
  removeTombstone?(
    brand: unknown,
    oid: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageMutationResponse>;
  /** Continue a claimed restore lineage without exposing a caller-selected revision. */
  createActiveRecordFromTombstone?(
    brand: unknown,
    oid: unknown,
    record: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageMutationResponse>;
  /** Brand-scoped lifecycle wrapper read used by restore, purge, and recovery. */
  getTombstone?(brand: unknown, oid: unknown): Promise<DeletedRecordModel | null>;
  /** Bounded recovery scan; callers still condition every mutation by operation identity. */
  getLifecycleTombstones?(states: readonly string[], limit?: number): Promise<DeletedRecordModel[]>;
  /** Harvest enrichment on the storage owner's current path. Omitted brand preserves legacy matching. */
  findHarvestRecords?(harvestIds: readonly string[], recordType: string, brandId?: string): Promise<Record<string,unknown>[]>;
  getFigshareAdminPreviewStore?(): import('./services/figshare-v2/admin-preview-store').FigshareAdminPreviewStore;
  /** Internal queue candidates only. Callers must check view and edit rights before projection. */
  figshareQueueRecords?(
    request: import('./services/figshare-v2/admin-queue-mongo').QueueRead
  ): Promise<AsyncIterable<import('./services/figshare-v2/admin-queue-mongo').QueueCandidate>>;
  scanFigshareRecords?(afterOid: string, limit: number): Promise<RecordModel[]>;
  findFigshareArticleRecords?(path: string, articleId: string): Promise<RecordModel[]>;
  hasFigshareArticleReference?(articleId: string, exceptOid: string, scopes: readonly FigshareArticleScope[]): Promise<boolean>;
  setRecordFields?(
    oid: string,
    fields: Record<string, unknown>,
    expectedVersion: number,
    allowedPaths: string[]
  ): Promise<RecordFieldWriteResult>;
  /** Scan intents stamped by the same mutation that advanced the saved revision. */
  pendingSavedRevisionHooks?(limit: number, afterOid: string): Promise<SavedRevisionHookWork[]>;
  /** Release only an intent belonging to the supplied save token at the current revision. */
  markSavedRevisionHooksReady?(oid: string, token: string, revision: number): Promise<boolean>;
  /** Acknowledge only the supplied save token and revision. */
  acknowledgeSavedRevisionHooks?(work: SavedRevisionHookWork): Promise<void>;
  readyFigshareIntent?(oid: string, saveToken: string): Promise<boolean>;
  /** Ready pending records ordered by OID, strictly after the optional cursor. Skipped records remain pending. */
  pendingFigshareIntents?(limit: number, afterOid?: string): Promise<RecordModel[]>;
  /** Mark an initialising intent from a failed save so stale recovery never promotes it. */
  abandonFigshareIntent?(oid: string, saveToken: string): Promise<boolean>;
  /** Promote pending intents whose save stopped before readiness finalisation, so the dispatcher can recover them. */
  recoverStaleFigshareIntents?(staleBefore: string): Promise<number>;
  acknowledgeFigshareIntent?(oid: string, generation: number): Promise<boolean>;
  /**
   * Optional bounded authorized read. Without it, the resolver may use bounded
   * deduplicated getMeta reads for direct OIDs only; other shapes are unsupported.
   * Returned records still require resolver access checks and field projection.
   */
  findRecordsByRelation?(query: RecordRelationQuery): Promise<RecordRelationQueryResult>;
  getMeta(oid: unknown): Promise<RecordModel>;
  createBatch(type: unknown, data: unknown, harvestIdFldName: unknown): Promise<unknown>;
  /** @deprecated Whole-record permission rewrites must use RecordsService.mutateMetaInternal(). */
  provideUserAccessAndRemovePendingAccess(
    oid: unknown,
    userid: unknown,
    pendingValue: unknown
  ): Promise<StorageMutationResponse>;
  getRelatedRecords(
    oid: unknown,
    brand: unknown,
    options?: RecordRelationshipExpandOptions
  ): Promise<RecordRelationshipGraph>;
  /** @deprecated Lifecycle deletion must use RecordsService's staged CAS state machine. */
  delete(
    oid: unknown,
    permanentlyDelete: unknown,
    options?: RecordStorageMutationOptions
  ): Promise<StorageServiceResponse>;
  /** @deprecated Persisted notification writes must use RecordsService.mutateMetaInternal(). */
  updateNotificationLog(oid: unknown, record: unknown, options: unknown): Promise<unknown>;

  /** @deprecated Lifecycle deletion must use RecordsService's staged CAS state machine. */
  restoreRecord(oid: unknown, options?: RecordStorageMutationOptions): Promise<StorageServiceResponse>;
  /** @deprecated Lifecycle purge must use RecordsService's staged CAS state machine. */
  destroyDeletedRecord(oid: unknown, options?: RecordStorageMutationOptions): Promise<StorageServiceResponse>;
  getDeletedRecordMeta(oid: string): Promise<RecordModel | null>;

  getRecords(
    workflowState: unknown,
    recordType: unknown,
    start: unknown,
    rows: unknown,
    username: unknown,
    roles: unknown,
    brand: unknown,
    editAccessOnly: unknown,
    packageType: unknown,
    sort: unknown,
    fieldNames?: unknown,
    filterString?: unknown,
    filterMode?: unknown,
    secondarySort?: unknown,
    queryOptions?: RecordQueryOptions
  ): Promise<StorageServiceResponse>;
  getDeletedRecords(
    workflowState: unknown,
    recordType: unknown,
    start: unknown,
    rows: unknown,
    username: unknown,
    roles: unknown,
    brand: unknown,
    editAccessOnly: unknown,
    packageType: unknown,
    sort: unknown,
    fieldNames?: unknown,
    filterString?: unknown,
    filterMode?: unknown,
    secondarySort?: unknown,
    deletionFilters?: { deletedWithin?: string; deletedBy?: string }
  ): Promise<StorageServiceResponse>;
  getDeletedRecordMeta(oid: unknown): Promise<RecordModel | null>;
  exportAllPlans(
    username: unknown,
    roles: unknown,
    brand: unknown,
    format: unknown,
    modBefore: unknown,
    modAfter: unknown,
    recType: unknown,
    checkpoint?: () => Promise<void>
  ): Readable;

  /**
   * Persist an audit synchronously and report whether it was durably applied.
   * Writes carrying auditId must be idempotent; retryable=false denotes permanent payload failures.
   * Legacy/out-of-tree storage hooks may omit this method; operations requiring
   * durable validation audit then fail closed before record storage.
   */
  createRecordAudit?(record: unknown): Promise<StorageServiceResponse>;
  createIntegrationAudit?(record: unknown): Promise<StorageServiceResponse>;
  /** Optional so existing storage hooks remain compatible while record-schema support is disabled. */
  putRecordSchemaArtifact?(artifact: RecordSchemaArtifactInput): Promise<StorageServiceResponse>;
  getRecordSchemaArtifact?(digest: string): Promise<RecordSchemaArtifactModel | null>;
  listRecordSchemaArtifacts?(query: RecordSchemaArtifactQuery): Promise<RecordSchemaArtifactSummary[]>;
  touchRecordSchemaArtifact?(digest: string): Promise<StorageServiceResponse>;
  putRecordSchemaReference?(reference: RecordSchemaReferenceInput): Promise<StorageServiceResponse>;
  findRecordSchemaGrantForAuthorization?(
    query: RecordSchemaAuthorizationGrantQuery
  ): Promise<RecordSchemaReferenceModel | null>;
  listRecordSchemaReferences?(query: RecordSchemaReferenceQuery): Promise<RecordSchemaReferenceModel[]>;
  exists(oid: unknown): Promise<boolean>;
  getRecordAudit(params: unknown): Promise<unknown>;
  getIntegrationAudit(params: unknown): Promise<unknown>;
  countIntegrationAudit?(params: unknown): Promise<number>;
}

/** Returns every missing durable schema method in stable capability order. */
export function getMissingRecordSchemaStorageCapabilities(provider: unknown): RecordSchemaStorageCapabilityMethod[] {
  if (provider === null || (typeof provider !== 'object' && typeof provider !== 'function')) {
    return [...RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS];
  }

  return RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS.filter(method => typeof Reflect.get(provider, method) !== 'function');
}
