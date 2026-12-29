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
const { prismaDatabase, getIdentityRepositories, getReferenceRepositories, getBrandingRepository } = compiled('persistence/runtime');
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
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'NamedQuery') return getReferenceRepositories(activePortal().owner).namedQueries.createDefinition(values);
  if (name === 'RBReport') return getReferenceRepositories(activePortal().owner).reports.createDefinition(values);
  if (name === 'Role' || name === 'PathRule')
    return getIdentityRepositories(activePortal().owner).create(name === 'Role' ? 'role' : 'pathrule', values);
  if (name === 'User') return getIdentityRepositories(activePortal().owner).create('user', values);
  if (name === 'BrandingConfig') return getBrandingRepository(activePortal().owner).createBrand(values);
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
import type { GraphqlNamedQueryDefinition } from '@researchdatabox/sails-ng-common';

/** Real routes, policy/CSRF, Mongo persistence and confirmation binding. */
describe('named query administration save review', function () {
  const prefix = '/default/rdmp/api/named-query';
  const name = `admin_${randomUUID().replace(/-/g, '')}`;
  const token = randomUUID();
  const database = {
    name,
    collectionName: 'user',
    mongoQuery: { username: 'admin' },
    queryParams: {},
    resultObjectMapping: { username: 'record.username' },
  };
  const graphql = {
    name,
    source: 'graphql',
    graphql: {
      document:
        'query Q($search: String! = "rdmp", $first: Int, $after: String) { records(recordType: $search, first: $first, after: $after) { nodes { oid workflowStep } hasNextPage } }',
      variables: { search: { ownership: 'consumer', parameter: 'search', inputType: 'String!', required: true } },
      resultPath: ['records', 'nodes'],
      mappings: { oid: ['oid'], title: ['workflowStep'] },
      lookup: {
        mode: 'firstPage',
        collectionPath: ['records'],
        hasNextPagePath: ['records', 'hasNextPage'],
        firstVariable: 'first',
        afterVariable: 'after',
        searchParameter: 'search',
      },
    },
  } satisfies GraphqlNamedQueryDefinition;
  let session: supertest.Agent;
  let csrf = '';
  let adminId: string;
  let restoreToken: (() => Promise<void>) | undefined;
  let restoreGraph: (() => void) | undefined;
  let originalConfig: typeof recordGraphql;
  const auth = () => ({ Authorization: `Bearer ${token}`, 'X-ReDBox-Api-Version': '2.0' });
  const editorAuth = () => ({ ...auth(), 'X-CSRF-Token': csrf });
  const request = () => supertest(activePortal().server);
  const review = async (definition: unknown) =>
    (await session.post(`${prefix}/${name}/review-update`).set(editorAuth()).send({ definition }).expect(200)).body
      .data;
  before(async () => {
    originalConfig = activePortal().config.recordGraphql;
    restoreGraph = bindGraph();
    activePortal().config.recordGraphql = { ...recordGraphql, enabled: true };
    session = supertest.agent(activePortal().server);
    const loginCsrf = (await session.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
    await session
      .post('/user/login_local')
      .set('X-Source', 'jsclient')
      .set('X-CSRF-Token', loginCsrf)
      .send({ username: 'admin', password: 'rbadmin', branding: 'default', portal: 'rdmp' })
      .expect(200);
    authenticated.add(session);
    csrf = (await session.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
    const admin = await fixtureRow('User', { username: 'admin' });
    assert.ok(admin);
    adminId = admin.id;
    restoreToken = await captureAdminToken(admin.id);
    await firstValueFrom(selectedDomain('UsersService').setUserKey(adminId, token));
  });
  beforeEach(async () => {
    await fixtureRemove('NamedQuery', { name });
    await request().post(prefix).set(auth()).send(database).expect(201);
  });
  after(async () => {
    await releaseAll(
      closeSessions,
      async () => { restoreGraph?.(); },
      async () => { await fixtureRemove('NamedQuery', { name }); },
      () => restoreToken?.(),
      async () => { if (restoreGraph) activePortal().config.recordGraphql = originalConfig; },
    );
  });
  it('requires server acknowledgement of the exact source replacement and stores only that source', async () => {
    for (const version of ['1.0', '2.0']) {
      const refused = await request()
        .put(`${prefix}/${name}`)
        .set({ ...auth(), 'X-ReDBox-Api-Version': version })
        .send(graphql)
        .expect(409);
      assert.equal(
        version === '1.0' ? refused.body.message : refused.body.errors[0].code,
        'NAMED_QUERY_CONFIRMATION_REQUIRED'
      );
    }
    const reviewed = await review(graphql);
    assert.deepEqual(reviewed.changes, ['source']);
    assert.equal(reviewed.usageComplete, false);
    assert.equal((await request().get(`${prefix}/${name}`).set(auth()).expect(200)).body.data.collectionName, 'user');
    const changed = { ...graphql, description: 'Edited after review' };
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', reviewed.confirmation)
      .send(changed)
      .expect(409);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', reviewed.confirmation)
      .send(graphql)
      .expect(200);
    const saved = (await request().get(`${prefix}/${name}`).set(auth()).expect(200)).body.data;
    assert.deepEqual(saved.graphql, graphql.graphql);
    assert.equal(Object.hasOwn(saved, 'collectionName'), false);
    const row = await fixtureRow('NamedQuery', { name });
    assert.ok(row);
    assert.equal(row.mongoQuery, null);
    assert.equal(row.queryParams, null);
    const reversed = await review(database);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', reversed.confirmation)
      .send(database)
      .expect(200);
    assert.equal((await fixtureRow('NamedQuery', { name }))?.graphql, null);
  });
  it('rejects stale saved-state acknowledgement and protects review with the session CSRF boundary', async () => {
    await session.post(`${prefix}/${name}/review-update`).set('X-ReDBox-Api-Version', '2.0').send({ definition: graphql }).expect(403);
    await session.post(`${prefix}/${name}/review-update`).set(auth()).send({ definition: graphql }).expect(403);
    const reviewed = await review(graphql);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .send({ ...database, description: 'Concurrent saved edit' })
      .expect(200);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', reviewed.confirmation)
      .send(graphql)
      .expect(409);
    assert.equal((await fixtureRow('NamedQuery', { name }))?.source, null);
  });
  it('enforces parameter/default/required-mapping review and permits a valid nonlookup save', async () => {
    const replaced = await review(graphql);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', replaced.confirmation)
      .send(graphql)
      .expect(200);
    const changed = structuredClone(graphql);
    changed.graphql.document = changed.graphql.document.replace('"rdmp"', '"other"');
    await request().put(`${prefix}/${name}`).set(auth()).send(changed).expect(409);
    const operationDefaultReview = await review(changed);
    assert.ok(operationDefaultReview.changes.includes('parameters'));
    // Existing acknowledgement cannot approve a different mapping/default change.
    delete changed.graphql.mappings.title;
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', operationDefaultReview.confirmation)
      .send(changed)
      .expect(409);
    const finalReview = await review(changed);
    assert.ok(finalReview.changes.includes('mappings'));
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', finalReview.confirmation)
      .send(changed)
      .expect(200);
    const described = (
      await session.post(`${prefix}/editor/describe`).set(editorAuth()).send({ definition: changed }).expect(200)
    ).body.data;
    assert.equal(described.valid, true);
    assert.equal(described.capabilities.lookup, false);
    assert.equal(described.parameters[0].hasOperationDefault, true);
    assert.equal(described.parameters[0].omissionSatisfied, true);
    await session.post(`${prefix}/editor/preview`).set(editorAuth()).send({ definition: changed }).expect(422);
  });
  it('requires exact confirmation for document-only loss of effective lookup mappings', async () => {
    const lookup = structuredClone(graphql);
    lookup.graphql.document = lookup.graphql.document.replace(
      'recordType: $search',
      'recordType: "rdmp", filters: [{field: "title", contains: $search}]'
    );
    const baseline = (
      await session.post(`${prefix}/editor/describe`).set(editorAuth()).send({ definition: lookup }).expect(200)
    ).body.data;
    assert.equal(baseline.valid, true);
    assert.equal(baseline.capabilities.lookup, true);
    const replaced = await review(lookup);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', replaced.confirmation)
      .send(lookup)
      .expect(200);
    const changed = structuredClone(lookup);
    changed.graphql.document = changed.graphql.document.replace('oid workflowStep', 'oid workflowStep @skip(if: true)');
    const description = (
      await session.post(`${prefix}/editor/describe`).set(editorAuth()).send({ definition: changed }).expect(200)
    ).body.data;
    assert.equal(description.valid, true);
    assert.equal(description.capabilities.lookup, false);
    assert.ok(
      description.capabilities.diagnostics.some((diagnostic: { code: string }) => diagnostic.code === 'LOOKUP_MAPPING')
    );
    for (const version of ['1.0', '2.0']) {
      const refused = await request()
        .put(`${prefix}/${name}`)
        .set({ ...auth(), 'X-ReDBox-Api-Version': version })
        .send(changed)
        .expect(409);
      assert.equal(
        version === '1.0' ? refused.body.message : refused.body.errors[0].code,
        'NAMED_QUERY_CONFIRMATION_REQUIRED'
      );
    }
    assert.equal(JSON.parse((await fixtureRow('NamedQuery', { name }))!.graphql!).document, lookup.graphql.document);
    const reviewed = await review(changed);
    assert.equal(reviewed.required, true);
    assert.deepEqual(reviewed.changes, ['document']);
    assert.equal(reviewed.usageComplete, false);
    const changedAgain = structuredClone(changed);
    changedAgain.graphql.document = changedAgain.graphql.document.replace('if: true', 'if: false');
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', reviewed.confirmation)
      .send(changedAgain)
      .expect(409);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', reviewed.confirmation)
      .send(changed)
      .expect(200);
    assert.equal(JSON.parse((await fixtureRow('NamedQuery', { name }))!.graphql!).document, changed.graphql.document);
  });
  it('requires bound confirmation and discovers known usage for unchanged-document fixed-scope edits', async () => {
    const fixed: GraphqlNamedQueryDefinition = {
      ...structuredClone(graphql),
      source: 'graphql',
      graphql: {
        ...structuredClone(graphql.graphql),
        document:
          'query Q($search: String! = "rdmp", $stages: [String!] = ["draft"], $first: Int, $after: String) { records(recordType: "rdmp", workflowStages: $stages, filters: [{field: "title", contains: $search}], first: $first, after: $after) { nodes { oid workflowStep } hasNextPage } }',
        variables: {
          search: { ownership: 'consumer', parameter: 'search', inputType: 'String!', required: true },
          stages: { ownership: 'fixed', value: ['draft'] },
        },
      },
    };
    const replaced = await review(fixed);
    await request()
      .put(`${prefix}/${name}`)
      .set(auth())
      .set('X-ReDBox-Named-Query-Confirmation', replaced.confirmation)
      .send(fixed)
      .expect(200);
    const changed = structuredClone(fixed);
    // Broaden the fixed stage scope. Envelope mappings remain compatible, but
    // this still changes the saved binding contract and must require review.
    changed.graphql.variables.stages = { ownership: 'fixed', value: [] };
    assert.equal(changed.graphql.document, fixed.graphql.document);
    assert.deepEqual(changed.graphql.mappings, fixed.graphql.mappings);
    for (const definition of [fixed, changed]) {
      const description = (
        await session.post(`${prefix}/editor/describe`).set(editorAuth()).send({ definition }).expect(200)
      ).body.data;
      assert.equal(description.valid, true);
      assert.equal(description.capabilities.lookup, true);
    }
    const brand = selectedDomain('BrandingService').getBrand('default');
    const reportName = `${name}_bindings_report`;
    await fixtureCreate('RBReport', {
      branding: brand.id,
      name: reportName,
      title: 'Known binding consumer',
      reportSource: 'database',
      databaseQuery: { queryName: name },
      columns: [],
      filter: [],
    });
    try {
      for (const version of ['1.0', '2.0']) {
        const refused = await request()
          .put(`${prefix}/${name}`)
          .set({ ...auth(), 'X-ReDBox-Api-Version': version })
          .send(changed)
          .expect(409);
        assert.equal(
          version === '1.0' ? refused.body.message : refused.body.errors[0].code,
          'NAMED_QUERY_CONFIRMATION_REQUIRED'
        );
      }
      const row = (await fixtureRow('NamedQuery', { name }))!;
      assert.deepEqual(JSON.parse(row.graphql!).variables.stages, { ownership: 'fixed', value: ['draft'] });
      const reviewed = await review(changed);
      assert.equal(reviewed.required, true);
      assert.deepEqual(reviewed.changes, ['bindings']);
      assert.deepEqual(reviewed.usedBy, [
        { type: 'report', name: 'Known binding consumer', path: `/admin/report/${reportName}` },
      ]);
      assert.equal(reviewed.usageComplete, false);
      const changedAgain = structuredClone(changed);
      changedAgain.graphql.variables.stages = { ownership: 'omitted' };
      await request()
        .put(`${prefix}/${name}`)
        .set(auth())
        .set('X-ReDBox-Named-Query-Confirmation', reviewed.confirmation)
        .send(changedAgain)
        .expect(409);
      await fixturePatchOne('NamedQuery', { id: row.id }, { description: 'Concurrent saved edit' });
      await request()
        .put(`${prefix}/${name}`)
        .set(auth())
        .set('X-ReDBox-Named-Query-Confirmation', reviewed.confirmation)
        .send(changed)
        .expect(409);
      assert.deepEqual(
        JSON.parse((await fixtureRow('NamedQuery', { name }))!.graphql!).variables.stages,
        fixed.graphql.variables.stages
      );
      const current = await review(changed);
      await request()
        .put(`${prefix}/${name}`)
        .set(auth())
        .set('X-ReDBox-Named-Query-Confirmation', current.confirmation)
        .send(changed)
        .expect(200);
      assert.deepEqual(JSON.parse((await fixtureRow('NamedQuery', { name }))!.graphql!), changed.graphql);
    } finally {
      await fixtureRemove('RBReport', { key: `${brand.id}_${reportName}` });
    }
  });
  it('applies ordinary saved database edits immediately and preserves name uniqueness/deletion', async () => {
    await request().post(prefix).set(auth()).send(database).expect(409);
    const before = (await request().get('/default/rdmp/api/report/namedQuery').set(auth()).query({ queryName: name }))
      .body.data;
    assert.ok(before.records.length > 0);
    const changed = { ...database, mongoQuery: { username: `absent_${name}` } };
    await request().put(`${prefix}/${name}`).set(auth()).send(changed).expect(200);
    const after = (
      await request().get('/default/rdmp/api/report/namedQuery').set(auth()).query({ queryName: name }).expect(200)
    ).body.data;
    assert.deepEqual(after.records, []);
    await request().delete(`${prefix}/${name}`).set(auth()).expect(200);
  });
  it('supplies actual read-schema assistance through named-query permissions without execution', async () => {
    await request().get(`${prefix}/editor/graphql-schema`).expect(401).expect('WWW-Authenticate', 'Bearer');
    const schema = (await request().get(`${prefix}/editor/graphql-schema`).set(auth()).expect(200)).body.data;
    assert.match(schema.sdl, /type Query/);
    assert.match(schema.sdl, /records\(/);
  });
});
