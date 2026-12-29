import type { Request, RequestHandler, Response, Router } from 'express';
import { firstValueFrom } from 'rxjs';
import { browserSession } from '../../http/express/actors';
import { httpAction } from '../../http/express/action';
import { bindHttpPolicies, requestContext } from '../../http/express/policies';
import { preparePage, type PagesHttpInput } from '../../http/express/pages';
import { getIdentityRepositories } from '../../persistence/runtime';
import type { RecordTypeConfig } from '../../config/recordtype.config';
import type { createPortalApplication } from './application';
import { setupAccess, type McpHost, type McpPlan } from './mcpOwner';

type Portal = Awaited<ReturnType<typeof createPortalApplication>>;
function snapshot(value: unknown): unknown {
  const copy = structuredClone(value);
  function freeze(item: unknown) {
    if (item && typeof item === 'object' && !Object.isFrozen(item)) {
      Object.freeze(item);
      for (const child of Object.values(item)) freeze(child);
    }
  }
  freeze(copy);
  return copy;
}

const brandPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
function base(req: Request, root: string) {
  const { brand, portal } = requestContext(req);
  if (!brand.name || !/^[A-Za-z0-9_-]+$/.test(brand.name) || !/^[A-Za-z0-9_-]+$/.test(portal))
    throw new Error('Invalid MCP browser scope.');
  return root + '/' + brand.name + '/' + portal;
}
export function mcpAudit(log: { info(message: string): unknown }, event: Record<string, unknown>) {
  try {
    const { event: name, success, durationMs } = event;
    if (name !== 'reporting' && name !== 'mcp-request' && name !== 'mcp-auth') return;
    log.info(JSON.stringify({ event: name, channel: 'mcp', success: success === true,
      durationMs: typeof durationMs === 'number' && Number.isSafeInteger(durationMs) && durationMs >= 0 ? durationMs : undefined }));
  } catch { /* Audit availability must not affect protocol responses. */ }
}

export function portalMcpHost(portal: Portal, plan: McpPlan, signal: AbortSignal,
  pages: () => PagesHttpInput): McpHost {
  const { data, config, owner } = portal;
  const ref = data.reference;
  const root = config.server.rootContext;
  const labels = Object.fromEntries(Object.entries(config.recordtype as RecordTypeConfig)
    .filter(([, type]) => type.reporting?.enabled === true)
    .map(([name, type]) => [name, type.labels?.namePlural || type.labels?.name || name]));
  return Object.freeze<McpHost>({
    signal, enabled: plan.enabled, reportingEnabled: config.reporting.enabled,
    labels: Object.freeze(labels), reporting: data.reporting.service,
    resolvePrincipal: (name, id) => data.reporting.resolvePrincipal(name, id),
    brand(name) {
      if (!brandPattern.test(name)) return;
      const brand = ref.branding.get().getBrand(name);
      const cache = ref.appConfigs.get().brandingAppConfigMap;
      if (brand?.name !== name || !brand.id || !Object.hasOwn(cache, name)) return;
      const settings = cache[name]!;
      return Object.freeze({ id: brand.id, name, mcp: snapshot(Reflect.get(settings, 'mcp')),
        mcpSetup: snapshot(Reflect.get(settings, 'mcpSetup')) });
    },
    async oidcIds(username) {
      const users = await getIdentityRepositories(owner).list('user', { username, type: 'oidc' }, { limit: 2 });
      return users.map(user => {
        if (user.username !== username || user.type !== 'oidc' || typeof user.id !== 'string' || !user.id)
          throw new Error('Invalid persisted MCP identity.');
        return user.id;
      });
    },
    async linkedAccounts(id) {
      const accounts = await firstValueFrom(data.users.get().getLinkedAccounts(id));
      return accounts.linkedAccounts.map(({ type, username }) => ({ type, username }));
    },
    session(req) {
      const { actor, brand, portal } = requestContext(req);
      if (!actor || !browserSession(req, actor) || req.session.branding !== brand.name || req.session.portal !== portal) return;
      return { userId: actor.id, brandId: brand.id, loginUrl: base(req, root) + '/user/login' };
    },
    async signIn(req, res) {
      const path = base(req, root);
      req.session.redirUrl = path + '/admin/mcp';
      res.redirect(path + '/user/login');
    },
    async renderSetup(req, res) {
      const { locals, t, render } = await preparePage(req, res, pages());
      const title = t('mcp-connect-title').trim();
      const site = t('default-title').trim() || 'Site';
      locals.title = title && title !== site ? title + ' | ' + site : site;
      locals.pageTitleKey = 'mcp-connect-title';
      locals.adminInitialStyles = true;
      const body = render('admin/mcp-connect');
      res.type('html').send(render('layout', { body }));
    },
    audit: event => mcpAudit(portal.log, event),
  });
}

