import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import {
  ReportingError,
  getIdentityRepositories,
  assertReportingPrincipal,
  resolveReportingPrincipal,
  type ReportingPrincipal,
} from '@researchdatabox/redbox-core';
import type { McpConfig } from './config';
export class McpAuthError extends Error {
  constructor(public readonly code: 'invalid_token' | 'insufficient_scope') {
    super(code);
  }
}
export type McpIdentityResolver = (username: string, brandName: string) => Promise<ReportingPrincipal>;
/** No provisioning, email matching, token passthrough, or roles from claims. */
export const resolveOidcIdentity: McpIdentityResolver = async (username, brandName) => {
  const matches = await getIdentityRepositories().list('user', { username, type: 'oidc' }, { limit: 2 });
  if (matches.length > 1) throw new Error('Ambiguous persisted OIDC identity');
  const [stored] = matches;
  if (!stored || typeof stored !== 'object' || typeof Reflect.get(stored, 'id') !== 'string')
    throw new McpAuthError('invalid_token');
  return resolveReportingPrincipal(brandName, String(Reflect.get(stored, 'id')));
};
export class McpAuthenticator {
  private readonly keys: JWTVerifyGetKey;
  constructor(
    private readonly config: McpConfig,
    private readonly resolve: McpIdentityResolver = resolveOidcIdentity,
    keys?: JWTVerifyGetKey
  ) {
    this.keys =
      keys ?? createRemoteJWKSet(new URL(config.jwksUrl), { timeoutDuration: 5000, cooldownDuration: 30_000 });
  }
  async authenticate(authorization: string | undefined): Promise<ReportingPrincipal> {
    if (!authorization || !/^Bearer [A-Za-z0-9._~-]+$/.test(authorization) || authorization.length > 16_384)
      throw new McpAuthError('invalid_token');
    try {
      const { payload, protectedHeader } = await jwtVerify(authorization.slice(7), this.keys, {
        issuer: this.config.issuer,
        audience: this.config.resourceUrl,
        algorithms: this.config.algorithms,
        requiredClaims: ['iss', 'sub', 'aud', 'exp', 'iat'],
      });
      // JOSE typ media types are case-insensitive; this resource consumes access tokens only.
      const tokenType = protectedHeader.typ?.toLowerCase();
      if (tokenType && !['at+jwt', 'application/at+jwt', 'jwt'].includes(tokenType))
        throw new McpAuthError('invalid_token');
      if (
        !['at+jwt', 'application/at+jwt'].includes(tokenType ?? '') &&
        payload.typ !== 'Bearer' &&
        payload.token_use !== 'access'
      )
        throw new McpAuthError('invalid_token');
      if (payload.nonce !== undefined || payload.token_use === 'id' || payload.iat! > Date.now() / 1000 + 30)
        throw new McpAuthError('invalid_token');
      if (typeof payload.scope !== 'string' || !payload.scope.split(' ').includes(this.config.scope))
        throw new McpAuthError('insufficient_scope');
      const identity = payload[this.config.identityClaim];
      if (typeof identity !== 'string' || !identity.trim() || identity.length > 200)
        throw new McpAuthError('invalid_token');
      const username = this.config.usernameToLowercase ? identity.toLowerCase() : identity;
      if (
        !this.config.identityBindings.some(
          binding => binding.issuer === payload.iss && binding.subject === payload.sub && binding.username === username
        )
      )
        throw new McpAuthError('invalid_token');
      const principal = await this.resolve(username, this.config.brand);
      assertReportingPrincipal(principal);
      if (principal.brand.name !== this.config.brand) throw new McpAuthError('invalid_token');
      return principal;
    } catch (error) {
      if (error instanceof McpAuthError) throw error;
      if (
        (error instanceof ReportingError && error.code === 'AUTHENTICATION_REQUIRED') ||
        error instanceof errors.JWTExpired ||
        error instanceof errors.JWTClaimValidationFailed ||
        error instanceof errors.JWTInvalid ||
        error instanceof errors.JWSInvalid ||
        error instanceof errors.JWSSignatureVerificationFailed ||
        error instanceof errors.JOSENotSupported ||
        error instanceof errors.JOSEAlgNotAllowed ||
        error instanceof errors.JWKSNoMatchingKey
      )
        throw new McpAuthError('invalid_token');
      // Identity storage and JWKS availability failures must remain retryable 503s.
      throw error;
    }
  }
}
