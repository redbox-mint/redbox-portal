const { current, service: lookup } = require('../../helpers/portalFixture.cjs');
import { mongoDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import supertest from 'supertest';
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

async function loginSession(account: Account) {
  const agent = supertest.agent(current().server);
  await authenticate(agent, account);
  return agent;
}
import { firstValueFrom } from 'rxjs';
import { randomUUID } from 'node:crypto';


/** Actual session/API saves and BSON restoration, including installations with no override. */
describe('Authorized domain/email save normalization API', function () {
  this.timeout(60_000);
  let admin: supertest.Agent;
  let csrf: string;
  let collection: any;
  let original: any[];
  let query: any;
  let adminId: string | number;
  let nativeAdminId: any;
  let originalToken: string | null | undefined;
  const token = randomUUID();
  const draft = {
    enabled: true,
    domainsAaf: [' Uni.EDU.au. ', 'uni.edu.au'], emailsAaf: [' J.Smith@UNI.edu.au ', 'j.smith@uni.edu.au'],
    domainsOidc: [' Uni.EDU.au. ', 'UNI.edu.au'], emailsOidc: [' Guest@Other.org ', 'guest@other.org'],
  };
  const normalized = {
    enabled: true, domainsAaf: ['uni.edu.au'], emailsAaf: ['j.smith@uni.edu.au'],
    domainsOidc: ['uni.edu.au'], emailsOidc: ['guest@other.org'],
  };
  before(async () => {
    const brand = lookup('BrandingService').getBrand('default');
    collection = ((await mongoDatabase(current().owner, 'mongodb')) as any).collection('appconfig');
    // Use the BSON ID supplied by this datastore driver, which may differ from the root MongoDB dependency.
    const nativeBrand = await (await mongoDatabase(current().owner, 'mongodb')).collection('brandingconfig').findOne({ name: brand.name });
    query = { branding: nativeBrand._id, configKey: 'authorizedDomainsEmails' };
    original = await collection.find(query).toArray();
    const users = (await mongoDatabase(current().owner, 'mongodb')).collection('user');
    const adminAccount = selectedAdmin();
    const user = await users.findOne({ username: adminAccount.username });
    if (!user) throw new Error('Missing admin');
    adminId = String(user._id);
    nativeAdminId = user._id;
    originalToken = user.token;
    await firstValueFrom(lookup('UsersService').setUserKey(adminId, token));
    admin = await loginSession({ ...adminAccount, id: String(adminId) });
    csrf = await csrfToken(admin);
  });
  after(async () => {
    await release(closeSessions, async () => {
      if (original) {
        await collection.deleteMany(query);
        if (original.length) await collection.insertMany(original);
        await lookup('AppConfigService').bootstrap();
      }
    }, async () => {
      if (adminId) {
        const users = (await mongoDatabase(current().owner, 'mongodb')).collection('user');
        const result = await users.updateOne({ _id: nativeAdminId }, originalToken === undefined
          ? { $unset: { token: '' } } : { $set: { token: originalToken } });
        expect(result.matchedCount).to.equal(1);
      }
    });
  });
  for (const path of ['/appconfig/form/', '/api/appconfig/', '/api/admin/config/']) {
    it(`normalizes on save through ${path} and agrees with tester and sign-in`, async () => {
      const request = admin.post(`/default/rdmp${path}authorizedDomainsEmails`);
      if (path.startsWith('/api/')) request.set('Authorization', `Bearer ${token}`);
      else request.set('X-CSRF-Token', csrf);
      await request.send(draft).expect(200);
      const rows = await collection.find(query).toArray();
      expect(rows).to.have.length(1);
      expect(rows[0].configData).to.deep.equal(normalized);
      for (const provider of ['aaf', 'oidc']) {
        const result = await admin.post('/default/rdmp/admin/appconfig/authorizedDomainsEmails/test')
          .set('X-CSRF-Token', csrf).send({ email: 'Person@UNI.edu.au', provider }).expect(200);
        expect(result.body).to.deep.equal({ allowed: true, reason: 'allowed-domain', matchedRule: 'uni.edu.au' });
        expect(lookup('UsersService').checkAuthorizedEmail('Person@UNI.edu.au', 'default', provider)).to.equal(true);
        expect(lookup('UsersService').checkAuthorizedEmail('person@staff.uni.edu.au', 'default', provider)).to.equal(false);
      }
    });
  }
});
