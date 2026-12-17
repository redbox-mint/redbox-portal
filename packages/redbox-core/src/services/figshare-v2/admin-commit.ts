import { figshareWork } from './worker-lifecycle';
import { bindingBlock, checkAdminState, FigshareAdminError, figshareAdminId, hasSyncPolicy, returnablePublication, settleableMetadata,
  type Correction, type FigshareAdminPrincipal } from './admin-decision';
import { adminView, contextBlock, loadAdminView, ownerIdRequiredForLink, projectReview, resolveAdminReceipt } from './admin-inspection';
import { reviewSchema } from './admin-panel';
import { adminPreviews } from './admin-preview';
import type { FigsharePreviewOutcome, FigshareReview } from './admin-preview-store';
import { commitCorrection, currentFigshareAdmin, loadFigshareAdminRecord, providerFailure, reviewCorrection } from './admin-record';
import { FigshareRepairRequired } from './execution';
import { FigshareHttpError } from './http';
import { FigshareBindingConflict, FigshareLeaseLost } from './sync-store';
import { getRecordField } from './types';
import { getSyncStore } from './worker';

type View = Awaited<ReturnType<typeof loadAdminView>>;
type Result = FigsharePreviewOutcome | { state: 'pending' | 'expired' | 'unresolved' };

async function refresh(principal: FigshareAdminPrincipal) {
  const brand = BrandingService.getBrandById(principal.brandId);
  if (!brand || brand.id !== principal.brandId ||
      AppConfigService.getAppConfigurationForBrand(brand.name)?.figsharePublishing?.administrationEnabled !== true)
    throw new FigshareAdminError('forbidden_role');
  const current = await currentFigshareAdmin(principal.user.id, brand);
  if (!current) throw new FigshareAdminError('forbidden_role');
  return current;
}

/** Resolve internal identities only from the matching snapshot, never from caller-supplied attempt IDs. */
function correction(view: View, input: FigshareReview['input']): Correction {
  const { state, record, config } = view;
  const oid = record.redboxOid;
  const { action } = input;
  checkAdminState(state, record.metaMetadata.brandId, action);
  const block = contextBlock(view);
  if (block || !config) throw new FigshareAdminError(block ?? 'configuration_unavailable');
  if ((action === 'resume' || action === 'link' || action === 'relink') && !state?.binding?.articleId && !state?.create &&
      (state?.waitingReason === 'uncertain_legacy_create' || (getRecordField(record, config.record.syncStatePath) &&
        !figshareAdminId.safeParse(String(getRecordField(record, config.record.articleIdPath))).success)))
    throw new FigshareAdminError('unresolved_create');
  switch (action) {
    case 'resume':
      if (!hasSyncPolicy(state)) throw new FigshareAdminError('missing_sync_policy');
      return { action, oid };
    case 'confirm-publication-return': {
      // The snapshot covers the entire submission, including generation, timestamp and previous version.
      const publish = returnablePublication(state);
      if (!publish) throw new FigshareAdminError('no_publication');
      if (publish.outcome !== 'rejected' && !input.acknowledgements.permanentReturn)
        throw new FigshareAdminError('return_unconfirmed');
      return { action, oid, submittedAt: publish.submittedAt };
    }
    case 'confirm-metadata-settlement': {
      const pending = settleableMetadata(state);
      if (!pending) throw new FigshareAdminError('metadata_mismatch');
      if (input.acknowledgements.workerStopped !== true || input.acknowledgements.providerConfirmed !== true)
        throw new FigshareAdminError('invalid_input');
      return { action, oid, attempt: pending.attempt };
    }
    case 'link':
    case 'relink': {
      const refusal = bindingBlock(state, action);
      if (refusal) throw new FigshareAdminError(refusal);
      if (input.arguments.articleId === state?.binding?.articleId) throw new FigshareAdminError('same_article');
      if (ownerIdRequiredForLink(config) && !input.arguments.ownerId) throw new FigshareAdminError('owner_id_required');
      return { action, oid, ...input.arguments };
    }
    case 'bind-file':
    case 'resume-upload': {
      if (action === 'resume-upload' && input.acknowledgements.uploaderStopped !== true)
        throw new FigshareAdminError('invalid_input');
      const receipt = resolveAdminReceipt(view, input.arguments.receiptRef);
      const { fileId } = input.arguments;
      return { action, oid, receipt: receipt.key, fileId };
    }
  }
}

/** The HTTP surface opens one correction at a time, independently of the CLI. */
export const webCorrections: readonly Correction['action'][] = reviewSchema.options.map(schema => schema.shape.action.value);

