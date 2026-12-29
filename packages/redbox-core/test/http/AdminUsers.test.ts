import assert from 'node:assert/strict';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { AuthenticationAccounts } from '../../src/authentication/Accounts';
import { Services as Users } from '../../src/identity/Users';
import { Services as Roles } from '../../src/identity/Roles';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { adminUserRoutes, mountAdminUsers } from '../../src/http/express/adminUsers';
import { mountIdentityAdministrationRoutes } from '../../src/http/express/identityAdministration';
import { mountIdentityLinkRoutes } from '../../src/http/express/identityLinks';
import { ownedHttpDeclarations } from '../../src/http/express/apiManifest';
import { httpRouteFixture } from '../helpers/httpRouteFixture';

const base = '/default/portal/admin/';
const update = { userid: 'b', roles: ['Guest'] };
const remove = 'roles/member/users/b/remove';

async function fixture(deny = false) {
  const brand = Object.assign(new BrandingModel(), { id: 'brand-1', name: 'default' });
  const actor = { id: 'user-1', username: 'alice', roles: [{ id: 'admin-role', name: 'Admin', brandId: brand.id }] };
  const session = { branding: brand.name, portal: 'portal', authenticationVersion: 6, passport: { user: actor.id } };
  const admin = { id: 'admin-role', name: 'Admin', branding: brand.id };
  const guest = { id: 'guest', name: 'Guest', branding: brand.id };
  const member = { id: 'member', name: 'Researcher', branding: brand.id, users: [{ password: 'private-value' }] };
  const foreign = { id: 'outside', branding: 'foreign', name: 'Foreign' };
  const rows = [admin, guest, member, { id: 'hidden', name: 'Hidden', branding: brand.id }];
  brand.roles = rows.map(role => Object.assign(new RoleModel(), { id: role.id, name: role.name }));
  const user = (id: string) => ({ id, name: 'Name [1]', username: id, email: id + '@example.org', type: 'oidc' });
  const records = [
    { ...user('b'), hasApiKey: true, lastLogin: '2026-05-01', additionalAttributes: { other: 'private-value' } },
    user('a'), { ...user('c'), accountLinkState: 'linked-alias', linkedPrimaryUserId: 'primary' },
    { ...user('d'), accountLinkState: 'linked-alias', linkedPrimaryUserId: 'enabled' },
    { ...user('e'), name: 'hidden-name' }, user('hidden-user'),
  ];
  const links = ['primary', 'enabled'].map((primaryUserId, index) => ({
    primaryUserId, secondaryUserId: index ? 'd' : 'c', brandId: brand.id, status: 'active',
  }));
  const list = sinon.stub().callsFake(async (entity: string, criteria: { id?: string[]; type?: string }) => {
    if (entity === 'userlink') return links;
    if (entity === 'role') return criteria.id ? [...rows, foreign].filter(role => criteria.id?.includes(role.id)) : rows;
    if (criteria.id?.includes('primary')) return [
      { ...user('primary'), loginDisabled: true, type: 'local' }, { ...user('enabled'), type: 'local' },
    ];
    return records.filter(row => !criteria.type || row.type === criteria.type);
  });
  const grants = records.flatMap(row => [member, foreign].map(role => ({ user_roles: row.id, role_users: role.id })));
  const target = { ...user('b'), roles: [member, foreign], accountLinkState: 'active' };
  const repository = {
    list, memberships: sinon.stub().resolves(grants), one: sinon.stub().resolves(target),
    create: sinon.stub().resolves({}), update: sinon.stub().resolves([member]), remove: sinon.stub(),
    findOrCreateWorkspace: sinon.stub(), changeMembership: sinon.stub().resolves(true),
    addMemberships: sinon.stub().resolves(), removeMemberships: sinon.stub().resolves(),
    replaceMemberships: sinon.stub(), assignBrandRoles: sinon.stub(), verifyPassword: sinon.stub(),
    findByApiTokenHash: sinon.stub(),
  };
  const canWrite = sinon.stub().returns(true);
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  const f = await httpRouteFixture((router, input) => {
    const defaults = { repository, log: input.log, defaultBrand: () => brand };
    const roles = new Roles.Roles({
      ...defaults, roles: () => rows, refreshBrand: sinon.stub(), loadBrands: () => of(brand),
      auth: () => ({ active: ['local', 'oidc', 'unsupported', 'local'], defaultRole: 'Guest' }),
    });
    const accounts = new AuthenticationAccounts({
      ...defaults, getBrand: () => brand, authConfig: () => ({}), defaultAuthenticatedRole: () => undefined,
      nestedRoles: () => [], authorizedEmails: () => ({}), resolveHook: sinon.stub(), event: sinon.stub(),
    });
    const users = new Users.Users({ ...defaults, accounts, roles });
    const policyConfiguration = portalHttpPolicies();
    if (deny) policyConfiguration.AdminController = { getUsers: false };
    const ports = { ...input, users, roles, csrf, policyConfiguration, composedAdminUsers: true,
      hiddenUsers: ['hidden-name', 'hidden-user'], hiddenRoles: ['Hidden'] };
    router.use((req, _res, next) => {
      Object.assign(req, { session: structuredClone(session), user: actor, isAuthenticated: () => !!session.passport.user });
      if (req.method === 'POST' && !req.headers['x-csrf-token']) req.headers['x-csrf-token'] = csrf.generateToken(req);
      next();
    });
    // Mount the older adapters first to catch any remaining overlap.
    mountIdentityAdministrationRoutes(router, ports);
    mountIdentityLinkRoutes(router, ports);
    mountAdminUsers(router, { ...ports, repository, brandById: () => brand,
      pathRules: { getRulesFromPath: sinon.stub().returns([{}]), canRead: sinon.stub().returns(true), canWrite } });
  });
  // Production authenticates the current session user, not a separate default Admin.
  f.authenticate.resolves(actor);
  const request = async (path: string, body?: unknown, headers?: Record<string, string>) => {
    const result = await f.request(base + path, { method: body === undefined ? 'GET' : 'POST', body, headers });
    assert.doesNotMatch(result.text, /private-value|hidden-name|hidden-user|additionalAttributes|hasApiKey|Foreign|password/);
    return result;
  };
  return { ...f, request, actor, session, repository, brand, target, admin, guest, member, grants, canWrite, records };
}

