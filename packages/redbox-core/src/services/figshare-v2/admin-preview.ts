import { figshareAdminPreviewInput, type FigshareAdminPreviewInput } from '../../api-routes/groups/figshare-admin';
import { FigshareAdminError, type FigshareAdminPrincipal } from './admin-decision';
import { loadAdminView } from './admin-inspection';
import type { FigsharePreviewOutcome } from './admin-preview-store';
import { loadFigshareAdminRecord, reviewArticleBinding } from './admin-record';

/** Use a refreshed session principal. A preview ID alone confers no authority. */
export function adminPreviews(principal: FigshareAdminPrincipal, oid: string) {
  const store = RecordsService.getFigshareIntentStorage().getFigshareAdminPreviewStore?.();
  if (!store) throw new FigshareAdminError('service_unavailable');
  const scope = { userId: principal.user.id, brandId: principal.brandId, oid };
  return {
    /** Link preflight captures the verified target in the review. No action requests work here. */
    async create(input: FigshareAdminPreviewInput) {
      const parsed = figshareAdminPreviewInput.safeParse(input);
      if (!parsed.success) throw new FigshareAdminError('invalid_input');
      const command = parsed.data;
      const { record, state } = await loadAdminView(principal, oid, command.snapshot);
      const review = { input: command, syncRevision: state?.revision ?? null };
      if (command.action !== 'link' && command.action !== 'relink') return store.insert(scope, review);
      const binding = await reviewArticleBinding(record, state, { oid, action: command.action, ...command.arguments });
      await loadAdminView(principal, oid, command.snapshot);
      return store.insert(scope, { ...review, binding });
    },

    /** Internal recovery lookup. Never return the review itself in an HTTP outcome. */
    async lookup(previewId: string) {
      await loadFigshareAdminRecord(principal, oid);
      return store.lookup(scope, previewId);
    },

    async claim(previewId: string) {
      const current = await store.lookup(scope, previewId);
      if (current?.state !== 'ready') return null;
      const { review } = current;
      try {
        // loadAdminView without an expected snapshot would create a fresh inspection.
        if (!review.input.snapshot) throw new FigshareAdminError('stale_snapshot');
        const { state } = await loadAdminView(principal, oid, review.input.snapshot);
        if ((state?.revision ?? null) !== review.syncRevision) throw new FigshareAdminError('stale_snapshot');
      } catch (error) {
        if (error instanceof FigshareAdminError &&
            ['stale_snapshot', 'forbidden_role', 'record_not_found'].includes(error.code))
          await store.cancel(scope, previewId);
        throw error;
      }
      // Only this winner may attempt the lease. Recheck evidence again under the lease.
      return await store.claim(scope, previewId, review) ? review : null;
    },

    async cancel(previewId: string) {
      await loadFigshareAdminRecord(principal, oid);
      return store.cancel(scope, previewId);
    },

    finish(previewId: string, outcome: FigsharePreviewOutcome) {
      return store.finish(scope, previewId, outcome);
    }
  };
}
