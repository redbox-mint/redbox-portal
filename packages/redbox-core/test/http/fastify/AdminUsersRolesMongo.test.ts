import { withoutSideEffects } from './noSideEffects.js';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { identityAdministrationDeclarations } from '../../../src/http/identityRoutes.js';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime.js';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture.js';
import { session, wire, type Fixture } from './mutationDifferentialSupport.js';

describe('Admin users and roles on the native host', function () {
  this.timeout(120000);
  let f: Fixture;
  let auth: Awaited<ReturnType<typeof session>>;
  let base: string;
  let admin: string, reader: string, foreign: string;
  const identities = () => getIdentityRepositories(f.owner);
  const createUser = async (username: string, roles: string[], details = {}) =>
    identities().create('user', {
      username,
      name: username,
      email: username + '@example.test',
      password: 'test-password',
      type: 'local',
      roles,
      ...details,
    });
  const send = async (path: string, body?: unknown, status = 200) => {
    const run = () =>
      wire(
        base + path,
        body === undefined ? 'GET' : 'POST',
        { ...auth, Origin: referenceOrigin, 'X-Source': 'jsclient', 'Content-Type': 'application/json' },
        body === undefined ? '' : JSON.stringify(body)
      );
    const response = status >= 400 && body !== undefined ? await withoutSideEffects(f, run) : await run();
    assert.equal(response.status, status, path + ' ' + response.text.slice(0, 250));
    return JSON.parse(response.text);
  };
  before(async () => {
    f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: identityAdministrationDeclarations,
    });
    base = f.url + '/default/rdmp/admin';
    auth = await session(f);
    admin = String((await identities().one('role', { name: 'Admin', branding: f.brand.id }))!.id);
    reader = String((await identities().one('role', { name: 'Researcher', branding: f.brand.id }))!.id);
    foreign = String((await identities().one('role', { name: 'Admin', branding: f.otherBrand.id }))!.id);
  });
  after(async () => {
    await f?.close();
  });

  it('AdminUserManagementAjax keeps legacy arrays, pages literal searches, links accounts and audits enable/disable', async () => {
    const primary = await createUser('ajax.primary', [reader]);
    const secondary = await createUser('ajax.secondary', [reader]);
    await createUser('ajaxXexcluded', [reader], { type: 'oidc' });
    const legacy = await send('/users/get');
    assert(Array.isArray(legacy));
    assert(!legacy.find(user => user.id === primary.id).lastLogin);
    const matching = await send('/users/get?searchBy=username&query=ajax.primary');
    assert.deepEqual(
      matching.map((u: { id: string }) => u.id),
      [primary.id]
    );
    const query = '/users/get?pageSize=1&query=AJAX.&role=Researcher&sort=username&order=asc&includeDisabled=true';
    const first = await send(query + '&page=1');
    const second = await send(query + '&page=2');
    assert.deepEqual(first.summary, { numFound: 2, page: 1, start: 0 });
    assert.deepEqual(second.summary, { numFound: 2, page: 2, start: 1 });
    assert.deepEqual([first.records[0].id, second.records[0].id], [primary.id, secondary.id]);
    assert(first.roleCounts.Researcher.active >= 3);
    assert(!JSON.stringify([first, second]).includes('password'));
    await send('/users/get?pageSize=101', undefined, 400);
    await send('/users/get?page=1.5', undefined, 400);
    assert.notEqual((await wire(base + '/users/get?page=1', 'GET')).status, 200);
    const candidates = await send(
      '/users/link/candidates?primaryUserId=' + primary.id + '&query=' + secondary.username
    );
    assert(candidates.some((u: { id: string }) => u.id === secondary.id));
    const linked = await send('/users/link', { primaryUserId: primary.id, secondaryUserId: secondary.id });
    assert.equal(linked.primary.id, primary.id);
    assert.equal(linked.linkedAccounts[0].id, secondary.id);
    assert('rolesMerged' in linked.impact && 'recordsRewritten' in linked.impact);
    assert.equal((await send('/users/' + primary.id + '/links')).linkedAccounts.length, 1);
    assert.equal((await send('/users/' + primary.id + '/disable', {})).status, true);
    const active = await send('/users/get');
    assert(!active.some((u: { id: string }) => [primary.id, secondary.id].includes(u.id)));
    const disabled = await send('/users/get?includeDisabled=true');
    assert(disabled.find((u: { id: string }) => u.id === primary.id).effectiveLoginDisabled);
    assert.equal(disabled.find((u: { id: string }) => u.id === secondary.id).disabledByPrimaryUserId, primary.id);
    const available = await send('/users/get?query=ajax.&candidates=true&includeDisabled=true&page=1');
    assert.equal(available.summary.numFound, 0);
    assert(available.roleCounts.Researcher.disabled >= 1);
    assert.equal((await send('/users/' + primary.id + '/enable', {})).status, true);
    const audit = await send('/users/' + primary.id + '/audit');
    assert.equal(audit.user.id, primary.id);
    for (const action of ['link-accounts', 'disable-user', 'enable-user'])
      assert(audit.records.some((r: { action: string }) => r.action === action));
    const aliasLogin = await wire(
      f.url + '/user/login_local',
      'POST',
      { ...auth, Origin: referenceOrigin, 'X-Source': 'jsclient', 'Content-Type': 'application/json' },
      JSON.stringify({ username: secondary.username, password: 'test-password', branding: 'default', portal: 'rdmp' })
    );
    assert.equal(aliasLogin.status, 200);
    const profile = JSON.parse(aliasLogin.text).user;
    assert.equal(profile.id, primary.id);
    assert(!profile.lastLogin);
    assert((await identities().one('user', { id: secondary.id }))?.lastLogin);
    assert(!(await identities().one('user', { id: primary.id }))?.lastLogin);
    auth = await session(f);
    await send('/roles/' + reader + '/users/' + secondary.id + '/remove', {}, 400);
    const denied = await withoutSideEffects(f, () => send('/roles/user', { userid: secondary.id, roles: ['Admin'] }));
    assert.equal(denied.status, false);
  });

  it('AdminUsersRolesDeferred exposes only enabled methods, default role and sanitized summaries', async () => {
    const options = await send('/users/options');
    assert.deepEqual(options, { signInMethods: ['local'] });
    const v2 = await send('/users/options?apiVersion=2.0');
    assert.deepEqual(v2, { data: options, meta: {} });
    const local = await send('/users/get?signIn=local');
    assert(local.every((u: { type: string }) => u.type === 'local'));
    const lastLogin = local.find((u: { username: string }) => u.username === 'pilot-admin').lastLogin;
    assert.equal(new Date(lastLogin).toISOString(), lastLogin);
    await send('/users/get?signIn=unknown', undefined, 400);
    await send('/users/get?signIn=oidc', undefined, 400);
    const roles = await send('/roles/get');
    assert.deepEqual(
      roles.find((r: { id: string }) => r.id === admin),
      { id: admin, name: 'Admin', description: '', descriptionKey: 'admin-roles-description-admin', isDefault: false }
    );
    assert(!roles.some((r: { id: string }) => r.id === foreign || 'users' in r));
  });

  it('persists and clears plain text descriptions, rejects invalid input and requires a brand admin session with CSRF', async () => {
    const url = '/roles/' + reader + '/description';
    const body = { description: '  A custom role description  ' };
    const post = (headers: Record<string, string>) =>
      wire(
        base + url,
        'POST',
        { ...headers, Origin: referenceOrigin, 'X-Source': 'jsclient', 'Content-Type': 'application/json' },
        JSON.stringify(body)
      );
    assert.equal((await withoutSideEffects(f, () => post({ Cookie: auth.Cookie }))).status, 403);
    assert.equal((await withoutSideEffects(f, () => post({}))).status, 401);
    for (const description of ['x'.repeat(501), 'bad\u0000text', null]) await send(url, { description }, 400);
    await send(url, { ...body, name: 'unexpected' }, 400);
    await send('/roles/' + foreign + '/description', body, 400);
    assert.equal((await send(url, body)).status, true);
    assert.equal((await identities().one('role', { id: reader }))!.description, body.description.trim());
    assert.equal(
      (await send('/roles/get')).find((r: { id: string }) => r.id === reader).description,
      body.description.trim()
    );
    await send(url, { description: '' });
    assert.equal((await identities().one('role', { id: reader }))!.description, '');
  });

  it('updates the sole membership in place, protects the default and retains foreign memberships', async () => {
    const role = await identities().create('role', { name: 'Deferred test', branding: f.brand.id });
    const user = await createUser('deferred', [String(role.id), foreign]);
    const memberships = f.client.db().collection('role_users__user_roles');
    const where = { user_roles: new ObjectId(String(user.id)) };
    const edge = await memberships.findOne({ ...where, role_users: new ObjectId(String(role.id)) });
    assert(edge);
    let guest = await identities().one('role', { name: 'Guest', branding: f.brand.id });
    const url = (roleId: string | number) => '/roles/' + roleId + '/users/' + user.id + '/remove';
    if (!guest) {
      await send(url(role.id), {}, 400);
      guest = await identities().create('role', { name: 'Guest', branding: f.brand.id });
    }
    assert.equal((await send('/roles/get')).find((r: { isDefault: boolean }) => r.isDefault).id, guest.id);
    await send(url(foreign), {}, 400);
    const result = await send(url(role.id), {});
    assert.deepEqual(result.roles, [{ id: guest.id, name: 'Guest' }]);
    assert.equal(String((await memberships.findOne({ _id: edge._id }))!.role_users), guest.id);
    await send(url(role.id), {}, 400);
    await send(url(guest.id), {}, 400);
    await send('/roles/user', { userid: user.id, roles: [] }, 400);
    assert.equal((await send('/roles/user', { userid: user.id, roles: ['Researcher', 'Deferred test'] })).status, true);
    assert.deepEqual((await send(url(role.id), {})).roles, [{ id: reader, name: 'Researcher' }]);
    assert.deepEqual(
      (await memberships.find(where).toArray()).map(row => String(row.role_users)).sort(),
      [reader, foreign].sort()
    );
    assert.equal(await identities().removeRoleMembership(user.id, role.id, guest.id), false);
    assert.equal(await identities().removeRoleMembership(user.id, role.id), false);
  });

  it('protects the last active admin through both membership endpoints', async () => {
    const actor = await identities().one('user', { username: 'pilot-admin' });
    assert(actor);
    await createUser('disabled-admin', [admin], { loginDisabled: true });
    await send('/roles/' + admin + '/users/' + actor.id + '/remove', {}, 400);
    // The last-Admin check runs inside updateUserRoles. Require one attempted call and unchanged membership.
    const result = await withoutSideEffects(f, () => send('/roles/user', { userid: actor.id, roles: ['Researcher'] }), {
      expectedCalls: { 'profile:updateUserRoles': 1 },
    });
    assert.equal(result.status, false);
    assert.match(result.message, /last active Admin/);
    assert.equal(
      (await send('/users/get?excludeRole=Admin&page=1')).records.some((u: { id: string }) => u.id === actor.id),
      false
    );
  });
});
