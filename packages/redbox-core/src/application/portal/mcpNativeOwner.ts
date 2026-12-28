import { isDeepStrictEqual } from 'node:util';
import type { ExtensionProviderV2, resolveExtensionsV2 } from '../../extensions/v2';
import type { ControllerRegistration, HttpRouteDeclaration } from '../../http/contracts';
import type { BoundControllerFactory } from '../../http/controllers';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { nativeHttpTarget } from '../../http/fastify/targetNames';
import type { HttpRouteRegistry, RegisteredHttpRoute } from '../../http/fastify/registry';
import {
  coreRouteName, translateRoutePath, type RoutePrecedence, type RouteRegistration,
} from '../../http/fastify/routes';
import { mcpProvider } from './mcpOwner';
import type { McpControllerInput, McpNativeExports } from './mcpContract';

const controller = 'McpController';
const admin = '/:branding/:portal/admin/mcp';
const resource = '/:branding/mcp';
const metadata = '/.well-known/oauth-protected-resource/:branding/mcp';
const setupAccess = ['nocache', 'brandingandportal', 'browseractor', 'checkauth'] as const;
const access = { kind: 'policies', names: setupAccess } as const;
const expected: HttpRouteDeclaration[] = [
  { name: 'mcpSetup', method: 'get', path: admin, controller, action: 'setup', access },
  { name: 'mcpStatus', method: 'get', path: admin + '/status', controller, action: 'status', access },
];
for (const method of ['post', 'options', 'head', 'get', 'put', 'patch', 'delete'] as const)
  expected.push({ name: 'mcpResource_' + method, method, path: resource, controller, action: 'resource', access: { kind: 'public' } });
for (const method of ['get', 'options'] as const)
  expected.push({ name: 'mcpMetadata_' + method, method, path: metadata, controller, action: 'resource', access: { kind: 'public' } });

const reserved = new Set([controller, 'mcpResource', 'mcpMetadata', ...expected.map(route => route.name)]
  .map(name => name.toLowerCase()));
const owned = (name: string) => reserved.has(name.toLowerCase());
const deniedHead = (route: HttpRouteDeclaration) => route.method === 'get' && route.path !== resource;
const paths = [...new Set(expected.map(route => route.path))];

function check(condition: unknown): asserts condition {
  if (!condition) throw new TypeError('Invalid or conflicting native MCP ownership.');
}

// Reject accessors, hidden overrides and additional symbol fields as well as enumerable extras.
function exact(value: object, keys: readonly string[]) {
  check(Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === keys.length);
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(value, key);
    check(property?.enumerable && 'value' in property);
  }
}
function list<T>(value: readonly T[] | undefined, count: number): asserts value is readonly T[] {
  check(Array.isArray(value) && value.length === count && Reflect.ownKeys(value).length === count + 1);
  for (let i = 0; i < count; i++) {
    const item = Object.getOwnPropertyDescriptor(value, i);
    check(item?.enumerable && 'value' in item);
  }
}
function descriptor(provider: ExtensionProviderV2): ControllerRegistration {
  const source = provider.declaration;
  exact(source, ['apiVersion', 'controllers', 'routes']);
  check(source.apiVersion === 2);
  list(source.controllers, 1);
  const factory = source.controllers[0];
  exact(factory, ['name', 'actions', 'create']);
  list(factory.actions, 3);
  check(factory.name === controller && typeof factory.create === 'function' &&
    isDeepStrictEqual(factory.actions, ['setup', 'status', 'resource']));
  list(source.routes, expected.length);
  const names = new Set<string>();
  for (const route of source.routes) {
    exact(route, ['name', 'method', 'path', 'controller', 'action', 'access']);
    const original = expected.find(item => item.name === route.name);
    check(original && !names.has(route.name));
    exact(route.access, Object.keys(original.access));
    if (route.access.kind === 'policies') list(route.access.names, setupAccess.length);
    check(isDeepStrictEqual(route, original));
    names.add(route.name);
  }
  return factory;
}

