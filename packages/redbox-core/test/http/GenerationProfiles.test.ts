import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { generationProfileAdminRoutes } from '../../src/api-routes/groups/ai-profiles';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { modelErrors, modelParser, modelRequest, mountGenerationModels } from '../../src/http/express/generationModels';
import { portalOwnedHttpRoutes } from '../../src/http/express/ownedRoutes';
import { createHttpPolicies } from '../../src/http/express/policies';
import { beginHttpRequest } from '../../src/middleware/requestLifetime';
import { GenerationError } from '../../src/model/generation';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const body = { name: 'Draft' };
const id = 'version-or-key', brand = 'brand-1', actor = 'user-1';
const calls = {
  overview: [brand], create: [brand, body, actor], duplicate: [brand, id, body, actor], remove: [brand, id],
  save: [brand, id, body, actor], publish: [brand, id, body, actor], newVersion: [brand, id, actor],
  retire: [brand, id, actor], discard: [brand, id], runTests: [brand, id, actor],
};

async function setup() {
  const policy = httpPolicyFixture();
  const role = { id: 'admin', brandId: brand, name: 'Admin' };
  policy.authenticate.resolves({ ...policy.actor, roles: [role] });
  const session = { passport: { user: actor }, authenticationVersion: 6 };
  const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: async () => true });
  const app = express(), router = express.Router();
  const service = Object.fromEntries(Object.keys(calls).map(action => [action, sinon.stub().resolves({ action })]));
  const profiles = sinon.stub().returns(service), models = sinon.stub(), released = sinon.spy();
  const ordinary = sinon.spy();
  router.use(modelParser(80));
  router.use((req, res, next) => {
    if (!modelRequest(req)) ordinary();
    beginHttpRequest(req, res, released);
    Reflect.set(req, 'session', session);
    Reflect.set(req, 'isAuthenticated', () => true);
    Reflect.set(req, 'user', policy.actor);
    if (!req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  const input = { csrf, policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(),
    adminId: () => role.id, profiles, models };
  mountGenerationModels(router, input);
  router.use(modelErrors);
  app.use('/nested/context', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const request = (action: string, headers = {}, raw?: string, param = id, signal?: AbortSignal) => {
    const route = generationProfileAdminRoutes.find(row => row.action === action)!;
    const path = route.path.replace(':branding/:portal', 'default/portal').replace(/:\w+/, param);
    return fetch('http://127.0.0.1:' + address.port + '/nested/context' + path, {
      method: route.method.toUpperCase(), headers: { 'content-type': 'application/json', ...headers },
      body: raw ?? (route.request?.body ? JSON.stringify(body) : undefined), signal,
    });
  };
  return { input, role, request, policy, session, service, profiles, models, released, ordinary,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

async function failure(response: Response, status: number, code: string, retryable = false) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { error: { code, retryable, messageKey: 'ai-profiles-error-' + code.toLowerCase().replaceAll('_', '-') } });
}

describe('profile administration in the private generation router', () => {
  let f: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { f = await setup(); });
  afterEach(async () => { await f.close(); });

  for (const role of ['Researcher', 'Librarians', 'foreign Admin', 'anonymous']) {
    it('denies every profile operation before service resolution for ' + role, async () => {
      const candidate = role === 'foreign Admin' ? { ...f.role, brandId: 'other' }
        : { id: role, name: role, brandId: f.policy.brand.id };
      f.policy.authenticate.resolves(role === 'anonymous' ? false : { ...f.policy.actor, roles: [candidate] });
      for (const action of Object.keys(calls)) {
        const response = await f.request(action);
        assert.equal(response.status, 403, action);
        assert.equal((await response.json()).error.code, 'GENERATION_SOURCE_FORBIDDEN', action);
      }
      sinon.assert.notCalled(f.profiles);
      for (const operation of Object.values(f.service)) sinon.assert.notCalled(operation);
    });
  }

  it('uses only the route brand and authenticated actor for profile creation', async () => {
    const forged = { brandId: 'b', actorId: 'forged', value: 'draft' };
    f.service.create.resolves({ ok: true });
    const response = await f.request('create', {}, JSON.stringify(forged));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    sinon.assert.calledOnceWithExactly(f.service.create, 'brand-1', forged, 'user-1');
    f.policy.getBrand.resolves({ ...f.policy.brand, name: 'other' });
    assert.equal((await f.request('create', {}, JSON.stringify(forged))).status, 403);
    sinon.assert.calledOnce(f.service.create);
  });

  for (const [action, args] of Object.entries(calls)) {
    it('dispatches and guards ' + action, async () => {
      if (action !== 'overview') {
        await failure(await f.request(action, { 'skip-token': 'yes' }), 403, 'GENERATION_SOURCE_FORBIDDEN');
        await failure(await f.request(action, { origin: 'https://foreign.example' }), 403, 'GENERATION_SOURCE_FORBIDDEN');
        sinon.assert.notCalled(f.profiles);
      }
      const response = await f.request(action);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await response.json(), { action });
      sinon.assert.calledOnceWithExactly(f.service[action], ...args);
      sinon.assert.notCalled(f.models);
      sinon.assert.notCalled(f.ordinary);
    });
  }

  it('reserves profile methods, rejects unbound configuration before any mount and protects implicit HEAD', () => {
    const owned = portalOwnedHttpRoutes({ server: { rootContext: '/nested/context' }, companion: { enabled: false, route: '' } });
    for (const route of generationProfileAdminRoutes)
      for (const method of route.method === 'get' ? ['get', 'head'] : [route.method])
        assert(owned.some(row => row.method === method && row.path === route.path));
    const router = express.Router();
    assert.throws(() => mountGenerationModels(router, { ...f.input,
      policyConfiguration: { GenerationProfileAdminController: { runTests: ['missing'] } } }), /policy/);
    assert.equal(router.stack.length, 0);
  });

  it('requires the current browser actor and route brand administrator and audits path denials', async () => {
    const denied = 'GENERATION_SOURCE_FORBIDDEN';
    await failure(await f.request('overview', { authorization: 'Bearer mixed' }), 403, denied);
    sinon.assert.notCalled(f.policy.authenticate);
    f.session.passport.user = 'other';
    await failure(await f.request('overview'), 403, denied);
    f.session.passport.user = actor;
    for (const role of [{ ...f.role, id: 'different' }, { ...f.role, brandId: 'foreign' }]) {
      f.policy.authenticate.resolves({ ...f.policy.actor, roles: [role] });
      await failure(await f.request('overview'), 403, denied);
    }
    f.policy.authenticate.resolves({ ...f.policy.actor, roles: [f.role] });
    f.policy.getRulesFromPath.returns([{}]);
    f.policy.canRead.returns(false);
    await failure(await f.request('overview'), 403, denied);
    sinon.assert.calledOnceWithExactly(f.policy.emitRequestFailure, sinon.match.any, 'authorization.failure', 'AuthorizationPolicy');
    sinon.assert.notCalled(f.profiles);
  });

  it('translates malformed, oversized, URI and driver failures without private input', async () => {
    for (const [raw, status] of [['{"private":', 400], ['[]', 400], [JSON.stringify({ private: 'x'.repeat(100) }), 413]] as const)
      await failure(await f.request('save', {}, raw), status, 'GENERATION_REQUEST_INVALID');
    await failure(await f.request('remove', {}, undefined, '%FF'), 400, 'GENERATION_REQUEST_INVALID');
    sinon.assert.notCalled(f.profiles);
    for (const [status, code] of [[409, 'GENERATION_TARGET_CONFLICT'], [422, 'GENERATION_PROFILE_INVALID'], [429, 'GENERATION_RATE_LIMITED']] as const) {
      f.service.runTests.rejects(new GenerationError(code, 'private fixture', status === 429, 'private'));
      await failure(await f.request('runTests'), status, code, status === 429);
    }
    f.service.runTests.rejects(new Error('private driver'));
    await failure(await f.request('runTests'), 503, 'GENERATION_PROVIDER_UNAVAILABLE');
  });

  it('signals a disconnected synthetic test and retains the handler until settlement', async () => {
    const started = Promise.withResolvers<void>(), stopped = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
    f.service.runTests.callsFake(() => {
      f.profiles.firstCall.args[1].addEventListener('abort', () => stopped.resolve());
      started.resolve();
      return done.promise;
    });
    const controller = new AbortController();
    const response = f.request('runTests', {}, undefined, id, controller.signal);
    await started.promise;
    controller.abort();
    await assert.rejects(response);
    await stopped.promise;
    sinon.assert.notCalled(f.released);
    done.resolve();
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(f.released);
  });
});
