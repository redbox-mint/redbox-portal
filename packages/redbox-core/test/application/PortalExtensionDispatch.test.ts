import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Router, type RequestHandler } from 'express';
import * as sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { ApplicationRuntime } from '../../src/application/Application';
import { createPortalApplication, type PortalApplicationOptions } from '../../src/application/portal/application';
import type { ExtensionRoute } from '../../src/extensions/contract';
import { ExpressHost } from '../../src/http/express/ExpressHost';
import { HttpIdentity } from '../../src/http/express/identity';
import { mountAuthenticationRoutes } from '../../src/http/express/login';
import { portalOwnedHttpRoutes } from '../../src/http/express/ownedRoutes';
import { bindHttpPolicies } from '../../src/http/express/policies';
import { mountResumableUploadRoutes } from '../../src/http/express/resumableUploads';

const oidc = '/user/begin_oidc';
const attach = '/:branding/:portal/record/:oid/attach/:attachId';
const owned = portalOwnedHttpRoutes({ server: { rootContext: '' }, companion: { enabled: false, route: '/companion' } });
function replace(method: 'get' | 'head', target: string, path = target): ExtensionRoute {
  const route = owned.find(row => row.method === method && row.path === target);
  assert(route);
  return { name: route.name, replaces: true, method, path, handler: method, access: [method + 'Policy'] };
}

async function installation(routes: ExtensionRoute[], run: (options: PortalApplicationOptions, events: string[]) => Promise<void>,
  rootContext = '') {
  const appPath = await mkdtemp(join(tmpdir(), 'portal-dispatch-'));
  try {
    const dir = join(appPath, 'node_modules/test-storage');
    await mkdir(dir, { recursive: true });
    await writeFile(join(appPath, 'package.json'), JSON.stringify({ dependencies: { 'test-storage': '1.0.0' } }));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ main: 'index.cjs', redbox: { extension: '.' } }));
    await writeFile(join(dir, 'index.cjs'), `
      exports.registerRedboxExtension = () => ({
        apiVersion: 1, config: { server: { rootContext: ${JSON.stringify(rootContext)} } },
        modules: [{ name: 'storage', create() { throw Error('no persistence'); } }],
        handlers: ['before','after','get','head'].map(name => ({
          name, requires: ['storage'], create() { throw Error('use bound handler'); }
        })),
        middleware: [
          { name: 'before', stage: 'beforeRoutes', handler: 'before' },
          { name: 'after', stage: 'afterRoutes', handler: 'after' }
        ],
        routes: ${JSON.stringify(routes)}
      });
      exports.inspectPrismaStagedStorage = exports.ensurePrismaStagedStorageIndexes = async () => [];
    `);
    const events: string[] = [];
    await run({
      appPath, log: nothingLogger, env: { REDBOX_SESSION_SECRET: 'offline-route-fixture-only'.repeat(2) },
      bindings: { handler: ({ declaration }) => () => (req, res, next) => {
        events.push(declaration.name);
        if (declaration.name === 'before' || declaration.name === 'after') return next();
        res.set('X-Owner', declaration.name).status(200).end();
      } },
    }, events);
  } finally {
    await rm(appPath, { recursive: true, force: true });
  }
}

async function dispatch(routes: ExtensionRoute[], check: (request: (
  method: string, path: string, deny?: boolean
) => Promise<{ status: number; owner: string | null; events: string[]; text: string }>) => Promise<void>, root = '') {
  await installation(routes, async (options, events) => {
    const portal = await createPortalApplication(options);
    const policy = (names: readonly string[]) => {
      const chain = Router({ mergeParams: true });
      const guard: RequestHandler = (req, res, next) => {
        events.push(names[0]);
        if (req.get('deny')) res.status(403).end();
        else next();
      };
      chain.use(...bindHttpPolicies(names.map(name => name.toLowerCase()), { getpolicy: guard, headpolicy: guard }));
      return chain;
    };
    // Use the real host and portal route preparation without acquiring storage or external identity providers.
    const runtime = new ApplicationRuntime({ config: {}, log: nothingLogger }, []);
    const host = new ExpressHost(runtime, {
      hostname: '127.0.0.1', port: 0, rootContext: portal.config.server.rootContext,
      prepare: async (router, server) => {
        router.use((req, _res, next) => { Reflect.set(req, 'session', {}); next(); });
        await portal.prepareExtensions('beforeRoutes', router, server, policy);
        mountAuthenticationRoutes(router, {
        recordSuccessfulLogin: async () => {},
          identity: sinon.createStubInstance(HttpIdentity),
          passport: { authenticate: sinon.stub().returns(((_req, res) => {
            res.set('X-Owner', 'core-login').end();
          }) satisfies RequestHandler) },
          defaultBrand: 'default', defaultPortal: 'portal', validContext: () => true,
          brandId: () => 'brand', postLoginPath: () => '/', audit: async () => {}, loginFailure: async () => {},
          csrf: (_req, _res, next) => next(),
        });
        mountResumableUploadRoutes(router, {
          policies: {}, policyConfiguration: { '*': true },
          csrf: { apiProtect: (_req, _res, next) => { events.push('upload-guard'); next(); } },
          uploads: { handle: async (_req, res) => { res.set('X-Owner', 'core-upload').end(); } },
        });
        await portal.prepareExtensions('afterRoutes', router, server, policy);
      },
    });
    try {
      await host.initialize();
      const address = host.address();
      assert(address);
      const url = 'http://127.0.0.1:' + address.port;
      const request = async (method: string, path: string, deny = false) => {
        events.length = 0;
        const response = await fetch(url + path, { method, headers: deny ? { deny: '1' } : {} });
        const text = await response.text();
        return { status: response.status, owner: response.headers.get('x-owner'), events: [...events], text };
      };
      for (const method of ['GET', 'HEAD']) {
        assert.equal((await request(method, '/healthz')).status, 200);
        assert.equal((await request(method, '/readyz')).status, 503);
      }
      assert.equal((await request('GET', root + oidc)).status, 503);
      assert.deepEqual(events, []);
      await host.activate();
      await check(request);
    } finally {
      await host.stop();
      await portal.application.stop();
      assert.equal(host.address(), null);
      assert.equal(host.status().ready, false);
    }
  }, root);
}