function own(target: object, name: string): unknown {
  const property = Object.getOwnPropertyDescriptor(target, name);
  if (!property && !(name in target)) return;
  check(property && 'value' in property && typeof property.value === 'function');
  return property.value;
}
function validExports(value: Record<string, unknown>): value is Record<string, unknown> & McpNativeExports {
  return ['showMcp', 'bindMcpController', 'createMcpResource'].every(name => typeof value[name] === 'function');
}
function nativeExports(entry: Record<string, unknown>): McpNativeExports {
  const fallback = Object.getOwnPropertyDescriptor(entry, 'default');
  check(!fallback || 'value' in fallback);
  const target: unknown = fallback?.value;
  const exports: Record<string, unknown> = {};
  for (const name of ['registerRedboxExtensionV2', 'showMcp', 'bindMcpController', 'createMcpResource']) {
    const named = own(entry, name);
    const other = target && (typeof target === 'object' || typeof target === 'function') ? own(target, name) : undefined;
    check((named || other) && (!named || !other || named === other));
    exports[name] = named ?? other;
  }
  check(validExports(exports));
  return exports;
}

// Use the same expanded grammar as the router. Each MCP segment is either literal
// or an unconstrained capture. A suffix cannot consume a different fixed literal.
function intersects(template: string, target: string, prefix = false) {
  const parts = template.toLowerCase().split('/').slice(1);
  const fixed = target.split('/').slice(1);
  if (prefix && template === '/') return true;
  for (const [index, part] of parts.entries()) {
    const segment = fixed[index];
    if (!segment) return false;
    if (part.endsWith('*')) return segment.startsWith(':') || segment.startsWith(part.slice(0, -1));
    if (segment.startsWith(':')) continue;
    if (part.startsWith(':')) {
      const suffix = part.replace(/^:[a-z_][a-z0-9_]*/, '');
      if (segment.length <= suffix.length || !segment.endsWith(suffix)) return false;
    } else if (part !== segment) return false;
  }
  return prefix || parts.length === fixed.length;
}
function collision(path: string, prefix = false) {
  return translateRoutePath(path).some(item => paths.some(target => intersects(item.template ?? item.url, target, prefix)));
}
function foreign(provider: ExtensionProviderV2, installed: boolean) {
  const declaration = provider.declaration;
  for (const factory of declaration.controllers ?? []) check(!owned(factory.name));
  for (const route of declaration.routes ?? []) {
    check(!owned(route.name) && !owned(route.controller) && !owned(route.action));
    if (installed) check(!collision(route.path));
  }
  for (const hook of declaration.hooks ?? []) {
    check(!owned(hook.name));
    if (hook.scope.kind === 'routes') check(!hook.scope.names.some(owned));
  }
  for (const fallback of declaration.fallbacks ?? []) {
    check(!owned(fallback.name) && !owned(fallback.controller) && !owned(fallback.action));
    if (installed) check(!collision(fallback.prefix, true));
  }
}

export interface NativeMcpPlan extends Pick<McpNativeExports, 'showMcp' | 'createMcpResource'> {
  readonly enabled: boolean;
  readonly companion?: { readonly mount: string; readonly upgrade: string };
  readonly factory: ControllerRegistration;
  bind(input: McpControllerInput): BoundControllerFactory;
  verifies(provider: ExtensionProviderV2, binding: BoundControllerFactory): boolean;
}

