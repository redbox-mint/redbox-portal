import {
  Controllers,
  ReportingError,
  recordRoleNames,
  resolveReportingPrincipal,
  type ReportingApi,
  type ReportingPrincipal,
} from '@researchdatabox/redbox-core';
import {
  brandMcpSettings,
  mcpDeploymentEnabled,
  type McpConfig,
} from './config';
import { resolveOidcIdentity } from './auth';
import * as readiness from './readiness';

const identity: readiness.IdentityAccess = {
  comparisonDirect: true,
  resolve: resolveOidcIdentity,
  async linkedAccounts(id) {
    const linked = await new Promise<{ linkedAccounts: Array<{ type: string; username: string }> }>((resolve, reject) => {
      UsersService.getLinkedAccounts(id).subscribe({ next: resolve, error: reject });
    });
    return linked.linkedAccounts;
  },
};

export function hasMcpOidcIdentity(principal: ReportingPrincipal, config?: McpConfig) {
  return readiness.hasMcpOidcIdentity(identity, principal, config);
}

export async function connectionSetup(
  configuration: unknown,
  setupConfiguration: unknown,
  reportingEnabled: boolean,
  recordTypes: readonly string[],
  principal: ReportingPrincipal,
  reporting: ReportingApi,
  oidcAccount = principal.user.type === 'oidc'
) {
  return readiness.connectionSetup(identity, mcpDeploymentEnabled(), configuration, setupConfiguration,
    reportingEnabled, recordTypes, principal, reporting, oidcAccount);
}

export class McpSetupController extends Controllers.Core.Controller {
  protected override _exportedMethods = ['page', 'status'];

  private async principal(req: Sails.Req): Promise<ReportingPrincipal> {
    if (!req.isAuthenticated() || !req.user?.id) throw new ReportingError('AUTHENTICATION_REQUIRED');
    const brand = req.params?.branding;
    if (typeof brand !== 'string' || !brandMcpSettings(brand)) throw new ReportingError('NOT_FOUND');
    const principal = await resolveReportingPrincipal(brand, String(req.user.id));
    // Recheck persisted, canonical brand roles even if session roles or path rules are stale.
    if (!recordRoleNames(principal.brand, principal.roles).some(role => role === 'Admin' || role === 'Librarians'))
      throw new ReportingError('FORBIDDEN');
    return principal;
  }

  private async run(req: Sails.Req, res: Sails.Res, action: (principal: ReportingPrincipal) => unknown) {
    try {
      if (!mcpDeploymentEnabled()) throw new ReportingError('NOT_FOUND');
      return await action(await this.principal(req));
    } catch (error) {
      const code = error instanceof ReportingError ? error.code : 'UNAVAILABLE';
      // Match checkAuth's browser sign-in redirect and authenticated forbidden response.
      if (code === 'AUTHENTICATION_REQUIRED' && !req.isAuthenticated())
        return (sails.getActions()['user/redirlogin'] as (req: Sails.Req, res: Sails.Res) => unknown)(req, res);
      const status =
        code === 'NOT_FOUND' ? 404 : code === 'AUTHENTICATION_REQUIRED' ? 401 : code === 'FORBIDDEN' ? 403 : 503;
      return this.sendResp(req, res, { status, displayErrors: [{ code }], headers: this.getNoCacheHeaders() });
    }
  }

  public async page(req: Sails.Req, res: Sails.Res) {
    return this.run(req, res, () =>
      this.sendView(req, res, 'admin/mcp-connect', {
        title: TranslationService.t('mcp-connect-title'),
      })
    );
  }

  public async status(req: Sails.Req, res: Sails.Res) {
    return this.run(req, res, async principal => {
      const settings = brandMcpSettings(principal.brand.name);
      if (!settings) throw new ReportingError('NOT_FOUND');
      const data = await connectionSetup(
        settings.mcp,
        settings.mcpSetup,
        sails.config.reporting?.enabled === true,
        Object.keys(sails.config.recordtype ?? {}).filter(
          name => sails.config.recordtype[name]?.reporting?.enabled === true
        ),
        principal,
        sails.services.reportingservice as unknown as ReportingApi,
        await hasMcpOidcIdentity(principal)
      );
      return this.sendResp(req, res, {
        data: {
          ...data,
          // Only expose labels for record types authorized by schema discovery.
          recordTypeLabels: Object.fromEntries(
            data.recordTypes.map(recordType => [
              recordType,
              sails.config.recordtype[recordType]?.labels?.namePlural ||
                sails.config.recordtype[recordType]?.labels?.name ||
                recordType,
            ])
          ),
          // Use the existing branded login page: it also supports multiple institutional providers.
          institutionalLoginUrl: BrandingService.getBrandAndPortalPath(req) + '/user/login',
        },
        headers: this.getNoCacheHeaders(),
      });
    });
  }
}
