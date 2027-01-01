import type { FigshareAdminInput } from './worker-input.js';
import { figshareAdminPreviewInput, type FigshareAdminPreviewInput } from '../../api-routes/groups/figshare-admin.js';
import {
  FigshareAdminError,
  settleableMetadata,
  type FigshareAdminPrincipal,
} from '../../services/figshare-v2/admin-decision.js';
import type { createFigshareInspection } from './admin-inspection.js';
import type { FigsharePreviewOutcome } from '../../services/figshare-v2/admin-preview-store.js';
import type { createFigshareRecord } from './admin-record.js';

export function createFigsharePreview(
  dependencies: FigshareAdminInput,
  inspection: ReturnType<typeof createFigshareInspection>,
  record: ReturnType<typeof createFigshareRecord>
) {
  const { loadAdminView, resolveAdminReceipt } = inspection;
  const { loadFigshareAdminRecord, reviewCorrection } = record;

  /** Use a refreshed session principal. A preview ID alone confers no authority. */
  function adminPreviews(principal: FigshareAdminPrincipal, oid: string) {
    const store = dependencies.store().previews;
    if (!store) throw new FigshareAdminError('service_unavailable');
    const scope = { userId: principal.user.id, brandId: principal.brandId, oid };
    return {
      /** HTTP has already verified the provider. Internal callers can also request a preflight here. */
      async create(input: FigshareAdminPreviewInput, verified?: Awaited<ReturnType<typeof reviewCorrection>>) {
        const parsed = figshareAdminPreviewInput.safeParse(input);
        if (!parsed.success) throw new FigshareAdminError('invalid_input');
        const command = parsed.data;
        const view = await loadAdminView(principal, oid, command.snapshot);
        const { record, state } = view;
        const pending = command.action === 'confirm-metadata-settlement' ? settleableMetadata(state) : null;
        if (command.action === 'confirm-metadata-settlement' && !pending)
          throw new FigshareAdminError('metadata_mismatch');
        const review = {
          input: command,
          syncRevision: state?.revision ?? null,
          actor: principal.user.username,
          ...(pending && { settlement: { attempt: pending.attempt, articleId: pending.articleId } }),
        };
        if (!verified && (command.action === 'bind-file' || command.action === 'resume-upload')) {
          const receipt = resolveAdminReceipt(view, command.arguments.receiptRef);
          verified = await reviewCorrection(record, state, {
            oid,
            action: command.action,
            receipt: receipt.key,
            fileId: command.arguments.fileId,
          });
          await loadAdminView(principal, oid, command.snapshot);
        }
        if (!verified && (command.action === 'resume' || command.action === 'link' || command.action === 'relink')) {
          verified = await reviewCorrection(
            record,
            state,
            command.action === 'resume'
              ? { oid, action: command.action }
              : { oid, action: command.action, ...command.arguments }
          );
          await loadAdminView(principal, oid, command.snapshot);
        }
        if (!verified) return store.insert(scope, review);
        if (verified.effect.action !== command.action) throw new FigshareAdminError('invalid_input');
        const { accountId, binding, effect } = verified;
        return store.insert(scope, {
          ...review,
          accountId,
          ...(verified.file && { file: verified.file }),
          ...(effect.action === 'link' || effect.action === 'relink'
            ? {
                binding,
                observation: { publication: effect.publication, embargoed: effect.embargoed },
              }
            : {}),
        });
      },

      /** Internal recovery lookup. Never return the review itself in an HTTP outcome. */
      async lookup(previewId: string) {
        await loadFigshareAdminRecord(principal, oid);
        return store.lookup(scope, previewId);
      },

      async claim(previewId: string, enabledActions?: readonly FigshareAdminPreviewInput['action'][]) {
        const current = await store.lookup(scope, previewId);
        if (current?.state !== 'ready') return null;
        const { review } = current;
        try {
          // loadAdminView without an expected snapshot would create a fresh inspection.
          if (!review.input.snapshot) throw new FigshareAdminError('stale_snapshot');
          const { state } = await loadAdminView(principal, oid, review.input.snapshot);
          if ((state?.revision ?? null) !== review.syncRevision) throw new FigshareAdminError('stale_snapshot');
        } catch (error) {
          if (
            error instanceof FigshareAdminError &&
            ['stale_snapshot', 'forbidden_role', 'record_not_found'].includes(error.code)
          )
            await store.cancel(scope, previewId);
          throw error;
        }
        if (enabledActions && !enabledActions.includes(review.input.action))
          throw new FigshareAdminError('action_unavailable');
        // Only this winner may attempt the lease. Recheck evidence again under the lease.
        return (await store.claim(scope, previewId, review)) ? review : null;
      },

      async cancel(previewId: string) {
        await loadFigshareAdminRecord(principal, oid);
        return store.cancel(scope, previewId);
      },

      finish(previewId: string, outcome: FigsharePreviewOutcome) {
        return store.finish(scope, previewId, outcome);
      },
    };
  }

  return { adminPreviews };
}
