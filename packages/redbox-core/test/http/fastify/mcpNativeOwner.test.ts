import assert from 'node:assert/strict';
import { METHODS, request, type IncomingMessage } from 'node:http';
import type { FastifyRequest, HTTPMethods } from 'fastify';
import { ApplicationRuntime } from '../../../dist/application';
import { FastifyHost } from '../../../dist/http/fastify/FastifyHost';
import { McpResourceOwner } from '../../../dist/http/fastify/mcpResourceOwner';
import type { HttpRouteRegistry } from '../../../dist/http/fastify/registry';
import { mcpProvider, parseMcpEnabled, setupAccess } from '../../../dist/application/portal/mcpOwner';
import {
  qualifyNativeMcpRoutes, selectNativeMcp, validateNativeMcp, validateNativeMcpRegistry,
} from '../../../dist/application/portal/mcpNativeOwner';
import type { McpControllerInput } from '../../../dist/application/portal/mcpContract';
import { resolveExtensionsV2, type ExtensionProviderV2 } from '../../../dist/extensions/v2';
import type { ControllerRegistration, HttpRouteDeclaration } from '../../../dist/http/contracts';
import { bindControllerFactory, defineController } from '../../../dist/http/controllers';
import { dynamicAssetRoutes } from '../../../dist/http/assetRoutes';
import { coreRouteName, createPortalRouter } from '../../../dist/http/fastify/routes';

function unused(): never { throw new Error('Unexpected host or SDK access'); }
function inputPorts(dispatchResource: McpControllerInput['dispatchResource']): McpControllerInput {
  return {
    enabled: dispatchResource !== unused, reportingEnabled: false, signal: new AbortController().signal, labels: {},
    get reporting(): never { return unused(); },
    resolvePrincipal: unused, oidcIds: unused, linkedAccounts: unused, brand: unused, audit: unused,
    session: unused, renderSetup: unused, dispatchResource,
  };
}
const input = inputPorts(unused);
const factory = defineController({
  name: 'McpController', actions: ['setup', 'status', 'resource'],
  create: (ports: McpControllerInput) => ({
    setup: () => 'setup', status: () => 'status', resource: ports === input ? () => 'resource' : ports.dispatchResource,
  }),
});
const entry = {
  registerRedboxExtensionV2: unused, showMcp: unused, createMcpResource: unused,
  bindMcpController(selected: ControllerRegistration, ports: McpControllerInput) {
    assert.equal(selected, factory);
    return bindControllerFactory(factory, ports);
  },
};
function matrix() {
  const controller = factory.name;
  const access = { kind: 'policies', names: setupAccess } as const;
  const path = '/:branding/:portal/admin/mcp';
  const rows: HttpRouteDeclaration[] = [
    { name: 'mcpSetup', method: 'get', path, controller, action: 'setup', access },
    { name: 'mcpStatus', method: 'get', path: path + '/status', controller, action: 'status', access },
  ];
  for (const method of ['get', 'head', 'post', 'options', 'put', 'delete', 'patch'] as const)
    rows.push({ method, path: '/:branding/mcp', name: 'mcpResource_' + method,
      controller, action: 'resource', access: { kind: 'public' } });
  for (const method of ['options', 'get'] as const)
    rows.push({ method, path: '/.well-known/oauth-protected-resource/:branding/mcp',
      name: 'mcpMetadata_' + method, controller, action: 'resource', access: { kind: 'public' } });
  return rows;
}
function owner(routes = matrix()): ExtensionProviderV2 {
  return { name: mcpProvider, root: '/provider', declaration: { apiVersion: 2, controllers: [factory], routes } };
}
function installed(providers = [owner()], exports: Record<string, unknown> = entry) {
  return { providers, entrypoints: new Map([[mcpProvider, exports]]) };
}
const disabled = (source: ReturnType<typeof installed>) => selectNativeMcp(source, false, { pages: false });

