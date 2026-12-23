import { Controllers as controllers } from '../../CoreController';
import { ApiVersion } from '../../model/api/APIVersions';
import { figshareAdminPreviewIdInput, figshareAdminPreviewInput, figshareAdminSnapshotInput } from '../../api-routes/groups/figshare-admin';
import { applyFigshareAdmin, figshareAdminOutcome, reviewFigshareAdmin, webCorrections } from '../../services/figshare-v2/admin-commit';
import { outcomeSchema } from '../../services/figshare-v2/admin-panel';
import { inspectFigshareAdmin, reconcileFigshareDraft } from '../../services/figshare-v2/admin-inspection';
import { getValidatedApiRequest } from '../../api-routes/validation';
import { getFigshareAdminPrincipal } from '../../policies/figshareAdminSession';
import { FigshareAdminError } from '../../services/figshare-v2/admin-decision';
import { listFigshareQueue } from '../../services/figshare-v2/admin-queue';
import { figshareAdminCorrelationId, figshareAdminErrors, isAdminFailure } from './figshare-admin-errors';

export namespace Controllers {
  export class FigshareAdmin extends controllers.Core.Controller {
    protected override _exportedMethods = ['queue', 'inspect', 'reconcile', 'preview', 'apply', 'outcome'];

    protected override getApiVersion() { return ApiVersion.VERSION_2_0; }

    private async record(req: Sails.Req, res: Sails.Res, action: 'queue' | 'inspect' | 'reconcile' | 'preview' | 'apply' | 'outcome') {
      try {
        const principal = getFigshareAdminPrincipal(req);
        const { params, query, body } = getValidatedApiRequest(req);
        const oid = String(params.oid);
        let data: unknown;
        switch (action) {
          case 'queue':
            data = await listFigshareQueue(principal, query);
            break;
          case 'inspect':
            data = await inspectFigshareAdmin(principal, oid);
            break;
          case 'reconcile':
            data = await reconcileFigshareDraft(principal, oid, figshareAdminSnapshotInput.parse(body).snapshot);
            break;
          case 'preview':
            data = await reviewFigshareAdmin(principal, oid, figshareAdminPreviewInput.parse(body));
            break;
          case 'apply':
          case 'outcome': {
            const { previewId } = figshareAdminPreviewIdInput.parse(body);
            const result = action === 'apply' ? await applyFigshareAdmin(principal, oid, previewId, webCorrections) :
              await figshareAdminOutcome(principal, oid, previewId);
            if (action === 'apply') {
              if (result.state === 'expired') return figshareAdminErrors.send(req, res, 'preview_expired');
              if (result.state === 'rejected') throw new FigshareAdminError(result.code);
            }
            data = outcomeSchema.parse(result.state === 'applied' ? { ...result, refresh: true } : result);
            break;
          }
        }
        return this.sendResp(req, res, { data, headers: { 'Cache-Control': 'private, no-store' } });
      } catch (error) {
        if (error instanceof FigshareAdminError && isAdminFailure(error.code))
          return figshareAdminErrors.send(req, res, error.code);
        // Give support a diagnostic under the reference the administrator sees. Never log the
        // exception message, provider responses, credentials or correction inputs.
        const correlationId = figshareAdminCorrelationId(req);
        const errorClass = error instanceof FigshareAdminError ? `FigshareAdminError:${error.code}` :
          error instanceof Error ? error.constructor.name : typeof error;
        sails.log.error('Figshare administration request failed', { action, correlationId, errorClass });
        return figshareAdminErrors.send(req, res, 'service_unavailable', correlationId);
      }
    }

    public queue(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'queue'); }
    public inspect(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'inspect'); }
    public reconcile(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'reconcile'); }
    public preview(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'preview'); }
    public apply(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'apply'); }
    public outcome(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'outcome'); }
  }
}
