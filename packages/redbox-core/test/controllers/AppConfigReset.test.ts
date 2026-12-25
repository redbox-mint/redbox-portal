import express from 'express';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { createHttpPolicies } from '../../src/http/express/policies';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { mountAdminOperationRoutes, adminOperationRoutes } from '../../src/http/express/adminOperations';
import { resolveEffectivePolicies } from '../../src/http/express/policies';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { resetAppConfigRoute } from '../../src/api-routes/groups/appconfig';
import { buildCoreApiRouteConfig, validateApiRouteRequest } from '../../src/api-routes';
import { auth } from '../../src/config/auth.config';
import { policies } from '../../src/config/policies.config';
import { createSinonStubLogger } from '../logger.test';
import { PathRules } from '../../src/authorization/PathRules';
import { BrandingModel } from '../../src/model/storage/BrandingModel';

describe('AppConfig reset endpoint', () => {
  const route = resetAppConfigRoute;
  const body = {};
  const result = { reset: true };
  let hasConfigModel: sinon.SinonStub | undefined;
  let audit: sinon.SinonStub;
  let operation: sinon.SinonStub;
  let log: ReturnType<typeof createSinonStubLogger>;
  beforeEach(() => {
    hasConfigModel = undefined;
    audit = sinon.stub().resolves();
    operation = sinon.stub().resolves(result);
    log = createSinonStubLogger(sinon);
  });
  afterEach(() => sinon.restore());

  const absent = Symbol('absent body');
  async function post(payload: unknown = body, key = 'menu', role = 'admin-default', authenticated = true, token = true, allowed?: boolean) {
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
      settings: { ...(hasConfigModel ? { hasConfigModel } : {}), getAppConfigurationForBrand: sinon.stub(), createOrUpdateConfig: sinon.stub(), resetConfig: operation,
        testConnection: sinon.stub(), getMaskedAppConfigurationForBrand: sinon.stub() },
      log, csrf, policies: createHttpPolicies({ ...policy.input, pathRules: rules }), policyConfiguration: portalHttpPolicies(),
      audit, reloadTranslations: sinon.stub(), invalidateAssets: sinon.stub(),
    });
    const path = route.path.replace(':branding', branding).replace(':portal', 'portal')
      .replace(':appConfigId', key);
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
    const request = require('supertest')(app).post(path);
    return payload === absent ? request : request.send(payload);
  }

  it('registers POST with brand Admin authorization, session CSRF, no-cache and request validation', async () => {
    expect((buildCoreApiRouteConfig() as any)['post ' + resetAppConfigRoute.path]).to.include({
      controller: 'AppConfigController',
      action: 'resetAppConfig',
      csrf: true,
    });
    expect((policies.AppConfigController as any).resetAppConfig).to.include.members([
      'noCache',
      'brandingAndPortal',
      'checkBrandingValid',
      'isWebServiceAuthenticated',
      'checkAuth',
      'validateApiContractRequest',
    ]);
    expect(auth.rules).to.deep.include({ path: resetAppConfigRoute.path, role: 'Admin', can_update: true });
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
  it('uses only the route brand even if the session contains another brand', async () => {
    const response = await post();
    expect(response.status).to.equal(200);
    expect(response.headers['cache-control']).to.equal('no-store');
    const brand = Object.assign(new BrandingModel(), { id: 'route-id', name: 'route' });
    expect(operation.calledOnceWithExactly(brand, 'menu')).to.equal(true);
    expect(response.body).to.deep.equal(result);
  });
  it('honors a registered extension and audits the selected tenant only after reset', async () => {
    hasConfigModel = sinon.stub().callsFake((key: string) => key === 'custom-settings');
    const response = await post(body, 'custom-settings');
    expect(response.status).to.equal(200);
    expect(operation.calledOnceWithExactly(Object.assign(new BrandingModel(), { id: 'route-id', name: 'route' }), 'custom-settings')).to.equal(true);
    expect(audit.calledOnceWithExactly(sinon.match({ id: 'admin-id' }), route.action,
      { brandId: 'route-id', configKey: 'custom-settings' })).to.equal(true);
    sinon.assert.callOrder(operation, audit);
  });
  it('honors an application registry that excludes a built-in model', async () => {
    hasConfigModel = sinon.stub().returns(false);
    expect((await post()).status).to.equal(400);
    expect(operation.called).to.equal(false);
    expect(audit.called).to.equal(false);
  });
  for (const key of ['dashboardTableConfig', 'dashboardConfigLegacySnapshot']) {
    it('reports retirement only after authorization and validation for ' + key, async () => {
      const lookup = sinon.stub().returns(true);
      hasConfigModel = lookup;
      expect((await post(body, key, 'admin-other')).status).to.equal(403);
      expect((await post(body, key, 'researcher')).status).to.equal(403);
      expect((await post(body, key, '', false)).status).to.equal(401);
      expect((await post(body, key, 'admin-default', true, false)).status).to.equal(403);
      expect((await post({ branding: 'other' }, key)).status).to.equal(400);
      const response = await post(body, key);
      expect(response.status).to.equal(410);
      expect(response.body).to.deep.equal({ message: 'Retired configuration key' });
      expect(lookup.called).to.equal(false);
      expect(operation.called).to.equal(false);
      expect(audit.called).to.equal(false);
    });
  }
  for (const key of ['unknown-config', 'prototype', '__proto__', 'menu.items', 'constructor']) {
    it('rejects without touching data for ' + key, async () => {
      const response = await post(body, key);
      expect(operation.called).to.equal(false);
      expect(audit.called).to.equal(false);
      expect(response.status).to.equal(400);
    });
  }
  it('rejects a missing key at validation before dispatch', () => {
    expect(validateApiRouteRequest({ params: {}, body, query: {}, headers: {} } as any, route).valid).to.equal(false);
    expect(operation.called).to.equal(false);
    expect(audit.called).to.equal(false);
  });
  it('rejects absent and unknown reset bodies before model lookup, mutation or audit', async () => {
    hasConfigModel = sinon.stub().returns(true);
    for (const payload of [absent, { nested: 'unexpected' }]) {
      const response = await post(payload);
      expect(response.status).to.equal(400);
    }
    expect(hasConfigModel.called).to.equal(false);
    expect(operation.called).to.equal(false);
    expect(audit.called).to.equal(false);
  });

  it('rejects tenant overrides and malformed input before service calls', async () => {
    for (const invalid of [{ branding: 'other' }, { configKey: 'homePanels' }, []]) {
      expect((await post(invalid)).status).to.equal(400);
    }
    expect(operation.called).to.equal(false);
    expect(audit.called).to.equal(false);
    expect(
      validateApiRouteRequest(
        { params: { appConfigId: 'menu.items' }, body: {}, query: {}, headers: {} } as any,
        resetAppConfigRoute
      ).valid
    ).to.equal(false);
  });
});
