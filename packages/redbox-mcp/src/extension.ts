import type { RedboxExtension, RequestHandler, ExtensionRoute } from '@researchdatabox/redbox-core/extensions';
import { ReportingError, type ReportingApi, type ReportingPrincipal } from '@researchdatabox/redbox-core/dist/reporting/types';
import { assertReportingPrincipal, recordRoleNames } from '@researchdatabox/redbox-core/dist/reporting/authorization';
import { McpAuthenticator, McpAuthError } from './authenticator';
import { connectionSetup, hasMcpOidcIdentity, type IdentityAccess } from './readiness';
import { mcpBrandName, mcpSetup, parseMcpConfig } from './settings';
import { reportingMcpHttpHandler } from './transport';

type Request = Parameters<RequestHandler>[0];
type Response = Parameters<RequestHandler>[1];

export interface McpBrand {
  readonly id: string;
  readonly name: string;
  readonly mcp: unknown;
  readonly mcpSetup?: unknown;
}

export interface McpHost {
  readonly signal: AbortSignal;
  readonly enabled: boolean;
  readonly reportingEnabled: boolean;
  readonly reporting: ReportingApi;
  /** Only reporting-enabled record types, mapped to their public plural labels. */
  readonly labels: Readonly<Record<string, string>>;
  brand(name: string): McpBrand | undefined;
  resolvePrincipal(brand: string, userId: string): Promise<ReportingPrincipal>;
  /** Exact persisted OIDC username matches. Return up to two to detect ambiguity. */
  oidcIds(username: string): Promise<readonly string[]>;
  linkedAccounts: IdentityAccess['linkedAccounts'];
  /** Only a verified browser session after the host's brand, portal and path checks. */
  session(req: Request): { userId: string; brandId: string; loginUrl: string } | undefined;
  signIn(req: Request, res: Response): Promise<void>;
  renderSetup(req: Request, res: Response): Promise<void>;
  audit(event: Record<string, unknown>): void;
}

export function selected(host: Pick<McpHost, 'enabled' | 'brand'>, name: unknown) {
  if (host.enabled !== true || typeof name !== 'string' || !mcpBrandName.safeParse(name).success) return;
  const brand = host.brand(name);
  if (!brand?.id || brand.name !== name) return;
  const settings = brand.mcp;
  if (settings && typeof settings === 'object' && Reflect.get(settings, 'brand') === name &&
      Reflect.get(settings, 'enabled') === true) return brand;
}

/** The host still applies the sidebar's brand roles and path permissions. */
export function showMcp(host: McpHost, name: string): boolean {
  return !host.signal.aborted && !!selected(host, name);
}

export function identityFor(host: Pick<McpHost, 'linkedAccounts' | 'oidcIds' | 'resolvePrincipal'>, brand: McpBrand): IdentityAccess {
  return {
    linkedAccounts: id => host.linkedAccounts(id),
    async resolve(username, name) {
      if (name !== brand.name) throw new McpAuthError('invalid_token');
      const ids = await host.oidcIds(username);
      if (ids.length > 1) throw new Error('Ambiguous persisted OIDC identity');
      if (typeof ids[0] !== 'string' || !ids[0]) throw new McpAuthError('invalid_token');
      const principal = await host.resolvePrincipal(name, ids[0]);
      assertReportingPrincipal(principal);
      if (principal.brand.id !== brand.id || principal.brand.name !== name) throw new McpAuthError('invalid_token');
      return principal;
    },
  };
}

function reject(res: Response, code: ReportingError['code']) {
  const status = code === 'NOT_FOUND' ? 404 : code === 'AUTHENTICATION_REQUIRED' ? 401 : code === 'FORBIDDEN' ? 403 : 503;
  res.status(status).json({ status, displayErrors: [{ code }] });
}