describe('composed browser user administration', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  afterEach(async () => { await f.close(); });

  it('owns all six typed routes once and returns active options and unpopulated visible summaries', async () => {
    f = await fixture();
    assert.equal(adminUserRoutes.length, 6);
    for (const route of adminUserRoutes) {
      assert.deepEqual(ownedHttpDeclarations.filter(item => item.path === route.path && item.method === route.method), [route]);
    }
    assert.deepEqual((await f.request('users/options')).body, { signInMethods: ['local', 'oidc'] });
    const result = await f.request('roles/get?apiVersion=2.0');
    assert.deepEqual(result.body.data.map((role: RoleModel) => role.name), ['Admin', 'Guest', 'Researcher']);
    assert.deepEqual(result.body.data[1], { id: 'guest', name: 'Guest', description: '',
      descriptionKey: 'admin-roles-description-guest', isDefault: true });
    sinon.assert.calledOnceWithExactly(f.repository.list, 'role', { branding: f.brand.id });
  });

  it('validates sign-in and paging before any listing and rejects repeated values', async () => {
    f = await fixture();
    for (const query of ['signIn=aaf', 'signIn%5B%24ne%5D=', 'signIn=oidc&signIn=local', 'page=0', 'pageSize=101', 'sort=roles']) {
      assert.equal((await f.request('users/get?' + query)).status, 400);
    }
    sinon.assert.notCalled(f.repository.list);
  });

  it('filters in persistence and shares one active link read and missing primary batch', async () => {
    f = await fixture();
    const result = await f.request('users/get?signIn=oidc&includeDisabled=true');
    assert.match(result.headers.get('cache-control') ?? '', /no-cache/);
    assert.deepEqual(result.body.map((row: { id: string }) => row.id), ['b', 'a', 'c', 'd']);
    assert.equal(result.body[0].token, 'user-has-token-but-is-suppressed');
    assert.equal(result.body[0].lastLogin, '2026-05-01');
    assert.deepEqual(result.body[0].roles, [{ id: 'member', name: 'Researcher' }]);
    assert.equal(result.body[2].effectiveLoginDisabled, true);
    assert.equal(result.body[2].effectivePrimaryUsername, 'primary');
    assert.equal(result.body[2].disabledByPrimaryUsername, 'primary');
    assert.deepEqual(f.repository.list.args.filter(([entity]) => entity !== 'role'), [
      ['userlink', { brandId: f.brand.id, status: 'active' }], ['user', { type: 'oidc' }],
      ['user', { id: ['primary', 'enabled'] }],
    ]);
  });

  it('clamps literal candidates after role filtering while counting disabled members and aliases separately', async () => {
    f = await fixture();
    const path = 'users/get?signIn=oidc&page=9&pageSize=1&role=Researcher&candidates=true&query=%5B1%5D&apiVersion=2.0';
    const result = await f.request(path);
    assert.deepEqual(result.body.meta, {});
    assert.deepEqual(result.body.data.summary, { page: 2, start: 1, numFound: 2 });
    assert.equal(result.body.data.records[0].id, 'b');
    assert.deepEqual(result.body.data.roleCounts.Researcher, { active: 3, disabled: 1, removableActive: 2 });
    assert.equal((await f.request(path + '&order=desc')).body.data.records[0].id, 'a');
    const excluded = await f.request(path + '&excludeRole=Researcher');
    assert.deepEqual(excluded.body.data.summary, { page: 1, start: 0, numFound: 0 });
    assert.deepEqual(excluded.body.data.roleCounts, result.body.data.roleCounts);
  });

  it('denies bearer, stale session, foreign scope, mismatched configured role and effective policy denial', async () => {
    f = await fixture(true);
    assert.equal((await f.request('users/get')).status, 403);
    assert.equal((await f.request('users/options', undefined, { authorization: 'Bearer ignored' })).status, 401);
    f.session.passport.user = '';
    assert.equal((await f.request('users/options')).status, 401);
    f.session.passport.user = 'user-1';
    f.session.authenticationVersion = 5;
    assert.equal((await f.request('roles/get')).status, 403);
    f.session.authenticationVersion = 6;
    f.session.portal = 'other';
    assert.equal((await f.request('users/options')).status, 403);
    f.session.portal = 'portal';
    f.brand.roles[0].id = 'changed';
    assert.equal((await f.request('users/options')).status, 403);
    sinon.assert.notCalled(f.repository.list);
  });

  for (const mismatch of ['empty', 'neither', 'policy-only', 'session-only']) {
    it(`denies role mutations without matching Admin grants (${mismatch})`, async () => {
      f = await fixture();
      const researcher = mismatch === 'empty' ? [] : [{ id: 'member', brandId: f.brand.id, name: 'Researcher' }];
      const policyActor = { ...f.actor, roles: mismatch === 'policy-only' ? f.actor.roles : researcher };
      if (mismatch !== 'session-only') f.actor.roles = researcher;
      f.authenticate.resolves(policyActor);
      assert.equal((await f.request('roles/member/description', { description: 'example' })).status, 403);
      assert.equal((await f.request(remove, {})).status, 403);
      assert.equal((await f.request('roles/user', update)).status, 403);
      assert.equal((await f.request('roles/get')).status, 403);
      for (const write of [f.repository.update, f.repository.changeMembership, f.repository.addMemberships,
        f.repository.removeMemberships, f.repository.replaceMemberships, f.repository.create]) sinon.assert.notCalled(write);
    });
  }

  it('rejects invalid CSRF, missing write permission and invalid JSON shapes before writes', async () => {
    f = await fixture();
    assert.equal((await f.request('roles/user', update, { 'x-csrf-token': 'invalid' })).status, 403);
    for (const body of [{ ...update, id: 'other' }, { ...update, roles: [] }, { roles: ['Admin'] }]) {
      assert.equal((await f.request('roles/user?userid=b', body)).status, 400);
    }
    assert.equal((await f.request('roles/member/description', { description: 'x'.repeat(501) })).status, 400);
    assert.equal((await f.request(remove, { userId: 'other' })).status, 400);
    f.canWrite.returns(false);
    assert.equal((await f.request(remove, {})).status, 403);
    sinon.assert.notCalled(f.repository.one);
    sinon.assert.notCalled(f.repository.update);
    sinon.assert.notCalled(f.repository.create);
  });

  it('trims descriptions and replaces a sole grant atomically with the configured default', async () => {
    f = await fixture();
    assert.deepEqual((await f.request('roles/member/description', { description: ' New ' })).body,
      { status: true, message: 'Save OK.' });
    sinon.assert.calledOnceWithExactly(f.repository.update, 'role', { id: 'member', branding: f.brand.id }, { description: 'New' });
    assert.deepEqual((await f.request(remove, {})).body, { status: true, roles: [{ id: 'guest', name: 'Guest' }] });
    sinon.assert.calledOnceWithExactly(f.repository.changeMembership, 'b', 'member', 'guest');
    assert.deepEqual(f.repository.create.args.map(([, row]) => row.action), ['update-role-description', 'remove-role-member']);
  });

  it('keeps other brands intact, audits success and returns a safe legacy rejection for an alias', async () => {
    f = await fixture();
    const saved = await f.request('roles/user?userid=other&apiVersion=2.0', update);
    assert.deepEqual(saved.body, { data: { status: true, message: 'Save OK.' }, meta: {} });
    sinon.assert.calledOnceWithExactly(f.repository.addMemberships, 'user', 'b', ['guest']);
    sinon.assert.calledOnceWithExactly(f.repository.removeMemberships, 'user', 'b', ['member']);
    assert.equal(f.repository.create.firstCall.args[1].action, 'update-user-roles');
    f.target.accountLinkState = 'linked-alias';
    assert.deepEqual((await f.request('roles/user', update)).body, { status: false, message: 'Role assignment rejected' });
    sinon.assert.calledOnce(f.repository.create);
  });

  it('blocks sole default and last active Admin removal and rejects stale membership without success audit', async () => {
    f = await fixture();
    f.repository.one.resolves({ ...f.target, roles: [f.guest] });
    assert.equal((await f.request('roles/guest/users/b/remove', {})).status, 400);
    f.repository.one.resolves({ ...f.target, roles: [f.admin] });
    assert.equal((await f.request('roles/admin-role/users/b/remove', {})).status, 400);
    sinon.assert.notCalled(f.repository.changeMembership);
    f.repository.one.resolves({ ...f.target, roles: [f.member, { ...f.member, id: 'stale' }] });
    assert.equal((await f.request('roles/user', update)).body.status, false);
    sinon.assert.notCalled(f.repository.addMemberships);
    sinon.assert.notCalled(f.repository.removeMemberships);
    f.repository.one.resolves(f.target);
    f.repository.changeMembership.resolves(false);
    assert.equal((await f.request(remove, {})).status, 400);
    sinon.assert.calledOnce(f.repository.changeMembership);
    sinon.assert.notCalled(f.repository.create);
    f.repository.list.rejects(new Error('private-value'));
    assert.equal((await f.request('roles/get')).status, 500);
  });
});

