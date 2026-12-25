import assert from 'node:assert/strict';
import { once } from 'node:events';
import express, { type RequestHandler } from 'express';
import { resolveExtensions } from '../../src/extensions/resolution';
import type { ExtensionRoute, RedboxExtension } from '../../src/extensions/contract';
import { bindMcpHttp, mcpAudit, portalMcpHost } from '../../src/application/portal/mcpHttp';
import { mcpProvider, selectMcp, type McpHost } from '../../src/application/portal/mcpOwner';
import { createHttpPolicies } from '../../src/http/express/policies';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

function graph() {
  const access = ['nocache', 'brandingandportal', 'browseractor', 'checkauth'];
  const path = '/:branding/:portal/admin/mcp';
  const routes: ExtensionRoute[] = [
    { name: 'mcpSetup', path, handler: 'mcpSetup', access, method: 'get' },
    { name: 'mcpStatus', path: path + '/status', handler: 'mcpStatus', access, method: 'get' },
  ];
  for (const method of ['get', 'post', 'head', 'options', 'put', 'patch', 'delete'] as const)
    routes.push({ name: 'mcpResource_' + method, path: '/:branding/mcp', method, handler: 'mcpResource', access: 'public' });
  for (const method of ['get', 'options'] as const)
    routes.push({ name: 'mcpMetadata_' + method, method, path: '/.well-known/oauth-protected-resource/:branding/mcp',
      handler: 'mcpResource', access: 'public' });
  const inputs: McpHost[] = [];
  const handlers = ['mcpSetup', 'mcpStatus', 'mcpResource'].map(name => ({
    name, create(host: McpHost): RequestHandler {
      inputs.push(host);
      return async (req, res) => {
        if (name !== 'mcpResource') {
          res.json({ data: host.session(req), name });
          return;
        }
        let body = '';
        for await (const chunk of req) body += chunk;
        res.json({ method: req.method, body, parsed: req.body !== undefined, host: req.headers.host, url: req.url });
      };
    },
  }));
  const declaration: RedboxExtension = { apiVersion: 1, routes, handlers };
  const owner = { name: mcpProvider, root: '/installed', declaration };
  const entries = new Map([[mcpProvider, { showMcp: (host: McpHost, name: string) => {
    const mcp = host.brand(name)?.mcp as { enabled?: boolean; brand?: string } | undefined;
    return mcp?.enabled === true && mcp.brand === name;
  } }]]);
  return { owner, entries, inputs, resolve: () => resolveExtensions([owner]) };
}

