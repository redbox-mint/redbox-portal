import express from 'express';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { createHttpPolicies } from '../../src/http/express/policies';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { mountAdminOperationRoutes, adminOperationRoutes } from '../../src/http/express/adminOperations';
import { resolveEffectivePolicies } from '../../src/http/express/policies';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import * as sinon from 'sinon';
import { authorizedEmailTestBody, testAuthorizedEmailRoute } from '../../src/api-routes/groups/appconfig';
import { validateApiRouteRequest } from '../../src/api-routes';
import { auth } from '../../src/config/auth.config';
import { createDomainFixture } from '../services/testHelper';

const path = '/default/rdmp/admin/appconfig/authorizedDomainsEmails/test';
describe('Authorized email admin tester', () => {
  let saved: any;
  let resolve: sinon.SinonStub;
  let write: sinon.SinonStub;
  let log: ReturnType<typeof createDomainFixture>['log'];
  beforeEach(() => {
    saved = { enabled: true, domainsAaf: [' Uni.EDU.au. '], emailsOidc: [' Guest@Other.org '] };
    resolve = sinon.stub().callsFake((brand: string) => ({
      authorizedDomainsEmails: brand === 'default' ? saved : { enabled: true, domainsAaf: ['other.org'] },
    }));
    write = sinon.stub();
    log = createDomainFixture().log;
  });
  afterEach(() => sinon.restore());
  async function post(body: unknown, branding = 'default', role = 'admin-default', authenticated = true, token = true) {
    const policy = httpPolicyFixture();
    policy.getBrand.resolves({ id: 'brand-' + branding, name: branding });
    const actor = { ...policy.actor, roles: [{ id: role, brandId: role === 'admin-other' ? 'brand-other' : 'brand-' + branding,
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
      settings: { getAppConfigurationForBrand: resolve, createOrUpdateConfig: write, resetConfig: sinon.stub(),
        testConnection: sinon.stub(), getMaskedAppConfigurationForBrand: sinon.stub() },
      log, csrf, policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(),
      audit: sinon.stub(), reloadTranslations: sinon.stub(), invalidateAssets: sinon.stub(),
    });
    return require('supertest')(app).post(testAuthorizedEmailRoute.path.replace(':branding', branding).replace(':portal', 'portal')).send(body);
  }
  async function check(body: unknown, branding = 'default') {
    const result = await post(body, branding);
    expect(result.status).to.equal(200);
    return result.body;
  }
  it('explains account-creation matching in the UI and preserves the detailed tester help', async () => {
    const translations = JSON.parse(readFileSync(resolvePath(__dirname, '../../../../language-defaults/en/translation.json'), 'utf8'));
    const template = readFileSync(resolvePath(__dirname, '../../../../angular/projects/researchdatabox/app-config/src/app/app-config.component.html'), 'utf8');
    expect(template).to.include("'admin-config-account-creation-matching' | i18next");
    const help = translations['admin-config-account-creation-matching'];
    expect(help).to.include('A new account');
    expect(help).to.include('email domain OR full email address');
    expect(help).to.include('identity provider');
    const testerHelp = translations['admin-config-address-matching-help'];
    expect(testerHelp).to.include('Matching ignores letter case');
    expect(testerHelp).to.include('when creating AAF and OIDC accounts');
    expect(testerHelp).to.include('Domains match exactly, without subdomains');
    expect(testerHelp).to.include('Empty lists for a provider allow everyone');
    expect(testerHelp).not.to.include('case-sensitive');
  });
  it('registers an Admin-only, CSRF-protected POST with the auth and validation policies', async () => {
    expect(adminOperationRoutes).to.include(testAuthorizedEmailRoute);
    expect(testAuthorizedEmailRoute.method).to.equal('post');
    expect(testAuthorizedEmailRoute.csrf).to.equal(true);
    expect(testAuthorizedEmailRoute.controller).to.equal('AppConfigController');
    expect(testAuthorizedEmailRoute.action).to.equal('testAuthorizedEmail');
    expect(resolveEffectivePolicies(testAuthorizedEmailRoute, portalHttpPolicies()).map(name => String(name).toLowerCase()))
      .to.include.members(['brandingandportal', 'iswebserviceauthenticated', 'checkauth']);
    expect((await post({ email: 'person@uni.edu.au', provider: 'aaf' }, 'default', 'admin-default', true, false)).status).to.equal(403);
    expect(auth.rules).to.deep.include({ path: testAuthorizedEmailRoute.path, role: 'Admin', can_update: true });
    expect(testAuthorizedEmailRoute.extensions?.['x-redbox-roles']).to.deep.equal(['Admin']);
  });
  for (const [name, authenticated, roleId, expected] of [
    ['anonymous', false, '', false],
    ['Researcher', true, 'researcher', false],
    ['Admin of another brand', true, 'admin-other', false],
    ['Admin of this brand', true, 'admin-default', true],
  ] as const) {
    it(`authorization policy ${expected ? 'allows' : 'denies'} ${name}`, async () => {
      const result = await post({ email: 'person@uni.edu.au', provider: 'aaf' }, 'default', roleId, authenticated);
      expect(result.status).to.equal(expected ? 200 : authenticated ? 403 : 401);
      expect(resolve.called).to.equal(expected);
    });
  }
  it('uses the route brand, not session brand or a supplied tenant id', async () => {
    expect((await check({ email: 'person@uni.edu.au', provider: 'aaf' }))).to.deep.equal({ allowed: true, reason: 'allowed-domain', matchedRule: 'uni.edu.au' });
    expect(resolve.calledOnceWithExactly('default')).to.equal(true);
    expect((await check({ email: 'person@uni.edu.au', provider: 'aaf' }, 'other'))).to.deep.equal({ allowed: false, reason: 'denied' });
  });
  it('matches incoming claim normalization for both providers and reports exact email rules', async () => {
    expect((await check({ email: 'Person@UNI.edu.au', provider: 'aaf' })).allowed).to.equal(true);
    expect((await check({ email: 'Guest@OTHER.org', provider: 'oidc' }))).to.deep.equal({ allowed: true, reason: 'allowed-exception', matchedRule: 'guest@other.org' });
  });
  it('replaces saved settings with the unsaved draft without merging, mutation or persistence', async () => {
    const before = JSON.stringify(saved);
    const draft = Object.freeze({ enabled: true, domainsAaf: Object.freeze([' Draft.ORG. ']) });
    expect((await check({ email: 'person@draft.org', provider: 'aaf', draft }))).to.deep.equal({ allowed: true, reason: 'allowed-domain', matchedRule: 'draft.org' });
    expect(resolve.called).to.equal(false);
    expect((await check({ email: 'person@uni.edu.au', provider: 'aaf', draft })).allowed).to.equal(false);
    expect((await check({ email: 'person@uni.edu.au', provider: 'aaf', draft: {} }))).to.deep.equal({ allowed: true, reason: 'disabled' });
    expect((await check({ email: 'person@uni.edu.au', provider: 'aaf' })).allowed).to.equal(true);
    expect(JSON.stringify(saved)).to.equal(before);
    expect(write.called).to.equal(false);
  });
  it('reports empty provider lists separately from restriction off and denial', async () => {
    expect((await check({ email: 'person@other.org', provider: 'aaf', draft: { enabled: true } }))).to.deep.equal({ allowed: true, reason: 'unrestricted' });
    expect((await check({ email: 'person@other.org', provider: 'aaf', draft: { enabled: false } }))).to.deep.equal({ allowed: true, reason: 'disabled' });
    expect((await check({ email: 'person@staff.uni.edu.au', provider: 'aaf' }))).to.deep.equal({ allowed: false, reason: 'denied' });
  });
  for (const body of [
    {}, { email: 'bad', provider: 'aaf' }, { email: '@', provider: 'aaf' },
    { email: 'person@uni.edu.au', provider: 'local' },
    { email: 'person@uni.edu.au', provider: 'AAF' },
    { email: 'a'.repeat(255) + '@uni.edu.au', provider: 'aaf' },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: null },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: { nested: 'unexpected' } },
    { email: 'person@uni.edu.au', provider: 'aaf', branding: 'other' },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: { enabled: 1 } },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: { domainsAaf: 'uni.edu.au' } },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: { domainsAaf: [42] } },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: { domainsAaf: Array(501).fill('uni.edu.au') } },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: { domainsAaf: ['x'.repeat(255)] } },
    { email: 'person@uni.edu.au', provider: 'aaf', draft: { secret: 'ignored?' } },
  ]) {
    it('rejects malformed or oversized input before evaluating', async () => {
      expect(authorizedEmailTestBody.safeParse(body).success).to.equal(false);
      const validation = validateApiRouteRequest({
        method: 'POST', path, headers: { 'content-type': 'application/json' }, params: {}, query: {}, body,
      }, testAuthorizedEmailRoute);
      expect(validation.valid).to.equal(false);
      const response = await post(body);
      expect(response.status).to.equal(400);
      expect(response.body).to.deep.equal({ message: 'Invalid settings request' });
      expect(resolve.called).to.equal(false);
      expect(write.called).to.equal(false);
    });
  }
  it('contract validation rejects bad syntax, provider and oversized drafts', async () => {
    for (const body of [
      { email: 'invalid', provider: 'aaf' },
      { email: 'person@uni.edu.au', provider: 'local' },
      { email: 'person@uni.edu.au', provider: 'aaf', draft: { emailsAaf: Array(501).fill('x@y.org') } },
    ]) {
      expect(validateApiRouteRequest({ method: 'POST', path, headers: {}, params: {}, query: {}, body } as any, testAuthorizedEmailRoute).valid).to.equal(false);
    }
  });
  it('does not log the tested address, matched rule or draft', async () => {
    await check({ email: 'person@uni.edu.au', provider: 'aaf' });
    for (const logger of Object.values(log)) {
      if (typeof logger === 'function' && 'called' in logger) expect((logger as any).called).to.equal(false);
    }
  });
});
