import assert from 'node:assert/strict';
import { request, type IncomingMessage } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApplicationRuntime } from '../../../dist/application';
import type { McpResourceHandler } from '../../../dist/application/portal/mcpContract';
import { mcpProvider } from '../../../dist/application/portal/mcpOwner';
import type { ControllerRegistration } from '../../../dist/http/contracts';
import { FastifyHost } from '../../../dist/http/fastify/FastifyHost';
import { McpResourceOwner } from '../../../dist/http/fastify/mcpResourceOwner';
import { composeControllers } from '../../../dist/http/fastify/registration';
import { HttpRouteRegistry } from '../../../dist/http/fastify/registry';
import { composeRoutes, type RouteRegistration } from '../../../dist/http/fastify/routes';

const declarations: RouteRegistration[] = [];
for (const method of ['head', 'get', 'options', 'post', 'put', 'patch', 'delete'] as const) {
  for (const metadata of method === 'get' || method === 'options' ? [false, true] : [false]) {
    declarations.push({
      provider: mcpProvider,
      declaration: {
        method,
        name: (metadata ? 'mcpMetadata_' : 'mcpResource_') + method,
        path: (metadata ? '/.well-known/oauth-protected-resource' : '') + '/:branding/mcp',
        controller: 'McpController', action: 'resource', access: { kind: 'public' },
      },
    });
  }
}

const ordinaryPaths = [
  '/default/mcp/home', '/default/mcp/admin/mcp', '/a/mcp/file',
  '/dynamic/mcp.js', '/assets/mcp.css',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/another-service',
  '/.well-known/oauth-protected-resource/default/mcp/info',
];

async function fixture(handler: McpResourceHandler, root = '', silent = false) {
  const owner = new McpResourceOwner();
  const controller = new AbortController();
  const integrations: string[] = [];
  const calls = { actions: 0, ordinary: 0, sealed: 0, spent: 0 };
  const create = () => ({
    async resource(req: FastifyRequest, reply: FastifyReply) {
      calls.actions++;
      assert.throws(() => req.raw);
      assert.throws(() => reply.raw);
      assert.throws(() => reply.callNotFound());
      await assert.rejects(owner.dispatchResource(req, new Proxy(reply, {})));
      calls.sealed++;
      if (silent) return;
      await owner.dispatchResource(req, reply);
      await assert.rejects(owner.dispatchResource(req, reply));
      calls.spent++;
    },
  });
  const factory: ControllerRegistration = { name: 'McpController', actions: ['resource'], create };
  const plan = await composeRoutes(declarations, {
    rootContext: root, policyNames: [], legacyOrder: true,
    precedence: declarations.flatMap(({ declaration: a }, i) => declarations.slice(i + 1)
      .filter(({ declaration: b }) => a.path === b.path)
      .map(({ declaration: b }) => ({
        name: a.name + '.' + b.name, winner: a.name, over: b.name, reason: 'Explicit protocol verbs',
      }))),
  });
  const controllers = composeControllers([{ provider: mcpProvider, declaration: factory }],
    [Object.assign(create, { factory })], plan.routes.map(r => r.declaration));
  const registry = new HttpRouteRegistry(root, undefined, {}, plan.targets);
  const app = new ApplicationRuntime({ config: {}, log: { warn() {} } }, []);
  const host = new FastifyHost(app, {
    hostname: '127.0.0.1', port: 0, routeRegistry: registry,
    async prepare(server, listener) {
      listener.prependListener('request', (req: IncomingMessage) => { integrations.push(req.url ?? ''); });
      const instances = controllers.instantiate();
      const rejected = new McpResourceOwner();
      assert.throws(() => rejected.prepare(plan, controllers, instances, handler, controller.signal, root,
        { ...factory }), /Invalid MCP/);
      assert.throws(() => rejected.prepare(plan, { ...controllers, controllers: [
        { provider: 'foreign', declaration: factory },
      ] }, instances, handler, controller.signal, root, factory), /Invalid MCP/);
      assert.throws(() => rejected.prepare({ ...plan, bindings: plan.bindings.filter(b =>
        b.route.declaration.name !== 'mcpResource_post') }, controllers, instances, handler,
        controller.signal, root, factory), /Invalid MCP/);
      owner.prepare(plan, controllers, instances, handler, controller.signal, root, factory);
      assert.throws(() => owner.verify(registry), /Invalid MCP/);
      registry.bindPipeline({ async afterAuthentication() { calls.ordinary++; }, async beforeAction() {} });
      server.addHook('onRequest', async () => { calls.ordinary++; });
      server.get('/ordinary', async () => 'ordinary');
      for (const path of ordinaryPaths) {
        server.get(root + path, async () => 'ordinary GET');
        server.post(root + path, async req => {
          assert.deepEqual(req.body, { ordinary: true });
          return 'ordinary POST';
        });
      }
      plan.install(server, instances, async () => { calls.ordinary++; });
    },
  }, undefined, owner);
  await host.initialize();
  await host.activate();
  function send(path: string, method = 'GET', body = '{invalid-json') {
    return new Promise<{ status?: number; body: string; cache?: string }>((resolve, reject) => {
      const client = request({
        hostname: '127.0.0.1', port: host.address()!.port, path, method, agent: false,
        headers: { 'content-type': 'application/json' },
      }, response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { body += chunk; });
        response.on('error', reject);
        response.on('end', () => resolve({ status: response.statusCode, body, cache: response.headers['cache-control'] }));
      });
      client.on('error', reject);
      client.setTimeout(3000, () => client.destroy(new Error('Protocol request timeout')));
      client.end(method === 'POST' ? body : undefined);
    });
  }
  return { send, host, calls, controller, integrations };
}

