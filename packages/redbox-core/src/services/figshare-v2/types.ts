import type { RecordModel } from '../../model/storage/RecordModel.js';
import type { UserModel } from '../../model/storage/UserModel.js';
import type { RoleModel } from '../../model/storage/RoleModel.js';
import type { FigsharePublishingConfigData } from '../../configmodels/FigsharePublishing.js';

// ── Utility aliases ──────────────────────────────────────────────────

/** @deprecated Prefer a specific interface. Retained only for truly unstructured data. */
export type AnyRecord = Record<string, unknown>;

// Re-export model types used across figshare modules
export type { RecordModel, UserModel, RoleModel };

// ── Figshare API response types ──────────────────────────────────────

export interface FigshareArticle {
  id: number | string;
  title?: string;
  description?: string;
  status?: string;
  doi?: string;
  url?: string;
  url_public_html?: string;
  url_private_html?: string;
  url_public_api?: string;
  url_private_api?: string;
  is_embargoed?: boolean;
  access_type?: string;
  embargo_type?: string;
  embargo_date?: string;
  embargo_reason?: string;
  [key: string]: unknown;
}

export interface FigshareFile {
  id: number | string;
  name: string;
  size?: number;
  status?: string;
  download_url?: string;
  is_link_only?: boolean;
  [key: string]: unknown;
}

export interface FigshareUploadInit {
  location: string;
  [key: string]: unknown;
}

export interface FigshareUploadDescriptor {
  id: string | number;
  upload_url: string;
  download_url?: string;
  status?: string;
  parts?: FigshareUploadPart[];
  [key: string]: unknown;
}

export interface FigshareUploadPart {
  partNo: number;
  status?: string;
  startOffset: number;
  endOffset: number;
}

export interface FigshareLicense {
  value: number | string;
  name: string;
  url?: string;
  id?: number | string;
  [key: string]: unknown;
}

export interface FigshareInstitutionAccount {
  id: number | string;
  user_id?: number | string;
  email?: string;
  first_name?: string;
  last_name?: string;
  [key: string]: unknown;
}

/** Figshare exposes an anonymous catalogue and an authenticated account catalogue. */
export type FigshareCategoryScope = 'public' | 'account';

export interface FigshareCategory {
  id: number;
  title: string;
  parent_id?: number;
  path?: string;
  source_id?: string;
  taxonomy_id?: number;
  is_selectable?: boolean;
  has_children?: boolean;
  [key: string]: unknown;
}

export interface FigsharePublishResult {
  id?: number | string;
  status?: string;
  [key: string]: unknown;
}

// ── Figshare API payload types ───────────────────────────────────────