function deny(res: Response, status: number) {
  if (res.headersSent) res.destroy();
  else res.set('Cache-Control', 'no-store').status(status).end();
}
function terminal(handler: RequestHandler): RequestHandler {
  return httpAction(async (req, res) => {
    try { await handler(req, res, () => deny(res, 503)); }
    catch { deny(res, 503); }
  });
}

export function bindMcpHttp(plan: McpPlan, host: McpHost, root: string) {
  const handlers = plan.create(host);
  const resource = terminal(handlers.mcpResource);
  const visible = (name: string) => host.enabled && !host.signal.aborted && plan.show(host, name);
  return {
    visible,
    mountPublic(router: Router) {
      // No subrouter prefix stripping. Only exact raw targets enter the SDK.
      for (const metadata of [false, true]) {
        const prefix = metadata ? '/.well-known/oauth-protected-resource/' : '/';
        const methods = metadata ? ['options', 'get'] as const :
          ['post', 'options', 'head', 'get', 'put', 'patch', 'delete'] as const;
        for (const method of methods) {
          const dispatch: RequestHandler = (req, res, next) => {
            const name = req.params.branding;
            if (root || typeof name !== 'string' || !brandPattern.test(name)) return deny(res, 404);
            const expected = prefix + name + '/mcp';
            if (req.method !== method.toUpperCase() ||
                req.originalUrl.split('?')[0] !== expected || req.url !== req.originalUrl) return deny(res, 404);
            if (host.signal.aborted) return deny(res, 503);
            if (!host.enabled) return deny(res, 404);
            res.set('Cache-Control', 'no-store');
            resource(req, res, next);
          };
          router[method](prefix + ':branding/mcp', dispatch);
        }
      }
    },
    mountBrowser(router: Router, policies: Readonly<Record<string, RequestHandler>>) {
      const [noCache, branding, actor, check] = bindHttpPolicies(setupAccess, policies);
      for (const status of [false, true]) {
        const suffix = '/admin/mcp' + (status ? '/status' : '');
        router.get('/:branding/:portal' + suffix, noCache!, branding!, httpAction(async (req, res, next) => {
          const scope = requestContext(req);
          if (host.signal.aborted) return deny(res, 503);
          if (req.method !== 'GET' || !scope.brand.name || scope.brand.name !== req.params.branding ||
              !/^[A-Za-z0-9_-]+$/.test(scope.portal) ||
              req.originalUrl.split('?')[0] !== base(req, root) + suffix || !visible(scope.brand.name)) return deny(res, 404);
          if (req.headers.authorization !== undefined) return deny(res, 403);
          if (!req.isAuthenticated?.()) return host.signIn(req, res);
          if (req.session.branding !== scope.brand.name || req.session.portal !== scope.portal) return deny(res, 403);
          next();
        }), actor!, check!, httpAction(async (req, res, next) => {
          if (!host.session(req)) return deny(res, 403);
          next();
        }), terminal(status ? handlers.mcpStatus : handlers.mcpSetup));
      }
    },
  };
}
