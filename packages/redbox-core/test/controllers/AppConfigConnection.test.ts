import express from 'express';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { createHttpPolicies } from '../../src/http/express/policies';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { mountAdminOperationRoutes, adminOperationRoutes } from '../../src/http/express/adminOperations';
import { resolveEffectivePolicies } from '../../src/http/express/policies';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { testIntegrationConnectionRoute, integrationConnectionBody } from '../../src/api-routes/groups/appconfig';
import { buildCoreApiRouteConfig } from '../../src/api-routes';
import { auth } from '../../src/config/auth.config';
import { policies } from '../../src/config/policies.config';
import { createSinonStubLogger } from '../logger.test';
import { PathRules } from '../../src/authorization/PathRules';

describe('Admin integration connection endpoint', () => {
  const route = testIntegrationConnectionRoute;
  const body = { draft: { connection: { token: '' } } };
  const result = { ok: true, status: 'ok', latencyMs: 100, message: 'Connection OK' };
  let audit: sinon.SinonStub;
  let operation: sinon.SinonStub;
  let log: ReturnType<typeof createSinonStubLogger>;
  beforeEach(() => {
    audit = sinon.stub().resolves();
    operation = sinon.stub().resolves({ result });
    log = createSinonStubLogger(sinon);
  });
  afterEach(() => sinon.restore());

  async function post(payload: unknown = body, key = 'figsharePublishing', role = 'admin-default', authenticated = true, token = true, allowed?: boolean) {
    const branding = 'route';
    const policy = httpPolicyFixture();
    const brand = { id: branding + '-id', name: branding };
    policy.getBrand.resolves(brand);
    const rules = new PathRules(async () => [{ path: route.path, branding: brand, role: 'admin-default', can_update: true }]);
    await rules.loadRules();
    const actor = { ...policy.actor, id: 'admin-id', roles: [{ id: role, brandId: role === 'admin-other' ? 'brand-other' : brand.id,
      name: role.startsWith('admin-') ? 'Admin' : 'Researcher' }] };
    policy.authenticate.resolves(authenticated ? actor : false);
    const app = express();
    const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
    app.use(express.json(), (req, _res, next) => {
      Reflect.set(req, 'session', { branding: 'other', passport: { user: actor.id }, authenticationVersion: 6 });
      Reflect.set(req, 'sessionID', 'test-session');
      Reflect.set(req, 'user', actor);
      Reflect.set(req, 'isAuthenticated', () => authenticated);
      if (token) req.headers['x-csrf-token'] = csrf.generateToken(req);
      next();
    });
    mountAdminOperationRoutes(app, {
      settings: { getAppConfigurationForBrand: sinon.stub(), createOrUpdateConfig: sinon.stub(), resetConfig: sinon.stub(),
        testConnection: operation, getMaskedAppConfigurationForBrand: sinon.stub() },
      log, csrf, policies: createHttpPolicies({ ...policy.input, pathRules: rules }), policyConfiguration: portalHttpPolicies(),
      audit, reloadTranslations: sinon.stub(), invalidateAssets: sinon.stub(),
    });
    const path = route.path.replace(':branding', branding).replace(':portal', 'portal')
      .replace(':integration', key);
    if (allowed !== undefined) {
      // Exercise authorization separately, including guest denial before the full chain's 401.
      Object.assign(policy.req, { path, params: { branding, portal: 'portal' } });
      policy.req.headers['content-type'] = 'application/json';
      policy.defaultUnauthenticatedRole.returns({ id: 'guest' });
      policy.getRulesFromPath.callsFake(rules.getRulesFromPath.bind(rules));
      policy.canRead.callsFake(rules.canRead.bind(rules));
      await policy.run('brandingandportal', 'checkauth');
      expect(policy.next.calledOnce).to.equal(allowed);
      if (!allowed) expect(policy.response.status.calledWith(403)).to.equal(true);
    }
    return require('supertest')(app).post(path).send(payload);
  }

  it('registers POST with brand Admin authorization, session CSRF, no-cache and request validation', async () => {
    expect((buildCoreApiRouteConfig() as any)['post ' + testIntegrationConnectionRoute.path]).to.include({
      controller: 'AppConfigController',
      action: 'testConnection',
      csrf: true,
    });
    expect((policies.AppConfigController as any).testConnection).to.include.members([
      'noCache',
      'brandingAndPortal',
      'checkBrandingValid',
      'isWebServiceAuthenticated',
      'checkAuth',
      'validateApiContractRequest',
    ]);
    expect(auth.rules).to.deep.include({ path: testIntegrationConnectionRoute.path, role: 'Admin', can_update: true });
    expect(adminOperationRoutes).to.include(route);
    expect(route.method).to.equal('post');
    expect(resolveEffectivePolicies(route, portalHttpPolicies()).map(name => String(name).toLowerCase()))
      .to.include.members(['brandingandportal', 'iswebserviceauthenticated', 'checkauth']);
    expect((await post(body, undefined, 'admin-default', true, false)).status).to.equal(403);
    expect(operation.called).to.equal(false);
    expect(audit.called).to.equal(false);
  });
  for (const [name, authenticated, roleId, expected] of [
    ['anonymous', false, '', false],
    ['Researcher', true, 'researcher', false],
    ['another brand Admin', true, 'admin-other', false],
    ['route brand Admin', true, 'admin-default', true],
  ] as const) {
    it(`${expected ? 'allows' : 'denies'} ${name}`, async () => {
      const response = await post(body, undefined, roleId, authenticated, true, expected);
      expect(response.status).to.equal(expected ? 200 : authenticated ? 403 : 401);
      expect(operation.callCount).to.equal(expected ? 1 : 0);
    });
  }
  it('uses the route brand and authenticated actor, never a session/body override', async () => {
    const response = await post();
    expect(response.status).to.equal(200);
    expect(response.headers['cache-control']).to.equal('no-store');
    expect(operation.calledOnceWithExactly('route', 'admin-id', 'figsharePublishing', { connection: { token: '' } })).to.equal(true);
    expect(response.body).to.deep.equal(result);
  });
  it('returns a safe 429 with Retry-After for throttled tests', async () => {
    operation.resolves({ result: { ...result, ok: false }, retryAfter: 5 });
    const response = await post();
    expect(response.status).to.equal(429);
    expect(response.headers['retry-after']).to.equal('5');
    expect(response.body).to.deep.equal({ ...result, ok: false });
  });
  it('never logs or returns raw service errors', async () => {
    operation.rejects(new Error('secret upstream body'));
    const response = await post();
    expect(response.status).to.equal(500);
    expect(response.text).not.to.contain('secret upstream body');
    expect(response.body).to.deep.equal({ message: 'Settings operation failed' });
    expect(log.error.called).to.equal(false);
  });
  it('rejects unknown integration keys and tenant injection before service calls', async () => {
    expect((await post(body, 'unknown')).status).to.equal(400);
    expect((await post({ branding: 'other' })).status).to.equal(400);
    expect((await post({ draft: {}, userId: 'someone' })).status).to.equal(400);
    expect(operation.called).to.equal(false);
    expect(audit.called).to.equal(false);
    expect(integrationConnectionBody.safeParse({ draft: {}, userId: 'someone' }).success).to.equal(false);
  });
});
