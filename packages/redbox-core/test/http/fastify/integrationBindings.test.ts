import { createNativeAdminGuards } from '../../../src/http/fastify/adminPolicies';
import { createNativeCsrf } from '../../../src/http/fastify/csrf';
import { request as httpRequest } from 'node:http';
import { GenerationUploadOwner } from '../../../src/http/fastify/generationUploadOwner';
import { createPortalRouter } from '../../../src/http/fastify/router';
import { composeControllers } from '../../../src/http/fastify/registration';
import { generationController } from '../../../src/http/controllers/MutationControllers';
import { bindControllerFactory } from '../../../src/http/controllers';
import Fastify, { type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import session from '@fastify/session';
import { resolveRequestActor, resolveRequestBrand, type AuthenticatedActor } from '../../../src/http/context';
import { BrandingModel } from '../../../src/model/storage/BrandingModel';
import { readRequest } from '../../../src/http/fastify/readActions';
import { assistancePrelude } from '../../../src/http/actions/queryAssistance';
import { authenticateIntegrationRequest, verifiedReporter } from '../../../src/http/fastify/integrations';
import { observeIntegrationSession } from '../../../src/http/fastify/observedIdentity';
import { bindGenerationUpload, receiveGenerationUpload } from '../../../src/http/fastify/generationUpload';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { generationLaunchRoutes } from '../../../src/http/mutationRoutes';
import { integrationDeclarations } from '../../../src/http/integrationRoutes';
import * as controllers from '../../../src/http/controllers/IntegrationControllers';
import { apiRouteRegistrations, composeRoutes, coreRouteName } from '../../../src/http/fastify/routes';
import { coreRoutePrecedence } from '../../../src/http/fastify/precedence';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { nativePolicyNames } from '../../../src/http/fastify/policies';

describe('FM-027 production integration scope and bindings', () => {
  it('binds 81 inventory identities once with their policies, actions and method reservations', async () => {
    const inventory = JSON.parse(
      readFileSync(
        path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/FM-002.inventory.json'),
        'utf8'
      )
    );
    const rows = inventory.routes.filter((row: { ownerTask: string }) => row.ownerTask === 'FM-027');
    assert.equal(rows.length, 81);
    assert.equal(integrationDeclarations.length, 81);
    const families = {
      brandingOperationRoutes: 26,
      figshareAdministrationRoutes: 20,
      vocabularyAdministrationRoutes: 11,
      formVocabularyRoutes: 8,
      figshareRecordRoutes: 6,
      vocabularyIntegrationRoutes: 4,
      integrationOperationRoutes: 4,
      reportingRoutes: 2,
    };
    for (const [name, count] of Object.entries(families))
      assert.equal(rows.filter((row: { source: { export: string } }) => row.source.export === name).length, count, name);
    const authenticated = ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth'];
    const deferred = inventory.routes.filter(
      (row: { kind: string; nativeBinding?: object }) => row.kind === 'api' && !row.nativeBinding
    );
    assert.deepEqual(deferred, []);
    const transferred = inventory.routes.filter((row: { kind: string; ownerTask: string }) =>
      row.kind === 'api' && ['FM-033', 'FM-034'].includes(row.ownerTask));
    assert.deepEqual(transferred.map((row: { ownerTask: string; method: string; path: string }) =>
      [row.ownerTask, row.method, row.path].join(' ')).sort(), [
      'FM-033 get /:branding/:portal/api/records/datastreams/:oid',
      'FM-033 get /:branding/:portal/api/records/datastreams/:oid/:datastreamId',
      'FM-034 post /:branding/:portal/api/records/datastreams/:oid',
      'FM-034 put /:branding/:portal/api/branding/draft/typeface/faces/:slot',
      'FM-034 post /:branding/:portal/api/branding/logo',
      'FM-034 post /:branding/:portal/api/branding/favicon',
    ].sort());
    const registrations = apiRouteRegistrations({
      declarations: integrationDeclarations,
      configuration: portalHttpPolicies(),
      provider: 'core',
    });
    const selected = new Set(registrations.map(item => item.declaration.name));
    assert.equal(selected.size, 81);
    assert.deepEqual([...selected].sort(), rows.map((row: { name: string }) => row.name).sort());
    const plan = await composeRoutes(registrations, {
      policyNames: nativePolicyNames,
      rootContext: '/portal',
      legacyOrder: true,
      precedence: coreRoutePrecedence.filter(item => selected.has(item.winner) && selected.has(item.over)),
    });
    assert.equal(plan.routes.length, 81);
    const factories = Object.values(controllers).filter(value => typeof value === 'object' && 'actions' in value);
    for (const row of rows) {
      const source = integrationDeclarations[row.nativeBinding.declaration.index];
      assert(source, row.name);
      assert.equal(row.nativeBinding.declaration.export, 'integrationDeclarations');
      assert.equal(coreRouteName(source.method, source.path), row.name);
      assert.deepEqual([source.method, source.path, source.controller, source.action],
        [row.method, row.original.path, row.controller, row.action], row.name);
      const matches = plan.routes.filter(item => item.declaration.name === row.name);
      assert.equal(matches.length, 1, row.name);
      const route = matches[0];
      assert.strictEqual(route.allSource ?? route.declaration.api, source);
      assert.equal(route.declaration.controller, row.controller);
      assert.equal(route.declaration.action, row.action);
      assert.deepEqual(route.effectivePolicies, row.access.effectivePolicies, row.name);
      assert.equal(route.effectiveCsrf, row.csrf.effective, row.name);
      const native = row.nativeBinding;
      assert.equal(native.count, 1);
      const family = row.source.export;
      const read = source.method === 'get';
      const api = source.path.includes('/api/');
      assert.equal(native.family.productionBinding, 'packages/redbox-core/src/application/portal/integrationHttpPlan.ts');
      assert.equal(native.declaration.file, 'packages/redbox-core/src/http/integrationRoutes.ts');
      assert.equal(native.migratedBy, 'FM-027');
      const privateAdmin = family === 'figshareRecordRoutes';
      assert.deepEqual(route.effectivePolicies, privateAdmin
        ? ['nocache', 'brandingandportal', 'browseractor', 'figshareadminsession', 'checkauth']
        : authenticated, row.name);
      const csrf = read ? 'none'
        : privateAdmin ? 'Origin and token required; protect before Passport session'
        : family === 'figshareAdministrationRoutes' && source.action === 'updateSource' ? 'protect'
        : api ? 'apiProtect' : 'protect';
      assert.equal(route.effectiveCsrf, csrf, row.name);
      if (family === 'reportingRoutes') assert.equal(route.effectiveCsrf, read ? 'none' : 'apiProtect');
      assert.equal(row.selectedFactory, source.controller);
      assert.equal(native.factory, source.controller);
      assert.equal(native.action, source.action);
      assert.deepEqual(native.effectivePolicies, route.effectivePolicies);
      assert.equal(native.effectiveCsrf, route.effectiveCsrf);
      assert.equal(native.family.file, 'packages/redbox-core/src/http/controllers/IntegrationControllers.ts');
      const matching = factories.filter(factory => factory.name === source.controller);
      assert.equal(matching.length, 1, row.name);
      assert.strictEqual(Reflect.get(controllers, native.family.export), matching[0]);
      assert.equal(matching[0].actions.filter(action => action === source.action).length, 1, row.name);
      for (const owner of [native.family, native.combined]) {
        assert.equal(owner.factory, source.controller);
        assert.equal(owner.action, source.action);
      }
      const bindings = plan.bindings.filter(binding => binding.route === route);
      assert(bindings.some(binding => binding.kind === 'action'), row.name);
      assert.equal(row.replacement.replaces, route.declaration.replaces ?? false);
      assert(row.replacementTargets.some((target: { method: string }) =>
        target.method === (row.method === 'all' ? 'get' : row.method)));
      for (const target of row.replacementTargets) {
        assert.equal(target.name, coreRouteName(target.method, source.path));
        const selectedMethod = bindings.filter(binding => binding.method === target.method.toUpperCase());
        assert.equal(selectedMethod.length, route.paths.length, target.name);
        const kind = source.method === 'get' && target.method === 'head'
          ? row.head.behavior === 'explicit-405' ? 'denied-head' : 'implicit-head'
          : 'action';
        assert(selectedMethod.every(binding => binding.kind === kind), target.name);
      }
      assert.deepEqual(row.replacementTargets.map((t: { method: string }) => t.method),
        read ? ['get', 'head'] : [source.method]);
      assert.equal(bindings.length, route.paths.length * (read ? 2 : 1));
      if (read) assert(bindings.some(binding => binding.kind === 'implicit-head'));
      assert.strictEqual(route.declaration.api, source);
    }
    const queue = plan.bindings.find(binding => binding.method === 'GET' &&
      binding.route.declaration.controller === 'webservice/FigshareAdminController' &&
      binding.route.declaration.action === 'queue');
    assert(queue);
    for (const [sessionMaxAgeMs, suffix, lifetime] of [
      [90000, '/other', 90000],
      [90000, '/records', 0],
      [0, '/records', 31536000000],
      [-1000, '/records', 31536000000],
    ] as const) {
      const app = Fastify();
      const guards = createNativeAdminGuards({
        rootContext: '/portal', portals: ['rdmp'], modelBytes: 16384,
        pathRules: { getRulesFromPath: () => null, canRead: () => false, canWrite: () => false },
        csrf: createNativeCsrf({ origins: ['https://portal.example.invalid'] }),
        sessionActor: () => undefined, adminId: () => undefined, figshareEnabled: () => true,
        userById: async () => null, translate: (_brand, _language, key) => key, diagnostic: () => {},
      }, { sessionMaxAgeMs, noCache: [suffix] });
      app.addHook('onRequest', async (_request, reply) => {
        reply.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
      });
      app.addHook('onRequest', guards.beforeParsing);
      app.addHook('preValidation', guards.beforeAuthentication);
      app.get('/portal/:branding/:portal/api/figshare-admin/records',
        { config: { redboxRoute: queue } }, async () => assert.fail('Unexpected panel admission'));
      try {
        const hidden = await app.inject('/portal/default/hidden/api/figshare-admin/records');
        assert.equal(hidden.statusCode, 404);
        assert.equal(hidden.body, '');
        assert.equal(hidden.headers['cache-control'], 'private, no-store');
        for (const name of ['pragma', 'expires', 'cross-origin-opener-policy'])
          assert.equal(hidden.headers[name], undefined);
        const start = Date.now();
        const denied = await app.inject('/portal/default/rdmp/api/figshare-admin/records?limit=1');
        assert.equal(denied.statusCode, 401);
        assert.equal(denied.json().errors[0].code, 'unauthenticated');
        assert.equal(denied.headers['cache-control'], 'private, no-store');
        assert.equal(denied.headers.pragma, 'no-cache');
        assert.equal(denied.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
        if (lifetime === 0) assert.equal(denied.headers.expires, new Date(0).toUTCString());
        else {
          const expiry = Date.parse(String(denied.headers.expires));
          assert(expiry >= Math.floor((start + lifetime) / 1000) * 1000 && expiry <= Date.now() + lifetime);
        }
      } finally {
        await app.close();
      }
    }
  });
});

describe('FM-027 request-owned caller observations', () => {
  const actor = { id: 'u', username: 'reader', roles: [{ id: 'role', brandId: 'b' }] };
  const brand = Object.assign(new BrandingModel(), { id: 'b', name: 'brand' });
  const user = { ...actor };
  const pathRules = {
    getRulesFromPath: () => [{ role: 'role', branding: 'b', can_read: true }],
    canRead: () => true,
  };

  async function exercise(authorization: string | undefined, run: (request: FastifyRequest) => Promise<void>) {
    const app = Fastify();
    app.register(cookie);
    app.register(session, { secret: 'x'.repeat(32), cookie: { secure: false } });
    app.get('/brand/portal/probe', async request => {
      resolveRequestBrand(request, { id: 'b', name: 'brand' }, 'portal');
      resolveRequestActor(request, actor);
      await run(request);
      return 'ok';
    });
    try {
      const response = await app.inject({
        method: 'GET', url: '/brand/portal/probe', headers: authorization ? { authorization } : {},
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.body, 'ok');
    } finally { await app.close(); }
  }

  function observe(request: FastifyRequest, saved: AuthenticatedActor) {
    request.session.set('authenticationVersion', 6);
    request.session.set('passport', { user: saved.id });
    observeIntegrationSession(request, { actor: () => saved });
  }
  function check(request: FastifyRequest, query: boolean, assistance: boolean, reporting: boolean, browser: boolean) {
    const facts = readRequest(request);
    // Form vocabulary detaches this same function before its asynchronous lookup.
    const caller = facts.verifiedCaller;
    assert.equal(!!caller(brand, 'portal', user), query);
    assert.equal(caller(brand, 'portal', { ...user, id: 'other' }), undefined);
    const access = assistancePrelude(facts, { pathRules });
    assert.equal('status' in access ? access.status : 200, assistance ? 200 : 401);
    assert.equal(verifiedReporter(request), reporting);
    assert.equal(facts.browserSession(actor), browser);
  }

  it('requires pre-validation session evidence even when passport fields and the policy actor agree', async () => {
    await exercise(undefined, async request => {
      request.session.set('authenticationVersion', 6);
      request.session.set('passport', { user: actor.id });
      check(request, false, false, false, false);
      observe(request, actor);
      check(request, true, true, true, true);
      request.session.set('portal', 'other');
      check(request, false, false, true, true);
      request.session.set('portal', 'portal');
      request.session.set('passport', { user: 'other' });
      check(request, false, false, false, false);
    });
  });

  it('distinguishes ordinary session query callers from header-bound assistance and reporting', async () => {
    await exercise('Bearer abc._~+/-==', async request => {
      check(request, false, false, false, false);
      observe(request, actor);
      check(request, true, false, false, false);
      let calls = 0;
      await authenticateIntegrationRequest(request, { authenticate: async () => { calls++; return actor; } });
      check(request, true, true, true, false);
      observe(request, { ...actor, id: 'other' });
      check(request, false, false, false, false);
      assert.equal(calls, 1);
    });
  });

  it('does not promote a non-header token, malformed header or blank principal to verified bearer', async () => {
    for (const header of [undefined, 'Basic token', 'Bearer a:b', 'Bearer a=b', 'Bearer a,b']) {
      await exercise(header, async request => {
        await authenticateIntegrationRequest(request, { authenticate: async () => actor });
        check(request, false, false, false, false);
      });
    }
    await exercise('Bearer abc', async request => {
      for (const bad of [{ ...actor, username: ' ' }, { ...actor, id: ' ' }]) {
        resolveRequestActor(request, bad);
        await authenticateIntegrationRequest(request, { authenticate: async () => bad });
        assert.equal(verifiedReporter(request), false);
      }
    });
  });

  it('keeps only the latest attempt, including rejection and late completion, on the exact request', async () => {
    await exercise('Bearer token', async request => {
      const slow = Promise.withResolvers<AuthenticatedActor>();
      let calls = 0;
      const pending = authenticateIntegrationRequest(request, { authenticate: () => { calls++; return slow.promise; } });
      await authenticateIntegrationRequest(request, { authenticate: async () => { calls++; return false; } });
      slow.resolve(actor);
      await pending;
      check(request, false, false, false, false);
      await authenticateIntegrationRequest(request, { authenticate: async () => { calls++; return actor; } });
      check(request, true, true, true, false);
      request.headers.authorization = 'Bearer different';
      check(request, false, false, false, false);
      request.headers.authorization = 'Bearer token';
      await assert.rejects(authenticateIntegrationRequest(request, {
        authenticate: async () => { calls++; throw new Error('unavailable'); },
      }), /unavailable/);
      check(request, false, false, false, false);
      assert.equal(calls, 4);
    });
  });

  it('confines the one-shot generation document reader to the original route and selected core factory', async () => {
    const source = generationLaunchRoutes.find(row => row.action === 'addDocument');
    assert(source);
    const options = { policyNames: nativePolicyNames, rootContext: '/portal', legacyOrder: true, precedence: [] };
    const [registration] = apiRouteRegistrations({ declarations: [source], configuration: portalHttpPolicies() });
    assert(registration);
    const original = await composeRoutes([registration], options);
    const other = await composeRoutes([registration], options);
    const replaced = await composeRoutes([registration, {
      ...registration, provider: 'extension', declaration: { ...registration.declaration, replaces: true },
    }], options);
    const foreign = await composeRoutes([{ ...registration, provider: 'core' }], options);
    const copied = await composeRoutes(apiRouteRegistrations({
      declarations: [{ ...source }], configuration: portalHttpPolicies(),
    }), options);
    const input = {
      get generation(): never { throw new Error('Selection must not resolve a launch service'); },
      get lifetime(): never { throw new Error('Selection must not start a lifetime'); },
      get pathRules(): never { throw new Error('Selection must not resolve policies'); },
    };
    const core = { provider: 'core', declaration: generationController };
    const replacement = { ...generationController, replaces: true as const };
    const targets = original.routes.map(route => route.declaration);
    const selected = composeControllers([core], [bindControllerFactory(generationController, input)], targets);
    const overridden = composeControllers([core, { provider: 'extension', declaration: replacement }],
      [bindControllerFactory(replacement, input)], targets);
    const owned = new Set(original.routes);
    const owner = GenerationUploadOwner.select(original, selected, owned);
    assert(owner);
    // Supplying the original private route again must not revive a displaced controller.
    const displaced = GenerationUploadOwner.select(original, overridden, owned);
    assert.equal(displaced, undefined);
    assert.equal(GenerationUploadOwner.select(original, selected, new Set<typeof original.routes[number]>()), undefined);
    assert.equal(GenerationUploadOwner.select(foreign, selected, new Set(foreign.routes)), undefined);
    const lookalike = { ...generationController };
    const copiedController = composeControllers([{ provider: 'core', declaration: lookalike }],
      [bindControllerFactory(lookalike, input)], targets);
    assert.equal(GenerationUploadOwner.select(original, copiedController, owned), undefined);
    assert.equal(GenerationUploadOwner.select(copied, selected, new Set(copied.routes)), undefined);
    assert.equal(GenerationUploadOwner.select(replaced, selected, new Set(replaced.routes)), undefined);
    const binding = original.bindings.find(item => item.kind === 'action');
    assert(binding);
    const alias = { ...binding.route, aliasOf: binding.route };
    assert.equal(GenerationUploadOwner.select({
      ...original, routes: [alias], bindings: [{ ...binding, route: alias }],
    }, selected, new Set([alias])), undefined);

    async function probe(plan: typeof original, permission: GenerationUploadOwner | undefined,
      allowed: boolean, factories = selected) {
      const app = createPortalRouter({ exposeHeadRoutes: false });
      app.addHook('onRequest', async (request, reply) => {
        bindGenerationUpload(request, request, permission);
        const read = () => receiveGenerationUpload(request, 8, new AbortController().signal);
        if (allowed) assert.deepEqual(await read(), { filename: 'fixture.txt', bytes: Buffer.from('hello') });
        assert.throws(read, { code: 'GENERATION_DOCUMENT_INVALID' });
        return reply.send('checked');
      });
      try {
        plan.install(app, factories.instantiate(), async () => {});
        // The multipart reader checks IncomingMessage.complete at EOF. Injection omits it.
        const address = await app.listen({ host: '127.0.0.1', port: 0 });
        const payload = Buffer.from('--fixture\r\nContent-Disposition: form-data; name="document"; filename="fixture.txt"\r\n\r\nhello\r\n--fixture--\r\n');
        const response = await new Promise<{ statusCode: number | undefined; body: string }>((resolve, reject) => {
          const req = httpRequest(address + '/portal/default/rdmp/generation/runs/example/documents', {
            method: 'POST',
            agent: false,
            signal: AbortSignal.timeout(3000),
            headers: {
              'Content-Type': 'multipart/form-data; boundary=fixture',
              'Content-Length': payload.length,
              Connection: 'close',
            },
          }, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => { body += chunk; });
            res.once('error', reject);
            res.once('end', () => resolve({ statusCode: res.statusCode, body }));
          });
          req.once('error', reject);
          req.end(payload);
        });
        assert.equal(response.statusCode, 200);
        assert.equal(response.body, 'checked');
      } finally {
        await app.close();
      }
    }
    await probe(original, owner, true);
    await probe(original, displaced, false, overridden);
    await probe(other, owner, false);
    await probe(replaced, owner, false);
    await probe(original, undefined, false);
  });

  it('rejects a replacement or unrelated POST before handing off any document bytes', async () => {
    const plan = await composeRoutes(apiRouteRegistrations({
      declarations: generationLaunchRoutes.filter(route => route.action === 'addDocument'),
      configuration: portalHttpPolicies(),
    }), { policyNames: nativePolicyNames, rootContext: '/portal', legacyOrder: true, precedence: [] });
    const binding = plan.bindings.find(row => row.kind === 'action' && row.method === 'POST');
    assert(binding);
    const app = Fastify();
    const denied = async (request: FastifyRequest) => {
      bindGenerationUpload(request, request);
      assert.throws(() => receiveGenerationUpload(request, 1, new AbortController().signal),
        { code: 'GENERATION_DOCUMENT_INVALID' });
      return 'denied';
    };
    app.post('/unrelated', denied);
    app.post('/replacement', {
      config: { redboxRoute: { ...binding, route: { ...binding.route, replaced: binding.route } } },
    }, denied);
    try {
      for (const url of ['/unrelated', '/replacement']) {
        const response = await app.inject({ method: 'POST', url });
        assert.equal(response.body, 'denied');
      }
    } finally { await app.close(); }
  });
});