describe('admin removal framing and secondary identities', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  afterEach(async () => { await f.close(); });

  function noChanges() {
    sinon.assert.notCalled(f.repository.changeMembership);
    sinon.assert.notCalled(f.repository.addMemberships);
    sinon.assert.notCalled(f.repository.removeMemberships);
    sinon.assert.notCalled(f.repository.create);
  }

  it('rejects unread fixed-length and chunked bodies before target lookup', async () => {
    f = await fixture();
    const { request } = await import('node:http');
    for (const headers of [{ 'Content-Length': '2' }, { 'Transfer-Encoding': 'chunked' }]) {
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(f.url + base + remove, {
          method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' },
        }, res => {
          res.resume();
          res.once('end', () => resolve(res.statusCode));
          res.once('error', reject);
        });
        req.once('error', reject);
        req.end('{}');
      });
      assert.equal(status, 400);
    }
    sinon.assert.notCalled(f.repository.one);
    sinon.assert.notCalled(f.repository.list);
    noChanges();
  });

  it('accepts an absent payload and the Angular empty JSON object with normal CSRF', async () => {
    f = await fixture();
    const response = await fetch(f.url + base + remove, { method: 'POST' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: true, roles: [{ id: 'guest', name: 'Guest' }] });
    assert.equal((await f.request(remove, {})).status, 200);
    sinon.assert.calledTwice(f.repository.changeMembership);
    sinon.assert.calledTwice(f.repository.create);
  });

  it('shows an ID-only secondary with its enabled primary but excludes it from candidates and removable totals', async () => {
    f = await fixture();
    Reflect.deleteProperty(f.records[3], 'accountLinkState');
    Object.assign(f.records[1], { linkedPrimaryUserId: '', accountLinkState: 'active' });
    const path = 'users/get?signIn=oidc&page=1&includeDisabled=true';
    const page = (await f.request(path)).body;
    assert.deepEqual(page.records.map((row: { id: string }) => row.id), ['a', 'b', 'c', 'd']);
    assert.equal(page.records[3].accountLinkState, 'linked-alias');
    assert.equal(page.records[3].effectivePrimaryUsername, 'enabled');
    assert.equal(page.records[3].effectiveLoginDisabled, false);
    assert.deepEqual(page.roleCounts.Researcher, { active: 3, disabled: 1, removableActive: 2 });
    assert.deepEqual(f.repository.list.args.filter(([entity]) => entity === 'user'), [
      ['user', { type: 'oidc' }], ['user', { id: ['primary', 'enabled'] }],
    ]);
    const candidates = (await f.request(path + '&candidates=true')).body;
    assert.deepEqual(candidates.records.map((row: { id: string }) => row.id), ['a', 'b']);
  });

  it('refuses an active-labelled secondary and never audits either rejected operation', async () => {
    f = await fixture();
    f.repository.one.resolves({ ...f.target, linkedPrimaryUserId: 'enabled' });
    assert.equal((await f.request('roles/user', update)).body.status, false);
    assert.equal((await f.request(remove, {})).status, 400);
    noChanges();
  });

  it('does not rely on a retained secondary Admin grant when the primary has none', async () => {
    f = await fixture();
    Reflect.deleteProperty(f.records[3], 'accountLinkState');
    f.grants.push({ user_roles: 'd', role_users: f.admin.id });
    f.repository.one.resolves({ ...f.target, roles: [f.admin] });
    assert.equal((await f.request('roles/user', update)).body.status, false);
    assert.equal((await f.request('roles/admin-role/users/b/remove', {})).status, 400);
    noChanges();
  });
});