function setup(host: McpHost, page: boolean): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (host.signal.aborted) return reject(res, 'UNAVAILABLE');
      const brand = selected(host, req.params.branding);
      if (!brand) return reject(res, 'NOT_FOUND');
      const session = host.session(req);
      if (!session) return await host.signIn(req, res);
      if (!session.userId || session.brandId !== brand.id) return reject(res, 'FORBIDDEN');
      const actor = await host.resolvePrincipal(brand.name, session.userId);
      assertReportingPrincipal(actor);
      if (actor.brand.id !== brand.id || actor.brand.name !== brand.name ||
          !recordRoleNames(actor.brand, actor.roles).some(name => name === 'Admin' || name === 'Librarians'))
        return reject(res, 'FORBIDDEN');
      if (page) return await host.renderSetup(req, res);
      const identity = identityFor(host, brand);
      const data = await connectionSetup(identity, host.enabled, brand.mcp, brand.mcpSetup ?? mcpSetup,
        host.reportingEnabled, Object.keys(host.labels), actor, host.reporting, await hasMcpOidcIdentity(identity, actor));
      res.json({ data: {
        ...data,
        recordTypeLabels: Object.fromEntries(data.recordTypes.map(name => [name, host.labels[name] || name])),
        institutionalLoginUrl: session.loginUrl,
      } });
    } catch (error) {
      if (res.headersSent) throw error;
      reject(res, error instanceof ReportingError ? error.code : 'UNAVAILABLE');
    }
  };
}

function resource(host: McpHost): RequestHandler {
  // Per application and brand. Only the verifier/JWKS cache survives a request.
  const cache = new Map<string, { key: string; handle: ReturnType<typeof reportingMcpHttpHandler> }>();
  host.signal.addEventListener('abort', () => cache.clear(), { once: true });
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (host.signal.aborted) return reject(res, 'UNAVAILABLE');
      const brand = selected(host, req.params.branding);
      if (!brand) return reject(res, 'NOT_FOUND');
      const parsed = parseMcpConfig(brand.mcp, brand.name, host.enabled);
      if (!parsed.success || host.reportingEnabled !== true) return reject(res, 'UNAVAILABLE');
      const key = JSON.stringify([brand.id, parsed.data]);
      let entry = cache.get(brand.name);
      if (!entry || entry.key !== key) {
        const auth = new McpAuthenticator(parsed.data, identityFor(host, brand).resolve);
        entry = { key, handle: reportingMcpHttpHandler(parsed.data, host.reporting, auth, event => host.audit(event)) };
        cache.set(brand.name, entry);
      }
      await entry.handle(req, res);
    } catch (error) {
      if (res.headersSent) throw error;
      reject(res, 'UNAVAILABLE');
    }
  };
}

export function registerRedboxExtension(): RedboxExtension {
  const access = ['nocache', 'brandingandportal', 'browseractor', 'checkauth'];
  const admin = '/:branding/:portal/admin/mcp';
  const routes: ExtensionRoute[] = [
    { name: 'mcpSetup', method: 'get', path: admin, handler: 'mcpSetup', access },
    { name: 'mcpStatus', method: 'get', path: admin + '/status', handler: 'mcpStatus', access },
  ];
  // Public here means no portal session policy. The transport authenticates each resource request itself.
  for (const method of ['post', 'options', 'head', 'get', 'put', 'patch', 'delete'] as const)
    routes.push({ name: 'mcpResource_' + method, method, path: '/:branding/mcp', handler: 'mcpResource', access: 'public' });
  for (const method of ['get', 'options'] as const)
    routes.push({ name: 'mcpMetadata_' + method, method, path: '/.well-known/oauth-protected-resource/:branding/mcp',
      handler: 'mcpResource', access: 'public' });
  return {
    apiVersion: 1,
    handlers: [
      { name: 'mcpSetup', create: (host: McpHost) => setup(host, true) },
      { name: 'mcpStatus', create: (host: McpHost) => setup(host, false) },
      { name: 'mcpResource', create: resource },
    ],
    routes,
  };
}