export function selectNativeMcp(
  installed: { readonly providers: readonly ExtensionProviderV2[]; readonly entrypoints: ReadonlyMap<string, Record<string, unknown>> },
  enabled: boolean,
  options: { readonly pages: boolean; readonly companion?: { readonly route: string; readonly server: { readonly path: string } } }
): NativeMcpPlan | undefined {
  check(typeof enabled === 'boolean');
  for (const name of installed.entrypoints.keys())
    check(name === mcpProvider || name.toLowerCase() !== mcpProvider);
  const owners = installed.providers.filter(provider => provider.name === mcpProvider);
  for (const provider of installed.providers) {
    if (provider.name === mcpProvider) continue;
    check(provider.name.toLowerCase() !== mcpProvider);
    foreign(provider, owners.length > 0);
  }
  if (!owners.length) {
    check(!installed.entrypoints.has(mcpProvider));
    return;
  }
  const entry = installed.entrypoints.get(mcpProvider);
  check(owners.length === 1 && entry && (!enabled || options.pages));
  const owner = owners[0];
  const factory = descriptor(owner);
  const create = factory.create;
  const declaration = owner.declaration;
  const originals = [...(declaration.routes ?? [])];
  for (const provider of installed.providers) {
    if (provider === owner) continue;
    check(!(provider.declaration.controllers ?? []).some(other => other.create === create));
    check(installed.entrypoints.get(provider.name) !== entry);
  }
  const api = nativeExports(entry);
  const companion = options.companion && Object.freeze({
    mount: options.companion.route, upgrade: options.companion.server.path,
  });
  if (companion) {
    // Same literal grammar as CompanionUploads. Only the HTTP mount has a native
    // wildcard. The server path belongs to the admitted upgrade listener.
    for (const path of [companion.mount, companion.upgrade])
      check(/^(?:\/[A-Za-z0-9_-]+)+$/.test(path) && !collision(path));
  }
  let bound: BoundControllerFactory | undefined;
  return Object.freeze<NativeMcpPlan>({
    enabled, companion, factory, showMcp: api.showMcp, createMcpResource: api.createMcpResource,
    bind(input) {
      check(!bound);
      const binding = api.bindMcpController(factory, input);
      check(typeof binding === 'function' && binding.factory === factory);
      bound = binding;
      return binding;
    },
    verifies(provider, binding) {
      return provider === owner && owner.declaration === declaration && descriptor(owner) === factory &&
        originals.every((route, index) => route === declaration.routes?.[index]) && factory.create === create &&
        !!bound && binding === bound && binding.factory === factory;
    },
  });
}

// Express mounts the protocol before the portal. These are the concrete FM-002
// declarations whose parameter positions cross a protocol literal. Only these
// original registrations can take the non-MCP side of a precedence pair.
const crosses = [
  [resource, 'get', '/dynamic/:asset', 'DynamicAssetController', 'get'],
  [metadata, 'get', '/:branding/:portal/dynamic/:asset', 'DynamicAssetController', 'get'],
  [metadata, 'get', '/:branding/:portal/dashboard-view/:dashboardView', 'RecordController', 'renderDashboardView'],
  [metadata, 'get', '/:branding/:portal/dashboard/:recordType', 'RecordController', 'render'],
  [metadata, 'get', '/:branding/:portal/vocab/:vocabIdOrSlug', 'FormVocabularyController', 'get'],
  [metadata, 'post', '/:branding/:portal/action/:action', 'ActionController', 'callService'],
  [metadata, 'post', '/:branding/:portal/recordmeta/:recordType', 'RecordController', 'create'],
  [metadata, 'put', '/:branding/:portal/recordmeta/:oid', 'RecordController', 'update'],
] as const;

function coreCross({ declaration: route, provider }: RouteRegistration) {
  return provider === '@researchdatabox/redbox-core' && !route.replaces &&
    route.name === coreRouteName(route.method, route.path) &&
    crosses.find(([, method, path, factory, action]) => route.method === method && route.path === path &&
      route.controller === factory && route.action === action);
}

