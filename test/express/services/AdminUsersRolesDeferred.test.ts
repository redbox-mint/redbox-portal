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
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'Role' || name === 'PathRule')
    return identity().create(name === 'Role' ? 'role' : 'pathrule', values);
  if (name === 'User') return identity().create('user', values);
  if (name === 'BrandingConfig') return getBrandingRepository(current().owner).createBrand(values);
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
import { expect } from 'chai';
import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';

// Run in the integration environment; no external identity provider is needed.
describe('Admin users and roles deferred endpoints', function () {
  this.timeout(60_000);
  let agent: supertest.Agent;
  let csrf: string;
  let userId: string;
  let roleId: string;
  let brand: any;
  before(async () => {
    brand = service('BrandingService').getDefault();
    const suffix = Date.now();
    const role = await fixtureCreate('Role', { name: `Deferred test ${suffix}`, branding: brand.id });
    roleId = String(role.id);
    const user = await firstValueFrom<any>(
      createOwnedUser(
        `deferred${suffix}`,
        'Deferred endpoint test',
        `deferred${suffix}@example.test`,
        'Testing123!'
      )
    );
    userId = String(user.id);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(userId, [roleId]));
    agent = await loginSession();
    csrf = await csrfToken(agent);
  });
  after(async () => {
    await release(closeSessions,
      async () => roleId && fixtureRemove('UserAudit', { additionalContext: { contains: JSON.stringify(roleId) } }),
      async () => userId && fixtureRemove('User', { id: userId }),
      async () => roleId && fixtureRemove('Role', { id: roleId }));
  });

  it('exposes defaults and enabled sign-in methods, and filters at the list endpoint', async () => {
    const options = await agent.get('/default/rdmp/admin/users/options').set('X-Source', 'jsclient').expect(200);
    expect(options.body.signInMethods).to.be.an('array');
    const roleList = await agent.get('/default/rdmp/admin/roles/get').set('X-Source', 'jsclient').expect(200);
    expect(roleList.body.some((role: any) => role.isDefault)).to.equal(true);
    expect(roleList.body.find((role: any) => role.name === 'Admin').descriptionKey).to.equal(
      'admin-roles-description-admin'
    );
    if (options.body.signInMethods.includes('local')) {
      const list = await agent
        .get('/default/rdmp/admin/users/get?signIn=local')
        .set('X-Source', 'jsclient')
        .expect(200);
      expect(list.body.every((user: any) => user.type === 'local')).to.equal(true);
      expect(list.body.find((user: any) => user.username === 'admin').lastLogin).to.be.a('string');
    }
    await agent.get('/default/rdmp/admin/users/get?signIn=unknown').set('X-Source', 'jsclient').expect(400);
  });

  it('persists descriptions, validates limits and requires CSRF', async () => {
    const url = `/default/rdmp/admin/roles/${roleId}/description`;
    await agent.post(url).set('X-Source', 'jsclient').send({ description: 'Missing CSRF' }).expect(403)
      .expect(res => expect(res.body.message).to.equal('Invalid CSRF token'));
    await agent
      .post(url)
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', csrf)
      .send({ description: 'a'.repeat(501) })
      .expect(400);
    await agent
      .post(url)
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', csrf)
      .send({ description: 'A custom role description' })
      .expect(200);
    const persisted = await fixtureRow('Role', { id: roleId });
    expect(persisted.description).to.equal('A custom role description');
  });

  it('atomically replaces the sole role and blocks removal of the resulting default', async () => {
    const response = await agent
      .post(`/default/rdmp/admin/roles/${roleId}/users/${userId}/remove`)
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', csrf)
      .send({})
      .expect(200);
    const defaultRole = service('RolesService').getDefUnathenticatedRole(brand);
    expect(response.body.roles.map((role: any) => role.id)).to.deep.equal([defaultRole.id]);
    const persisted = await firstValueFrom<any>(service('UsersService').getUserWithId(userId));
    expect(persisted.roles.map(role => role.id)).to.deep.equal([defaultRole.id]);
    await agent
      .post(`/default/rdmp/admin/roles/${defaultRole.id}/users/${userId}/remove`)
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', csrf)
      .send({})
      .expect(400);
  });

  it('denies unauthenticated mutations', async () => {
    await supertest(current().server)
      .post(`/default/rdmp/admin/roles/${roleId}/description`)
      .set('X-Source', 'jsclient')
      .send({ description: 'Unauthorized' })
      .expect(401)
      .expect(res => expect(res.body.message).to.equal('Browser session required'));
  });
});
