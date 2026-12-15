import { Controllers as controllers } from '../../CoreController';
import { ApiVersion } from '../../model/api/APIVersions';
import { figshareAdminSnapshotInput } from '../../api-routes/groups/figshare-admin';
import { inspectFigshareAdmin, reconcileFigshareDraft } from '../../services/figshare-v2/admin-inspection';
import { getValidatedApiRequest } from '../../api-routes/validation';
import { getFigshareAdminPrincipal } from '../../policies/figshareAdminSession';
import { FigshareAdminError } from '../../services/figshare-v2/admin-decision';
import { loadFigshareAdminRecord } from '../../services/figshare-v2/admin-record';
import { figshareAdminErrors, isAdminFailure } from './figshare-admin-errors';

export namespace Controllers {
  export class FigshareAdmin extends controllers.Core.Controller {
    protected override _exportedMethods = ['inspect', 'reconcile', 'preview', 'apply', 'outcome'];

    protected override getApiVersion() { return ApiVersion.VERSION_2_0; }

    private async record(req: Sails.Req, res: Sails.Res, action?: 'inspect' | 'reconcile') {
      try {
        const principal = getFigshareAdminPrincipal(req);
        const { params, body } = getValidatedApiRequest(req);
        const oid = String(params.oid);
        if (!action) {
          await loadFigshareAdminRecord(principal, oid);
          return figshareAdminErrors.send(req, res, 'service_unavailable');
        }
        const data = action === 'inspect' ? await inspectFigshareAdmin(principal, oid) :
          await reconcileFigshareDraft(principal, oid, figshareAdminSnapshotInput.parse(body).snapshot);
        return this.sendResp(req, res, { data, headers: { 'Cache-Control': 'private, no-store' } });
      } catch (error) {
        if (error instanceof FigshareAdminError && isAdminFailure(error.code))
          return figshareAdminErrors.send(req, res, error.code);
        return figshareAdminErrors.send(req, res, 'service_unavailable');
      }
    }

    public inspect(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'inspect'); }
    public reconcile(req: Sails.Req, res: Sails.Res) { return this.record(req, res, 'reconcile'); }
    public preview(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
    public apply(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
    public outcome(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
  }
}
