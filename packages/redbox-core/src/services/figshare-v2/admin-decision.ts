import { z } from 'zod';
import type { FigshareSyncModel, FigshareAssetReceipt } from '../../model/storage/FigshareSyncModel.js';
import type { UserModel } from './types.js';
import { articleIdPattern, canonicalArticleId, reservedFigshareId } from './binding-identity.js';

// Internal commands. Attempt and receipt identities must be resolved server-side by the web adapter.
const reference = z
  .string()
  .regex(/^[^\p{Cc}]+$/u)
  .refine(value => value.trim().length > 0);
const submissionTime = z.iso.datetime();
export const figshareAdminId = z.string().regex(/^[1-9][0-9]{0,19}$/);
export const figshareArticleId = z
  .string()
  .regex(articleIdPattern)
  .refine(id => canonicalArticleId(id) === id);
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('inspect'), oid: reference }),
  z.strictObject({ action: z.literal('reconcile'), oid: reference }),
  z.strictObject({ action: z.literal('resume'), oid: reference }),
  z.strictObject({
    action: z.literal('confirm-publication-return'),
    oid: reference,
    submittedAt: reference.optional(),
  }),
  z.strictObject({ action: z.literal('confirm-metadata-settlement'), oid: reference, attempt: reference }),
  z.strictObject({
    action: z.enum(['link', 'relink']),
    oid: reference,
    articleId: figshareArticleId,
    ownerId: figshareAdminId.optional(),
  }),
  z.strictObject({
    action: z.enum(['bind-file', 'resume-upload']),
    oid: reference,
    receipt: reference,
    fileId: figshareAdminId,
  }),
  z.strictObject({ action: z.literal('migrate'), ownerId: figshareAdminId.optional() }),
]);

export type FigshareAdminCommand = z.infer<typeof command>;
export type FigshareAdminAction = FigshareAdminCommand['action'];
export type RecordCommand = Exclude<FigshareAdminCommand, { action: 'migrate' }>;
export type Correction = Exclude<RecordCommand, { action: 'inspect' | 'reconcile' }>;

/** A refreshed account and the trusted route brand. Never hydrate this from request parameters. */
export interface FigshareAdminPrincipal {
  readonly user: UserModel;
  readonly brandId: string;
}

export type FigshareAdminReason =
  | 'invalid_input'
  | 'forbidden_role'
  | 'record_not_found'
  | 'lease_active'
  | 'stale_snapshot'
  | 'configuration_unavailable'
  | 'provider_unavailable'
  | 'rate_limited'
  | 'service_unavailable'
  | 'action_unavailable'
  | 'evidence_unmet'
  | 'article_inaccessible'
  | 'account_mismatch'
  | 'unresolved_create'
  | 'missing_sync_policy'
  | 'metadata_mismatch'
  | 'no_publication'
  | 'newer_version_visible'
  | 'curation_locked'
  | 'return_unconfirmed'
  | 'pending_file_delete'
  | 'file_identity_unknown'
  | 'receipt_mismatch'
  | 'file_descriptor_mismatch'
  | 'file_not_completed'
  | 'file_completed'
  | 'file_id_mismatch'
  | 'owner_change'
  | 'owner_id_required'
  | 'owner_mismatch'
  | 'article_mismatch'
  | 'no_binding'
  | 'same_article'
  | 'duplicate_binding'
  | 'duplicate_legacy_binding'
  | 'relink_required'
  | 'pending_metadata'
  | 'uncertain_publication'
  | 'active_receipts_block_relink';

export class FigshareAdminError extends Error {
  constructor(readonly code: FigshareAdminReason) {
    super(code);
  }
}

export function parseFigshareAdminCommand(input: unknown): FigshareAdminCommand {
  const result = command.safeParse(input);
  if (!result.success) throw new FigshareAdminError('invalid_input');
  return result.data;
}

export interface AdminTarget {
  oid: string;
  brandId: string;
  recordVersion?: number;
  sourceGeneration?: number;
  syncRevision: number | null;
  articleId?: string;
}

// Only checked facts and permitted effects leave verification. No raw responses, tokens,
// receipt keys, checksums, operation identifiers or authorisation policies.
export type CorrectionEffect =
  | { action: 'resume'; work: 'sync'; policyRequired: true }
  | { action: 'confirm-metadata-settlement'; work: 'sync'; policyRequired: true; clearPendingMetadata: true }
  | {
      action: 'confirm-publication-return';
      work: 'none';
      clearPublication: true;
      generation: number;
      confirmationRequired: boolean;
      newerVersionVisible: false;
      curationLocked: false;
    }
  | {
      action: 'link' | 'relink';
      work: 'observe' | 'none';
      clearPublication: boolean;
      articleId: string | number;
      ownerId: string;
      publication: boolean;
      embargoed: boolean;
    }
  | {
      action: 'bind-file' | 'resume-upload';
      work: 'sync';
      policyRequired: boolean;
      receiptIndex: number;
      file: { id: string; available: boolean };
      sizeMatches: true;
      checksumMatches: true;
    };

