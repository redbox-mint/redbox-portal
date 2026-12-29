import { expect } from 'chai';
const { current, service } = require('../../helpers/portalFixture.cjs');
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('Fixture cleanup failures: ' + failures);
}
import { env } from 'node:process';
import { set as setField } from 'lodash';
const observed = new WeakMap<supertest.Agent, string>();
function sessionField(response: supertest.Response) {
  const prefix = (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const matches = ([] as string[]).concat(response.headers['set-cookie'] ?? [])
    .filter(field => field.startsWith(prefix));
  if (matches.length > 1) throw new Error('Ambiguous session cookie');
  return matches[0];
}
function remember(agent: supertest.Agent, response: supertest.Response) {
  const field = sessionField(response);
  if (field !== undefined) {
    const pair = field.split(';', 1)[0];
    if (pair.indexOf('=') === pair.length - 1) throw new Error('Unexpected empty session cookie');
    observed.set(agent, pair);
    return pair;
  }
  return undefined;
}
const sessions = new Map<supertest.Agent, string>();
async function csrfToken(agent: supertest.Agent, branding = sessions.get(agent) ?? 'default') {
  const response = await agent.get('/csrfToken').query({ branding, portal: 'rdmp' }).expect(200).catch(() => { throw new Error('CSRF handshake failed'); });
  remember(agent, response);
  const value = response.body._csrf;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing session CSRF token');
  return value;
}
type Account = { username: string; password: string; role: 'Admin' | 'Researcher'; id: string };
const identities = new WeakMap<supertest.Agent, Pick<Account, 'id' | 'username' | 'role'>>();
function selectedAdmin() {
  const defaults = current().config.brandingConfigurationDefaults.auth.local.default;
  const username = env.REDBOX_ADMIN_USER ?? defaults.adminUser;
  const password = env.REDBOX_ADMIN_PASSWORD ?? defaults.adminPw;
  if (!username?.trim() || !password) throw new Error('Missing local administrator settings');
  return { username, password, role: 'Admin' as const };
}
function verifyProfile(profile: any, account: Pick<Account, 'id' | 'username' | 'role'>) {
  if (!account.id || profile?.id !== account.id || profile.username !== account.username)
    throw new Error('Unexpected session identity');
  const brand = service('BrandingService').getBrand('default');
  const roles = profile.roles.filter((role: any) => String(role.branding?.id ?? role.branding) === String(brand.id));
  const ids = service('RolesService').getRoleIds(brand.roles, [account.role]);
  expect(roles.some((role: any) => role.name === account.role && ids.includes(role.id))).to.equal(true);
  if (account.role === 'Researcher') expect(roles.some((role: any) => role.name === 'Admin')).to.equal(false);
}
async function authenticate(agent: supertest.Agent, account: Account) {
  const { username, password, role, id } = account;
  const branding = 'default';
  const local = (current().config.brandingAware('default').auth ?? current().config.brandingConfigurationDefaults.auth).local;
  const body = { branding, portal: 'rdmp' };
  setField(body, local.usernameField ?? 'username', username);
  setField(body, local.passwordField ?? 'password', password);
  identities.set(agent, { username, role, id });
  const token = await csrfToken(agent, branding);
  const anonymous = observed.get(agent);
  if (!anonymous) throw new Error('Missing anonymous session handshake');
  sessions.set(agent, branding);
  const response = await agent.post('/user/login_local').set('X-Source', 'jsclient')
    .set('X-CSRF-Token', token).send(body).expect(200).catch(() => { throw new Error('Login request failed'); });
  const authenticated = remember(agent, response);
  if (!authenticated || authenticated === anonymous) throw new Error('Login did not rotate the session cookie');
  verifyProfile(response.body.user, account);
  const profile = (await agent.get('/default/rdmp/user/info').expect(200)).body.user;
  verifyProfile(profile, account);
  return profile;
}
async function closeSessions() {
  await release(...Array.from(sessions, ([agent, branding]) => async () => {
    const token = await csrfToken(agent);
    const previous = observed.get(agent);
    // Confirm the exact cookie under test worked before the logout request.
    let recognized = false;
    if (previous) {
      try {
        const profile = await supertest(current().server).get('/' + branding + '/rdmp/user/info')
          .set('Cookie', previous).expect(200);
        verifyProfile(profile.body.user, identities.get(agent)!);
        recognized = true;
      } catch { /* Still attempt logout. */ }
    }
    const logout = await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    const cleared = sessionField(logout);
    const expires = cleared?.match(/;\s*expires=([^;]+)/i)?.[1];
    if (!cleared || cleared.split(';', 1)[0] !== (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=' || !expires || !(Date.parse(expires) <= Date.now()))
      throw new Error('Logout did not expire the session cookie');
    if (!previous) throw new Error('Missing previous cookie');
    try {
      const denied = await supertest(current().server).get('/' + branding + '/rdmp/user/info')
        .set('Cookie', previous).expect(403);
      if (denied.body.message !== 'error-please-login') throw new Error('Unexpected logout denial');
    } catch {
      throw new Error('Logged-out session did not receive the expected authentication denial');
    }
    if (!recognized) throw new Error('Missing authenticated session control');
    identities.delete(agent);
    observed.delete(agent);
    sessions.delete(agent);
  }).reverse());
}

async function loginSession(account: Account) {
  const agent = supertest.agent(current().server);
  await authenticate(agent, account);
  return agent;
}
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
const identity = () => getIdentityRepositories(current().owner);
const collection = (name: string) => name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'IntegrationAudit';
  const client = storage ? await prismaDatabase(current().owner, 'redboxStorage') : await prismaDatabase(current().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return identity().list(collection(name) as any, where, { populate: [options.populate] });
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User' || name === 'Role') {
      await release(
        async () => identity().replaceMemberships(collection(name), row.id, []),
        async () => name === 'User' && row.username && fixtureRemove('UserAudit', { 'user.username': row.username }),
        remove);
    } else await remove();
  }));
  return rows;
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'User') return identity().create('user', values);
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}
import { defer, firstValueFrom as readUser } from 'rxjs';
function createOwnedUser(username: string, name: string, email: string, password: string) {
  return defer(async () => {
    const users = service('UsersService');
    if (await identity().one('user', { username })) throw new Error('Fixture username occupied');
    try {
      return await readUser<any>(users.addLocalUser(username, name, email, password));
    } catch {
      // Creation may have committed before a post-create callback failed.
      await fixtureRemove('User', { username, email });
      throw new Error('Fixture user creation failed');
    }
  });
}
import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';

