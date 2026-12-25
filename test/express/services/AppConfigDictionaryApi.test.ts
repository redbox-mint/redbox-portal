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
const { mongoDatabase } = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { configurationId } = require('@researchdatabox/redbox-core/dist/persistence/configuration/physical.js');
async function appRows() {
  return (await mongoDatabase(current().owner, 'mongodb')).collection('appconfig');
}
const { getIdentityRepositories } = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
import supertest from 'supertest';

/** Existing authenticated save routes must validate maps without dropping extension values. */
describe('AppConfig dictionary save API', function () {
  this.timeout(60_000);
  const keys = ['systemMessage', 'authorizedDomainsEmails', 'menu', 'homePanels', 'adminSidebar', 'figsharePublishing', 'oniPublishing', 'doiPublishing', 'integrationNotification', 'raidPublishing', 'webAnalytics'];
  let agent: supertest.Agent;
  let csrf: string;
  let original: any[];
  let collection: any;
  let query: any;
  let restoreQuery: any;
  before(async () => {
    const brand = service('BrandingService').getBrand('default');
    collection = await appRows();
    // Use the native BSON documents so timestamps, IDs, types and field order can be restored exactly.
    query = { configKey: { $in: keys } };
    restoreQuery = { ...query, branding: configurationId(brand.id) };
    original = await collection.find(restoreQuery).toArray();
    const selected = selectedAdmin();
    const seed = await getIdentityRepositories(current().owner).one('user', { username: selected.username });
    if (!seed?.id) throw new Error('Missing administrator');
    agent = await loginSession({ ...selected, id: String(seed.id) });
    csrf = await csrfToken(agent);
  });
  after(async () => {
    await release(closeSessions, async () => {
    if (original) {
      await collection.deleteMany(restoreQuery);
      if (original.length) await collection.insertMany(original);
      await service('AppConfigService').bootstrap();
    }
    });
  });
  for (const key of keys) {
    it(`${key}: round-trips values with extension data through the real session save route`, async () => {
      const page = await agent.get(`/default/rdmp/admin/appconfig/edit/${key}`).expect(200);
      expect(page.text).to.contain('app-config');
      const form = (await agent.get(`/default/rdmp/appconfig/form/${key}`).expect(200)).body;
      const model = { ...form.model, futureExtension: { 'literal.key[0]': [null, false, 0, { preserve: true }] } };
      await agent.post(`/default/rdmp/appconfig/form/${key}`).set('X-CSRF-Token', csrf).send(model).expect(200);
      const loaded = (await agent.get(`/default/rdmp/appconfig/form/${key}`).expect(200)).body.model;
      expect(loaded).to.deep.equal(model);
    });
  }
  it('rejects wrong dictionary value types before persistence', async () => {
    const before = await collection.find(query).toArray();
    await agent.post('/default/rdmp/appconfig/form/oniPublishing').set('X-CSRF-Token', csrf)
      .send({ sites: { public: { storage: { diskName: 42 } } } }).expect(400);
    expect(await collection.find(query).toArray()).to.deep.equal(before);
  });
});