export interface FigshareArticlePayload {
  title?: unknown;
  description?: unknown;
  keywords?: unknown;
  defined_type?: string;
  group_id?: number | string;
  funding?: unknown;
  categories?: number[];
  license?: unknown;
  authors?: Array<{ id?: number | string; name?: string }>;
  related_materials?: Array<{ title: unknown; identifier: unknown; identifier_type: 'DOI' | 'URL' }>;
  custom_fields?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface FigshareCreateFilePayload {
  md5?: string;
  name?: string;
  size?: number;
  link?: string;
}

export type FigshareEmbargoType = 'article' | 'file';

export interface FigshareEmbargoPayload {
  is_embargoed: true;
  embargo_type: FigshareEmbargoType;
  embargo_date: unknown;
  embargo_reason: unknown;
}

// ── ReDBox domain types ──────────────────────────────────────────────

export interface DataLocationEntry {
  type: 'attachment' | 'url';
  fileId?: string;
  name?: string;
  location?: string;
  selected?: boolean;
  ignore?: boolean;
  notes?: string;
  originalFileName?: string;
  download_url?: string;
  [key: string]: unknown;
}

export interface RecordContributor {
  email?: string;
  text_full_name?: string;
  name?: string;
  orcid?: string;
  username?: string;
  [key: string]: unknown;
}

export interface WorkflowTransitionJobConfig {
  enabled?: boolean | string;
  namedQuery?: string;
  targetStep?: string;
  paramMap?: Record<string, string>;
  figshareTargetFieldKey?: string;
  figshareTargetFieldValue?: string;
  username?: string;
  userType?: string;
}

export interface FigshareJobData {
  oid?: string;
  articleId?: string;
  brandId?: string;
  user?: UserModel;
}

export interface FigshareJob {
  touch?: () => Promise<unknown>;
  attrs?: {
    data?: FigshareJobData;
  };
}

export interface AssetSyncResult {
  articleId: string;
  attachmentCount: number;
  urlCount: number;
  uploadsComplete: boolean;
  uploadedAttachments: FigshareFile[];
  uploadedUrls: FigshareFile[];
  dataLocations: DataLocationEntry[];
  [key: string]: unknown;
}

// ── Sync-state & planning ────────────────────────────────────────────

export type FigsharePublicationStatus =
  'idle' | 'pending' | 'syncing' | 'awaiting_upload_completion' | 'published' | 'failed';

export type FigsharePhase =
  'preparePublication' | 'syncMetadata' | 'syncAssets' | 'syncEmbargo' | 'publishIfNeeded' | 'writeBack';

export interface FigshareSyncState {
  status: FigsharePublicationStatus;
  lockOwner?: string;
  lastError?: string;
  lastSyncAt?: string;
  correlationId?: string;
  partialProgress?: Record<string, unknown>;
}

export interface FigsharePublicationPlan {
  action: 'create' | 'update' | 'republish' | 'skip';
  articleId?: string;
  sameJob: boolean;
  syncState: FigshareSyncState;
}

export interface FigshareRunContext {
  recordOid: string;
  /** Raw brand identifier from the record (`metaMetadata.brandId`), as used by audit consumers. */
  brandId: string;
  /** Resolved brand name, as used for per-brand config lookups. */
  brandName: string;
  articleId?: string;
  jobId?: string;
  correlationId: string;
  triggerSource: string;
}

export interface FigsharePhaseResult<T = Record<string, unknown>> {
  phase: FigsharePhase;
  outcome: 'success' | 'skipped' | 'failed';
  data: T;
}

export interface FigshareErrorInfo {
  category: 'config' | 'validation' | 'transport' | 'duplicate' | 'unknown';
  message: string;
  retryable: boolean;
  cause?: unknown;
}

export interface FigshareServiceDeps {
  config: FigsharePublishingConfigData;
  runContext: FigshareRunContext;
}

// ── Helpers ──────────────────────────────────────────────────────────

/** Type-safe dynamic path getter for record fields driven by config paths. */
export function getRecordField(record: RecordModel, path: string): unknown {
  const segments = parseRecordFieldPath(path);
  if (!segments) {
    return undefined;
  }
  // Walk the dot-separated path through the record
  let current: unknown = record;
  for (const segment of segments) {
    if (current == null || typeof current !== 'object') {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Type-safe dynamic path setter for record fields driven by config paths. */
export function setRecordField(record: RecordModel, path: string, value: unknown): void {
  const segments = parseRecordFieldPath(path);
  if (!segments) {
    throw new Error(`Invalid record field path '${String(path)}'`);
  }
  let current: Record<string, unknown> = record;
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i];
    if (!Object.prototype.hasOwnProperty.call(current, segment) || current[segment] == null) {
      current[segment] = Object.create(null) as Record<string, unknown>;
    }
    if (typeof current[segment] !== 'object') {
      throw new Error(`Invalid record field path '${path}'`);
    }
    current = current[segment] as Record<string, unknown>;
  }
  current[segments[segments.length - 1]] = value;
}

function parseRecordFieldPath(path: string): string[] | undefined {
  if (typeof path !== 'string' || path.trim() === '') {
    return undefined;
  }
  const segments = path.split('.').map(segment => segment.trim());
  for (const trimmed of segments) {
    if (trimmed === '' || isUnsafeRecordFieldPathSegment(trimmed)) {
      return undefined;
    }
  }
  return segments;
}

function isUnsafeRecordFieldPathSegment(segment: string): boolean {
  return segment === '__proto__' || segment === 'prototype' || segment === 'constructor';
}
