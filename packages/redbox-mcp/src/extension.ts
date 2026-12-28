import type {
  McpBrowserSession, McpControllerInput, McpNativeHost, McpResourceHandler, McpVisibility,
} from '@researchdatabox/redbox-core/dist/application/portal/mcpContract';
import type {
  ControllerAction, ControllerRegistration, HttpRouteDeclaration,
} from '@researchdatabox/redbox-core/dist/http/contracts';
import { bindControllerFactory, defineController, type BoundControllerFactory } from '@researchdatabox/redbox-core/dist/http/controllers';
import type { RedboxExtension, RedboxExtensionV2, RequestHandler, ExtensionRoute } from '@researchdatabox/redbox-core/extensions';
import { ReportingError, type ReportingApi, type ReportingPrincipal } from '@researchdatabox/redbox-core/dist/reporting/types';
import { assertReportingPrincipal, recordRoleNames } from '@researchdatabox/redbox-core/dist/reporting/authorization';
import { McpAuthenticator, McpAuthError } from './authenticator';
import { connectionSetup, hasMcpOidcIdentity, type IdentityAccess } from './readiness';
import { mcpBrandName, mcpSetup, parseMcpConfig } from './settings';
import { reportingMcpHttpHandler } from './transport';

const resourceMethods = ['post', 'options', 'head', 'get', 'put', 'patch', 'delete'] as const;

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
export function showMcp(host: McpVisibility, name: string): boolean {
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

function failure(code: ReportingError['code']) {
  const status = code === 'NOT_FOUND' ? 404 : code === 'AUTHENTICATION_REQUIRED' ? 401 : code === 'FORBIDDEN' ? 403 : 503;
  return { status, displayErrors: [{ code }] };
}

function reject(res: Response, code: ReportingError['code']) {
  const body = failure(code);
  res.status(body.status).json(body);
}

async function browserSetup(host: McpNativeHost, brand: McpBrand, session: McpBrowserSession, page: boolean) {
  if (!session.userId || session.brandId !== brand.id) throw new ReportingError('FORBIDDEN');
  const actor = await host.resolvePrincipal(brand.name, session.userId);
  assertReportingPrincipal(actor);
  if (actor.brand.id !== brand.id || actor.brand.name !== brand.name ||
      !recordRoleNames(actor.brand, actor.roles).some(name => name === 'Admin' || name === 'Librarians'))
    throw new ReportingError('FORBIDDEN');
  if (page) return;
  const identity = identityFor(host, brand);
  const data = await connectionSetup(identity, host.enabled, brand.mcp, brand.mcpSetup ?? mcpSetup,
    host.reportingEnabled, Object.keys(host.labels), actor, host.reporting, await hasMcpOidcIdentity(identity, actor));
  return { data: {
    ...data,
    recordTypeLabels: Object.fromEntries(data.recordTypes.map(name => [name, host.labels[name] || name])),
    institutionalLoginUrl: session.loginUrl,
  } };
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
      const result = await browserSetup(host, brand, session, page);
      if (!result) return await host.renderSetup(req, res);
      res.json(result);
    } catch (error) {
      if (res.headersSent) throw error;
      reject(res, error instanceof ReportingError ? error.code : 'UNAVAILABLE');
    }
  };
}

function resourceFor(host: McpNativeHost) {
  // Per application and brand. Only the verifier/JWKS cache survives a request.
  const cache = new Map<string, { key: string; handle: ReturnType<typeof reportingMcpHttpHandler> }>();
  host.signal.addEventListener('abort', () => cache.clear(), { once: true });
  return (name: unknown) => {
    if (host.signal.aborted) throw new ReportingError('UNAVAILABLE');
    const brand = selected(host, name);
    if (!brand) return;
    const parsed = parseMcpConfig(brand.mcp, brand.name, host.enabled);
    if (!parsed.success || host.reportingEnabled !== true) throw new ReportingError('UNAVAILABLE');
    const key = JSON.stringify([brand.id, parsed.data]);
    let entry = cache.get(brand.name);
    if (!entry || entry.key !== key) {
      const auth = new McpAuthenticator(parsed.data, identityFor(host, brand).resolve);
      entry = { key, handle: reportingMcpHttpHandler(parsed.data, host.reporting, auth, event => host.audit(event)) };
      cache.set(brand.name, entry);
    }
    return entry.handle;
  };
}

