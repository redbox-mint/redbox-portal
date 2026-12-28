import type { FastifyRequest } from 'fastify';
import { requestContext, type AuthenticatedActor } from '../../http/context';
import { verifiedBrowser } from '../../http/fastify/observedIdentity';
import { prepareNativePage, sendPageResponse } from '../../http/fastify/pages';
import type { NativePolicy } from '../../http/fastify/policies';
import { sendLoginRedirect } from '../../http/fastify/responses';
import { renderPageShell } from '../../pages/rendering';
import type { PortalApplicationContext } from './application';
import type { McpControllerInput, McpNativeExports, McpVisibility } from './mcpContract';
import { mcpData } from './mcpData';
import type { PortalPages } from './pageHttpPlan';

type Show = McpNativeExports['showMcp'];
type Action = 'setup' | 'status';
export interface NativeMcpHttp {
  readonly input: McpControllerInput;
  observe(request: FastifyRequest, actor: AuthenticatedActor | undefined): void;
  visible(showMcp: Show, name: string): boolean;
  beforeActor(showMcp: Show, action: Action): NativePolicy;
  readonly afterAuth: NativePolicy;
}

interface Original {
  readonly brand?: string;
  readonly portal?: string;
  readonly sessionId: string;
  readonly actor?: Pick<AuthenticatedActor, 'id' | 'username'>;
  readonly authorization: boolean;
  readonly passportValid: boolean;
  readonly path?: string;
  readonly method: string;
}

function hasAuthorization(request: FastifyRequest) {
  return request.headers.authorization !== undefined ||
    request.raw.rawHeaders.some((header, index) => index % 2 === 0 && header.toLowerCase() === 'authorization');
}

function scope(request: FastifyRequest, root: string, action: Action) {
  const { brand, portal } = requestContext(request);
  const params = request.params;
  if (!brand.name || !/^[A-Za-z0-9_-]+$/.test(brand.name) || !/^[A-Za-z0-9_-]+$/.test(portal) ||
      !params || typeof params !== 'object' || Reflect.get(params, 'branding') !== brand.name ||
      Reflect.get(params, 'portal') !== portal) return;
  const base = root + '/' + brand.name + '/' + portal;
  const setup = base + '/admin/mcp';
  const path = setup + (action === 'status' ? '/status' : '');
  if (request.method !== 'GET' || request.raw.method !== 'GET' ||
      request.originalUrl.split('?', 1)[0] !== path || request.raw.url?.split('?', 1)[0] !== path) return;
  return { name: brand.name, brandId: brand.id, portal, setup, path, loginUrl: base + '/user/login' };
}

/** @internal Observations belong to one installation and one accepted request. */
export function mcpBrowserGuards(host: McpVisibility, root: string) {
  const visibility = Object.freeze<McpVisibility>({ enabled: host.enabled, signal: host.signal, brand: name => host.brand(name) });
  const original = new WeakMap<FastifyRequest, Original>();
  const pending = new WeakMap<FastifyRequest, Action>();
  const granted = new WeakMap<FastifyRequest, Action>();
  function observe(request: FastifyRequest, actor: AuthenticatedActor | undefined) {
    const session = request.session;
    if (!session || original.has(request)) return;
    original.set(request, {
      brand: session.branding, portal: session.portal, sessionId: session.sessionId,
      actor: actor && { id: actor.id, username: actor.username },
      passportValid: !!actor && session.get('authenticationVersion') === 6 && session.get('passport')?.user === actor.id,
      authorization: hasAuthorization(request), method: request.method, path: request.originalUrl.split('?', 1)[0],
    });
  }
  function visible(show: Show, name: string) {
    return host.enabled && !host.signal.aborted && show(visibility, name) === true;
  }
  function matches(request: FastifyRequest, saved: Original, name: string, portal: string) {
    const session = request.session;
    return saved.passportValid && saved.actor?.id && saved.actor.username && saved.sessionId && session?.sessionId === saved.sessionId &&
      session.get('authenticationVersion') === 6 && session.get('passport')?.user === saved.actor.id &&
      saved.brand === name && saved.portal === portal && session.branding === name && session.portal === portal &&
      !saved.authorization && !hasAuthorization(request);
  }
  function beforeActor(show: Show, action: Action): NativePolicy {
    return async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      pending.delete(request);
      granted.delete(request);
      if (host.signal.aborted) return reply.code(503).send();
      const target = scope(request, root, action);
      const saved = original.get(request);
      if (!target || (saved && (saved.method !== 'GET' || saved.path !== target.path))) return reply.code(404).send();
      try {
        if (!visible(show, target.name) || host.brand(target.name)?.id !== target.brandId) return reply.code(404).send();
      } catch {
        return reply.code(503).send();
      }
      if (!saved || saved.authorization || hasAuthorization(request)) return reply.code(403).send();
      if (!saved.actor) {
        request.session.set('redirUrl', target.setup);
        return sendLoginRedirect(request, reply, target.loginUrl);
      }
      if (!matches(request, saved, target.name, target.portal)) return reply.code(403).send();
      pending.set(request, action);
    };
  }
  function verified(request: FastifyRequest, action: Action | undefined) {
    const saved = original.get(request);
    if (!action || !saved?.actor || host.signal.aborted || !host.enabled) return;
    const target = scope(request, root, action);
    if (!target || target.path !== saved.path || !matches(request, saved, target.name, target.portal) ||
        !verifiedBrowser(request, saved.actor)) return;
    return { userId: saved.actor.id, brandId: target.brandId, loginUrl: target.loginUrl };
  }
  const afterAuth: NativePolicy = async (request, reply) => {
    const action = pending.get(request);
    pending.delete(request);
    granted.delete(request);
    if (host.signal.aborted) return reply.code(503).send();
    if (!action || !verified(request, action)) return reply.code(403).send();
    granted.set(request, action);
  };
  return { observe, visible, beforeActor, afterAuth,
    session: (request: FastifyRequest) => verified(request, granted.get(request)) };
}

export function createNativeMcpHttp(
  context: PortalApplicationContext,
  enabled: boolean,
  signal: AbortSignal,
  pages: () => Pick<PortalPages, 'rendering' | 'csrfToken'>,
  dispatchResource: McpControllerInput['dispatchResource']
): NativeMcpHttp {
  const data = mcpData(context, enabled, signal);
  const { session, ...guards } = mcpBrowserGuards(data, context.config.server.rootContext);
  const input = Object.freeze<McpControllerInput>({
    ...data, session, dispatchResource,
    async renderSetup(request, reply) {
      if (!session(request)) {
        reply.code(403).send();
        return;
      }
      const pageHost = pages();
      const page = await prepareNativePage(request, reply, pageHost.rendering, () => pageHost.csrfToken(request));
      page.locals.pageTitleKey = 'mcp-connect-title';
      page.locals.adminInitialStyles = true;
      const result = renderPageShell(page, 'admin/mcp-connect', page.t('mcp-connect-title'));
      sendPageResponse(request, reply, result);
    },
  });
  return Object.freeze({ ...guards, input });
}