export type FigshareAdminDecision = { target: AdminTarget } & (
  | { action: 'inspect'; work: 'none' }
  | { action: 'reconcile'; work: 'none'; candidateId?: string | number }
  | (CorrectionEffect & { accountVerified: true })
);

export type FigshareAdminResult =
  { ok: true; decision: FigshareAdminDecision } | { ok: false; reason: FigshareAdminReason };

/** The lease acquisition itself still has to match the brand and expiry atomically. */
export function checkAdminState(state: FigshareSyncModel | null, brandId: string, action: FigshareAdminAction): void {
  if (state && state.brandId !== brandId) throw new FigshareAdminError('record_not_found');
  if (
    action !== 'inspect' &&
    (state?.bindingConflict ||
      [state?.articleId, state?.binding?.articleId].some(id => id != null && !canonicalArticleId(id)))
  )
    throw new FigshareAdminError('evidence_unmet');
  if (
    state &&
    action !== 'inspect' &&
    action !== 'reconcile' &&
    (!Number.isFinite(state.leaseUntil) || state.leaseUntil > Date.now())
  )
    throw new FigshareAdminError('lease_active');
}

export function hasSyncPolicy(state: FigshareSyncModel | null) {
  const policies = state?.work.sync.policies;
  return Array.isArray(policies) && policies.some(policy => policy.kind === 'sync');
}

/** The PUT must still belong to this binding. Older worker markers have no timing or generation. */
export function settleableMetadata(state: FigshareSyncModel | null) {
  const pending = state?.pendingMetadata;
  if (
    !pending ||
    !reference.safeParse(pending.attempt).success ||
    !reference.safeParse(pending.hash).success ||
    !figshareArticleId.safeParse(pending.articleId).success ||
    pending.articleId !== state.binding?.articleId ||
    (state.articleId != null && state.articleId !== pending.articleId)
  )
    return null;
  return pending;
}

/** Only an identifiable, unobserved worker submission can be reviewed for return. */
export function returnablePublication(state: FigshareSyncModel | null) {
  const publish = state?.publish;
  if (
    !publish ||
    publish.outcome === 'observed' ||
    publish.observedVersion != null ||
    !figshareArticleId.safeParse(state?.binding?.articleId).success ||
    !submissionTime.safeParse(publish.submittedAt).success ||
    !Number.isSafeInteger(publish.generation) ||
    publish.generation < 0 ||
    !Number.isSafeInteger(publish.previousVersion) ||
    publish.previousVersion < 0
  )
    return null;
  return publish;
}

/** Outstanding operations remain blockers even if a damaged row has lost the article ID. */
export function bindingBlock(state: FigshareSyncModel | null, action: 'link' | 'relink') {
  const binding = state?.binding;
  if (state?.create && (!binding?.articleId || !figshareArticleId.safeParse(state.create.verifiedId).success))
    return 'unresolved_create';
  if (state?.pendingMetadata) return 'pending_metadata';
  if (state?.publish && state.publish.outcome !== 'observed') return 'uncertain_publication';
  if (state?.receipts.some(r => r.state !== 'removed')) return 'active_receipts_block_relink';
  if (state?.namespace != null && state.namespace !== binding?.namespace) return 'account_mismatch';
  if (
    (state?.articleId != null && state.articleId !== binding?.articleId) ||
    (binding?.articleId != null && !figshareArticleId.safeParse(binding.articleId).success) ||
    (binding && !figshareAdminId.safeParse(binding.ownerId).success)
  )
    return 'evidence_unmet';
  if (action === 'link' && binding?.articleId) return 'relink_required';
  if (action === 'relink' && !binding?.articleId) return 'no_binding';
  return null;
}