/** Real routes, session authorization and CSRF. All AppConfig rows/cache are restored. */
describe('AppConfig reset API', function () {
  this.timeout(60_000);
  const path = '/default/rdmp/admin/appconfig/menu/reset';
  const otherBrand = require('node:crypto').randomBytes(12).toString('hex');
  let researcher: Account;
  let admin: supertest.Agent;
  let ordinary: supertest.Agent;
  let csrf: string;
  let userId: string;
  let brand: any;
  let rows: any[];
  let otherRowId: string;
  const app = () => current().server;
  const token = csrfToken;
  const login = loginSession;
  before(async () => {
    brand = service('BrandingService').getBrand('default');
    rows = await fixtureRows('AppConfig', { branding: brand.id, configKey: 'menu' });
    const suffix = `resetfixture${Date.now()}`;
    const user = await firstValueFrom<any>(
      createOwnedUser(suffix, 'Reset fixture', `${suffix}@example.test`, 'Testing123!')
    );
    userId = String(user.id);
    await firstValueFrom(
      service('UsersService').updateUserRoles(userId, service('RolesService').getRoleIds(service('BrandingService').getDefault().roles, ['Researcher']))
    );
    const otherRow = await fixtureCreate('AppConfig', {
      branding: otherBrand,
      configKey: 'menu',
      configData: { showSearch: false, items: [] },
    });
    otherRowId = String(otherRow.id);
    const selected = selectedAdmin();
    const seed = await identity().one('user', { username: selected.username });
    const member = await identity().one('user', { username: suffix });
    if (!seed?.id || !member?.id || String(member.id) !== userId || String(seed.id) === userId)
      throw new Error('Missing or ambiguous reset test identity');
    researcher = { username: suffix, password: 'Testing123!', role: 'Researcher', id: String(member.id) };
    admin = await login({ ...selected, id: String(seed.id) });
    ordinary = await login(researcher);
    csrf = await token(admin);
  });
  after(async () => {
    await release(closeSessions, async () => {
    if (rows) {
      await fixtureRemove('AppConfig', { branding: brand.id, configKey: 'menu' });
      for (const row of rows) await fixtureCreate('AppConfig', row);
      await service('AppConfigService').bootstrap();
    }
    }, async () => {
    if (otherRowId) await fixtureRemove('AppConfig', { id: otherRowId });
    }, async () => {
    if (userId) await fixtureRemove('User', { id: userId });
    });
  });
  it('rejects anonymous and ordinary users', async () => {
    const anonymous = supertest.agent(app());
    try {
    const anonymousToken = await token(anonymous);
    await anonymous
      .post(path)
      .set('X-CSRF-Token', anonymousToken)
      .send({})
      .expect(401, { message: 'Authentication required', details: '' }).expect('WWW-Authenticate', 'Bearer');
    } finally { await authenticate(anonymous, researcher); }
    const ordinaryToken = await token(ordinary);
    await ordinary
      .post(path)
      .set('X-CSRF-Token', ordinaryToken)
      .send({})
      .expect(403);
  });
  it('requires session CSRF even for Admin', async function () {
    await admin.post(path).send({}).expect(403);
    await admin.post(path).set('X-CSRF-Token', 'invalid').send({}).expect(403);
  });
  it('removes the route brand override, refreshes the live config and reports no override on repeat', async () => {
    await service('AppConfigService').createOrUpdateConfig(brand, 'menu', { showSearch: false, items: [] });
    const otherBefore = await fixtureRow('AppConfig', { id: otherRowId });
    const result = await admin.post(path).set('X-CSRF-Token', csrf).send({}).expect(200);
    expect(result.body).to.deep.equal({ reset: true });
    expect(await fixtureRows('AppConfig', { branding: brand.id, configKey: 'menu' })).to.have.length(0);
    expect(await fixtureRow('AppConfig', { id: otherRowId })).to.deep.equal(otherBefore);
    const expected = await service('AppConfigService').loadAppConfigurationModel(String(brand.id));
    expect(current().config.brandingAware('default').menu).to.deep.equal(expected.menu);
    const form = await admin.get('/default/rdmp/appconfig/form/menu').expect(200);
    expect(form.body.hasOverride).to.equal(false);
    expect(form.body.model).to.deep.equal(expected.menu);
    const repeat = await admin.post(path).set('X-CSRF-Token', csrf).send({}).expect(200);
    expect(repeat.body).to.deep.equal({ reset: false });
  });
  it('rejects unknown keys and tenant injection without changing rows', async () => {
    await admin.post(path.replace('/menu/', '/unregistered/')).set('X-CSRF-Token', csrf).send({}).expect(400);
    await admin.post(path).set('X-CSRF-Token', csrf).send({ branding: otherBrand }).expect(400);
    expect(await fixtureRow('AppConfig', { id: otherRowId })).to.exist;
  });
});
