import { generationDefaults } from '../../src/config/generationDefaults';
import { auth } from '../../src/config/auth.config';
import { GenerationError } from '../../src/model/generation';
import { generationProfileAdminRoutes } from '../../src/api-routes/groups/ai-profiles';
import { mountPageRoutes } from '../../src/http/express/pages';
import { pageInputFixture } from '../helpers/pageInputFixture';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { generationModelAdminRoutes } from '../../src/api-routes/groups/ai-models';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { mountGenerationModels, modelErrors, modelParser } from '../../src/http/express/generationModels';
import { portalOwnedHttpRoutes } from '../../src/http/express/ownedRoutes';
import { createHttpPolicies } from '../../src/http/express/policies';
import { beginHttpRequest } from '../../src/middleware/requestLifetime';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const actions = {
  overview: 'adminOverview', createConnection: 'saveAdminConnection', updateConnection: 'saveAdminConnection',
  deleteConnection: 'deleteConnection', testConnection: 'testConnectionDraft', createModel: 'createModel',
  newVersion: 'newDeploymentVersion', updateDraft: 'updateDeploymentDraft', publish: 'publishDeployment',
  retire: 'retireDeployment', deleteModel: 'deleteModel', discardDraft: 'discardDeployment', tryPrompt: 'tryPrompt',
};