/** Index once for the whole panel. A second receipt must never confer authority over the same file. */
export function fileRepairBlock(state: FigshareSyncModel) {
  const keys = new Set<string>();
  const duplicateKeys = new Set<string>();
  const files = new Map<string, FigshareAssetReceipt | null>();
  const deleting = new Set<string>();
  let unknownIdentity = false;
  for (const receipt of state.receipts) {
    if (keys.has(receipt.key)) duplicateKeys.add(receipt.key);
    keys.add(receipt.key);
    const stored = canonicalArticleId(receipt.fileId);
    if (!stored && (receipt.fileId !== undefined || receipt.state === 'deleting')) unknownIdentity = true;
    const id = stored ?? reservedFigshareId(receipt.fileId);
    if (id && receipt.state !== 'removed') {
      if (receipt.state === 'deleting') deleting.add(id);
      files.set(id, files.has(id) ? null : receipt);
    }
  }
  const binding = state.binding;
  const policy = hasSyncPolicy(state);
  return (receipt: FigshareAssetReceipt, requestedId?: string) => {
    const id = canonicalArticleId(receipt.fileId);
    if (receipt.state === 'deleting' || (id && deleting.has(id))) return 'pending_file_delete';
    if (
      !binding?.articleId ||
      !figshareArticleId.safeParse(binding.articleId).success ||
      !figshareAdminId.safeParse(binding.ownerId).success ||
      receipt.articleId !== binding.articleId ||
      (state.articleId != null && state.articleId !== binding.articleId) ||
      (state.namespace != null && state.namespace !== binding.namespace) ||
      receipt.kind !== 'hosted' ||
      !['initialising', 'uploading'].includes(receipt.state) ||
      !reference.safeParse(receipt.key).success ||
      duplicateKeys.has(receipt.key)
    )
      return 'receipt_mismatch';
    // Matching content cannot grant deletion authority over an independently created file.
    if (!id) return 'file_identity_unknown';
    if ((requestedId !== undefined && requestedId !== id) || files.get(id) !== receipt) return 'receipt_mismatch';
    if (unknownIdentity) return 'file_identity_unknown';
    if (
      !Number.isSafeInteger(receipt.size) ||
      receipt.size < 0 ||
      typeof receipt.md5 !== 'string' ||
      !/^[a-f0-9]{32}$/i.test(receipt.md5)
    )
      return 'receipt_mismatch';
    return policy ? null : 'missing_sync_policy';
  };
}

/** Local prerequisites, evaluated before proposing a correction and inside every store.change retry. */
export function planCorrection(request: Correction, state: FigshareSyncModel | null, adapter: 'web' | 'cli' = 'web') {
  const articleId = state?.binding?.articleId;
  const policies = state?.work.sync.policies;
  const hasPolicy = hasSyncPolicy(state);
  switch (request.action) {
    case 'resume':
    case 'confirm-metadata-settlement':
      if (request.action === 'confirm-metadata-settlement' && settleableMetadata(state)?.attempt !== request.attempt)
        throw new FigshareAdminError('metadata_mismatch');
      if (!hasPolicy) throw new FigshareAdminError('missing_sync_policy');
      return { ...request, policies };
    case 'confirm-publication-return': {
      const publish = returnablePublication(state);
      if (!articleId || !publish) throw new FigshareAdminError('no_publication');
      return { ...request, articleId, publish };
    }
    case 'link':
    case 'relink': {
      const existing = articleId === request.articleId ? state?.binding : undefined;
      // Only the CLI can re-verify the same article without changing the binding.
      if (adapter === 'cli' && existing) {
        if (request.ownerId && existing.ownerId !== request.ownerId) throw new FigshareAdminError('owner_change');
      } else {
        const block = bindingBlock(state, request.action);
        if (block) throw new FigshareAdminError(block);
        if (existing) throw new FigshareAdminError('same_article');
      }
      return {
        ...request,
        ownerId: request.ownerId ?? existing?.ownerId,
        existing,
        clearPublication: !existing && !!(articleId || state?.publish),
        observe: state?.work.observe.dueAt == null,
      };
    }
    case 'bind-file':
    case 'resume-upload': {
      if (adapter === 'cli' && state?.receipts.some(r => r.state === 'deleting' && r.fileId === request.fileId))
        throw new FigshareAdminError('pending_file_delete');
      const receiptIndex = state?.receipts.findIndex(r => r.key === request.receipt) ?? -1;
      const receipt = state?.receipts[receiptIndex];
      if (!articleId || !receipt || receipt.articleId !== articleId) throw new FigshareAdminError('receipt_mismatch');
      if (adapter === 'web') {
        const block = fileRepairBlock(state)(receipt, request.fileId);
        if (block) throw new FigshareAdminError(block);
      } else if (request.action === 'resume-upload' && !hasPolicy) throw new FigshareAdminError('missing_sync_policy');
      return { ...request, articleId, receiptIndex, receipt, policies, adapter };
    }
    default:
      throw new FigshareAdminError('invalid_input');
  }
}

export type CorrectionPlan = ReturnType<typeof planCorrection>;
