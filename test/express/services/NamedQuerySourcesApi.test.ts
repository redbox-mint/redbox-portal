const authenticated = new Set<supertest.Agent>();
async function closeSessions() {
  const errors: unknown[] = [];
  for (const agent of [...authenticated].reverse()) {
    try {
      const token = await agent.get('/csrfToken?branding=default&portal=rdmp').expect(200);
      if (!token.body._csrf) throw new Error('Missing logout CSRF token');
      await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token.body._csrf).send({}).expect(302);
      authenticated.delete(agent);
    } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'Authenticated session cleanup failed');
}

async function captureAdminToken(id: string | number) {
  const db = await compiled('persistence/runtime').mongoDatabase(activePortal().owner, 'mongodb');
  const users = db.collection('user');
  const row = await users.findOne({ username: 'admin' }, { projection: { token: 1 } });
  if (!row || String(row._id) !== String(id)) throw new Error('Wrong admin token owner');
  const present = Object.hasOwn(row, 'token');
  return async () => {
    const result = await users.updateOne({ _id: row._id },
      present ? { $set: { token: row.token } } : { $unset: { token: '' } });
    if (result.matchedCount !== 1) throw new Error('Admin token owner disappeared');
    const restored = await users.findOne({ _id: row._id }, { projection: { token: 1 } });
    if (!restored || Object.hasOwn(restored, 'token') !== present || restored.token !== row.token)
      throw new Error('Admin token was not restored exactly');
  };
}

