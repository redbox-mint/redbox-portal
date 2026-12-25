import { ReportingError, type ReportingApi, type ReportingPrincipal } from '@researchdatabox/redbox-core/dist/reporting/types';
import { recordRoleNames } from '@researchdatabox/redbox-core/dist/reporting/authorization';
import { mcpSetupConfigSchema, metadataUrl, parseMcpConfig, type McpConfig } from './settings';
import { McpAuthError, type McpIdentityResolver } from './authenticator';

export interface IdentityAccess {
  /** Only the comparison adapter retains the historical direct-user shortcut. */
  readonly comparisonDirect?: true;
  linkedAccounts(id: string): Promise<readonly { type: string; username: string }[]>;
  resolve: McpIdentityResolver;
}

/** Linked OIDC aliases can authenticate a primary account of another login type. */
export async function hasMcpOidcIdentity(identity: IdentityAccess, principal: ReportingPrincipal, config?: McpConfig): Promise<boolean> {
  const bound = (username: string) =>
    !config ||
    ((identity.comparisonDirect || !config.usernameToLowercase || username === username.toLowerCase()) &&
      config.identityBindings.some(binding => binding.issuer === config.issuer && binding.username === username));
  const matches = async (username: string) => {
    try {
      const mapped = await identity.resolve(username, principal.brand.name);
      return mapped.user.id === principal.user.id;
    } catch (error) {
      if (
        !(error instanceof McpAuthError) &&
        !(error instanceof ReportingError && error.code === 'AUTHENTICATION_REQUIRED')
      )
        throw error;
      return false;
    }
  };
  if (principal.user.type === 'oidc' && bound(principal.user.username))
    return identity.comparisonDirect ? true : matches(principal.user.username);
  for (const account of await identity.linkedAccounts(principal.user.id)) {
    if (account.type === 'oidc' && bound(account.username) && await matches(account.username)) return true;
  }
  return false;
}

/** Inspect readiness through the same schema authorization used by MCP tools. No records are read. */
export async function connectionSetup(
  identity: IdentityAccess,
  enabled: boolean,
  configuration: unknown,
  setupConfiguration: unknown,
  reportingEnabled: boolean,
  recordTypes: readonly string[],
  principal: ReportingPrincipal,
  reporting: ReportingApi,
  oidcAccount = principal.user.type === 'oidc'
) {
  const parsed = parseMcpConfig(configuration, principal.brand.name, enabled);
  const setup = mcpSetupConfigSchema.safeParse(setupConfiguration);
  const isAdmin = recordRoleNames(principal.brand, principal.roles).includes('Admin');
  const authorizedTypes: string[] = [];
  const identityBound = parsed.success && oidcAccount && (await hasMcpOidcIdentity(identity, principal, parsed.data));
  if (parsed.success && setup.success && reportingEnabled && identityBound) {
    for (const recordType of recordTypes) {
      try {
        await reporting.getReportingSchema(principal, { recordType }, { channel: 'rest' });
        authorizedTypes.push(recordType);
      } catch (error) {
        if (!(error instanceof ReportingError) || error.code !== 'FORBIDDEN') throw error;
      }
    }
  }
  const configurationReady = parsed.success && setup.success && (!oidcAccount || identityBound);
  const state = !configurationReady
    ? 'needs-configuration'
    : !reportingEnabled
      ? 'reporting-disabled'
      : !oidcAccount
        ? 'oidc-required'
        : !authorizedTypes.length
          ? 'no-reporting-access'
          : 'ready';
  return {
    state,
    brand: principal.brand.name,
    isAdmin,
    checks: {
      configuration: configurationReady,
      reporting: reportingEnabled,
      account: oidcAccount,
      records: authorizedTypes.length > 0,
    },
    recordTypes: authorizedTypes,
    ...(parsed.success && setup.success
      ? {
          connection: {
            brand: principal.brand.name,
            endpoint: parsed.data.resourceUrl,
            issuer: parsed.data.issuer,
            scope: parsed.data.scope,
            metadataUrl: metadataUrl(parsed.data),
            ...setup.data,
          },
        }
      : {}),
    ...(isAdmin
      ? {
          configurationProblems: [
            ...new Set([
              ...(!parsed.success ? parsed.error.issues.map(issue => `mcp.${issue.path.join('.')}`) : []),
              ...(!setup.success ? setup.error.issues.map(issue => `mcpSetup.${issue.path.join('.')}`) : []),
              ...(parsed.success && oidcAccount && !identityBound ? ['mcp.identityBindings'] : []),
            ]),
          ],
        }
      : {}),
  };
}
