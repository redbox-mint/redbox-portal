import {
  assertReportingPrincipal,
  type McpAdapterInput,
  ReportingError,
  recordRoleNames,
  type ReportingApi,
  type ReportingPrincipal,
} from '@researchdatabox/redbox-core';
import { mcpDeploymentEnabled, mcpSetupConfigSchema, metadataUrl, resolveMcpConfig } from './config.js';
import { McpAuthError } from './auth.js';

/** Verify linked aliases through the same effective-user resolver as bearer authentication. */
export async function oidcUsernames(principal: ReportingPrincipal, input: McpAdapterInput): Promise<string[]> {
  const names = principal.user.type === 'oidc' ? [principal.user.username] : [];
  for (const account of await input.linkedAccounts(principal.user.id)) {
    if (account.type !== 'oidc') continue;
    try {
      const mapped = await input.resolveUsername(account.username, principal.brand.name);
      assertReportingPrincipal(mapped);
      if (mapped.brand.id === principal.brand.id && mapped.user.id === principal.user.id) names.push(account.username);
    } catch (error) {
      if (
        !(error instanceof McpAuthError) &&
        !(error instanceof ReportingError && error.code === 'AUTHENTICATION_REQUIRED')
      )
        throw error;
    }
  }
  return names;
}

/** Inspect readiness through the same schema authorization used by MCP tools. No records are read. */
export async function connectionSetup(
  configuration: unknown,
  setupConfiguration: unknown,
  reportingEnabled: boolean,
  recordTypes: readonly string[],
  principal: ReportingPrincipal,
  reporting: ReportingApi,
  usernames = principal.user.type === 'oidc' ? [principal.user.username] : [],
  enabled = mcpDeploymentEnabled()
) {
  const parsed = resolveMcpConfig(configuration, principal.brand.name, enabled);
  const oidcAccount = usernames.length > 0;
  const setup = mcpSetupConfigSchema.safeParse(setupConfiguration);
  const isAdmin = recordRoleNames(principal.brand, principal.roles).includes('Admin');
  const authorizedTypes: string[] = [];
  const identityBound =
    parsed.success &&
    parsed.data.identityBindings.some(
      binding => binding.issuer === parsed.data.issuer && usernames.includes(binding.username)
    );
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

export async function setupStatus(input: McpAdapterInput, brand: string, userId: string, loginUrl: string) {
  const settings = input.settings(brand);
  if (!settings) throw new ReportingError('NOT_FOUND');
  if (!userId) throw new ReportingError('AUTHENTICATION_REQUIRED');
  const principal = await input.resolvePrincipal(brand, userId);
  assertReportingPrincipal(principal);
  if (principal.brand.name !== brand) throw new ReportingError('FORBIDDEN');
  if (!recordRoleNames(principal.brand, principal.roles).some(role => role === 'Admin' || role === 'Librarians'))
    throw new ReportingError('FORBIDDEN');
  const data = await connectionSetup(
    settings.mcp,
    settings.mcpSetup ?? {},
    input.reportingEnabled,
    Object.keys(input.recordTypes),
    principal,
    input.reporting,
    await oidcUsernames(principal, input),
    true
  );
  return {
    ...data,
    recordTypeLabels: Object.fromEntries(data.recordTypes.map(type => [type, input.recordTypes[type]])),
    institutionalLoginUrl: loginUrl,
  };
}
