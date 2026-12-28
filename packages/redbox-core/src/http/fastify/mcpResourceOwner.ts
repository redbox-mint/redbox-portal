import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ServerResponse } from 'node:http';
import type { McpResourceHandler } from '../../application/portal/mcpContract';
import { mcpProvider } from '../../application/portal/mcpOwner';
import { trackHttpRequestWork } from '../../middleware/requestLifetime';
import type { ControllerAction, ControllerRegistration } from '../contracts';
import type { ControllerComposition, ControllerInstances } from './registration';
import type { HttpRouteRegistry } from './registry';
import { requestPathname } from './router';
import { translateRoutePath, type RouteBinding, type RouteComposition } from './routes';

const metadata = '/.well-known/oauth-protected-resource';
const methods = ['post', 'options', 'head', 'get', 'put', 'patch', 'delete'];
const protocol = /^\/(?:\.well-known\/oauth-protected-resource\/)?([A-Za-z0-9][A-Za-z0-9._-]*)\/mcp$/;

function invalid(): never {
  throw new TypeError('Invalid MCP resource ownership');
}

function terminal(response: ServerResponse, status: 404 | 503) {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  for (const name of response.getHeaderNames()) response.removeHeader(name);
  response.statusCode = status;
  response.statusMessage = status === 404 ? 'Not Found' : 'Service Unavailable';
  response.setHeader('Cache-Control', 'no-store');
  response.end();
}

// These identity-only views cannot send, inspect the transport or callNotFound.
// Their targets are already sealed requestOwnership views, never Node objects.
function identity<T extends object>(view: T): T {
  return new Proxy(view, {
    get: invalid, set: invalid, defineProperty: invalid, deleteProperty: invalid,
    getOwnPropertyDescriptor: invalid, ownKeys: invalid, has: invalid,
    setPrototypeOf: invalid, preventExtensions: invalid,
  });
}

interface Prepared {
  readonly bindings: ReadonlySet<RouteBinding>;
  readonly action: ControllerAction;
  readonly handler: McpResourceHandler;
  readonly signal: AbortSignal;
  readonly root: string;
}

/** Per application, held only by composition and the sealed host. @internal */
export class McpResourceOwner {
  private prepared?: Prepared;
  private readonly grants = new WeakMap<FastifyRequest, { reply: FastifyReply; consume(): Promise<void> }>();