describe('owned MCP boundary', () => {
  it('keeps registration offline and rejects malformed flags, incomplete registrations and aliases', () => {
    const { resolve, owner, entries, inputs } = graph();
    assert.equal(selectMcp(resolveExtensions([]), new Map(), 'true'), undefined);
    assert.equal(selectMcp(resolve(), entries, undefined)?.enabled, false);
    assert.equal(selectMcp(resolve(), entries, 'false')?.enabled, false);
    for (const value of ['', '1', 'TRUE', ' true']) assert.throws(() => selectMcp(resolve(), entries, value));
    assert.throws(() => selectMcp(resolve(), new Map(), 'true'));
    for (const path of ['/:tenant/mcp/', '/default/MCP', '/:a/:b/admin/:action', '/{*tail}', '/other']) {
      const alias: RedboxExtension = { apiVersion: 1,
        routes: [{ name: 'alias', path, method: 'get', handler: 'mcpResource', access: 'public' }] };
      assert.throws(() => selectMcp(resolveExtensions([owner, { name: 'other', root: '/', declaration: alias }]), entries, 'true'));
    }
    const broad: RedboxExtension = { apiVersion: 1,
      handlers: [{ name: 'other', create: () => (_req, res) => { res.end(); } }],
      routes: [{ name: 'other', path: '/:tenant/:portal/admin/:tool', method: 'get', handler: 'other', access: 'public' }] };
    assert.throws(() => selectMcp(resolveExtensions([owner, { name: 'other', root: '/', declaration: broad }]), entries, 'true'));
    const changed = resolve();
    for (const altered of [{ method: 'delete' }, { replaces: true }, { access: 'public' }, { path: '/alias' }]) {
      const alteredGraph = graph();
      const route = alteredGraph.owner.declaration.routes![0]!;
      Object.assign(route, altered);
      assert.throws(() => selectMcp(alteredGraph.resolve(), alteredGraph.entries, 'true'));
    }
    assert.throws(() => selectMcp({ ...changed, routes: changed.routes.slice(1) }, entries, 'true'));
    assert.throws(() => selectMcp({ ...changed, handlers: changed.handlers.slice(1) }, entries, 'true'));
    assert.equal(inputs.length, 0);
  });

  it('redacts transport events and ignores failing audit sinks', () => {
    const lines: string[] = [];
    mcpAudit({ info: (s: string) => { lines.push(s); } }, { event: 'mcp-auth', code: 'secret', userId: 'secret',
      durationMs: 2, token: 'secret', success: false });
    assert.deepEqual(JSON.parse(lines[0]!), { event: 'mcp-auth', channel: 'mcp', success: false, durationMs: 2 });
    mcpAudit({ info: () => { throw new Error('sink'); } }, { event: 'reporting' });
  });

  it('binds one host, keeps the resource raw, and enforces browser scope and path rules', async () => {
    const { resolve, entries, inputs } = graph();
    const plan = selectMcp(resolve(), entries, 'true')!;
    const stop = new AbortController();
    const policy = httpPolicyFixture();
    const settings = { mcp: { enabled: true, brand: 'default' } };
    const portal = {
      data: { reporting: { service: {} }, reference: {
        branding: { get: () => ({ getBrand: () => policy.brand }) },
        appConfigs: { get: () => ({ brandingAppConfigMap: { default: settings } }) },
      } },
      config: { server: { rootContext: '' }, recordtype: {
        rdmp: { reporting: { enabled: true }, labels: { namePlural: 'Plans' } }, hidden: {},
      }, reporting: { enabled: true } },
    } as unknown as Parameters<typeof portalMcpHost>[0];
    const host = portalMcpHost(portal, plan, stop.signal, () => { throw new Error('unexpected render'); });
    assert.deepEqual(host.labels, { rdmp: 'Plans' });
    assert.equal(host.brand('unknown'), undefined);
    const copy = host.brand('default')!.mcp;
    assert.notEqual(copy, settings.mcp);
    assert(Object.isFrozen(copy));
    settings.mcp.enabled = false;
    assert.deepEqual(host.brand('default')!.mcp, { enabled: false, brand: 'default' });
    const boundary = bindMcpHttp(plan, host, '');
    assert.equal(inputs.length, 3);
    assert(inputs.every(item => item === host));
    const app = express();
    const router = express.Router();
    app.use(router);
    boundary.mountPublic(router);
    let ordinary = 0;
    router.use(express.json(), (req, res, next) => {
      ordinary++;
      const authenticated = req.get('session') === 'yes';
      Object.assign(req, { isAuthenticated: () => authenticated, user: authenticated ? policy.actor : undefined,
        session: { branding: req.get('scope') || 'default', portal: 'portal', authenticationVersion: 6,
          passport: { user: policy.actor.id } } });
      next();
    });
    boundary.mountBrowser(router, createHttpPolicies(policy.input));
    router.post('/ordinary', (req, res) => { res.json(req.body); });
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert(address && typeof address === 'object');
      const origin = 'http://127.0.0.1:' + address.port;
      const get = (path: string, headers: Record<string, string> = {}) =>
        fetch(origin + path, { headers, redirect: 'manual' });
      const target = '/default/mcp';
      const headers = { 'content-type': 'application/json', authorization: 'Bearer sample' };
      const raw = await fetch(origin + target + '?v=1', { method: 'POST', headers, body: '{raw' });
      assert.deepEqual(await raw.json(), { method: 'POST', body: '{raw', parsed: false,
        host: new URL(origin).host, url: target + '?v=1' });
      for (const method of ['OPTIONS', 'HEAD', 'PUT', 'PATCH', 'DELETE'])
        assert.equal((await fetch(origin + target, { method })).status, 200);
      assert.equal((await get('/.well-known/oauth-protected-resource/default/mcp')).status, 200);
      for (const path of ['/default/MCP', '/default/mcp/', '/%64efault/mcp']) assert.equal((await get(path)).status, 404);
      assert.equal(ordinary, 0);
      assert.equal(policy.authenticate.callCount, 0);
      const parsed = await fetch(origin + '/ordinary', { method: 'POST', headers, body: '{"ok":true}' });
      assert.deepEqual(await parsed.json(), { ok: true });
      const setup = '/default/portal/admin/mcp';
      assert.equal((await get(setup)).status, 404);
      assert(!boundary.visible('default'));
      settings.mcp.enabled = true;
      assert(boundary.visible('default'));
      const guest = await get(setup + '?next=untrusted');
      assert.equal(guest.headers.get('location'), '/default/portal/user/login');
      assert.equal((await get(setup, headers)).status, 403);
      assert.equal((await get(setup, { session: 'yes', scope: 'other' })).status, 403);
      const session = { session: 'yes' };
      const ok = await get(setup + '/status', session);
      assert.deepEqual(await ok.json(), { name: 'mcpStatus', data: { userId: policy.actor.id,
        brandId: policy.brand.id, loginUrl: '/default/portal/user/login' } });
      policy.getRulesFromPath.returns([{}]);
      policy.canRead.returns(false);
      assert.equal((await get(setup, session)).status, 403);
      stop.abort();
      assert.equal((await get(target)).status, 503);
      assert(!boundary.visible('default'));
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