describe('MCP early resource ownership', function () {
  this.timeout(10000);

  it('delivers unread bytes once through the prepared action and bypasses ordinary hooks', async () => {
    const { send, host, calls, controller, integrations } = await fixture(async (raw, response, brand) => {
      assert.equal(raw.readableDidRead, false);
      let body = '';
      for await (const chunk of raw) body += chunk;
      response.end(brand + body);
    });
    try {
      assert.deepEqual(await send('/Brand-1/mcp?x=1', 'POST'),
        { status: 200, body: 'Brand-1{invalid-json', cache: 'no-store' });
      for (const method of ['HEAD', 'GET', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'])
        assert.equal((await send('/Brand-1/mcp', method)).status, 200);
      for (const method of ['GET', 'OPTIONS'])
        assert.equal((await send('/.well-known/oauth-protected-resource/Brand-1/mcp', method)).status, 200);
      assert.deepEqual(calls, { actions: 9, ordinary: 0, sealed: 9, spent: 9 });
      assert.deepEqual(integrations, []);
      controller.abort();
      assert.equal((await send('/Brand-1/mcp')).status, 503);
      assert.equal(calls.actions, 9);
      assert.equal((await send('/ordinary')).body, 'ordinary');
      assert(calls.ordinary > 0);
    } finally {
      await host.stop();
    }
  });

  for (const root of ['', '/portal']) {
    it('preserves ordinary assets, portal and metadata siblings at ' + (root || '/'), async () => {
      const { send, host, calls, integrations } = await fixture(async () => assert.fail(), root);
      try {
        for (const path of ordinaryPaths) {
          for (const method of ['GET', 'POST']) {
            const target = root + path + '?next=/default/mcp';
            const before = calls.ordinary;
            const result = await send(target, method, '{"ordinary":true}');
            assert.equal(result.status, 200, target);
            assert.equal(result.body, 'ordinary ' + method, target);
            assert.equal(result.cache, undefined, target);
            assert(calls.ordinary > before, target);
            assert.deepEqual(integrations.splice(0), [target]);
          }
        }
        assert.equal(calls.actions, 0);
        const before = calls.ordinary;
        for (const path of ['/default/MCP/', '/default/%6dcp', '/.well-known/oauth-protected-resource/a/mcp']) {
          assert.equal((await send(root + path, 'POST')).status, 404);
        }
        assert.deepEqual(integrations, []);
        assert.equal(calls.ordinary, before);
        assert.equal(calls.actions, 0);
      } finally {
        await host.stop();
      }
    });
  }

  it('terminates variants, implicit metadata HEAD and unmatched methods before application hooks', async () => {
    const { send, host, calls, integrations } = await fixture(async () => assert.fail());
    try {
      for (const path of [
        '/a/MCP', '/a/mcp/', '/a/%6dcp', '/%61/mcp', '/a//mcp', '/_a/mcp', '/a%2fmcp',
        '/a/tmp/../mcp', '/.well-known/oauth-protected-resource/a/MCP/',
        '/.well-known/oauth-protected-resource/a/%6dcp', '/.well-known/oauth-protected-resource//a/mcp',
      ])
        assert.deepEqual(await send(path), { status: 404, body: '', cache: 'no-store' });
      assert.equal((await send('/a/mcp', 'TRACE')).status, 404);
      assert.equal((await send('/.well-known/oauth-protected-resource/a/mcp', 'HEAD')).status, 404);
      assert.equal(calls.actions + calls.ordinary, 0);
      assert.deepEqual(integrations, []);
    } finally {
      await host.stop();
    }
  });

  it('rejects mounted protocol targets and silent actions', async () => {
    for (const root of ['/portal', '']) {
      const { host, send, calls } = await fixture(async () => assert.fail(), root, true);
      try {
        assert.equal((await send(root + '/brand/mcp')).status, root ? 404 : 503);
        assert.equal(calls.ordinary, 0);
        assert.equal(calls.actions, root ? 0 : 1);
      } finally {
        await host.stop();
      }
    }
  });

  it('discards transport errors and pending headers before committing a terminal failure', async () => {
    const { host, send } = await fixture(async (_raw, response) => {
      response.setHeader('Cache-Control', 'public');
      response.statusMessage = 'private';
      throw new Error('private');
    });
    try {
      assert.deepEqual(await send('/a/mcp'), { status: 503, body: '', cache: 'no-store' });
    } finally {
      await host.stop();
    }
  });

  it('drains retained transport cleanup after the response finishes', async () => {
    const cleanup = Promise.withResolvers<void>();
    const { host, send } = await fixture(async (_raw, response, _brand, track) => {
      track(cleanup.promise);
      response.end('done');
    });
    try {
      assert.equal((await send('/a/mcp')).body, 'done');
      await assert.rejects(host.stop({ deadlineMs: 40 }), /deadline|timed out/i);
      cleanup.resolve();
      await host.stop();
    } finally {
      cleanup.resolve();
      await host.stop();
    }
  });
});