/** After API2 inheritance, before composeRoutes. No synthetic public declarations. */
export function qualifyNativeMcpRoutes(registrations: readonly RouteRegistration[]) {
  const precedence: RoutePrecedence[] = [];
  const selected = registrations.filter(row => row.provider === mcpProvider);
  const others = registrations.filter(row => row.provider !== mcpProvider);
  for (const row of others) {
    check(!owned(row.declaration.name) && !owned(row.declaration.controller));
    if (selected.length && collision(row.declaration.path)) check(coreCross(row));
  }
  if (!selected.length) return { registrations: others, precedence };
  check(selected.length === expected.length);
  // The brand "admin" yields a metadata path which also fits the setup pattern.
  // Preserve the protocol's literal prefix ahead of browser parameters.
  const order = [...expected.filter(route => route.path === metadata), ...expected.filter(route => route.path !== metadata)];
  const qualified = order.map(original => {
    const rows = selected.filter(row => row.declaration.name === original.name);
    check(rows.length === 1 && isDeepStrictEqual(rows[0].declaration, original));
    const row = rows[0];
    if (original.method !== 'get') return row;
    // Pairwise precedence uses expanded methods before duplicate removal.
    // Only the explicit resource HEAD can compete with a crossed asset HEAD.
    const head = deniedHead(original) ? { kind: 'deny' as const } : { kind: 'none' as const };
    return { ...row, declaration: { ...row.declaration, head } };
  });
  const before = (winner: string, over: string, reason: string) =>
    precedence.push({ name: 'mcp.' + winner + '.over.' + over, winner, over, reason });
  for (const [index, route] of order.entries()) {
    if (route.path === metadata)
      before(route.name, 'mcpSetup', 'The well-known metadata prefix takes priority over the setup pattern for brand admin.');
    for (const peer of order.slice(index + 1))
      if (route.path === peer.path)
        before(route.name, peer.name, 'Explicit protocol methods share one path. Resource HEAD is owned independently of GET.');
    for (const row of others) {
      const cross = coreCross(row);
      if (cross && cross[0] === route.path)
        before(route.name, row.declaration.name, 'The public MCP transport precedes this crossed portal parameter pattern.');
    }
  }
  return { registrations: [...qualified, ...others], precedence };
}

// Preserve the resolver's original binding objects across the host registration step.
const captured = new WeakMap<NativeMcpPlan, (snapshot: readonly RegisteredHttpRoute[]) => boolean>();
type Resolution = Awaited<ReturnType<typeof resolveExtensionsV2>>;
function nativePath(source: HttpRouteDeclaration, root: string) {
  const [path] = translateRoutePath(source.path);
  return { ...path, url: root + path.url, template: root + source.path };
}

interface CompanionBoundary {
  readonly mount: string;
  readonly owner: { reserves(target: string): boolean };
  readonly methods: Set<string>;
}
const companions = new WeakMap<HttpRouteRegistry, CompanionBoundary>();

/** Install before plugins. The static mount's wildcard otherwise wins native
 * lookup over /:branding/mcp. Only the matching Companion wildcard gets this
 * constraint. The host still checks the original URL and exact action binding. */
export function prepareNativeMcpCompanion(app: FastifyInstance, registry: HttpRouteRegistry) {
  const boundary = companions.get(registry);
  if (!boundary) return;
  const wildcard = boundary.mount + '/*';
  const constraints = Object.freeze({ redboxCompanion: 'ordinary' });
  const lookup = (url: string) => ({
    redboxCompanion: boundary.owner.reserves(url) ? 'reserved' : 'ordinary',
  });
  app.addConstraintStrategy({
    name: 'redboxCompanion',
    storage: () => new Map(),
    deriveConstraint: (request: { url?: string }) => {
      const original: unknown = Reflect.get(request, 'originalUrl');
      return lookup(typeof original === 'string' ? original : request.url ?? '/').redboxCompanion;
    },
    mustMatchWhenDerived: false,
  });
  return {
    lookup,
    // Called only after the sealed facade has rejected caller-defined constraints.
    constrain(options: Record<string, unknown>) {
      if (options.url !== wildcard) return;
      const methods = options.method;
      check(!options.constraints && options.exposeHeadRoute === false && Array.isArray(methods));
      check(methods.length === app.supportedMethods.length && app.supportedMethods.every(method => methods.includes(method)));
      options.constraints = constraints;
    },
    capture(options: RouteOptions) {
      if (options.url !== wildcard) return registry.capture(options);
      check(isDeepStrictEqual(options.constraints, constraints));
      const methods = Array.isArray(options.method) ? options.method : [options.method];
      for (const method of methods) {
        check(!boundary.methods.has(method));
        boundary.methods.add(method);
      }
      // The private namespace index tracks the complete mount, including its
      // reserved subpaths. Only the live Fastify router filters this wildcard.
      const index = { ...options, constraints: undefined };
      registry.capture(index);
      options.config = index.config;
      options.preHandler = index.preHandler;
    },
  };
}