const { current: activePortal, service: selectedDomain } = require('../../helpers/portalFixture.cjs');
const compiled = (name: string) => require(require('node:path').join(
  require('node:path').dirname(require.resolve('@researchdatabox/redbox-core/package.json')), 'dist', name + '.js'
));
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories, getBrandingRepository } = compiled('persistence/runtime');
const { prismaModelFilter } = compiled('persistence/prisma/modelFilter');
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
  const client = storage ? await prismaDatabase(activePortal().owner, 'redboxStorage') : await prismaDatabase(activePortal().owner, 'mongodb');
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
    return getIdentityRepositories(activePortal().owner).list(collection(name) as any, where, { populate: [options.populate] });
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixturePatch(name: string, where: any, values: any): Promise<any[]> {
  const rows = await fixtureRows(name, where);
  if (name === 'BrandingConfig')
    return Promise.all(rows.map(row => getBrandingRepository(activePortal().owner).reviseBrand(row.id, values)));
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
  for (const row of rows) {
    if (name === 'User' || name === 'Role')
      await getIdentityRepositories(activePortal().owner).replaceMemberships(name === 'User' ? 'user' : 'role', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }
  return rows;
}
function bindGraph() {
  const ports = selectedDomain('RecordGraphqlService').dependencies;
  const original = ports.getConfig;
  const grid = ports.getGridEnvironment;
  const reports = selectedDomain('ReportsService').input;
  const prior = reports.config;
  const restore = () => {
    if (ports.getConfig !== original) ports.getConfig = original;
    if (ports.getGridEnvironment !== grid) ports.getGridEnvironment = grid;
    if (reports.config !== prior) reports.config = prior;
  };
  try {
    reports.config = activePortal().config;
    ports.getConfig = () => activePortal().config.recordGraphql;
    ports.getGridEnvironment = async (...args) => ({
      ...await grid.apply(ports, args), cursorSecret: activePortal().config.recordGraphql.cursorSecret,
    });
    return restore;
  } catch (error) {
    restore();
    throw error;
  }
}
const { recordGraphql } = compiled('config/recordGraphql.config');
async function releaseAll(...steps: Array<() => unknown>) {
  const failures: unknown[] = [];
  for (const step of steps) {
    try { await step(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Query fixture cleanup failed');
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** Actual HTTP/policy/persistence coverage with the deployed read schema. */
describe('named query source CRUD API', function () {
  const prefix = `/default/rdmp/api/named-query`;
  const name = `sources_${randomUUID().replace(/-/g, '')}`;
  const token = randomUUID();
  const database = { name, collectionName: 'record', mongoQuery: {}, queryParams: {}, resultObjectMapping: {} };
  const graphql = {
    name,
    source: 'graphql',
    graphql: {
      document: 'query { records(recordType: "rdmp") { nodes { oid workflowStep } } }',
      variables: {},
      resultPath: ['records', 'nodes'],
      mappings: { oid: ['oid'], title: ['workflowStep'] },
    },
  };
  let restoreGraph: (() => void) | undefined;
  let originalConfig: typeof recordGraphql;
  let editorSession: supertest.Agent;
  let csrf: string;
  let adminId: string | undefined;
  let restoreToken: (() => Promise<void>) | undefined;
  let brand: ReturnType<typeof selectedDomain>;
  const request = () => supertest(activePortal().server);
  const editorAuth = () => ({ ...auth(), 'X-CSRF-Token': csrf });
  const auth = () => ({ Authorization: `Bearer ${token}`, 'X-ReDBox-Api-Version': '2.0' });
  before(async () => {
    originalConfig = activePortal().config.recordGraphql;
    restoreGraph = bindGraph();
    activePortal().config.recordGraphql = { ...recordGraphql, enabled: true };
    brand = selectedDomain('BrandingService').getBrand('default');
    editorSession = supertest.agent(activePortal().server);
    const loginToken = (await editorSession.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
    await editorSession
      .post('/user/login_local')
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', loginToken ?? '')
      .send({ username: 'admin', password: 'rbadmin', branding: 'default', portal: 'rdmp' })
      .expect(200);
    authenticated.add(editorSession);
    csrf = (await editorSession.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
    const admin = await fixtureRow('User', { username: 'admin' });
    assert.ok(admin);
    adminId = admin.id;
    restoreToken = await captureAdminToken(admin.id);
    await firstValueFrom(selectedDomain('UsersService').setUserKey(adminId, token));
  });
  after(async () => {
    await releaseAll(
      closeSessions,
      async () => { restoreGraph?.(); },
      async () => { if (restoreGraph) activePortal().config.recordGraphql = originalConfig; },
      async () => { if (brand) await fixtureRemove('NamedQuery', { key: `${brand.id}_${name}` }); },
      () => restoreToken?.(),
    );
  });
  it('round trips legacy database and GraphQL CRUD with brand ownership and source replacement', async () => {
    await request().post(prefix).set(auth()).send(database).expect(201);
    const legacy = (await request().get(`${prefix}/${name}`).set(auth()).expect(200)).body.data;
    assert.equal(legacy.source, undefined);
    assert.deepEqual(legacy.mongoQuery, {});
    await request().put(`${prefix}/${name}`).set(auth()).send(legacy).expect(200);
    const review = (await editorSession.post(`${prefix}/${name}/review-update`).set(editorAuth()).send({ definition: graphql }).expect(200)).body.data;
    await request().put(`${prefix}/${name}`).set(auth()).set('X-ReDBox-Named-Query-Confirmation', review.confirmation).send(graphql).expect(200);
    const read = (await request().get(`${prefix}/${name}`).set(auth()).expect(200)).body.data;
    assert.equal(read.source, 'graphql');
    assert.deepEqual(read.graphql, graphql.graphql);
    assert.equal(Object.hasOwn(read, 'collectionName'), false);
    const row = await fixtureRow('NamedQuery', { key: `${brand.id}_${name}` });
    assert.ok(row);
    assert.equal(String(row.branding), String(brand.id));
    await request().put(`${prefix}/${name}`).set(auth()).send(read).expect(200);
    const list = (await request().get(prefix).set(auth()).expect(200)).body.data;
    assert.ok(
      list.some((value: { name: string; source?: string }) => value.name === name && value.source === 'graphql')
    );
    await request().delete(`${prefix}/${name}`).set(auth()).expect(200);
    await request().get(`${prefix}/${name}`).set(auth()).expect(404);
  });
  it('returns 400 for unknown sources and contradictions without creating a record', async () => {
    for (const invalid of [
      { ...database, source: 'remote' },
      { ...database, graphql: graphql.graphql },
      { ...graphql, mongoQuery: {} },
    ]) {
      await request().post(prefix).set(auth()).send(invalid).expect(400);
    }
    assert.equal(await fixtureRow('NamedQuery', { key: `${brand.id}_${name}` }), null);
  });
  it('blocks invalid definitions at CRUD and preview, keeps schema-drifted definitions readable and deletable', async () => {
    const invalid = { ...graphql, graphql: { ...graphql.graphql, document: '{ removedPrivateField }' } };
    const rejected = await request().post(prefix).set(auth()).send(invalid).expect(400);
    assert.ok(rejected.body.meta.diagnostics.some((d: { code: string }) => d.code === 'GRAPHQL_SCHEMA'));
    assert.equal(await fixtureRow('NamedQuery', { key: `${brand.id}_${name}` }), null);
    const validation = (
      await editorSession.post(`${prefix}/editor/validate`).set(editorAuth()).send({ definition: invalid }).expect(200)
    ).body.data;
    assert.equal(validation.valid, false);
    assert.equal(validation.source, 'graphql');
    await request().post(prefix).set(auth()).send(graphql).expect(201);
    await request().put(`${prefix}/${name}`).set(auth()).send(invalid).expect(400);
    // Simulate schema drift without using the guarded authoring API.
    await fixturePatchOne('NamedQuery', { key: `${brand.id}_${name}` }, { graphql: JSON.stringify(invalid.graphql) });
    await request().get(`${prefix}/${name}`).set(auth()).expect(200);
    await request().get(prefix).set(auth()).expect(200);
    const description = (await request().get(`${prefix}/${name}/description`).set(auth()).expect(200)).body.data;
    assert.equal(description.valid, false);
    assert.ok(description.diagnostics.some((d: { code: string }) => d.code === 'GRAPHQL_SCHEMA'));
    const preview = await editorSession
      .post(`${prefix}/editor/preview`)
      .set(editorAuth())
      .send({ definition: invalid })
      .expect(422);
    assert.ok(
      preview.body.meta.diagnostics.some(
        (d: { code: string; line: number }) => d.code === 'GRAPHQL_SCHEMA' && d.line > 0
      )
    );
    await request().delete(`${prefix}/${name}`).set(auth()).expect(200);
  });
  it('describes valid non-lookup definitions and refuses incompatible first-page execution', async () => {
    const response = await editorSession
      .post(`${prefix}/editor/describe`)
      .set(editorAuth())
      .send({ definition: graphql })
      .expect(200);
    assert.equal(response.body.data.valid, true);
    assert.equal(response.body.data.capabilities.lookup, false);
    await editorSession.post(`${prefix}/editor/preview`).set(editorAuth()).send({ definition: graphql }).expect(422);
    await request().post(prefix).set(auth()).send(graphql).expect(201);
    await request().get('/default/rdmp/api/report/namedQuery').set(auth()).query({ queryName: name }).expect(422);
    await request().delete(`${prefix}/${name}`).set(auth()).expect(200);
  });
  it('returns a field-specific preview parameter diagnostic without reflecting the supplied value', async () => {
    const definition = {
      ...graphql,
      graphql: {
        ...graphql.graphql,
        document: 'query($count: Int) { records(recordType: "rdmp", first: $count) { nodes { oid workflowStep } } }',
        variables: { count: { ownership: 'consumer', parameter: 'count', inputType: 'Int', required: false } },
      },
    };
    const response = await editorSession
      .post(`${prefix}/editor/preview`)
      .set(editorAuth())
      .send({ definition, parameters: { count: 'PRIVATE_INVALID_COUNT' } })
      .expect(400);
    const diagnostic = response.body.meta.diagnostics[0];
    assert.equal(diagnostic.field, 'parameters.count');
    assert.equal(diagnostic.code, 'INVALID_GRAPHQL_PARAMETER');
    assert.match(diagnostic.reason, /declared input type/);
    assert.ok(!JSON.stringify(response.body).includes('PRIVATE_INVALID_COUNT'));
  });
  it('imports trusted startup files without caller or enabled endpoint, skips invalid neighbours and grants no execution', async () => {
    await fs.mkdir(path.resolve('.tmp'), { recursive: true });
    const bootstrapBefore = selectedDomain('NamedQueryService').input.config.bootstrap.bootstrapDataPath;
    const configBefore = activePortal().config.recordGraphql;
    const root = await fs.mkdtemp(path.resolve('.tmp/t04-http-bootstrap-'));
    try {
      await fs.mkdir(path.join(root, 'namedqueries'));
      await fs.writeFile(path.join(root, 'namedqueries', `${name}.json`), JSON.stringify(graphql));
      await fs.writeFile(
        path.join(root, 'namedqueries', `${name}_invalid.json`),
        JSON.stringify({ ...graphql, graphql: { ...graphql.graphql, document: '{ removedPrivateField }' } })
      );
      selectedDomain('NamedQueryService').input.config.bootstrap.bootstrapDataPath = root;
      activePortal().config.recordGraphql = { ...recordGraphql, enabled: false };
      await selectedDomain('NamedQueryService').bootstrapData(brand);
      const imported = await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, name);
      assert.equal(imported?.source, 'graphql');
      assert.equal(await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, `${name}_invalid`), null);
      await assert.rejects(selectedDomain('NamedQueryService').performNamedQueryFromConfig(imported, {}, brand, 0, 25));
      await fs.access(path.join(root, 'namedqueries', `${name}_invalid.json`));
      await selectedDomain('NamedQueryService').bootstrapData(brand);
      assert.equal((await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, name))?.source, 'graphql');
    } finally {
      selectedDomain('NamedQueryService').input.config.bootstrap.bootstrapDataPath = bootstrapBefore;
      activePortal().config.recordGraphql = configBefore;
      await releaseAll(
        () => fixtureRemove('NamedQuery', { key: [`${brand.id}_${name}`, `${brand.id}_${name}_invalid`] }),
        () => fs.rm(root, { recursive: true, force: true }),
      );
    }
  });
});
