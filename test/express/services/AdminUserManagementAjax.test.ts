const { current, service } = require('../../helpers/portalFixture.cjs');
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('Fixture cleanup failures: ' + failures);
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
async function loginSession(username = 'admin', password = 'rbadmin', branding = 'default',
                            agent = supertest.agent(current().server)) {
  const token = await csrfToken(agent, branding);
  const anonymous = observed.get(agent);
  if (!anonymous) throw new Error('Missing anonymous session handshake');
  sessions.set(agent, branding);
  const response = await agent.post('/user/login_local').set('X-Source', 'jsclient')
    .set('X-CSRF-Token', token).send({ username, password, branding, portal: 'rdmp' }).expect(200).catch(() => { throw new Error('Login request failed'); });
  const authenticated = remember(agent, response);
  if (!authenticated || authenticated === anonymous) throw new Error('Login did not rotate the session cookie');
  if (response.body.user?.username !== username) throw new Error('Unexpected login identity');
  return agent;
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
        recognized = Boolean(profile.body.user?.username);
      } catch { /* Still attempt logout. */ }
    }
    const logout = await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    const cleared = sessionField(logout);
    const expires = cleared?.match(/;\s*expires=([^;]+)/i)?.[1];
    if (!cleared || cleared.split(';', 1)[0] !== (current().config.redboxSession.name ?? 'redbox.v6.sid') + '=' || !expires || !(Date.parse(expires) <= Date.now()))
      throw new Error('Logout did not expire the session cookie');
    if (!previous || !recognized) throw new Error('Missing authenticated session control');
    try {
      const denied = await supertest(current().server).get('/' + branding + '/rdmp/user/info')
        .set('Cookie', previous).expect(403);
      if (denied.body.message !== 'error-please-login') throw new Error('Unexpected logout denial');
    } catch {
      throw new Error('Logged-out session did not receive the expected authentication denial');
    }
    observed.delete(agent);
    sessions.delete(agent);
  }).reverse());
}
import { escapeRegExp } from 'lodash';
const { prismaDatabase, mongoDatabase, getIdentityRepositories, getBrandingRepository } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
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
const identity = () => getIdentityRepositories(current().owner);
const collection = (name: string) => name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'Record';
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
import { expect } from "chai";
import supertest from "supertest";
import { firstValueFrom } from "rxjs";

