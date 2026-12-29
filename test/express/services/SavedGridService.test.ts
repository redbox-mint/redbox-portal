const { current: nativeFixture, service } = require('../../helpers/portalFixture.cjs');
import { prismaDatabase, getIdentityRepositories, getBrandingRepository } from '@researchdatabox/redbox-core/dist/persistence/runtime.js';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js';
import { recordGraphql } from '@researchdatabox/redbox-core/dist/config/recordGraphql.config.js';
import { escapeRegExp } from 'lodash';

async function release(...tasks: Array<() => Promise<unknown>>) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('GraphQL fixture cleanup failures: ' + failures);
}

// The selected graph reads two closed-over configuration values. Keep the
// actual provider lookup, type/workflow checks and execution binding intact.
let restoreGraph: (() => void) | undefined;
function configureGraph() {
  const config = nativeFixture().config;
  const previous = config.recordGraphql;
  const ports = service('RecordGraphqlService').dependencies;
  const { getConfig, getGridEnvironment } = ports;
  restoreGraph = () => {
    ports.getConfig = getConfig;
    ports.getGridEnvironment = getGridEnvironment;
    config.recordGraphql = previous;
  };
  ports.getConfig = () => config.recordGraphql;
  ports.getGridEnvironment = async (...args: unknown[]) => ({
    ...await getGridEnvironment.apply(ports, args),
    cursorSecret: config.recordGraphql.cursorSecret,
  });
}
const identity = () => getIdentityRepositories(nativeFixture().owner);
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await prismaDatabase(nativeFixture().owner, 'redboxStorage') : await prismaDatabase(nativeFixture().owner, 'mongodb');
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
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return identity().list(collection(name) as any, where, { populate: [options.populate] });
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'Role' || name === 'PathRule')
    return identity().create(name === 'Role' ? 'role' : 'pathrule', values);
  if (name === 'User') return identity().create('user', values);
  if (name === 'BrandingConfig') return getBrandingRepository(nativeFixture().owner).createBrand(values);
  if (name === 'BrandingConfigHistory') return getBrandingRepository(nativeFixture().owner).insertHistory(values);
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
    return Promise.all(rows.map(row => getBrandingRepository(nativeFixture().owner).reviseBrand(row.id, values)));
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
}
async function fixturePatchOne(name: string, where: any, values: any): Promise<any> {
  return (await fixturePatch(name, where, values))[0] ?? null;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User' || name === 'Role') {
      await release(
        async () => identity().replaceMemberships(name === 'User' ? 'user' : 'role', row.id, []),
        async () => name === 'User' && row.username && fixtureRemove('UserAudit', { 'user.username': row.username }),
        remove);
    } else await remove();
  }));
  return rows;
}
async function fixtureCreateMany(name: string, rows: readonly object[]): Promise<void> {
  for (const row of rows) await fixtureCreate(name, row);
}


import { mongoDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';
import type { Db } from 'mongodb';


/** Selected Express host, real browser sessions, CSRF and Mongo.
 * Requires the serialized integration fixture.
 * Uses real registered HTTP actions, Passport sessions, CSRF middleware and Mongo. */
describe('Saved-grid HTTP and Mongo integration', function () {
  this.timeout(120_000);
  const prefix = `saved-grid-http-${randomUUID()}-`;
  const portal = 'rdmp';
  const otherPortal = 'alternate';
  let admin: supertest.Agent, anonymous: supertest.Agent, researcher: supertest.Agent;
  let token: string, researcherToken: string;
  let researcherId: string, foreignBrandId: string, foreignBrandName: string, foreignRoleId: string;
  let brandId: string;
  const base = `/default/${portal}/app/data-grids`;
  const otherBase = `/default/${otherPortal}/app/data-grids`;
  let fixture = 0;
  let originalGraphql: typeof recordGraphql;
  let originalCsrf: boolean;
  const viewerPassword = 'G!9a' + randomUUID();
  const loggedIn = new Set<supertest.Agent>();
  const verifiedSessions = new Set<supertest.Agent>();
  async function logout(agent: supertest.Agent) {
    const active = await agent.get('/default/rdmp/user/info');
    if (active.status === 403 && !verifiedSessions.has(agent)) return;
    assert.equal(active.status, 200);
    const csrf = await agent.get('/csrfToken?branding=default&portal=rdmp').expect(200);
    await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', csrf.body._csrf).send({}).expect(302);
    await agent.get('/default/rdmp/user/info').expect(403);
  }
  const definition = () => ({
    version: 1,
    name: `${prefix}${++fixture}`,
    recordType: 'dataPublication',
    columns: ['record:oid'],
    filters: [],
    sort: null,
    pageSize: 25,
  });
  let database: Db;
  before(async () => { database = await mongoDatabase(nativeFixture().owner, 'mongodb'); });
  const db = () => database;
  const request = (agent: supertest.Agent, method: 'get' | 'post' | 'put' | 'delete', path: string, csrf?: string) => {
    const req = agent[method](path)
      .set('X-Source', 'jsclient')
      .set('Accept', 'application/json')
      .set('X-ReDBox-Api-Version', '2.0');
    return csrf === undefined ? req : req.set('X-CSRF-Token', csrf);
  };
  const denied = (response: supertest.Response) => {
    assert.deepEqual(response.body, {
      errors: [{ code: 'auth-required', title: 'auth-required', status: '403' }], meta: {},
    });
    assert.equal(response.headers.location, undefined);
    assert.ok(!response.body?.data);
    assert.equal(response.status, 403);
  };
  const login = async (agent: supertest.Agent, username: string, password: string) => {
    const before = await agent.get('/csrfToken?branding=default&portal=rdmp').expect(200);
    if (!username || !password) throw new Error('Missing browser login settings');
    assert.ok(typeof before.body._csrf === 'string' && before.body._csrf.length > 0);
    loggedIn.add(agent);
    const result = await agent
      .post('/user/login_local')
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', before.body._csrf)
      .send({ username, password, branding: 'default', portal })
      .expect(200);
    const profile = result.body.user;
    assert.ok(profile && profile.username === username && typeof profile.id === 'string' && !!profile.id,
      'Expected a successful local login for the requested user');
    verifiedSessions.add(agent);
    const info = await agent.get('/default/rdmp/user/info').expect(200);
    const user = info.body.user;
    assert.ok(user && user.id === profile.id && user.username === username, 'Cookie identity mismatch');
    const brand = service('BrandingService').getDefault();
    const roles = service('RolesService');
    const adminRole = roles.getAdmin(brand);
    const expected = agent === admin ? adminRole : roles.getRole(brand, 'Researcher');
    assert.ok(adminRole?.id && expected?.id && Array.isArray(user.roles));
    const member = (id: string) => user.roles.some((role: any) =>
      role?.id === id && (role.branding?.id ?? role.branding) === brand.id);
    assert.ok(member(expected.id), 'Expected default-brand membership');
    if (agent === researcher) {
      assert.ok(user.id === researcherId && !member(adminRole.id), 'Expected the non-admin researcher');
    }
    const after = await agent.get('/csrfToken?branding=default&portal=rdmp').expect(200);
    assert.equal(typeof after.body._csrf, 'string');
    assert.ok(after.body._csrf.length > 0);
    return after.body._csrf as string;
  };
  const create = async (path = base) => {
    const response = await request(admin, 'post', path, token).send({ definition: definition() }).expect(200);
    assert.match(response.body.data.id, /^[a-f0-9]{24}$/);
    return response.body.data;
  };

  before(async function () {
    originalCsrf = nativeFixture().config.security.csrf;
    assert.equal(typeof service('RecordGraphqlService').execute, 'function');
    configureGraph();

    originalGraphql = nativeFixture().config.recordGraphql;
    nativeFixture().config.recordGraphql = { ...recordGraphql, ...originalGraphql, enabled: true, cursorSecret: randomUUID() };
    // Exercise browser mutations even when the shared harness disables global CSRF.
    nativeFixture().config.security.csrf = true;
    assert.ok(nativeFixture().config.security.csrf, 'Run with RBPORTAL_TEST_CSRF=true / security.csrf=true');
    assert.ok(service('SavedGridService'), 'Selected saved grid service is required');
    const app = nativeFixture().server;
    admin = supertest.agent(app);
    anonymous = supertest.agent(app);
    researcher = supertest.agent(app);
    await anonymous.get('/default/rdmp/user/info').expect(403);
    token = await login(
      admin,
      process.env.RBPORTAL_TEST_ADMIN_USER ?? nativeFixture().config.brandingConfigurationDefaults.auth.local.default.adminUser,
      process.env.RBPORTAL_TEST_ADMIN_PASSWORD ?? nativeFixture().config.brandingConfigurationDefaults.auth.local.default.adminPw
    );
    const brand = service('BrandingService').getDefault();
    brandId = String(brand.id);
    const username = `${prefix}researcher`;
    const created = await firstValueFrom<any>(
      service('UsersService').addLocalUser(username, 'Saved grid HTTP researcher', `${username}@example.invalid`, viewerPassword)
    );
    researcherId = String(created.id);
    const user = await fixtureRow('User', { username });
    assert.ok(user);
    researcherId = String(user.id);
    const ids = service('RolesService').getRoleIds(brand.roles, ['Researcher']);
    assert.equal(ids.length, 1);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(user.id, ids));
    researcherToken = await login(researcher, username, viewerPassword);
    const foreign = await fixtureCreate('BrandingConfig', { name: `${prefix}brand` });
    foreignBrandId = String(foreign.id);
    foreignBrandName = String(foreign.name);
    const role = await fixtureCreate('Role', { name: 'Admin', branding: foreignBrandId });
    foreignRoleId = String(role.id);
    await identity().assignBrandRoles(foreignBrandId, [foreignRoleId]);
    await firstValueFrom<any>(service('BrandingService').loadAvailableBrands(undefined));
    // Inspect the actual seeded Admin grants after the branding refresh.
    const rules = service('PathRulesService');
    await rules.loadRules();
    const live = service('BrandingService').getDefault();
    const adminRole = service('RolesService').getAdmin(live);
    assert.ok(live.id === brandId && adminRole?.id);
    for (const root of [base, otherBase]) {
      for (const target of [root, root + '/schema', root + '/scopes/dataPublication', root + '/0123456789abcdef01234567']) {
        const matched = rules.getRulesFromPath(target, live);
        assert.ok(matched?.length, target);
        assert.ok(rules.canRead(matched, [adminRole], live.name), target);
        assert.ok(rules.canWrite(matched, [adminRole], live.name), target);
      }
    }
    const graphRules = rules.getRulesFromPath('/default/rdmp/api/graphql', live);
    assert.ok(graphRules?.length && rules.canRead(graphRules, [adminRole], live.name));
  });
  after(async function () {
    await release(
      ...Array.from(loggedIn, agent => async () => logout(agent)),
      async () => { if (originalCsrf !== undefined) nativeFixture().config.security.csrf = originalCsrf; },
      async () => restoreGraph?.(),
      async () => database &&
      await db()
        .collection('savedgrid')
        .deleteMany({ 'definition.name': { $regex: `^${prefix}` } }),
      async () => researcherId && fixtureRemove('User', { id: researcherId }),
      async () => foreignRoleId && fixtureRemove('Role', { id: foreignRoleId }),

      async () => foreignBrandId && fixtureRemove('BrandingConfig', { id: foreignBrandId }),
      async () => foreignBrandId && firstValueFrom<any>(service('BrandingService').loadAvailableBrands(undefined)),
    );
  });

  it('enforces browser Admin sessions and valid CSRF tokens through the actual policy chain', async () => {
    for (const [agent, csrf] of [
      [anonymous, undefined],
      [researcher, researcherToken],
    ] as const) {
      await request(agent, 'get', base).expect(denied);
      await request(agent, 'get', `${base}/scopes/dataPublication`).expect(denied);
      await request(agent, 'post', base, csrf).send({ definition: definition() }).expect(denied);
    }
    await request(admin, 'post', base).send({ definition: definition() }).expect(denied);
    await request(admin, 'post', base, 'incorrect-csrf-token').send({ definition: definition() }).expect(denied);
    const saved = await create();
    await request(admin, 'put', `${base}/${saved.id}`).send({ revision: 1, definition: definition() }).expect(denied);
    await request(admin, 'delete', `${base}/${saved.id}`).send({ revision: 1 }).expect(denied);
    assert.equal((await fixtureRow('SavedGrid', { id: saved.id })).revision, 1);
  });
  it('uses real scoped schema assistance and validates/persists raw read-only GraphQL queries', async () => {
    await request(anonymous, 'get', `${base}/schema`).expect(denied);
    await request(researcher, 'get', `${base}/schema`).expect(denied);
    const schema = await request(admin, 'get', `${base}/schema`).expect(200);
    assert.ok(schema.body.data.sdl.includes('type Query'));
    assert.ok(schema.body.data.sdl.includes('records('));
    const raw = {
      version: 1,
      mode: 'graphql',
      name: `${prefix}raw`,
      document:
        'query Explore($type: String!, $first: Int, $after: String) { records(recordType:$type,first:$first,after:$after) { nodes { oid recordType } hasNextPage endCursor } }',
      variables: { type: 'dataPublication', first: 25, after: null },
      resultPath: ['records', 'nodes'],
    };
    await request(admin, 'post', base).send({ definition: raw }).expect(denied);
    const saved = (await request(admin, 'post', base, token).send({ definition: raw }).expect(200)).body.data;
    assert.equal(saved.mode, 'graphql');
    const executed = await request(admin, 'post', `/default/${portal}/api/graphql`, token)
      .send({ query: saved.document, variables: saved.variables })
      .expect(200);
    assert.equal(executed.body.errors, undefined);
    assert.ok(Array.isArray(executed.body.data.records.nodes));
    assert.deepEqual((await request(admin, 'get', `${base}/${saved.id}`).expect(200)).body.data, saved);
    const stored = await fixtureRow('SavedGrid', { id: saved.id });
    assert.ok(stored && stored.definition.mode === 'graphql');
    assert.deepEqual(stored.definition.variables, raw.variables);
    await request(admin, 'get', `${otherBase}/${saved.id}`).expect(404);
    const listed = (await request(admin, 'get', base).expect(200)).body.data.grids;
    assert.ok(listed.some((row: { id: string; mode?: string }) => row.id === saved.id && row.mode === 'graphql'));
    for (const patch of [
      { document: 'mutation { deleteRecord(oid:"x") }' },
      { document: '{ __schema { queryType { name } } }' },
      { document: '{ inventedField }' },
      { variables: { type: 'dataPublication', first: 'wrong' } },
      { variables: { type: 'dataPublication', first: 25, after: 'saved-cursor' } },
      { document: '{ records(recordType:"dataPublication", first: 99999) { nodes { oid } } }' },
    ])
      await request(admin, 'put', `${base}/${saved.id}`, token)
        .send({ revision: 1, definition: { ...raw, ...patch } })
        .expect(400);
    assert.equal((await fixtureRow('SavedGrid', { id: saved.id })).revision, 1);
    const update = await request(admin, 'put', `${base}/${saved.id}`, token)
      .send({ revision: 1, definition: { ...raw, name: `${prefix}raw-edited` } })
      .expect(200);
    assert.equal(update.body.data.revision, 2);
    await request(admin, 'delete', `${base}/${saved.id}`, token).send({ revision: 2 }).expect(200);
  });
  it('rejects deep variables before writes so create/update cannot poison catalogue loading', async () => {
    const nested = (depth: number, array: boolean) => {
      let value: unknown = 'leaf';
      for (let i = 0; i < depth; i++) value = array ? [value] : { nested: value };
      return value;
    };
    for (const array of [false, true]) {
      const raw = {
        version: 1,
        mode: 'graphql',
        name: `${prefix}depth-${array}`,
        document: '{ records(recordType:"dataPublication", first:25) { nodes { oid } } }',
        variables: { extra: nested(30, array) },
        resultPath: ['records', 'nodes'],
      };
      const saved = (await request(admin, 'post', otherBase, token).send({ definition: raw }).expect(200)).body.data;
      const before = await fixtureCount('SavedGrid', {});
      for (const depth of [31, 32]) {
        const invalid = { ...raw, variables: { extra: nested(depth, array) } };
        await request(admin, 'post', otherBase, token).send({ definition: invalid }).expect(400);
        await request(admin, 'put', `${otherBase}/${saved.id}`, token)
          .send({ revision: 1, definition: invalid })
          .expect(400);
      }
      assert.equal(await fixtureCount('SavedGrid', {}), before);
      const read = (await request(admin, 'get', `${otherBase}/${saved.id}`).expect(200)).body.data;
      assert.equal(read.revision, 1);
      assert.deepEqual(read.variables, raw.variables);
      const listed = (await request(admin, 'get', otherBase).expect(200)).body.data.grids;
      assert.ok(listed.some((grid: { id: string }) => grid.id === saved.id));
    }
  });
  it('serializes CRUD/list responses and persists through the managed Mongo repository', async () => {
    const stageResponse = await request(admin, 'get', `${base}/scopes/dataPublication`).expect(200);
    assert.ok(Array.isArray(stageResponse.body.data.stages));
    const saved = await create();
    assert.equal(saved.revision, 1);
    const row = await fixtureRow('SavedGrid', { id: saved.id });
    assert.equal(row.brandId, brandId);
    assert.equal(row.portal, portal);
    assert.equal(row.definition.name, saved.name);
    const read = await request(admin, 'get', `${base}/${saved.id}`).expect(200);
    assert.deepEqual(read.body.data, saved);
    assert.equal(read.headers['cache-control'], 'no-store');
    const changed = {
      ...definition(),
      sort: { fieldId: 'record:oid', direction: 'asc', expectedScalarType: 'STRING' },
    };
    const update = await request(admin, 'put', `${base}/${saved.id}`, token)
      .send({ revision: 1, definition: changed })
      .expect(200);
    assert.equal(update.body.data.revision, 2);
    assert.deepEqual(update.body.data.sort, changed.sort);
    assert.deepEqual((await request(admin, 'get', `${base}/${saved.id}`).expect(200)).body.data, update.body.data);
    const listed = await request(admin, 'get', base).expect(200);
    assert.ok(Array.isArray(listed.body.data.grids));
    assert.ok('next' in listed.body.data);
    await request(admin, 'delete', `${base}/${saved.id}`, token).send({ revision: 2 }).expect(200);
    await request(admin, 'get', `${base}/${saved.id}`).expect(404);
    assert.equal(await fixtureRow('SavedGrid', { id: saved.id }), null);
  });
  it('isolates portal namespaces and forbids another brand while ignoring query/body scope overrides', async () => {
    const saved = await create();
    const other = await create(otherBase);
    await request(admin, 'get', `${otherBase}/${saved.id}`).expect(404);
    await request(admin, 'get', `${base}/${other.id}`).expect(404);
    await request(admin, 'put', `${otherBase}/${saved.id}`, token)
      .send({ revision: 1, definition: definition() })
      .expect(404);
    await request(admin, 'delete', `${otherBase}/${saved.id}`, token).send({ revision: 1 }).expect(404);
    const list = await request(admin, 'get', otherBase).expect(200);
    assert.ok(list.body.data.grids.some((grid: { id: string }) => grid.id === other.id));
    assert.ok(!list.body.data.grids.some((grid: { id: string }) => grid.id === saved.id));
    const foreignBase = `/${foreignBrandName}/${portal}/app/data-grids`;
    await request(admin, 'get', foreignBase).expect(denied);
    await request(admin, 'get', `${foreignBase}/${saved.id}`).expect(denied);
    await request(admin, 'post', foreignBase, token).send({ definition: definition() }).expect(denied);
    await request(admin, 'put', `${foreignBase}/${saved.id}`, token)
      .send({ revision: 1, definition: definition() })
      .expect(denied);
    await request(admin, 'delete', `${foreignBase}/${saved.id}`, token).send({ revision: 1 }).expect(denied);
    await request(admin, 'post', base, token).send({ definition: definition(), brandId: foreignBrandId }).expect(400);
    const read = await request(
      admin,
      'get',
      `${base}/${saved.id}?brandId=${foreignBrandId}&portal=${otherPortal}`
    ).expect(200);
    assert.equal(read.body.data.id, saved.id);
  });
  it('bounds HTTP catalogue pages and keeps entries above 500 accessible with real Mongo cursors', async () => {
    await fixtureCreateMany('SavedGrid',
      Array.from({ length: 501 }, () => ({ brandId, portal: otherPortal, definition: definition(), revision: 1 }))
    );
    const ids = new Set<string>();
    let next: string | null = null;
    let pages = 0;
    do {
      const response = await request(admin, 'get', otherBase + (next ? `?after=${next}` : '')).expect(200);
      const page = response.body.data;
      assert.ok(page.grids.length <= 100);
      for (const grid of page.grids) {
        assert.ok(!ids.has(grid.id));
        ids.add(grid.id);
      }
      assert.ok(page.next === null || /^[a-f0-9]{24}$/.test(page.next));
      if (page.next) assert.notEqual(page.next, next);
      next = page.next;
      pages++;
      assert.ok(pages < 20, 'Pagination must terminate');
    } while (next);
    assert.ok(ids.size >= 501);
    assert.ok(pages >= 6);
    const last = [...ids].at(-1)!;
    await request(admin, 'get', `${otherBase}/${last}`).expect(200);
    await request(admin, 'delete', `${otherBase}/${last}`, token).send({ revision: 1 }).expect(200);
    await request(admin, 'get', `${otherBase}?after=invalid`).expect(400);
  });
  it('admits one concurrent revision update and one concurrent delete, using real atomic Mongo selectors', async () => {
    const saved = await create();
    const updates = await Promise.all(
      [1, 2].map(() =>
        request(admin, 'put', `${base}/${saved.id}`, token).send({ revision: 1, definition: definition() })
      )
    );
    assert.deepEqual(updates.map(response => response.status).sort(), [200, 409]);
    const winner = updates.find(response => response.status === 200)!.body.data;
    const row = await fixtureRow('SavedGrid', { id: saved.id });
    assert.equal(row.revision, 2);
    assert.equal(row.definition.name, winner.name);
    await request(admin, 'delete', `${base}/${saved.id}`, token).send({ revision: 1 }).expect(409);
    const deletes = await Promise.all(
      [1, 2].map(() => request(admin, 'delete', `${base}/${saved.id}`, token).send({ revision: 2 }))
    );
    assert.deepEqual(deletes.map(response => response.status).sort(), [200, 404]);
    assert.equal(await fixtureRow('SavedGrid', { id: saved.id }), null);
    // An update/delete race from the same revision also permits exactly one winner.
    const racing = await create();
    const race = await Promise.all([
      request(admin, 'put', `${base}/${racing.id}`, token).send({ revision: 1, definition: definition() }),
      request(admin, 'delete', `${base}/${racing.id}`, token).send({ revision: 1 }),
    ]);
    assert.equal(race.filter(response => response.status === 200).length, 1);
    assert.ok(race.every(response => [200, 404, 409].includes(response.status)));
  });
  it('rejects raw definitions and mismatched sort types through HTTP without changing the stored revision', async () => {
    const saved = await create();
    await request(admin, 'put', `${base}/${saved.id}`, token)
      .send({ revision: 1, definition: { ...definition(), query: '{ records { oid } }' } })
      .expect(400);
    const sort = await request(admin, 'put', `${base}/${saved.id}`, token)
      .send({
        revision: 1,
        definition: {
          ...definition(),
          sort: { fieldId: 'record:oid', direction: 'asc', expectedScalarType: 'NUMBER' },
        },
      })
      .expect(400);
    assert.equal(sort.body.errors[0].code, 'sort-type-changed');
    assert.equal((await fixtureRow('SavedGrid', { id: saved.id })).revision, 1);
  });
});
