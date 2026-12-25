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
async function fixturePatch(name: string, where: any, values: any): Promise<any[]> {
  const rows = await fixtureRows(name, where);
  if (name === 'BrandingConfig')
    return Promise.all(rows.map(row => getBrandingRepository(current().owner).reviseBrand(row.id, values)));
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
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
import supertest from 'supertest';
import { randomUUID } from 'node:crypto';
import { firstValueFrom } from 'rxjs';
import { expect } from 'chai';

describe('REST user listing brand and includeDisabled contract', function () {
  this.timeout(60_000);

  const path = '/default/rdmp/api/users';
  const marker = `rest-list-${randomUUID()}`;
  const userIds: string[] = [];
  let admin: ReturnType<typeof supertest.agent>;
  let researcher: ReturnType<typeof supertest.agent>;
  let activeId: string;
  let disabledId: string;
  let otherBrandId: string;
  let foreignDisabledId: string;
  let otherAdmin: ReturnType<typeof supertest.agent>;
  let linkedId: string;
  let disabledLinkedId: string;
  const otherPath = `/${marker}/rdmp/api/users`;
  const roleIdsToDelete: string[] = [];
  const foreignIds: string[] = [];

  before(async function () {
    // Exercise the application's real HTTP route, authentication, contract
    // validation, controller, service enrichment, and datastore (no stubs).
    const app = current().server;
    admin = supertest.agent(app);
    researcher = supertest.agent(app);
    const brand = service('BrandingService').getDefault();
    const roleIds = service('RolesService').getRoleIds(brand.roles, ['Researcher']);
    const otherBrand = await fixtureCreate('BrandingConfig', { name: marker });
    otherBrandId = String(otherBrand.id);
    const otherRoles = new Map<string, string>();
    for (const role of brand.roles) {
      const created = await fixtureCreate('Role', { name: role.name, branding: otherBrandId });
      roleIdsToDelete.push(String(created.id));
      otherRoles.set(role.name, String(created.id));
    }
    // Copy real authorization rules, with brand-specific role ids.
    for (const rule of (await fixtureRows('PathRule', { branding: brand.id }, { populate: 'role' })) as Array<
      { role: unknown; path: string; can_read: boolean } & { can_update?: boolean }
    >) {
      const name = (rule.role as { name: string }).name;
      await fixtureCreate('PathRule', {
        path: rule.path,
        role: otherRoles.get(name),
        branding: otherBrandId,
        can_read: rule.can_read,
        ...(rule.can_update == null ? {} : { can_update: rule.can_update }),
      });
    }
    await firstValueFrom<any>(service('BrandingService').loadAvailableBrands(null));
    await service('PathRulesService').loadRules();
    otherAdmin = supertest.agent(app);

    for (const suffix of ['active', 'disabled']) {
      const user = await firstValueFrom<any>(
        createOwnedUser(`${marker}-${suffix}`, marker, `${marker}-${suffix}@example.edu.au`, 'RBTest123!')
      );
      const id = String(user.id);
      userIds.push(id);
      await firstValueFrom<any>(
        service('UsersService').updateUserRoles(
          id,
          suffix === 'disabled' ? service('RolesService').getRoleIds(brand.roles, ['Researcher', 'Librarians']) : roleIds
        )
      );
      if (suffix === 'active') activeId = id;
      else disabledId = id;
    }
    await fixturePatch('User', { id: disabledId }, { loginDisabled: true });

    const fixtures = new Map<string, string>();
    for (const suffix of [
      'foreign-active',
      'foreign-disabled',
      'other-admin',
      'linked',
      'disabled-linked',
      'inactive-link',
      'foreign-link',
      'unassigned',
    ]) {
      const user = await firstValueFrom<any>(
        createOwnedUser(`${marker}-${suffix}`, marker, `${marker}-${suffix}@example.edu.au`, 'RBTest123!')
      );
      const id = String(user.id);
      userIds.push(id);
      fixtures.set(suffix, id);
      if (['foreign-active', 'foreign-disabled', 'other-admin'].includes(suffix)) {
        foreignIds.push(id);
        await firstValueFrom<any>(
          service('UsersService').updateUserRoles(id, [otherRoles.get(suffix === 'other-admin' ? 'Admin' : 'Researcher')!])
        );
      }
    }
    await fixturePatch('User', { id: fixtures.get('foreign-disabled') }, { loginDisabled: true });
    foreignDisabledId = fixtures.get('foreign-disabled')!;
    linkedId = fixtures.get('linked')!;
    disabledLinkedId = fixtures.get('disabled-linked')!;
    for (const [suffix, primaryId, linkBrand] of [
      ['linked', activeId, brand.id],
      ['disabled-linked', disabledId, brand.id],
      ['inactive-link', activeId, brand.id],
      ['foreign-link', fixtures.get('foreign-active')!, otherBrandId],
    ] as const) {
      await fixturePatch('User', { id: fixtures.get(suffix) }, {
        accountLinkState: 'linked-alias',
        linkedPrimaryUserId: primaryId,
      });
      await fixtureCreate('UserLink', {
        primaryUserId: primaryId,
        primaryUsername: `${marker}-primary`,
        secondaryUserId: fixtures.get(suffix)!,
        secondaryUsername: `${marker}-${suffix}`,
        brandId: String(linkBrand),
        status: 'active',
        createdBy: 'admin',
      });
      if (suffix === 'inactive-link') {
        // Historical inactive links must not grant membership. Current writes
        // only permit active links, so seed the historical row via the adapter.
        const db = (await mongoDatabase(current().owner, 'mongodb')) as unknown as import('mongodb').Db;
        const changed = await db
          .collection('userlink')
          .updateOne({ secondaryUserId: fixtures.get(suffix) }, { $set: { status: 'inactive' } });
        expect(changed.modifiedCount).to.equal(1);
      }
    }
    foreignIds.push(fixtures.get('foreign-link')!);

    for (const [agent, username, password] of [
      [admin, 'admin', 'rbadmin'],
      [researcher, `${marker}-active`, 'RBTest123!'],
      [otherAdmin, `${marker}-other-admin`, 'RBTest123!'],
    ] as const) {
      await loginSession(username, password, agent === otherAdmin ? marker : 'default', agent);
    }
  });

  after(async function () {
    await release(closeSessions,
      async () => userIds.length && fixtureRemove('UserLink', { secondaryUserId: userIds }),
      async () => userIds.length && fixtureRemove('User', { id: userIds }),
      async () => otherBrandId && fixtureRemove('PathRule', { branding: otherBrandId }),
      async () => roleIdsToDelete.length && fixtureRemove('Role', { id: roleIdsToDelete }),
      async () => otherBrandId && fixtureRemove('BrandingConfig', { id: otherBrandId }),
      async () => otherBrandId && firstValueFrom(service('BrandingService').loadAvailableBrands(null)),
      async () => otherBrandId && service('PathRulesService').loadRules());
  });

  for (const includeDisabled of [undefined, 'false', 'true']) {
    it(`returns matching users and count with includeDisabled=${includeDisabled ?? 'omitted'}`, async function () {
      const response = await admin
        .get(path)
        .query({
          searchBy: 'name',
          query: marker,
          ...(includeDisabled === undefined ? {} : { includeDisabled }),
        })
        .expect(200);

      const ids =
        includeDisabled === 'true' ? [activeId, disabledId, linkedId, disabledLinkedId] : [activeId, linkedId];
      expect(response.body.records.map((user: { id: string }) => user.id)).to.have.members(ids);
      expect(response.body.summary.numFound).to.equal(ids.length);
      for (const user of response.body.records) {
        expect('password' in user).to.equal(false);
        expect('token' in user).to.equal(false);
        expect(user.effectiveLoginDisabled).to.equal([disabledId, disabledLinkedId].includes(user.id));
      }
    });
  }

  for (const includeDisabled of [undefined, 'false', 'true']) {
    it(`counts and paginates only eligible users with includeDisabled=${includeDisabled ?? 'omitted'}`, async function () {
      const expected =
        includeDisabled === 'true' ? [activeId, disabledId, linkedId, disabledLinkedId] : [activeId, linkedId];
      const ids: string[] = [];
      for (let page = 1; page <= expected.length + 1; page++) {
        const response = await admin
          .get(path)
          .query({
            searchBy: 'name',
            query: marker,
            pageSize: 1,
            page,
            ...(includeDisabled === undefined ? {} : { includeDisabled }),
          })
          .expect(200);
        expect(response.body.summary.numFound).to.equal(expected.length);
        expect(response.body.summary.page).to.equal(page);
        expect(response.body.records.length).to.equal(page <= expected.length ? 1 : 0);
        ids.push(...response.body.records.map((user: { id: string }) => user.id));
      }
      expect(ids).to.have.members(expected);
    });
  }

  it('preserves the search filter when disabled users are included', async function () {
    const response = await admin
      .get(path)
      .query({ searchBy: 'username', query: `${marker}-disabled`, includeDisabled: 'true' })
      .expect(200);

    expect(response.body.records.map((user: { id: string }) => user.id)).to.deep.equal([disabledId]);
    expect(response.body.summary.numFound).to.equal(1);
  });

  for (const includeDisabled of ['yes', '1', '']) {
    it(`rejects invalid includeDisabled=${JSON.stringify(includeDisabled)}`, async function () {
      const response = await admin.get(path).query({ searchBy: 'name', query: marker, includeDisabled }).expect(400);

      expect(JSON.stringify(response.body).includes('query.includeDisabled')).to.equal(true);
      expect('records' in response.body).to.equal(false);
    });
  }

  it('does not grant researchers access when disabled users are requested', async function () {
    await researcher.get(path).query({ includeDisabled: 'true' }).expect(403);
  });

  for (const includeDisabled of [undefined, 'false', 'true']) {
    it(`scopes the second valid brand with includeDisabled=${includeDisabled ?? 'omitted'}`, async function () {
      const response = await otherAdmin
        .get(otherPath)
        .query({ searchBy: 'name', query: marker, ...(includeDisabled === undefined ? {} : { includeDisabled }) })
        .expect(200);
      const expected = includeDisabled === 'true' ? foreignIds : foreignIds.filter(id => id !== foreignDisabledId);
      expect(response.body.records.map((user: { id: string }) => user.id)).to.have.members(expected);
      expect(response.body.summary.numFound).to.equal(expected.length);
    });
  }

  it('also isolates listings without a search filter', async function () {
    const response = await admin.get(path).query({ includeDisabled: 'true', pageSize: 100 }).expect(200);
    const ids = response.body.records.map((user: { id: string }) => user.id);
    expect(ids).to.include.members([activeId, disabledId, linkedId, disabledLinkedId]);
    for (const id of foreignIds) expect(ids).not.to.include(id);
  });

  it('does not let a brand admin list another valid brand', async function () {
    await admin.get(otherPath).query({ includeDisabled: 'true' }).expect(403);
    await otherAdmin.get(path).query({ includeDisabled: 'true' }).expect(403);
  });

  it('does not return or count foreign users by exact search', async function () {
    for (const includeDisabled of ['false', 'true']) {
      const response = await admin
        .get(path)
        .query({ searchBy: 'username', query: `${marker}-foreign-disabled`, includeDisabled })
        .expect(200);
      expect(Array.isArray(response.body.records) && response.body.records.length === 0).to.equal(true);
      expect(response.body.summary.numFound).to.equal(0);
    }
  });

  it('reports primary disablement for an eligible linked alias', async function () {
    const response = await admin
      .get(path)
      .query({ searchBy: 'username', query: `${marker}-disabled-linked`, includeDisabled: 'true' })
      .expect(200);
    expect(response.body.records.length).to.equal(1);
    expect(response.body.records[0].effectiveLoginDisabled).to.equal(true);
    expect(response.body.records[0].disabledByPrimaryUserId).to.equal(disabledId);
  });

  it('still rejects an unknown brand', async function () {
    await admin.get(`/${marker}-missing/rdmp/api/users`).query({ includeDisabled: 'true' }).expect(404);
  });
});