describe("Admin user management AJAX routes", function () {
  this.timeout(60_000);

  let agent: supertest.Agent;
  let primaryUserId: string;
  let primaryUsername: string;
  let secondaryUserId: string;
  let secondaryUsername: string;

  before(async function () {
    const brand = service('BrandingService').getDefault();
    const roleIds = service('RolesService').getRoleIds(brand.roles, ["Researcher"]);
    const suffix = Date.now().toString();

    primaryUsername = `ajaxprimary${suffix}`;
    secondaryUsername = `ajaxsecondary${suffix}`;

    const primaryUser = await firstValueFrom<any>(
      createOwnedUser(
        primaryUsername,
        "AJAX Primary User",
        `${primaryUsername}@example.edu.au`,
        "RBTest123!"
      )
    );
    primaryUserId = String(primaryUser.id);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(primaryUser.id, roleIds));

    const secondaryUser = await firstValueFrom<any>(
      createOwnedUser(
        secondaryUsername,
        "AJAX Secondary User",
        `${secondaryUsername}@example.edu.au`,
        "RBTest123!"
      )
    );
    secondaryUserId = String(secondaryUser.id);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(secondaryUser.id, roleIds));

    agent = await loginSession();
  });

  after(async function () {
    const ids = [primaryUserId, secondaryUserId].filter(Boolean);
    const names = [primaryUsername, secondaryUsername].filter(Boolean);
    await release(closeSessions,
      async () => names.length && fixtureRemove('UserLink', { or: [
        ...ids.flatMap(id => [{ primaryUserId: id }, { secondaryUserId: id }]),
        ...names.flatMap(name => [{ primaryUsername: name }, { secondaryUsername: name }]),
      ] }),
      async () => names.length && fixtureRemove('UserAudit', { or: [
        ...names.map(name => ({ 'user.username': name })),
        ...ids.map(id => ({ additionalContext: { contains: JSON.stringify(id) } })),
      ] }),
      async () => ids.length && fixtureRemove('User', { id: ids }));
  });

  it("keeps legacy arrays and paginates filtered memberships without exposing credentials", async function () {
    const legacy = await agent.get("/default/rdmp/admin/users/get").set("X-Source", "jsclient").expect(200);
    expect(Array.isArray(legacy.body)).to.equal(true);
    const first = await agent.get("/default/rdmp/admin/users/get").set("X-Source", "jsclient")
      .query({ page: 1, pageSize: 1, role: "Researcher", query: "AJAX", sort: "username", order: "asc", includeDisabled: "true" }).expect(200);
    const second = await agent.get("/default/rdmp/admin/users/get").set("X-Source", "jsclient")
      .query({ page: 2, pageSize: 1, role: "Researcher", query: "AJAX", sort: "username", order: "asc", includeDisabled: "true" }).expect(200);
    expect(first.body.summary.numFound).to.equal(2);
    expect(first.body.records.length).to.equal(1);
    expect(second.body.records.length).to.equal(1);
    expect(first.body.records[0].id).not.to.equal(second.body.records[0].id);
    for (const user of [...first.body.records, ...second.body.records]) expect("password" in user).to.equal(false);
    expect(first.body.roleCounts.Researcher.active).to.be.at.least(2);
    await agent.get("/default/rdmp/admin/users/get").set("X-Source", "jsclient").query({ pageSize: 101 }).expect(400);
    const browser = supertest.agent(current().server);
    const denied = await browser.get('/default/rdmp/admin/users/get').query({ page: 1 }).expect(401);
    remember(browser, denied);
    expect(denied.body.message).to.equal('Browser session required');
    expect(denied.headers['www-authenticate']).to.equal(undefined);
    try {
      const redirect = await browser.get('/default/rdmp/admin/users').expect(302)
        .expect('Location', '/default/rdmp/' + (current().config.auth.loginPath ?? 'user/login'));
      remember(browser, redirect);
    } finally {
      await loginSession('admin', 'rbadmin', 'default', browser);
    }
  });

  it("supports candidate search, linking, disable/enable, and audit retrieval", async function () {
    const candidateResponse = await agent
      .get("/default/rdmp/admin/users/link/candidates")
      .set("X-Source", "jsclient")
      .query({
        primaryUserId,
        query: secondaryUsername
      })
      .expect(200);

    expect(candidateResponse.body).to.be.an("array");
    expect(candidateResponse.body.some((candidate: { id: string }) => candidate.id === secondaryUserId)).to.equal(true);

    const linkToken = await csrfToken(agent);
    const linkResponse = await agent
      .post("/default/rdmp/admin/users/link")
      .set("X-Source", "jsclient")
      .set("X-CSRF-Token", linkToken)
      .send({
        primaryUserId,
        secondaryUserId
      })
      .expect(200);

    expect(linkResponse.body.primary.id).to.equal(primaryUserId);
    expect(linkResponse.body.linkedAccounts).to.be.an("array");
    expect(linkResponse.body.linkedAccounts[0].id).to.equal(secondaryUserId);
    expect(linkResponse.body.impact).to.have.property("rolesMerged");
    expect(linkResponse.body.impact).to.have.property("recordsRewritten");

    const linksResponse = await agent
      .get(`/default/rdmp/admin/users/${primaryUserId}/links`)
      .set("X-Source", "jsclient")
      .expect(200);

    expect(linksResponse.body.primary.id).to.equal(primaryUserId);
    expect(linksResponse.body.linkedAccounts).to.have.length(1);
    expect(linksResponse.body.linkedAccounts[0].id).to.equal(secondaryUserId);

    const disableToken = await csrfToken(agent);
    const disableResponse = await agent
      .post(`/default/rdmp/admin/users/${primaryUserId}/disable`)
      .set("X-Source", "jsclient")
      .set("X-CSRF-Token", disableToken)
      .send({})
      .expect(200);

    expect(disableResponse.body.status).to.equal(true);

    const usersDefaultResponse = await agent
      .get("/default/rdmp/admin/users/get")
      .set("X-Source", "jsclient")
      .expect(200);

    expect(usersDefaultResponse.body.some((user: { id: string }) => user.id === primaryUserId)).to.equal(false);
    expect(usersDefaultResponse.body.some((user: { id: string }) => user.id === secondaryUserId)).to.equal(false);

    const usersWithDisabledResponse = await agent
      .get("/default/rdmp/admin/users/get")
      .set("X-Source", "jsclient")
      .query({ includeDisabled: "true" })
      .expect(200);

    const disabledPrimary = usersWithDisabledResponse.body.find((user: { id: string }) => user.id === primaryUserId);
    const disabledSecondary = usersWithDisabledResponse.body.find((user: { id: string }) => user.id === secondaryUserId);
    expect(disabledPrimary.effectiveLoginDisabled).to.equal(true);
    expect(disabledSecondary.effectiveLoginDisabled).to.equal(true);
    expect(disabledSecondary.disabledByPrimaryUserId).to.equal(primaryUserId);

    const enableToken = await csrfToken(agent);
    const enableResponse = await agent
      .post(`/default/rdmp/admin/users/${primaryUserId}/enable`)
      .set("X-Source", "jsclient")
      .set("X-CSRF-Token", enableToken)
      .send({})
      .expect(200);

    expect(enableResponse.body.status).to.equal(true);

    const auditResponse = await agent
      .get(`/default/rdmp/admin/users/${primaryUserId}/audit`)
      .set("X-Source", "jsclient")
      .expect(200);

    expect(auditResponse.body.user.id).to.equal(primaryUserId);
    expect(auditResponse.body.records).to.be.an("array");

    const actions = auditResponse.body.records.map((record: { action: string }) => record.action);
    expect(actions).to.include("link-accounts");
    expect(actions).to.include("disable-user");
    expect(actions).to.include("enable-user");
  });
});
