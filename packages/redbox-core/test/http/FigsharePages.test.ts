import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpPolicies } from '../../src/http/express/policies';
import { createFigsharePageAccess } from '../../src/http/express/figsharePages';
import { mountPageRoutes } from '../../src/http/express/pages';
import { mountFormDeliveryRoutes } from '../../src/http/express/formDelivery';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { pageInputFixture } from '../helpers/pageInputFixture';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const sync = '/admin/integrations/figshare/sync';
const edit = '/record/form/auto/oid-1?edit=true&apiVersion=2.0';

async function fixture({ root = '', standalone = false, custom = false, deny = false } = {}) {
  const policy = httpPolicyFixture();
  const page = await pageInputFixture();
  const actor = { ...policy.actor, roles: ['Admin', 'Restricted'].map(name => ({
    id: name + '-id', name, brandId: policy.brand.id,
  })) };
  policy.authenticate.resolves(actor);
  const brand = Object.assign(new BrandingModel(), policy.brand);
  brand.roles = actor.roles.map(({ id, name }) => Object.assign(new RoleModel(), {
    id, name, branding: Object.assign(new BrandingModel(), policy.brand),
  }));
  const account = Object.assign(new UserModel(), { id: actor.id, username: actor.username, roles: [...brand.roles] });
  const session = { branding: brand.name, portal: 'portal', authenticationVersion: 6, passport: { user: actor.id } };
  const userById = sinon.stub().resolves(account);
  const adminId = sinon.stub().returns(brand.roles[0].id);
  const getRole = sinon.spy((current: BrandingModel, name: string) => current.roles.find(role => role.name === name));
  const publishing = { administrationEnabled: true, enabled: false, connection: { token: 'private-token' } };
  const access = createFigsharePageAccess({
    enabled: current => current === brand && publishing.administrationEnabled,
    brandById: id => id === brand.id ? brand : undefined, adminId, userById, getRole,
  });
  page.settings.resolves({
    menu: { items: [], showSearch: true }, homePanels: { panels: [] }, figsharePublishing: publishing,
    ...(custom ? { adminSidebar: { sections: [{ id: 'custom', titleKey: 'section', items: [
      { id: 'other', labelKey: 'custom-sync', href: '/admin/other/../integrations/figshare/sync?custom=1' },
    ] }], footerLinks: [] } } : {}),
  });
  page.translate.callsFake((_brand, _language, key) => key === 'admin-nav-figshare-sync' ? 'Translated sync' : key);
  const policyConfiguration = portalHttpPolicies();
  if (deny) policyConfiguration.AdminController = { figshareSyncIndex: false };
  const pages = {
    ...page.input, pathRules: { ...page.input.pathRules, ...policy.input.pathRules }, rootContext: root, policyConfiguration, policies: createHttpPolicies(policy.input),
    ...(standalone ? {} : { figshareAccess: access }),
  };
  const router = express.Router();
  router.use((req, _res, next) => {
    Object.assign(req, { session: structuredClone(session), user: actor, isAuthenticated: () => !!session.passport.user });
    next();
  });
  const form = { id: 'form-1', name: 'saved-form', branding: brand.id,
    configuration: { name: 'saved-form', type: 'rdmp', componentDefinitions: [] } };
  const record = { redboxOid: 'oid-1', revision: 3, workflow: { stage: 'initial' }, metadata: { title: 'Saved' },
    metaMetadata: { brandId: brand.id, type: 'rdmp', form: form.name } };
  const delivery = {
    forms: { getFormByName: sinon.stub().returns(of(form)), getFormByStartingWorkflowStep: sinon.stub().returns(of(form)),
      getForm: sinon.stub().resolves(form), buildClientFormConfig: sinon.stub().resolves(form.configuration),
      discoverValidationOperations: sinon.stub().resolves([]) },
    loadRecord: sinon.stub().resolves(record),
    recordTypes: { get: sinon.stub().returns(of({ name: 'rdmp', integrationStatus: { roles: ['Restricted'] } })) },
    workflowSteps: { getFirst: sinon.stub().returns(of({ name: 'draft', config: { form: form.name } })) },
    prehydrate: { build: sinon.stub().resolves({}) }, canView: sinon.stub().resolves(true),
    canEdit: sinon.stub().resolves(true), fingerprint: sinon.stub().resolves('fingerprint'),
  };
  mountFormDeliveryRoutes(router, {
    ...pages, delivery, translateFormError: (_brand, _language, key) => key,
    contextVariables: { evaluateContextVariables: () => ({}) },
    figshare: { settings: pages.settings, figshareAccess: pages.figshareAccess, getRole: access.getRole },
  });
  mountPageRoutes(router, pages);
  await pages.artifacts.initialize();
  const app = express();
  app.use(root || '/', router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing listener');
  const base = root + '/default/portal';
  const request = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch('http://127.0.0.1:' + address.port + base + path, { headers, redirect: 'manual' });
    const text = await res.text();
    assert.doesNotMatch(text, /private-token|administrationEnabled|private-error/);
    if (res.status !== 200) assert.doesNotMatch(text, /admin-figshare-sync/);
    return { status: res.status, headers: res.headers, text };
  };
  async function meta(path = edit) {
    const response = await request(path);
    assert.equal(response.status, 200);
    return JSON.parse(response.text).meta;
  }
  return { request, meta, base, session, publishing, actor, account, adminId, policy, userById, brand, getRole, delivery, record,
    async close() {
      server.close();
      await once(server, 'close');
      await pages.artifacts.close();
    } };
}