describe('Portal extension ownership and dispatch', function () {
  this.timeout(15000);
  for (const path of ['/healthz', '/readyz']) for (const method of ['get', 'head'] as const) {
    it('reserves ' + method + ' ' + path + ' including canonical aliases before handler binding', async () => {
      for (const alias of [path, path.toUpperCase() + '{}///']) {
        await installation([replace(method, path, alias)], async options => {
          const handler = sinon.stub();
          await assert.rejects(createPortalApplication({ ...options, bindings: { handler } }), /reserved host probe/);
          assert.equal(handler.callCount, 0);
        });
      }
    });
  }

  it('separates nested portal paths from host probes and retains ordinary implicit HEAD', async () => {
    const root = '/nested/site';
    await dispatch(['/healthz', '/readyz'].map((path, index) => ({
      name: 'custom' + index, path, method: 'get', handler: 'get', access: 'public',
    })), async request => {
      for (const path of ['/healthz', '/readyz']) {
        const get = await request('GET', path);
        assert.deepEqual(JSON.parse(get.text), path === '/healthz' ? { healthy: true } : { ready: true });
        assert.deepEqual(get.events, []);
        assert.deepEqual(await request('HEAD', path), { status: 200, owner: null, events: [], text: '' });
        for (const method of ['GET', 'HEAD']) assert.equal((await request(method, root + path)).owner, 'get');
      }
      assert.deepEqual((await request('GET', root + '/unowned')).events, ['before', 'after']);
    }, root);
  });

  it('skips the replacement GET policy and handler for separately owned HEAD operations', async () => {
    await dispatch([replace('get', oidc, '/USER/begin_oidc{}///'), replace('get', attach), replace('get', '/user/info')],
      async request => {
        assert.deepEqual(await request('HEAD', oidc + '/', true), { status: 405, owner: null, events: ['before'], text: '' });
        assert.equal((await request('GET', oidc, true)).status, 403);
        assert.deepEqual((await request('GET', oidc)).events, ['before', 'getPolicy', 'get']);
        assert.deepEqual((await request('HEAD', '/user/info')).events, ['before', 'getPolicy', 'get']);
        const upload = '/default/portal/record/one/attach/two';
        assert.equal((await request('GET', upload)).owner, 'get');
        assert.deepEqual((await request('HEAD', upload)).events, ['before', 'upload-guard']);
        assert.equal((await request('PATCH', upload)).owner, 'core-upload');
      });
  });

  it('keeps core GET when only HEAD is replaced', async () => {
    await dispatch([replace('head', oidc)], async request => {
      assert.equal((await request('GET', oidc)).owner, 'core-login');
      assert.equal((await request('HEAD', oidc)).owner, 'head');
    });
  });

  for (const reverse of [false, true]) it('honors both policies with HEAD declared ' + (reverse ? 'first' : 'last'), async () => {
    const pair = [replace('get', oidc), replace('head', oidc, '/USER/BEGIN_OIDC/')];
    await dispatch(reverse ? pair.reverse() : pair, async request => {
      assert.deepEqual((await request('HEAD', oidc)).events, ['before', 'headPolicy', 'head']);
      assert.equal((await request('HEAD', oidc, true)).status, 403);
      assert.deepEqual((await request('GET', oidc)).events, ['before', 'getPolicy', 'get']);
    });
  });
});
