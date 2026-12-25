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
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';

describe('Route and record access checks', function () {
  this.timeout(60_000);

  let anonymousUsed = false;
  let anonymous: supertest.Agent;
  let researcher: supertest.Agent;
  let admin: supertest.Agent;
  let userId: string;
  let targetId: string;
  const suffix = randomUUID();
  const username = `access-researcher-${suffix}`;
  const oids = {
    allowed: `access-allowed-${suffix}`,
    denied: `access-denied-${suffix}`,
    foreign: `access-foreign-${suffix}`,
  };

  before(async () => {
    const app = current().server;
    anonymous = supertest.agent(app);
    const brand = service('BrandingService').getDefault();
    const user = await firstValueFrom<any>(
      createOwnedUser(username, 'Access test researcher', `${username}@example.edu.au`, 'RBTest123!')
    );
    userId = String(user.id);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(user.id, service('RolesService').getRoleIds(brand.roles, ['Researcher'])));
    const target = await firstValueFrom<any>(
      createOwnedUser(
        `access-target-${suffix}`,
        'Access test target',
        'target@example.edu.au',
        'RBTest123!'
      )
    );
    targetId = String(target.id);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(targetId, service('RolesService').getRoleIds(brand.roles, ['Researcher'])));
    await firstValueFrom<any>(service('UsersService').setUserKey(targetId, randomUUID()));

    researcher = await loginSession(username, 'RBTest123!');
    admin = await loginSession();

    for (const [kind, oid] of Object.entries(oids)) {
      await fixtureCreate("Record", {
        redboxOid: oid,
        metaMetadata: { brandId: kind === 'foreign' ? 'another-brand' : brand.id, type: 'rdmp' },
        metadata: { title: `${kind} access test record` },
        authorization: {
          view: kind === 'denied' ? [] : [username],
          edit: [],
          viewRoles: kind === 'foreign' ? ['Researcher'] : [],
          editRoles: [],
        },
      });
    }
  });

  after(async () => {
    const ids = [userId, targetId].filter(Boolean);
    await release(
      async () => { if (anonymousUsed) await loginSession('admin', 'rbadmin', 'default', anonymous); },
      closeSessions,
      async () => fixtureRemove('Record', { redboxOid: Object.values(oids) }),
      async () => targetId && fixtureRemove('UserAudit', { additionalContext: { contains: JSON.stringify(targetId) } }),
      async () => ids.length && fixtureRemove('User', { id: ids }));
  });

  for (const actor of ['anonymous', 'researcher'] as const) {
    it(`blocks ${actor} access to mixed-case administrative user lists`, async () => {
      const agent = actor === 'anonymous' ? anonymous : researcher;
      const response = await agent.get('/default/rdmp/AdMiN/users/get').set('Content-Type', 'application/json')
        .expect(actor === 'anonymous' ? 401 : 403);
      if (actor === 'anonymous') {
        remember(agent, response);
        assert.equal(response.body.message, 'Browser session required');
        assert.equal(response.headers['www-authenticate'], undefined);
      }
    });

    for (const path of [
      '/default/rdmp/admin/users/genKey',
      '/default/rdmp/AdMiN/users/genKey',
      '/default/rdmp/ADMIN/USERS/GENKEY/',
    ]) {
      it(`blocks ${actor} credential issuance at ${path}`, async () => {
        const agent = actor === 'anonymous' ? anonymous : researcher;
        const before = await fixtureRow("User", { id: targetId });
        if (actor === 'anonymous') anonymousUsed = true;
        const token = await csrfToken(agent);
        const denial = await agent
          .post(path)
          .set('X-Source', 'jsclient')
          .send({
            userid: targetId,
            _csrf: token,
          })
          .expect(actor === 'anonymous' ? 401 : 403);
        if (actor === 'anonymous') assert.equal(denial.headers['www-authenticate'], 'Bearer');
        if (actor === 'anonymous') remember(agent, denial);
        const after = await fixtureRow("User", { id: targetId });
        assert.ok(typeof before.token === 'string' && before.token.length > 0);
        assert.ok(after.token === before.token, 'Denied issuance changed stored credential');
      });
    }
  }

  it('still permits administrators to issue credentials on mixed-case routes', async () => {
    const before = await fixtureRow('User', { id: targetId });
    const token = await csrfToken(admin);
    const response = await admin
      .post('/default/rdmp/AdMiN/users/genKey')
      .set('X-Source', 'jsclient')
      .send({
        userid: targetId,
        _csrf: token,
      })
      .expect(200);
    assert.equal(response.body.status, true);
    assert.equal(typeof response.body.message, 'string');
    const after = await fixtureRow('User', { id: targetId });
    assert.ok(after.token && after.token !== before.token, 'Issuance did not rotate credential');
  });

  it('denies an inaccessible related-record root at depth zero', async () => {
    const response = await researcher
      .get(`/default/rdmp/record/${oids.denied}/relatedRecords`)
      .query({ relationshipDepth: 0 })
      .expect(403);
    assert.equal(JSON.stringify(response.body).includes('denied access test record'), false);
  });

  it('conceals a foreign-tenant root despite matching usernames and role names', async () => {
    const response = await researcher
      .get(`/default/rdmp/record/${oids.foreign}/relatedRecords`)
      .query({ relationshipDepth: 0 })
      .expect(404);
    assert.equal(JSON.stringify(response.body).includes('foreign access test record'), false);
  });

  it('returns the root when the caller is allowed to view it', async () => {
    const response = await researcher
      .get(`/default/rdmp/record/${oids.allowed}/relatedRecords`)
      .set('X-Source', 'jsclient')
      .query({ relationshipDepth: 0 })
      .expect(200);
    assert.equal(response.body.rootOid, oids.allowed);
    assert.equal(response.body.relatedObjects.rdmp[0].redboxOid, oids.allowed);
  });

  it('returns 404 for an unknown related-record root', async () => {
    await researcher
      .get(`/default/rdmp/record/access-missing-${suffix}/relatedRecords`)
      .query({ relationshipDepth: 0 })
      .expect(404);
  });
});
