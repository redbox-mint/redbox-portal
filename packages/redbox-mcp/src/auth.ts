import type { JWTVerifyGetKey } from 'jose';
import { getIdentityRepositories, resolveReportingPrincipal } from '@researchdatabox/redbox-core';
import { McpAuthenticator as Authenticator, McpAuthError, type McpIdentityResolver } from './authenticator';
import type { McpConfig } from './settings';
export { McpAuthError, type McpIdentityResolver } from './authenticator';

/** No provisioning, email matching, token passthrough, or roles from claims. */
export const resolveOidcIdentity: McpIdentityResolver = async (username, brandName) => {
  const matches = await getIdentityRepositories().list('user', { username, type: 'oidc' }, { limit: 2 });
  if (matches.length > 1) throw new Error('Ambiguous persisted OIDC identity');
  const [stored] = matches;
  if (!stored || typeof stored !== 'object' || typeof Reflect.get(stored, 'id') !== 'string')
    throw new McpAuthError('invalid_token');
  return resolveReportingPrincipal(brandName, String(Reflect.get(stored, 'id')));
};

/** Comparison-only default. Native callers always supply an application-owned resolver. */
export class McpAuthenticator extends Authenticator {
  constructor(config: McpConfig, resolve: McpIdentityResolver = resolveOidcIdentity, keys?: JWTVerifyGetKey) {
    super(config, resolve, keys);
  }
}