async function fixture() {
  const policy = httpPolicyFixture();
  const role = { id: 'admin-id', name: 'Admin', brandId: policy.brand.id };
  policy.authenticate.resolves({ ...policy.actor, roles: [role] });
  const session = { passport: { user: policy.actor.id }, authenticationVersion: 6 };
  const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: async () => true });
  const app = express(), router = express.Router();
  const released = sinon.spy();
  router.use(modelParser(64));
  router.use((req, res, next) => {
    beginHttpRequest(req, res, released);
    Reflect.set(req, 'session', session);
    Reflect.set(req, 'isAuthenticated', () => true);
    Reflect.set(req, 'user', policy.actor);
    if (!req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  const service = Object.fromEntries(Object.values(actions).map(name => [name, sinon.stub().resolves({ name })]));
  const models = sinon.stub().returns(service);
  const input = { models, policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(),
    csrf, adminId: () => 'admin-id' };
  mountGenerationModels(router, input);
  router.use(modelErrors);
  app.use('/nested/context', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const request = (action: string, body?: string, headers = {}, signal?: AbortSignal) => {
    const route = generationModelAdminRoutes.find(value => value.action === action)!;
    const path = route.path.replace(':branding/:portal', 'default/portal').replace(/:\w+/, 'id');
    return fetch('http://127.0.0.1:' + address.port + '/nested/context' + path,
      { method: route.method.toUpperCase(), headers: { 'content-type': 'application/json', ...headers }, body, signal });
  };
  return { policy, session, role, models, input, request, service, released,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('mounted model administration', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => { await f.close(); });

  for (const role of ['Researcher', 'Librarians', 'foreign Admin', 'anonymous']) {
    it('denies every model operation before service resolution for ' + role, async () => {
      const candidate = role === 'foreign Admin' ? { ...f.role, brandId: 'other' }
        : { id: role, name: role, brandId: f.policy.brand.id };
      f.policy.authenticate.resolves(role === 'anonymous' ? false : { ...f.policy.actor, roles: [candidate] });
      for (const action of Object.keys(actions)) {
        const response = await f.request(action);
        assert.equal(response.status, 403, action);
        assert.equal((await response.json()).error.code, 'GENERATION_SOURCE_FORBIDDEN', action);
      }
      sinon.assert.notCalled(f.models);
      for (const operation of Object.values(f.service)) sinon.assert.notCalled(operation);
    });
  }

  it('uses only the route brand and authenticated actor for model creation', async () => {
    const forged = { brandId: 'b', actorId: 'forged', value: 'draft' };
    f.service.createModel.resolves({ ok: true });
    const response = await f.request('createModel', JSON.stringify(forged));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    sinon.assert.calledOnceWithExactly(f.service.createModel, 'brand-1', forged, 'user-1');
    f.policy.getBrand.resolves({ ...f.policy.brand, name: 'other' });
    assert.equal((await f.request('createModel', JSON.stringify(forged))).status, 403);
    sinon.assert.calledOnce(f.service.createModel);
  });

  for (const [action, name] of Object.entries(actions)) {
    it('dispatches ' + action + ' and protects mutations', async () => {
      const route = generationModelAdminRoutes.find(value => value.action === action)!;
      if (route.method !== 'get') {
        const denied = await f.request(action, undefined, { 'skip-token': 'yes' });
        assert.equal(denied.status, 403);
        assert.equal(denied.headers.get('cache-control'), 'private, no-store');
        assert.equal((await denied.json()).error.code, 'GENERATION_SOURCE_FORBIDDEN');
        sinon.assert.notCalled(f.models);
      }
      const response = await f.request(action, route.request?.body ? '{"expectedContentHash":"reviewed"}' : undefined);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await response.json(), { name });
      sinon.assert.calledOnce(f.service[name]);
      assert.equal(f.service[name].firstCall.args[0], f.policy.brand.id);
      if (action === 'publish') assert.deepEqual(f.service[name].firstCall.args, ['brand-1', 'id', 'user-1', 'reviewed']);
    });
  }

  it('reserves each method and implicit HEAD and preflights all policies before mounting', () => {
    const owned = portalOwnedHttpRoutes({ server: { rootContext: '/nested/context' }, companion: { enabled: false, route: '' } });
    for (const route of generationModelAdminRoutes)
      for (const method of route.method === 'get' ? ['get', 'head'] : [route.method])
        assert(owned.some(row => row.method === method && row.path === route.path));
    const router = express.Router();
    assert.throws(() => mountGenerationModels(router, { ...f.input,
      policyConfiguration: { GenerationModelAdminController: { tryPrompt: ['unbound'] } } }), /policy/);
    assert.equal(router.stack.length, 0);
  });

  it('rejects bearer promotion, cross-origin, stale sessions, wrong role IDs, foreign roles and denied paths', async () => {
    assert.equal((await f.request('overview', undefined, { authorization: 'Bearer mixed' })).status, 403);
    sinon.assert.notCalled(f.policy.authenticate);
    assert.equal((await f.request('tryPrompt', '{}', { origin: 'https://elsewhere.example' })).status, 403);
    f.session.passport.user = 'other';
    assert.equal((await f.request('overview')).status, 403);
    f.session.passport.user = f.policy.actor.id;
    for (const role of [{ ...f.role, id: 'other' }, { ...f.role, brandId: 'other' }, f.role]) {
      f.policy.authenticate.resolves({ ...f.policy.actor, roles: [role] });
      f.policy.getRulesFromPath.returns([{}]);
      f.policy.canRead.returns(false);
      assert.equal((await f.request('overview')).status, 403);
    }
    sinon.assert.calledOnce(f.policy.canRead);
    sinon.assert.notCalled(f.models);
  });

  it('bounds JSON before dispatch and suppresses parser and driver details', async () => {
    for (const [body, status] of [['{"private":', 400], ['[]', 400], [JSON.stringify({ private: 'x'.repeat(80) }), 413]] as const) {
      const response = await f.request('tryPrompt', body);
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await response.json(), { error: { code: 'GENERATION_REQUEST_INVALID', retryable: false,
        messageKey: 'ai-models-provider-error-generation-request-invalid' } });
    }
    sinon.assert.notCalled(f.models);
    assert.equal((await f.request('publish', '{}')).status, 400);
    sinon.assert.notCalled(f.service.publishDeployment);
    for (const [code, status] of [['E_UNIQUE', 409], ['unknown', 503]] as const) {
      f.service.adminOverview.rejects(Object.assign(new Error('private driver detail'), { code }));
      const response = await f.request('overview');
      assert.equal(response.status, status);
      assert(!(await response.text()).includes('private'));
    }
  });

  it('maps private draft conflicts and every installed provider error to client translations', async () => {
    const translations = require('../../../../language-defaults/en/translation.json');
    for (const code of ['GENERATION_TARGET_CONFLICT', 'GENERATION_PROFILE_INVALID', 'GENERATION_DEPLOYMENT_INCOMPATIBLE',
      'GENERATION_OUTPUT_PARSE_FAILED', 'GENERATION_PROVIDER_AUTH_FAILED', 'GENERATION_PROVIDER_RATE_LIMITED',
      'GENERATION_PROVIDER_TIMEOUT', 'GENERATION_PROVIDER_UNAVAILABLE'] as const) {
      const error = new GenerationError(code, 'PRIVATE BODY AND SECRET');
      f.service.updateDeploymentDraft.rejects(error);
      const response = await f.request('updateDraft', '{}');
      assert.equal(response.status, code === 'GENERATION_TARGET_CONFLICT' ? 409 : error.status);
      const messageKey = 'ai-models-provider-error-' + code.toLowerCase().replaceAll('_', '-');
      assert.deepEqual(await response.json(), { error: { code, messageKey, retryable: false } });
      if (code !== 'GENERATION_TARGET_CONFLICT') assert.equal(typeof translations[messageKey], 'string');
    }
  });

  it('aborts disconnected trials while retaining unfinished actions', async () => {
    const pending = Promise.withResolvers<void>(), started = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
    f.service.tryPrompt.callsFake(() => {
      f.models.firstCall.args[1].addEventListener('abort', () => aborted.resolve());
      started.resolve();
      return pending.promise;
    });
    const controller = new AbortController();
    const response = f.request('tryPrompt', '{}', {}, controller.signal);
    await started.promise;
    controller.abort();
    await assert.rejects(response);
    await aborted.promise;
    sinon.assert.notCalled(f.released);
    pending.resolve();
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(f.released);
  });
});

describe('private model authorization and translations', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => { await f.close(); });

  it('emits one scoped path denial and no event for an allowed administrator or a CSRF denial', async () => {
    f.policy.getRulesFromPath.returns([{}]);
    assert.equal((await f.request('overview')).status, 200);
    const csrf = await f.request('tryPrompt', '{}', { 'skip-token': 'yes' });
    assert.equal(csrf.status, 403);
    assert.equal((await csrf.json()).error.messageKey, 'ai-models-provider-error-generation-source-forbidden');
    sinon.assert.notCalled(f.policy.emitRequestFailure);
    f.policy.canRead.returns(false);
    const denied = await f.request('overview');
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await denied.json(), { error: { code: 'GENERATION_SOURCE_FORBIDDEN', retryable: false,
      messageKey: 'ai-models-provider-error-generation-source-forbidden' } });
    sinon.assert.calledOnceWithExactly(f.policy.emitRequestFailure, sinon.match.has('method', 'GET'),
      'authorization.failure', 'AuthorizationPolicy');
    sinon.assert.calledOnce(f.models);
  });

  it('returns the client invalid-request translation for a malformed URI', async () => {
    const app = express();
    app.use(modelParser(64));
    mountGenerationModels(app, f.input);
    app.use(modelErrors);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert(address && typeof address !== 'string');
      const response = await fetch('http://127.0.0.1:' + address.port + '/default/portal/app/ai-models/models/%FF',
        { method: 'DELETE' });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await response.json(), { error: { code: 'GENERATION_REQUEST_INVALID', retryable: false,
        messageKey: 'ai-models-provider-error-generation-request-invalid' } });
      sinon.assert.notCalled(f.models);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('generation administration route and page contracts', () => {
  for (const [slug, routes, count] of [
    ['ai-models', generationModelAdminRoutes, 13], ['ai-profiles', generationProfileAdminRoutes, 10],
  ] as const) {
    it('declares private session routes and Admin rules for ' + slug, () => {
      assert.equal(routes.length, count);
      for (const route of routes) {
        assert.equal(route.csrf, true);
        assert.deepEqual(route.security, [{ sessionAuth: [] }]);
        assert.ok(route.responses?.[409]);
      }
      for (const path of ['/:branding/:portal/admin/' + slug, '/:branding/:portal/app/' + slug + '(/*)'])
        assert.ok(auth.rules.some(rule => rule.path === path && rule.role === 'Admin'));
    });

    it('bounds private JSON at the configured default for ' + slug, async () => {
      const limit = generationDefaults().provider.maxRequestBytes;
      assert.equal(limit, 512000);
      const app = express();
      app.use(modelParser(limit));
      const dispatch = sinon.spy();
      app.use((_req, res) => { dispatch(); res.sendStatus(204); });
      const server = app.listen(0, '127.0.0.1');
      try {
        await once(server, 'listening');
        const address = server.address();
        assert(address && typeof address !== 'string');
        const url = 'http://127.0.0.1:' + address.port + '/a/p/app/' + slug + '/try-prompt';
        for (const [body, status] of [['{"PRIVATE BODY":broken}', 400],
          [JSON.stringify({ prompt: 'x'.repeat(512001) }), 413]] as const) {
          const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
          assert.equal(response.status, status);
          const result = await response.json();
          assert.equal(result.error.code, 'GENERATION_REQUEST_INVALID');
          assert(!JSON.stringify(result).includes('PRIVATE'));
        }
        sinon.assert.notCalled(dispatch);
      } finally {
        server.close();
        server.closeAllConnections();
        await once(server, 'close');
      }
    });

    it('guards the disabled ' + slug + ' page and supplies its initial asset and title locals', async () => {
      const page = await pageInputFixture();
      const policy = httpPolicyFixture();
      const router = express.Router();
      router.use((req, _res, next) => {
        Object.assign(req, { session: { branding: 'default', portal: 'portal' }, user: policy.actor });
        next();
      });
      Object.assign(page.input.templateConfig, { generation: { enabled: false } });
      mountPageRoutes(router, { ...page.input, policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies() });
      const artifacts = page.input.artifacts;
      await artifacts.initialize();
      const render = sinon.spy(artifacts, 'render');
      const server = express().use(router).listen(0, '127.0.0.1');
      try {
        await once(server, 'listening');
        const address = server.address();
        assert(address && typeof address !== 'string');
        const url = 'http://127.0.0.1:' + address.port + '/default/portal/admin/' + slug;
        const request = () => fetch(url, { redirect: 'manual' });
        for (const name of ['Researcher', 'Librarians', 'Admin']) {
          const brandId = name === 'Admin' ? 'other' : policy.brand.id;
          policy.authenticate.resolves({ ...policy.actor, roles: [{ id: name, name, brandId }] });
          assert.equal((await request()).status, 403);
        }
        policy.authenticate.resolves(false);
        const anonymous = await request();
        assert.equal(anonymous.status, 302);
        assert.equal(anonymous.headers.get('location'), '/default/portal/user/login');
        sinon.assert.notCalled(render);
        policy.authenticate.resolves({ ...policy.actor, roles: [{ id: 'admin', name: 'Admin', brandId: policy.brand.id }] });
        const response = await request();
        assert.equal(response.status, 200);
        const file = artifacts.view('admin/' + slug, 'default', 'portal');
        assert(file);
        sinon.assert.calledWith(render, file, sinon.match({ pageTitleKey: slug + '-title',
          adminInitialStyles: true, generationEnabled: false }));
      } finally {
        server.close();
        server.closeAllConnections();
        await once(server, 'close');
        render.restore();
        await artifacts.close();
      }
    });
  }
});