describe('Figshare portal browser composition', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  afterEach(async () => { await f.close(); });

  it('renders translated current navigation, nonce and rooted assets independently of publishing', async () => {
    f = await fixture({ root: '/repository' });
    const response = await f.request(sync);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    assert.match(response.text, /<admin-figshare-sync ngCspNonce="[^"]+"/);
    assert.ok(response.text.includes('href="' + f.base + sync + '" aria-current="page"'));
    assert.match(response.text, /Translated sync/);
    for (const asset of ['main', 'styles']) assert.ok(response.text.includes('/repository/angular/admin-figshare-sync/browser/' + asset));
    assert.doesNotMatch(response.text, /admin-figshare-sync\/browser\/polyfills/);
  });

  it('hides disabled pages before redirects and rejects missing, bearer and stale sessions', async () => {
    f = await fixture();
    f.session.passport.user = '';
    f.publishing.administrationEnabled = false;
    assert.equal((await f.request(sync)).status, 404);
    f.publishing.administrationEnabled = true;
    assert.equal((await f.request(sync)).status, 401);
    f.session.passport.user = f.actor.id;
    assert.equal((await f.request(sync, { authorization: 'Bearer ignored' })).status, 401);
    f.session.authenticationVersion = 5;
    assert.equal((await f.request(sync)).status, 401);
    f.session.authenticationVersion = 6;
    f.session.passport.user = 'other';
    assert.equal((await f.request(sync)).status, 401);
    f.session.passport.user = f.actor.id;
    f.account.username = 'renamed';
    assert.equal((await f.request(sync)).status, 401);
    f.userById.resolves(null);
    assert.equal((await f.request(sync)).status, 401);
  });

  it('requires the configured current brand membership and a usable account', async () => {
    f = await fixture();
    f.adminId.returns('different-admin');
    assert.equal((await f.request(sync)).status, 403);
    f.adminId.returns(f.actor.roles[0].id);
    f.account.disabled = true;
    assert.equal((await f.request(sync)).status, 403);
    f.account.disabled = false;
    f.account.roles[0].branding.id = 'foreign';
    assert.equal((await f.request(sync)).status, 403);
    f.userById.rejects(new Error('private-error'));
    assert.equal((await f.request(sync)).status, 503);
  });

  it('checks original scope for custom rooted destinations and tolerates optional lookup failures', async () => {
    f = await fixture({ root: '/repository', custom: true });
    assert.match((await f.request('/admin')).text, /custom=1/);
    f.session.portal = 'other';
    assert.equal((await f.request(sync)).status, 401);
    assert.doesNotMatch((await f.request('/admin')).text, /custom=1/);
    f.session.portal = 'portal';
    f.session.branding = 'foreign';
    assert.equal((await f.request(sync)).status, 401);
    assert.doesNotMatch((await f.request('/admin')).text, /custom=1/);
    f.session.branding = 'default';
    f.userById.rejects(new Error('private-error'));
    const home = await f.request('/admin');
    assert.equal(home.status, 200);
    assert.doesNotMatch(home.text, /custom=1/);
  });

  it('honours explicit policy denial for both the destination and sidebar', async () => {
    f = await fixture({ deny: true });
    assert.equal((await f.request(sync)).status, 403);
    assert.ok(!(await f.request('/admin')).text.includes(f.base + sync));
  });

  it('uses the destination path policy for the direct request and custom link', async () => {
    f = await fixture({ custom: true, root: '/repository' });
    f.policy.getRulesFromPath.withArgs('/default/portal' + sync).returns({ restricted: true });
    f.policy.canRead.returns(false);
    assert.equal((await f.request(sync)).status, 403);
    const home = await f.request('/admin');
    assert.equal(home.status, 200);
    assert.doesNotMatch(home.text, /custom=1/);
  });

  it('adds only the hint with hydrated allowed roles and both record permissions', async () => {
    f = await fixture();
    assert.ok(!('figshareAdministration' in await f.meta('/record/form/rdmp?edit=true&apiVersion=2.0')));
    const allowed = await f.meta();
    assert.equal(allowed.figshareAdministration, true);
    assert.ok(f.getRole.calledWith(f.brand, 'Restricted'));
    f.publishing.administrationEnabled = false;
    const original = await f.meta();
    assert.deepEqual(allowed, { ...original, figshareAdministration: true });
    assert.ok(!('figshareAdministration' in original));
    f.publishing.administrationEnabled = true;
    f.delivery.canView.resolves(false);
    assert.ok(!('figshareAdministration' in await f.meta()));
    f.delivery.canView.resolves(true);
    f.delivery.canEdit.resolves(false);
    assert.ok(!('figshareAdministration' in await f.meta(edit.replace('edit=true', 'edit=false'))));
    f.delivery.canEdit.resolves(true);
    f.record.metaMetadata.brandId = 'foreign';
    assert.equal((await f.request(edit)).status, 403);
  });

  it('omits the hint for actions, missing or removed roles and unavailable identity', async () => {
    f = await fixture();
    for (const integrationStatus of [{ action: 'custom' }, { roles: ['unknown'] }]) {
      f.delivery.recordTypes.get.returns(of({ name: 'rdmp', integrationStatus }));
      assert.ok(!('figshareAdministration' in await f.meta()));
    }
    f.delivery.recordTypes.get.returns(of({ name: 'rdmp', integrationStatus: { roles: ['Restricted'] } }));
    f.session.portal = 'other';
    assert.ok(!('figshareAdministration' in await f.meta()));
    f.session.portal = 'portal';
    f.account.roles.pop();
    assert.ok(!('figshareAdministration' in await f.meta()));
    f.userById.rejects(new Error('private-error'));
    assert.ok(!('figshareAdministration' in await f.meta()));
  });

  it('retains standalone anonymous redirect and authenticated bearer concealment', async () => {
    f = await fixture({ standalone: true });
    f.policy.authenticate.resolves(false);
    assert.equal((await f.request(sync)).status, 302);
    f.policy.authenticate.resolves(f.actor);
    assert.equal((await f.request(sync, { authorization: 'Bearer ignored' })).status, 404);
  });
});