function resource(host: McpHost): RequestHandler {
  const resolve = resourceFor(host);
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const handle = resolve(req.params.branding);
      if (!handle) return reject(res, 'NOT_FOUND');
      await handle(req, res);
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
  for (const method of resourceMethods)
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

function nativeBrowser(host: McpControllerInput, page: boolean): ControllerAction {
  return async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const deny = (code: ReportingError['code']) => {
      const body = failure(code);
      reply.code(body.status).send(body);
    };
    try {
      if (host.signal.aborted) return deny('UNAVAILABLE');
      const params = request.params;
      const brand = selected(host, params && typeof params === 'object' && 'branding' in params ? params.branding : undefined);
      if (!brand || request.method !== 'GET') return deny('NOT_FOUND');
      if (request.headers.authorization !== undefined) return deny('FORBIDDEN');
      // Anonymous login is handled before browseractor by the host. A missing
      // session here is an inconsistent grant and must never start another login.
      const session = host.session(request);
      if (!session) return deny('FORBIDDEN');
      const result = await browserSetup(host, brand, session, page);
      if (host.signal.aborted) return deny('UNAVAILABLE');
      if (!result) return await host.renderSetup(request, reply);
      reply.send(result);
    } catch (error) {
      if (reply.sent) throw error;
      deny(error instanceof ReportingError ? error.code : 'UNAVAILABLE');
    }
  };
}

const controller = defineController({
  name: 'McpController',
  actions: ['setup', 'status', 'resource'],
  create: (host: McpControllerInput) => ({
    setup: nativeBrowser(host, true),
    status: nativeBrowser(host, false),
    resource: host.dispatchResource.bind(host),
  }),
});

export function bindMcpController(
  factory: ControllerRegistration,
  input: McpControllerInput
): BoundControllerFactory<Record<'setup' | 'status' | 'resource', ControllerAction>> {
  if (factory !== controller) throw new TypeError('MCP requires its own declared controller.');
  return bindControllerFactory(controller, input);
}

/** Core holds this handler outside the controller input. No SDK or verifier is
 * created until the admitted host dispatches a selected, configured brand. */
export function createMcpResource(host: McpNativeHost): McpResourceHandler {
  const resolve = resourceFor(host);
  return async (request, response, branding, track) => {
    if (response.destroyed || response.closed || response.writableEnded || request.aborted) return;
    response.setHeader('Cache-Control', 'no-store');
    const deny = (code: ReportingError['code']) => {
      const body = failure(code);
      response.writeHead(body.status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    try {
      if (host.signal.aborted) return deny('UNAVAILABLE');
      const original: unknown = Reflect.get(request, 'originalUrl');
      if (original !== undefined && original !== request.url) return deny('NOT_FOUND');
      const path = request.url?.split('?', 1)[0];
      const method = request.method;
      const metadata = path === '/.well-known/oauth-protected-resource/' + branding + '/mcp';
      const exact = metadata
        ? method === 'GET' || method === 'OPTIONS'
        : path === '/' + branding + '/mcp' && resourceMethods.some(item => item.toUpperCase() === method);
      if (!exact || !host.enabled) return deny('NOT_FOUND');
      if (typeof track !== 'function' || 'body' in request || request.readableDidRead)
        return deny('UNAVAILABLE');
      const handle = resolve(branding);
      if (!handle) return deny('NOT_FOUND');
      await handle(request, response, { track });
    } catch {
      if (response.destroyed || response.closed || response.writableEnded || request.aborted) return;
      if (response.headersSent) response.destroy();
      else deny('UNAVAILABLE');
    }
  };
}

export function registerRedboxExtensionV2(): RedboxExtensionV2 {
  const access = { kind: 'policies', names: ['nocache', 'brandingandportal', 'browseractor', 'checkauth'] } as const;
  const admin = '/:branding/:portal/admin/mcp';
  const routes: HttpRouteDeclaration[] = [
    { name: 'mcpSetup', method: 'get', path: admin, controller: controller.name, action: 'setup', access },
    { name: 'mcpStatus', method: 'get', path: admin + '/status', controller: controller.name, action: 'status', access },
  ];
  for (const method of resourceMethods)
    routes.push({ name: 'mcpResource_' + method, method, path: '/:branding/mcp',
      controller: controller.name, action: 'resource', access: { kind: 'public' } });
  for (const method of ['get', 'options'] as const)
    routes.push({ name: 'mcpMetadata_' + method, method, path: '/.well-known/oauth-protected-resource/:branding/mcp',
      controller: controller.name, action: 'resource', access: { kind: 'public' } });
  return { apiVersion: 2, controllers: [controller], routes };
}