/** The resolver copies route data, but retains factory, registration declaration
 * and binding.route identities. Check each boundary before exposing the plan. */
export function validateNativeMcp(
  plan: NativeMcpPlan | undefined, resolved: Resolution, bindings: readonly BoundControllerFactory[], root = '',
  owner?: { reserves(target: string): boolean }
): void {
  const owners = resolved.providers.filter(provider => provider.name === mcpProvider);
  for (const provider of resolved.providers)
    if (provider.name !== mcpProvider) foreign(provider, !!plan);
  const count = plan ? 1 : 0;
  check(owners.length === count);
  const bound = bindings.filter(binding => owned(binding.factory.name));
  check(bound.length === count);
  if (plan) check(plan.verifies(owners[0], bound[0]));
  for (const collection of [resolved.controllerRegistrations, resolved.controllerPlan.controllers]) {
    const factories = collection.filter(row => row.provider === mcpProvider || owned(row.declaration.name));
    check(factories.length === count);
    if (plan) check(factories[0].provider === mcpProvider && factories[0].declaration === plan.factory);
  }
  for (const { provider, declaration } of resolved.hookRegistrations)
    check(provider !== mcpProvider && !owned(declaration.name) &&
      (declaration.scope.kind !== 'routes' || !declaration.scope.names.some(owned)));
  for (const { provider, declaration } of resolved.fallbackRegistrations)
    check(provider !== mcpProvider && !owned(declaration.name) && !owned(declaration.controller) &&
      (!plan || !collision(declaration.prefix, true)));
  for (const row of resolved.fallbackPlan.routes)
    check(row.provider !== mcpProvider && !owned(row.declaration.name) && !owned(row.declaration.controller) &&
      (!plan || !collision(row.declaration.path, true)));
  const selected = (row: RouteRegistration) => row.provider === mcpProvider ||
    owned(row.declaration.name) || owned(row.declaration.controller);
  const registrations = resolved.routeRegistrations.filter(selected);
  const routes = resolved.routePlan.routes.filter(selected);
  const methods = resolved.routePlan.bindings.filter(binding => selected(binding.route));
  check(registrations.length === count * expected.length && routes.length === registrations.length &&
    methods.length === count * (expected.length + expected.filter(deniedHead).length));
  if (!plan) return;
  for (const binding of resolved.routePlan.bindings) {
    if (binding.kind === 'automatic-options') continue;
    check(resolved.routePlan.routes.includes(binding.route));
    if (!selected(binding.route) && paths.some(target =>
      intersects(binding.path.template ?? binding.path.url, root.toLowerCase() + target)))
      check(coreCross(binding.route));
  }
  for (const row of [...resolved.routeRegistrations, ...resolved.routePlan.routes])
    if (!selected(row) && collision(row.declaration.path)) check(coreCross(row));
  for (const original of expected) {
    const sources = registrations.filter(row => row.declaration.name === original.name);
    const matches = routes.filter(row => row.declaration.name === original.name);
    check(sources.length === 1 && matches.length === 1);
    const route = matches[0];
    const source = sources[0];
    const declaration = original.method === 'get'
      ? { ...original, head: { kind: deniedHead(original) ? 'deny' : 'none' } }
      : original;
    check(source.provider === mcpProvider && route.provider === mcpProvider && route.declaration === source.declaration &&
      isDeepStrictEqual(route.declaration, declaration) && !route.replaced && !route.aliasOf &&
      route.effectiveCsrf === undefined && source.effectiveCsrf === undefined &&
      !route.apiConfiguration && !route.allSource && !source.apiConfiguration && !source.allSource);
    const policies = original.access.kind === 'policies' ? setupAccess : [];
    check(isDeepStrictEqual(route.effectivePolicies, policies) &&
      (source.effectivePolicies === undefined || isDeepStrictEqual(source.effectivePolicies, policies)));
    const path = nativePath(original, root);
    check(isDeepStrictEqual(route.paths, [path]));
    const exact = methods.filter(binding => binding.route === route);
    check(exact.length === (deniedHead(original) ? 2 : 1));
    check(exact.every(binding => isDeepStrictEqual(binding.path, path)));
    check(exact.some(binding => binding.kind === 'action' && binding.method === original.method.toUpperCase()));
    if (deniedHead(original)) check(exact.some(binding => binding.kind === 'denied-head' && binding.method === 'HEAD'));
    // Reserved before installation, independently of the eventual native lookup.
    check(resolved.registry.protects(root + original.path.replace(':branding', 'tenant').replace(':portal', 'portal')));
  }
  const registry = resolved.registry;
  if (plan.companion) {
    check(owner && typeof owner.reserves === 'function');
    for (const prefix of [plan.companion.mount, plan.companion.upgrade]) {
      const path = root + prefix;
      check(registry.namespaces().some(row => row.kind === 'namespace' && row.path === path));
      // Raw protocol reservations also cover unmounted targets under a mounted host.
      check(!intersects(path, resource) && !intersects(path, metadata));
    }
    companions.set(registry, { mount: root + plan.companion.mount, owner, methods: new Set() });
  }
  captured.set(plan, snapshot => {
    if (!isDeepStrictEqual(snapshot, registry.snapshot()) || !methods.every(binding => registry.hasExactBinding(binding)))
      return false;
    const companion = companions.get(registry);
    if (!companion) return !plan.companion;
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
      if (!companion.methods.has(method)) return false;
    for (const path of [companion.mount, companion.mount + '/*']) {
      const rows = snapshot.filter(row => row.path === path);
      if (rows.length !== companion.methods.size || !rows.every(row => row.kind === 'native' &&
          companion.methods.has(row.method) && row.name === nativeHttpTarget(row.method, path))) return false;
    }
    return true;
  });
}

/** Called after the sealed host has captured all registrations. */
export function validateNativeMcpRegistry(
  plan: NativeMcpPlan | undefined, snapshot: readonly RegisteredHttpRoute[], root = ''
): void {
  const selected = snapshot.filter(entry => owned(entry.name));
  check(selected.length === (plan ? expected.length + expected.filter(deniedHead).length : 0));
  if (!plan) return;
  check(captured.get(plan)?.(snapshot));
  for (const route of expected) {
    const path = nativePath(route, root).url;
    for (const method of [route.method.toUpperCase(), ...(deniedHead(route) ? ['HEAD'] : [])]) {
      const matches = snapshot.filter(entry => entry.method === method && entry.path === path);
      check(matches.length === 1 && matches[0].name === route.name && matches[0].kind === 'declarative');
    }
  }
  for (const entry of snapshot) {
    if (entry.kind !== 'native') continue;
    // The exact paired native mount and constrained wildcard were proven above.
    if (plan.companion && entry.path === root + plan.companion.mount + '/*') continue;
    const template = entry.path.replace(/\/+$/, '').replace(/:[^/]+/g, ':param') || '/';
    for (const path of paths) check(!intersects(template, root.toLowerCase() + path));
  }
}