describe('Native MCP qualification', () => {
  it('parses the flag independently of installation and keeps disabled ownership', () => {
    assert.equal(parseMcpEnabled(undefined), false);
    assert.equal(parseMcpEnabled('false'), false);
    assert.equal(parseMcpEnabled('true'), true);
    for (const flag of [true, false, null, 1, '', 'TRUE', ' true']) assert.throws(() => parseMcpEnabled(flag));
    assert.equal(selectNativeMcp({ providers: [], entrypoints: new Map() }, true, { pages: false }), undefined);
    assert.throws(() => disabled(installed([])));
    assert.throws(() => disabled({ providers: [owner()], entrypoints: new Map() }));
    assert.throws(() => disabled(installed([owner(), owner()])));
    assert.throws(() => selectNativeMcp(installed(), true, { pages: false }));
    assert.equal(selectNativeMcp(installed(), true, { pages: true })?.enabled, true);
    assert.equal(disabled(installed([owner()], { default: entry }))?.enabled, false);
  });

  it('rejects hidden fields, ambiguous exports and substituted factories before construction', () => {
    let read = false;
    const accessor = Object.defineProperty({ ...entry }, 'showMcp', { get() { read = true; return unused; } });
    for (const exports of [accessor, { ...entry, createMcpResource: null },
      { ...entry, default: { ...entry, showMcp: () => true } }])
      assert.throws(() => disabled(installed([owner()], exports)));
    assert.equal(read, false);
    const provider = owner();
    Object.defineProperty(provider.declaration, 'hooks', { value: [] });
    assert.throws(() => disabled(installed([provider])));
    const plan = disabled(installed([owner()], {
      ...entry, bindMcpController: () => bindControllerFactory({ ...factory }, input),
    }));
    assert.ok(plan);
    assert.throws(() => plan.bind(input));
  });

  it('requires all and only the exact independent routes and policy chain', () => {
    const routes = matrix();
    for (const rows of [routes.slice(1), [...routes, routes[0]], [routes[1], ...routes.slice(1)]])
      assert.throws(() => disabled(installed([owner(rows)])));
    for (const change of [{ csrf: false }, { replaces: true }, { access: { kind: 'public' } },
      { action: 'status' }, { path: '/tenant/portal/admin/mcp' }] as const)
      assert.throws(() => disabled(installed([owner([{ ...routes[0], ...change }, ...routes.slice(1)])])));
  });

  it('reserves intersecting foreign declarations, hook targets and configured prefixes', () => {
    function withOther(extra: Partial<ExtensionProviderV2['declaration']>) {
      return installed([owner(), { name: 'other', root: '/other', declaration: { apiVersion: 2, ...extra } }]);
    }
    const row = { ...matrix()[0], name: 'different', controller: 'Other', action: 'read' };
    for (const path of ['/Acme/MCP/', '/:name/:target', '/:name{/:target}', '/:name.css/mcp',
      '/tenant/*tail', '/.well-known/oauth-protected-resource/test/mcp', '/a/b/admin/mcp/status'])
      assert.throws(() => disabled(withOther({ routes: [{ ...row, path }] })));
    assert.ok(disabled(withOther({ routes: [{ ...row, path: '/dynamic/:asset.css' }] })));
    assert.throws(() => disabled(withOther({ hooks: [{ name: 'observe', stage: 'onResponse',
      scope: { kind: 'routes', names: ['mcpStatus'] }, observe: unused }] })));
    assert.throws(() => disabled(withOther({ fallbacks: [{ name: 'fallback', prefix: '/tenant',
      controller: 'Other', action: 'read', access: { kind: 'public' } }] })));
    assert.throws(() => selectNativeMcp(installed(), false, {
      pages: false, companion: { route: '/tenant/mcp', server: { path: '/internal/companion/server' } },
    }));
  });

  it('allows the original dynamic asset cross only under its core identity', () => {
    const rows = matrix().map(declaration => ({ provider: mcpProvider, declaration }));
    const path = '/dynamic/:asset';
    const asset = { provider: '@researchdatabox/redbox-core', declaration: {
      method: 'get', path, name: coreRouteName('get', path), controller: 'DynamicAssetController',
      action: 'get', access: { kind: 'public' },
    } } as const;
    const result = qualifyNativeMcpRoutes([asset, ...rows]);
    assert.equal(result.precedence.filter(edge => edge.over === asset.declaration.name).length, 7);
    assert.throws(() => qualifyNativeMcpRoutes([{ ...asset, provider: 'other' }, ...rows]));
  });

  for (const rootContext of ['', '/portal']) it('verifies the assembled router at ' + (rootContext || '/'), async () => {
    const source = installed();
    const plan = disabled(source);
    assert.ok(plan);
    const asset = defineController({
      name: 'DynamicAssetController', actions: ['get'], create: (_input: null) => ({ get: () => 'asset' }),
    });
    const core: ExtensionProviderV2 = {
      name: 'core', root: '/core', declaration: { apiVersion: 2, controllers: [asset] },
    };
    const bindings = [plan.bind(input), bindControllerFactory(asset, null)];
    assert.throws(() => plan.bind(input));
    const dynamic = dynamicAssetRoutes.find(route => route.path === '/dynamic/:asset');
    assert.ok(dynamic);
    const assetName = coreRouteName(dynamic.method, dynamic.path);
    const resolved = await resolveExtensionsV2([core, ...source.providers], {
      coreRoutes: [{
        provider: '@researchdatabox/redbox-core',
        declaration: { ...dynamic, name: assetName, access: { kind: 'policies', names: setupAccess } },
        effectivePolicies: setupAccess, effectiveCsrf: 'none',
      }],
      bindings, routing: { rootContext, policyNames: setupAccess, legacyOrder: true },
    });
    validateNativeMcp(plan, resolved, bindings, rootContext);
    assert.throws(() => validateNativeMcp(plan, resolved, [bindControllerFactory(factory, input)], rootContext));
    assert.throws(() => validateNativeMcp(plan, { ...resolved,
      routeRegistrations: resolved.routeRegistrations.map(row => ({ ...row, declaration: { ...row.declaration } })),
    }, bindings, rootContext));
    const app = createPortalRouter({ exposeHeadRoutes: false });
    try {
      resolved.registry.bindPipeline({ afterAuthentication: async () => {}, beforeAction: async () => {} });
      app.addHook('onRoute', options => resolved.registry.capture(options));
      const winners: string[] = [];
      resolved.routePlan.install(app, resolved.controllerPlan.instantiate(), async binding => {
        winners.push(binding.route.declaration.name);
      });
      await app.ready();
      const snapshot = resolved.registry.snapshot();
      validateNativeMcpRegistry(plan, snapshot, rootContext);
      assert.throws(() => validateNativeMcpRegistry(plan, [...snapshot, ...snapshot], rootContext));
      for (const path of ['/a/b/admin/mcp', '/a/b/admin/mcp/status', '/.well-known/oauth-protected-resource/a/mcp'])
        assert.equal((await app.inject({ method: 'HEAD', url: rootContext + path })).statusCode, 405);
      assert.equal((await app.inject({
        method: 'GET', url: rootContext + '/.well-known/oauth-protected-resource/admin/mcp',
      })).body, 'resource');
      winners.length = 0;
      for (const method of ['GET', 'HEAD'] as const) {
        const winner = 'mcpResource_' + method.toLowerCase();
        const edge = resolved.routePlan.overlaps.find(row =>
          row.precedence?.winner === winner && row.precedence.over === assetName);
        assert.ok(edge);
        assert.equal(edge.witness, rootContext + '/dynamic/mcp');
        assert.deepEqual(edge.first === winner ? edge.firstMethods : edge.secondMethods, [method]);
        for (const path of ['/dynamic/mcp', '/Dynamic/McP/']) {
          const response = await app.inject({ method, url: rootContext + path });
          assert.equal(response.statusCode, 200);
          assert.equal(response.body, method === 'HEAD' ? '' : 'resource');
          assert.deepEqual(winners.splice(0), [winner]);
        }
        for (const path of ['/dynamic/other', '/dynamic/mcp.js', '/dynamic/mcp.css', '/dynamic/mcp-extra']) {
          const response = await app.inject({ method, url: rootContext + path });
          assert.equal(response.statusCode, 200);
          assert.equal(response.body, method === 'HEAD' ? '' : 'asset');
          assert.deepEqual(winners.splice(0), [assetName]);
        }
      }
      assert.equal((await app.inject({ method: 'HEAD', url: rootContext + '/a/mcp' })).statusCode, 200);
      assert.equal((await app.inject({ method: 'OPTIONS', url: rootContext + '/a/mcp' })).body, 'resource');
    } finally {
      await app.close();
    }
  });

  it('accepts literal Companion mounts while refusing actual HTTP and upgrade collisions', () => {
    for (const path of ['/companion', '/imports', '/imports/uppy', '/tenant/mcp/files']) {
      const companion = { route: path, server: { path } };
      assert.ok(selectNativeMcp(installed(), false, { pages: false, companion }));
    }
    for (const path of ['/tenant/mcp', '/OTHER/MCP', '/a/b/admin/mcp', '/a/b/admin/mcp/status',
      '/.well-known/oauth-protected-resource/tenant/mcp', '/tenant/:name', '/tenant/*', '/']) {
      for (const companion of [{ route: path, server: { path: '/companion' } },
        { route: '/companion', server: { path } }])
        assert.throws(() => selectNativeMcp(installed(), true, { pages: true, companion }));
    }
  });

  for (const root of ['', '/portal']) it('keeps Companion behind MCP at ' + (root || '/'), async function () {
    this.timeout(10000);
    const source = installed();
    const companion = { route: '/companion', server: { path: '/companion' } };
    const plan = selectNativeMcp(source, true, { pages: true, companion });
    assert.ok(plan);
    class Owner extends McpResourceOwner {
      override reserves(target: string) {
        return super.reserves(target) || [root + '/companion/site/admin/mcp', root + '/companion/site/admin/mcp/status'].includes(target);
      }
      override owns(req: FastifyRequest, registry: HttpRouteRegistry) {
        const name = registry.selectedBinding(req)?.route.declaration.name;
        if (req.method === 'GET' && (name === 'mcpSetup' || name === 'mcpStatus')) return false;
        return super.owns(req, registry);
      }
    }
    const owner = new Owner();
    const ports = inputPorts(owner.dispatchResource);
    const bindings = [plan.bind(ports)];
    const resolved = await resolveExtensionsV2(source.providers, {
      bindings, routing: { rootContext: root, policyNames: setupAccess, legacyOrder: true },
      namespaceConfiguration: { companion },
    });
    const { registry, controllerPlan, routePlan } = resolved;
    assert.throws(() => validateNativeMcp(plan, resolved, bindings, root));
    validateNativeMcp(plan, resolved, bindings, root, owner);
    const listeners: string[] = [];
    const received: string[] = [];
    const runtime = new ApplicationRuntime({ config: {}, log: { warn() {} } }, []);
    const host = new FastifyHost(runtime, {
      hostname: '127.0.0.1', port: 0, routeRegistry: registry,
      async prepare(server, listener) {
        listener.prependListener('request', (req: IncomingMessage) => { listeners.push(req.url ?? ''); });
        const instances = controllerPlan.instantiate();
        owner.prepare(routePlan, controllerPlan, instances, async (raw, response, brand) => {
          received.push(brand + ':' + raw.method);
          response.end('protocol');
        }, ports.signal, root, factory);
        registry.bindPipeline({ async afterAuthentication() {}, async beforeAction() {} });
        // Same literal, wildcard, supported methods and registration order as prepareCompanionRoutes.
        for (const url of [root + '/companion', root + '/companion/*']) {
          const method = [...server.supportedMethods];
          assert.ok(method.every((verb): verb is HTTPMethods => METHODS.includes(verb) || verb === 'QUERY'));
          server.route({ method, url, exposeHeadRoute: false, handler: async () => 'companion' });
        }
        routePlan.install(server, instances, async () => {});
      },
    }, undefined, owner);
    async function send(path: string, method = 'GET') {
      const address = host.address();
      assert.ok(address);
      return new Promise<{ status?: number; body: string }>((resolve, reject) => {
        const client = request({ hostname: '127.0.0.1', port: address.port, method, path: root + path, agent: false },
          response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.on('error', reject);
            response.on('end', () => resolve({ status: response.statusCode, body }));
          });
        client.on('error', reject);
        client.setTimeout(3000, () => client.destroy(new Error('Companion/MCP dispatch timeout')));
        client.end();
      });
    }
    try {
      await host.initialize();
      validateNativeMcpRegistry(plan, registry.snapshot(), root);
      await host.activate();
      for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        const result = await send('/companion/mcp', method);
        assert.equal(result.status, root ? 404 : 200, method);
        assert.deepEqual(received.splice(0), root ? [] : ['companion:' + method]);
      }
      assert.equal((await send('/companion/site/admin/mcp')).body, 'setup');
      assert.equal((await send('/companion/site/admin/mcp/status')).body, 'status');
      assert.equal((await send('/companion/mcp', 'TRACE')).status, 404);
      assert.equal((await send('/companion/MCP/')).status, 404);
      assert.deepEqual(listeners, []);
      for (const path of ['/companion', '/companion/url/get', '/companion/mcp/info', '/companion/mcp.js?x=/a/mcp'])
        for (const method of ['GET', 'POST']) {
          assert.equal((await send(path, method)).body, 'companion');
          assert.deepEqual(listeners.splice(0), [root + path]);
        }
    } finally {
      await host.stop();
    }
  });
});
