import { Controllers as controllers } from '../../CoreController';
import { getValidatedApiRequest } from '../../api-routes/validation';
import { getFigshareAdminPrincipal } from '../../policies/figshareAdminSession';
import { FigshareAdminError } from '../../services/figshare-v2/admin-decision';
import { loadFigshareAdminRecord } from '../../services/figshare-v2/admin-record';
import { figshareAdminErrors } from './figshare-admin-errors';

export namespace Controllers {
  export class FigshareAdmin extends controllers.Core.Controller {
    protected override _exportedMethods = ['inspect', 'reconcile', 'preview', 'apply', 'outcome'];

    private async record(req: Sails.Req, res: Sails.Res) {
      try {
        const principal = getFigshareAdminPrincipal(req);
        const { params } = getValidatedApiRequest(req);
        await loadFigshareAdminRecord(principal, String(params.oid));
        // FA-04 and FA-08 supply the authorised operations.
        return figshareAdminErrors.send(req, res, 'service_unavailable');
      } catch (error) {
        if (error instanceof FigshareAdminError && (error.code === 'record_not_found' || error.code === 'forbidden_role'))
          return figshareAdminErrors.send(req, res, error.code);
        return figshareAdminErrors.send(req, res, 'service_unavailable');
      }
    }

    public inspect(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
    public reconcile(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
    public preview(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
    public apply(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
    public outcome(req: Sails.Req, res: Sails.Res) { return this.record(req, res); }
  }
}
