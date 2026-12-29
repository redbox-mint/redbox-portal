const { current, service: lookup } = require('../../helpers/portalFixture.cjs');
import { getIdentityRepositories } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  const failures: unknown[] = [];
  for (const task of tasks) {
    try { await task(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Fixture cleanup failed');
}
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
  const username = process.env.REDBOX_ADMIN_USER ?? defaults.adminUser;
  const password = process.env.REDBOX_ADMIN_PASSWORD ?? defaults.adminPw;
  if (!username?.trim() || !password) throw new Error('Missing local administrator settings');
  return { username, password, role: 'Admin' as const };
}
function verifyProfile(profile: any, account: Pick<Account, 'id' | 'username' | 'role'>) {
  if (!account.id || profile?.id !== account.id || profile.username !== account.username)
    throw new Error('Unexpected session identity');
  const brand = lookup('BrandingService').getBrand('default');
  const roles = profile.roles.filter((role: any) => String(role.branding?.id ?? role.branding) === String(brand.id));
  const ids = lookup('RolesService').getRoleIds(brand.roles, [account.role]);
  expect(roles.some((role: any) => role.name === account.role && ids.includes(role.id))).to.equal(true);
  if (account.role === 'Researcher') expect(roles.some((role: any) => role.name === 'Admin')).to.equal(false);
}
async function authenticate(agent: supertest.Agent, account: Account) {
  const { username, password, role, id } = account;
  const branding = 'default';
  const local = (current().config.brandingAware('default').auth ?? current().config.brandingConfigurationDefaults.auth).local;
  const body = { branding, portal: 'rdmp' };
  _.set(body, local.usernameField ?? 'username', username);
  _.set(body, local.passwordField ?? 'password', password);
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
    observed.delete(agent);
    sessions.delete(agent);
  }).reverse());
}

async function administrator(): Promise<Account> {
  const admin = selectedAdmin();
  const row = await getIdentityRepositories(current().owner).one('user', { username: admin.username });
  if (!row?.id) throw new Error('Administrator missing');
  return { ...admin, id: String(row.id) };
}

let created: { username: string; email: string } | undefined;
async function createResearcher(username: string, name: string, email: string, password: string) {
  const users = getIdentityRepositories(current().owner);
  if (await users.one('user', { username })) throw new Error('Fixture username occupied');
  created = { username, email };
  return firstValueFrom<{ id: string }>(lookup('UsersService').addLocalUser(username, name, email, password));
}

async function removeResearcher(id?: string) {
  if (!created) return;
  const users = getIdentityRepositories(current().owner);
  const row = await users.one('user', created);
  if (!row) return;
  if (id && String(row.id) !== id) throw new Error('Fixture user changed');
  await users.replaceMemberships('user', row.id, []);
  await users.remove('user', { id: row.id });
}

async function loginSession(account: Account) {
  const agent = supertest.agent(current().server);
  await authenticate(agent, account);
  return agent;
}
import { evaluateAuthorizedEmail } from '@researchdatabox/redbox-core/dist/utilities/AuthorizedEmailAccess';

/** Real session, routing, policies, CSRF and saved configuration; no identity-provider dependency. */
describe('Authorized email tester API', function () {
  this.timeout(60_000);
  const path = '/default/rdmp/admin/appconfig/authorizedDomainsEmails/test';
  let admin: supertest.Agent;
  let ordinary: supertest.Agent;
  let csrf: string;
  let ordinaryCsrf: string;
  let userId: string;
  const app = () => current().server;
  const token = csrfToken;
  const login = loginSession;
  before(async () => {
    const suffix = `emailtester${Date.now()}`;
    const user = await createResearcher(suffix, 'Address tester fixture', `${suffix}@example.test`, 'Testing123!');
    userId = String(user.id);
    await firstValueFrom(lookup('UsersService').updateUserRoles(userId, lookup('RolesService').getRoleIds(lookup('BrandingService').getDefault().roles, ['Researcher'])));
    admin = await login(await administrator());
    ordinary = await login({ username: suffix, password: 'Testing123!', role: 'Researcher', id: userId });
    const requestCsrf1 = await token(admin);
    csrf = requestCsrf1;
    const requestCsrf2 = await token(ordinary);
    ordinaryCsrf = requestCsrf2;
  });
  after(async () => {
    await release(closeSessions, () => removeResearcher(userId));
  });
  const check = (body: object) => admin.post(path).set('X-CSRF-Token', csrf).set('X-Source', 'jsclient').send(body);

  it('rejects anonymous and non-Admin sessions', async () => {
    const anonymous = supertest.agent(app());
    const anonymousToken = await token(anonymous);
    await anonymous.post(path).set('X-CSRF-Token', anonymousToken).send({ email: 'person@uni.edu.au', provider: 'aaf' }).expect('WWW-Authenticate', 'Bearer').expect(401, { message: 'Authentication required', details: '' });
    await ordinary.post(path).set('X-CSRF-Token', ordinaryCsrf).send({ email: 'person@uni.edu.au', provider: 'aaf' }).expect(403);
  });
  it('requires a CSRF token even for a logged-in Admin', async function () {
    await admin.post(path).send({ email: 'person@uni.edu.au', provider: 'aaf' }).expect(403);
    await admin.post(path).set('X-CSRF-Token', 'invalid').send({ email: 'person@uni.edu.au', provider: 'aaf' }).expect(403);
  });
  it('uses saved settings by default and replaces them with drafts without saving', async () => {
    const before = JSON.stringify(current().config.brandingAware('default').authorizedDomainsEmails);
    const saved = await check({ email: 'person@uni.edu.au', provider: 'aaf' }).expect(200);
    expect(saved.body).to.deep.equal(evaluateAuthorizedEmail('person@uni.edu.au', current().config.brandingAware('default').authorizedDomainsEmails ?? {}, 'aaf'));
    for (const [email, provider, draft, reason] of [
      ['Person@UNI.edu.au', 'aaf', { enabled: true, domainsAaf: [' Uni.EDU.au. '] }, 'allowed-domain'],
      ['Guest@OTHER.org', 'oidc', { enabled: true, emailsOidc: [' Guest@Other.org '] }, 'allowed-exception'],
      ['person@staff.uni.edu.au', 'aaf', { enabled: true, domainsAaf: [' Uni.EDU.au. '] }, 'denied'],
      ['person@other.org', 'aaf', { enabled: false }, 'disabled'],
      ['person@other.org', 'oidc', { enabled: true }, 'unrestricted'],
    ] as const) {
      const response = await check({ email, provider, draft }).expect(200);
      expect(response.body.reason).to.equal(reason);
      expect(response.body.allowed).to.equal(reason !== 'denied');
    }
    expect(JSON.stringify(current().config.brandingAware('default').authorizedDomainsEmails)).to.equal(before);
    const savedAgain = await check({ email: 'person@uni.edu.au', provider: 'aaf' }).expect(200);
    expect(savedAgain.body).to.deep.equal(saved.body);
  });
  it('rejects invalid addresses, providers, drafts, tenant overrides and excessive lists', async () => {
    for (const input of [
      { email: 'invalid', provider: 'aaf' },
      { email: 'person@uni.edu.au', provider: 'local' },
      { email: 'person@uni.edu.au', provider: 'aaf', branding: 'other' },
      { email: 'person@uni.edu.au', provider: 'aaf', draft: { domainsAaf: Array(501).fill('uni.edu.au') } },
      { email: 'person@uni.edu.au', provider: 'aaf', draft: { domainsAaf: ['x'.repeat(255)] } },
    ]) await check(input).expect(400);
  });
});