  readonly dispatchResource = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const grant = this.grants.get(request);
    if (!grant || grant.reply !== reply) invalid();
    this.grants.delete(request);
    await grant.consume();
  };

  prepare(
    routes: RouteComposition,
    controllers: ControllerComposition,
    instances: ControllerInstances,
    handler: McpResourceHandler,
    signal: AbortSignal,
    root: string,
    factory: ControllerRegistration
  ): void {
    if (this.prepared || typeof root !== 'string' || signal.aborted || typeof handler !== 'function' ||
        factory.name !== 'McpController' || factory.replaces) invalid();
    const selected = controllers.controllers.filter(c => c.declaration.name === factory.name);
    const actual = instances.controllers.filter(c => c.declaration.name === factory.name);
    if (selected.length !== 1 || actual.length !== 1 ||
        selected[0].provider !== mcpProvider || actual[0].provider !== mcpProvider ||
        selected[0].declaration !== factory || actual[0].declaration !== factory) invalid();
    const action = actual[0].actions.get('resource');
    if (!action) invalid();
    const bindings = new Set<RouteBinding>();
    for (const prefix of ['', metadata]) {
      const path = prefix + '/:branding/mcp';
      const url = root + translateRoutePath(path)[0].url;
      for (const method of prefix ? ['get', 'options'] : methods) {
        const name = (prefix ? 'mcpMetadata_' : 'mcpResource_') + method;
        const matches = routes.routes.filter(r => r.declaration.name === name);
        if (matches.length !== 1) invalid();
        const [route] = matches;
        const d = route.declaration;
        const owners = routes.bindings.filter(b => b.route === route && b.kind === 'action');
        const [binding] = owners;
        if (route.provider !== mcpProvider || route.aliasOf || route.replaced || route.effectivePolicies.length ||
            route.effectiveCsrf !== undefined || d.replaces || d.api || d.csrf !== undefined ||
            d.access.kind !== 'public' || d.controller !== factory.name || d.action !== 'resource' ||
            d.method !== method || d.path !== path || d.validation || instances.action(d) !== action ||
            owners.length !== 1 || binding.method !== method.toUpperCase() || route.paths.length !== 1 ||
            route.paths[0].url !== url || binding.path.url !== url) invalid();
        bindings.add(binding);
      }
    }
    if (bindings.size !== 9 || routes.bindings.some(binding => {
      const d = binding.route.declaration;
      return d.controller === factory.name && d.action === 'resource' && !bindings.has(binding) &&
        !((binding.kind === 'implicit-head' || binding.kind === 'denied-head') && binding.method === 'HEAD' &&
          d.name === 'mcpMetadata_get' && [...bindings].some(b => b.route === binding.route));
    })) invalid();
    this.prepared = { bindings, action, handler, signal, root };
  }

  verify(registry: HttpRouteRegistry): void {
    if (!this.prepared) invalid();
    for (const binding of this.prepared.bindings)
      if (!registry.hasExactBinding(binding)) invalid();
  }

  /** Reserve complete protocol targets only. A portal or file name can also contain "mcp".
   * Normalized aliases are for denial only. Dispatch still requires the untouched target. */
  reserves(target: string): boolean {
    const root = this.prepared?.root.toLowerCase();
    const path = requestPathname(target) ?? target.split('?')[0];
    const matches = (value: string) =>
      /^\/(?:\.well-known\/oauth-protected-resource\/)?[^/]+\/mcp\/?$/.test(value);
    const reserved = (value: string) => {
      const normalized = value.replaceAll('\\', '/').replace(/\/+/g, '/').toLowerCase();
      return matches(normalized) ||
        !!(root && normalized.startsWith(root + '/') && matches(normalized.slice(root.length)));
    };
    if (reserved(path)) return true;
    const decoded = path.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (reserved(decoded)) return true;
    const segments: string[] = [];
    for (const part of decoded.replaceAll('\\', '/').split('/')) {
      if (part === '..') segments.pop();
      else if (part && part !== '.') segments.push(part);
    }
    return reserved('/' + segments.join('/'));
  }

  owns(request: FastifyRequest, registry: HttpRouteRegistry): boolean {
    if (this.reserves(request.raw.url ?? '')) return true;
    const binding = registry.selectedBinding(request);
    if (!binding || binding.route.provider !== mcpProvider) return false;
    const target = binding.route.declaration;
    return target.action === 'resource' ||
      (request.method === 'HEAD' && (target.name === 'mcpSetup' || target.name === 'mcpStatus'));
  }

  async handle(
    request: FastifyRequest, reply: FastifyReply, requestView: FastifyRequest, replyView: FastifyReply,
    registry: HttpRouteRegistry, ready: () => boolean
  ): Promise<void> {
    const raw = request.raw;
    const response = reply.raw;
    const target = raw.url ?? '';
    const prepared = this.prepared;
    try {
      reply.hijack();
      const binding = registry.selectedBinding(request);
      const match = protocol.exec(target.split('?')[0]);
      if (!prepared || prepared.root || !binding || !prepared.bindings.has(binding) || !match ||
          binding.kind !== 'action' || binding.route.provider !== mcpProvider ||
          binding.route.declaration.access.kind !== 'public' || binding.route.effectivePolicies.length ||
          binding.route.effectiveCsrf !== undefined || binding.route.declaration.csrf !== undefined ||
          raw.method !== binding.method || target.includes('#') ||
          binding.route.declaration.path.replace(':branding', match[1]) !== match[0]) {
        return terminal(response, 404);
      }
      const available = () => ready() && !prepared.signal.aborted && !raw.aborted && !raw.destroyed &&
        !raw.readableDidRead && !raw.readableEnded && raw.readableFlowing === null &&
        request.body === undefined && !Object.hasOwn(raw, 'body') &&
        raw.listenerCount('data') === 0 && raw.listenerCount('readable') === 0 &&
        !response.destroyed && !response.headersSent && !response.writableEnded &&
        raw.url === target && request.originalUrl === target && raw.method === binding.method;
      if (!available()) return terminal(response, 503);
      response.setHeader('Cache-Control', 'no-store');
      const req = identity(requestView);
      const res = identity(replyView);
      let work: Promise<void> | undefined;
      this.grants.set(req, {
        reply: res,
        consume: () => {
          if (!available()) invalid();
          work = prepared.handler(raw, response, match[1], cleanup => {
            trackHttpRequestWork(request, cleanup);
          });
          trackHttpRequestWork(request, work);
          return work;
        },
      });
      try {
        await prepared.action(req, res);
        if (!work) invalid();
        await work;
        // Successful transport dispatch may hand off an active response stream.
        if (!response.headersSent && !response.writableEnded && !response.destroyed) terminal(response, 503);
      } finally {
        this.grants.delete(req);
      }
    } catch {
      terminal(response, 503);
    }
  }
}