export async function reviewFigshareAdmin(principal: FigshareAdminPrincipal, oid: string, input: FigshareReview['input']) {
  if (!webCorrections.includes(input.action)) {
    await loadFigshareAdminRecord(principal, oid);
    throw new FigshareAdminError('action_unavailable');
  }
  const view = await loadAdminView(principal, oid, input.snapshot);
  const request = correction(view, input);
  async function reauthorise() {
    const current = await refresh(principal);
    if (current.user.username !== principal.user.username) throw new FigshareAdminError('stale_snapshot');
    await loadAdminView(current, oid, input.snapshot);
    return current;
  }
  let verified;
  let current;
  try {
    verified = await reviewCorrection(view.record, view.state, request, reauthorise);
  } finally {
    current = await reauthorise();
  }
  const details = projectReview(view, current.user.username, verified.effect);
  const { previewId, expiresAt } = await adminPreviews(current, oid).create(input, verified);
  return reviewSchema.parse({ ...details, previewId, expiresAt: expiresAt.toISOString() });
}

function applied(correctionRef: string, action: Correction['action']): FigsharePreviewOutcome {
  return { state: 'applied', correctionRef, effect: action === 'confirm-publication-return' ? 'publication_cleared' :
    action === 'link' || action === 'relink' ? 'article_bound' : 'sync_queued' };
}

/** A failed outcome write must never turn a committed correction into a rejection. */
async function finish(previews: ReturnType<typeof adminPreviews>, previewId: string, result: FigsharePreviewOutcome) {
  try {
    if (!await previews.finish(previewId, result)) {
      // A concurrent recovery may already have completed the same outcome.
      const saved = await previews.lookup(previewId);
      if (saved?.state === 'applied' || saved?.state === 'rejected') return saved;
      return { state: 'unresolved' } as const;
    }
  } catch {
    // The authoritative CAS succeeded or definitively failed. Recovery can prove only success.
    return { state: 'unresolved' } as const;
  }
  return result;
}

/** Read-only with respect to sync work. An ambiguous claim is never transferred or retried. */
export async function figshareAdminOutcome(principal: FigshareAdminPrincipal, oid: string, previewId: string): Promise<Result> {
  const current = await refresh(principal);
  const previews = adminPreviews(current, oid);
  const preview = await previews.lookup(previewId);
  if (!preview) return { state: 'unresolved' };
  switch (preview.state) {
    case 'applied':
    case 'rejected':
      return preview;
    case 'ready':
      return { state: 'pending' };
    case 'expired':
      return { state: 'expired' };
    case 'cancelled':
      return { state: 'rejected', code: 'stale_snapshot' };
    case 'applying': {
      const row = await getSyncStore().get(oid).catch(() => null);
      if (!row || row.brandId !== current.brandId) return { state: 'unresolved' };
      const { action } = preview;
      const evidence = row.corrections?.find(entry => entry.correctionRef === previewId);
      if (evidence && evidence.actorId === current.user.id && evidence.action === action)
        return finish(previews, previewId, applied(previewId, action));
      return { state: row.leaseOwner?.startsWith('admin:') && row.leaseUntil > Date.now() ? 'pending' : 'unresolved' };
    }
  }
}

export async function applyFigshareAdmin(principal: FigshareAdminPrincipal, oid: string, previewId: string,
  enabledActions?: readonly Correction['action'][]): Promise<Result> {
  return figshareWork(sails, () => applyAccepted(principal, oid, previewId, enabledActions));
}

async function applyAccepted(principal: FigshareAdminPrincipal, oid: string, previewId: string,
  enabledActions?: readonly Correction['action'][]): Promise<Result> {
  const previews = adminPreviews(principal, oid);
  let review;
  try {
    review = await previews.claim(previewId, enabledActions);
  } catch (error) {
    if (error instanceof FigshareAdminError && error.code === 'stale_snapshot')
      return figshareAdminOutcome(principal, oid, previewId);
    throw error;
  }
  if (!review) return figshareAdminOutcome(principal, oid, previewId);

  try {
    const current = await refresh(principal);
    const view = await loadAdminView(current, oid, review.input.snapshot);
    if (review.actor !== undefined && review.actor !== current.user.username)
      throw new FigshareAdminError('stale_snapshot');
    const request = correction(view, review.input);
    await commitCorrection(current, request, view.state, {
      previewId, review, auditAction: request.action,
      reloadUser: async () => (await refresh(current)).user,
      checkRecord: record => adminView(current, oid, record, view.state, review.input.snapshot)
    });
  } catch (error) {
    // Only definitive failures may record rejection. A lost Mongo reply could follow a successful CAS.
    const code = error instanceof FigshareAdminError ? error.code :
      error instanceof FigshareLeaseLost ? 'stale_snapshot' :
      error instanceof FigshareHttpError ? providerFailure(error) :
      error instanceof FigshareBindingConflict ? 'duplicate_binding' :
      error instanceof FigshareRepairRequired ? 'evidence_unmet' : null;
    if (!code) {
      // Recovery can lose authorisation after the write. Its failure cannot prove a refusal.
      try {
        return await figshareAdminOutcome(principal, oid, previewId);
      } catch {
        return { state: 'unresolved' };
      }
    }
    const result = await finish(previews, previewId, { state: 'rejected', code });
    if (code === 'record_not_found' || code === 'forbidden_role') throw error;
    return result;
  }
  return finish(previews, previewId, applied(previewId, review.input.action));
}
