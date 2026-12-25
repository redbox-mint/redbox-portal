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
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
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
const { mongoDatabase } = compiled('persistence/runtime');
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
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';
import type { Db } from 'mongodb';
import type { NamedQueryPromotionDraft, GraphqlNamedQueryDefinition } from '@researchdatabox/sails-ng-common';

/** Real browser session, CSRF, path rules, current discovery and Mongo persistence. */
describe('Explorer named-query promotion HTTP', function () {
  this.timeout(120_000);
  const prefix = '/default/rdmp/api/named-query';
  const grids = '/default/rdmp/app/data-grids';
  const fixture = `promotion_${randomUUID().replace(/-/g, '')}`;
  let session: supertest.Agent;
  let csrf: string;
  const token = randomUUID();
  let adminId: string;
  let restoreToken: (() => Promise<void>) | undefined;
  let restoreGraph: (() => void) | undefined;
  let originalConfig: typeof recordGraphql;
  const headers = () => ({ 'X-CSRF-Token': csrf, 'X-ReDBox-Api-Version': '2.0', 'X-Source': 'jsclient' });
  let database: Db;
  before(async () => { database = await mongoDatabase(activePortal().owner, 'mongodb'); });
  const db = () => database;
  const visual = () => ({
    version: 1,
    name: fixture,
    recordType: 'dataPublication',
    columns: ['record:oid', 'record:workflowStep'],
    filters: [],
    sort: null,
    pageSize: 25,
  });
  const raw = () => ({
    version: 1,
    mode: 'graphql',
    name: fixture,
    document:
      'query Current($type: String!, $filters: [RecordFilterInput!], $first: Int, $after: String) { matches: records(recordType: $type, filters: $filters, first: $first, after: $after) { items: nodes { identity: oid label: workflowStep } hasNextPage endCursor } }',
    variables: { type: 'dataPublication', filters: [], first: 25, after: null },
    resultPath: ['matches', 'items'],
  });
  const prepare = async (exploration: unknown): Promise<NamedQueryPromotionDraft> =>
    (await session.post(`${prefix}/editor/from-explorer`).set(headers()).send({ exploration }).expect(200)).body.data;
  const classify = (prepared: NamedQueryPromotionDraft, name: string): GraphqlNamedQueryDefinition => {
    const candidate = structuredClone(prepared.definition);
    candidate.name = name;
    for (const [key, value] of Object.entries(prepared.variableValues))
      candidate.graphql.variables[key] = { ownership: 'fixed', value: structuredClone(value) };
    // The visual generator declares optional stages even when the exploration has no restriction.
    if (candidate.graphql.document.includes('$stages:') && !Object.hasOwn(candidate.graphql.variables, 'stages'))
      candidate.graphql.variables.stages = { ownership: 'omitted' };
    return candidate;
  };
  before(async () => {
    originalConfig = activePortal().config.recordGraphql;
    restoreGraph = bindGraph();
    activePortal().config.recordGraphql = {
      ...recordGraphql,
      enabled: true,
      cursorSecret: 't09-promotion-secret-0123456789abcdef',
    };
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
  after(async () => {
    await releaseAll(
      closeSessions,
      async () => { await fixtureRemove('User', { username: fixture + '_researcher' }); },
      async () => { restoreGraph?.(); },
      async () => { await fixtureRemove('NamedQuery', { name: { startsWith: fixture } }); },
      async () => { if (database) await db().collection('savedgrid').deleteMany({ 'definition.name': fixture }); },
      () => restoreToken?.(),
      async () => { if (restoreGraph) activePortal().config.recordGraphql = originalConfig; },
    );
  });
  for (const mode of ['visual', 'graphql'] as const)
    it(`prepares current unsaved ${mode} values, cancels without persistence and saves independent nonlookup definitions`, async () => {
      const page = await session.get('/default/rdmp/admin/data-grids').expect(200);
      assert.ok(page.text.includes('can-create-named-query="true"'));
      const original = mode === 'visual' ? visual() : raw();
      const saved = (await session.post(grids).set(headers()).send({ definition: original }).expect(200)).body.data;
      const before = (await session.get(`${grids}/${saved.id}`).set(headers()).expect(200)).body.data;
      const current = structuredClone(saved);
      if (mode === 'visual') {
        current.columns = ['record:oid'];
        current.filters = [
          { fieldId: 'record:oid', expectedScalarType: 'STRING', operator: 'eq', values: ['CURRENT_UNSAVED'] },
        ];
      } else current.variables.filters = [{ field: 'record:oid', eq: { text: 'CURRENT_UNSAVED' } }];
      const counts = [await fixtureCount('NamedQuery', {}), await fixtureCount('SavedGrid', {})];
      const prepared = await prepare(current);
      assert.deepEqual(prepared.definition.graphql.variables, {});
      assert.deepEqual(prepared.definition.graphql.provenance, {
        explorerId: saved.id,
        explorerRevision: saved.revision,
        explorerPortal: 'rdmp',
      });
      assert.ok(JSON.stringify(prepared.variableValues).includes('CURRENT_UNSAVED'));
      assert.ok(!prepared.definition.graphql.document.includes('CURRENT_UNSAVED'));
      assert.deepEqual((await session.get(`${grids}/${saved.id}`).set(headers()).expect(200)).body.data, before);
      assert.deepEqual([await fixtureCount('NamedQuery', {}), await fixtureCount('SavedGrid', {})], counts, 'open/cancel must not write');
      const unclassified = { ...prepared.definition, name: `${fixture}_${mode}` };
      await session.post(prefix).set(headers()).send(unclassified).expect(400);
      const candidate = classify(prepared, `${fixture}_${mode}`);
      const described = (
        await session.post(`${prefix}/editor/describe`).set(headers()).send({ definition: candidate }).expect(200)
      ).body.data;
      assert.equal(described.valid, true, JSON.stringify(described));
      assert.equal(described.capabilities.lookup, false);
      await session.post(prefix).set(headers()).send(candidate).expect(201);
      await session.post(prefix).set(headers()).send(candidate).expect(409);
      const publishedAs = [{ name: candidate.name, publishedRevision: saved.revision, changedSincePublished: false }];
      assert.deepEqual((await session.get(`${grids}/${saved.id}`).set(headers()).expect(200)).body.data, { ...before, publishedAs });
      const catalogue = (await session.get(`${prefix}/editor/saved-queries`).query({ q: fixture, mode }).set(headers()).expect(200)).body.data;
      assert.deepEqual(catalogue.grids.find((grid: { id: string }) => grid.id === saved.id).publishedAs, publishedAs);
      const named = (await session.get(`${prefix}/${candidate.name}`).set(headers()).expect(200)).body.data;
      assert.deepEqual(named.graphql, candidate.graphql);
      assert.equal(named.sourceSavedQuery.name, original.name);
      assert.equal(named.sourceSavedQuery.mode, mode);
      assert.equal(named.sourceSavedQuery.changedSincePublished, false);
      assert.equal(named.sourceSavedQuery.updatedBy.username, 'admin');
      const selected = (await session.post(`${prefix}/editor/from-saved-query`).set(headers()).send({ id: saved.id, revision: saved.revision }).expect(200)).body.data;
      assert.deepEqual(selected.definition.graphql.provenance, candidate.graphql.provenance);
      // Later explorer edits update only that saved exploration and its revision.
      const explorerEdit = structuredClone(original);
      if ('variables' in explorerEdit) explorerEdit.variables.first = 50;
      else explorerEdit.pageSize = 50;
      await session
        .put(`${grids}/${saved.id}`)
        .set(headers())
        .send({ revision: saved.revision, definition: explorerEdit })
        .expect(200);
      assert.deepEqual(
        (await session.get(`${prefix}/${candidate.name}`).set(headers()).expect(200)).body.data.graphql,
        candidate.graphql
      );
      assert.equal((await session.get(`${prefix}/${candidate.name}`).set(headers()).expect(200)).body.data.sourceSavedQuery.changedSincePublished, true);
      await session.post(`${prefix}/editor/from-saved-query`).set(headers()).send({ id: saved.id, revision: saved.revision }).expect(409);
      // Later named-query changes are immediate but do not touch the explorer.
      const explorerAfterEdit = (await session.get(`${grids}/${saved.id}`).set(headers()).expect(200)).body.data;
      const edited = structuredClone(candidate);
      edited.graphql.document += '\n# Independent named-query edit';
      const review = (
        await session
          .post(`${prefix}/${candidate.name}/review-update`)
          .set(headers())
          .send({ definition: edited })
          .expect(200)
      ).body.data;
      await session
        .put(`${prefix}/${candidate.name}`)
        .set(headers())
        .set('X-ReDBox-Named-Query-Confirmation', review.confirmation)
        .send(edited)
        .expect(200);
      assert.deepEqual(
        (await session.get(`${grids}/${saved.id}`).set(headers()).expect(200)).body.data,
        explorerAfterEdit
      );
      // Informational provenance is no execution/read dependency: preparation also accepts an unsaved origin.
      const unsaved = structuredClone(current);
      delete unsaved.id;
      delete unsaved.revision;
      assert.equal((await prepare(unsaved)).definition.graphql.provenance, undefined);
      await session
        .delete(`${grids}/${saved.id}`)
        .set(headers())
        .send({ revision: explorerAfterEdit.revision })
        .expect(200);
      assert.equal(
        (await session.post(`${prefix}/editor/describe`).set(headers()).send({ definition: edited }).expect(200)).body
          .data.valid,
        true,
        'source provenance must not require the original exploration to exist'
      );
      const missing = (await session.get(`${prefix}/${candidate.name}`).set(headers()).expect(200)).body.data.sourceSavedQuery;
      assert.equal(missing.missing, true);
      assert.equal(missing.changedSincePublished, null);
      // Retaining the link remains editable after deletion without implicit relinking.
      await session.put(`${prefix}/${candidate.name}`).set(headers()).send(edited).expect(200);
    });
  it('lists scoped summaries with search, mode and stable 100-row paging; rejects cross-scope source links', async () => {
    const brand = selectedDomain('BrandingService').getBrand('default');
    const collection = db().collection('savedgrid');
    const batch = Array.from({ length: 101 }, () => ({ brandId: String(brand.id), portal: 'rdmp', revision: 1, definition: raw() }));
    await collection.insertMany(batch);
    const elsewhere = await collection.insertMany([
      { brandId: String(brand.id), portal: 'elsewhere', revision: 1, definition: raw() },
      { brandId: 'another-brand', portal: 'rdmp', revision: 1, definition: raw() },
    ]);
    const page = (await session.get(`${prefix}/editor/saved-queries`).query({ q: fixture, mode: 'graphql' }).set(headers()).expect(200)).body.data;
    assert.equal(page.grids.length, 100);
    assert.equal(page.next, page.grids.at(-1).id);
    assert.equal(Object.hasOwn(page.grids[0], 'document'), false);
    assert.equal(page.grids[0].recordType, 'dataPublication');
    const next = (await session.get(`${prefix}/editor/saved-queries`).query({ q: fixture, mode: 'graphql', after: page.next }).set(headers()).expect(200)).body.data;
    assert.equal(next.grids.length, 1); assert.equal(next.next, null);
    for (const query of [{ mode: 'invalid' }, { after: 'invalid' }, { q: 'x'.repeat(121) }])
      await session.get(`${prefix}/editor/saved-queries`).query(query).set(headers()).expect(400);
    const id = String(elsewhere.insertedIds[0]);
    await session.post(`${prefix}/editor/from-saved-query`).set(headers()).send({ id, revision: 1 }).expect(404);
    const invalid = classify(await prepare(raw()), `${fixture}_scope`);
    invalid.graphql.provenance = { explorerId: id, explorerRevision: 1, explorerPortal: 'rdmp' };
    await session.post(prefix).set(headers()).send(invalid).expect(404);
    await collection.deleteMany({ 'definition.name': fixture });
  });
  it('requires an actual admin session for saved sources and CSRF for draft creation', async () => {
    for (const authorization of [undefined, `Bearer ${token}`]) {
      const list = supertest(activePortal().server).get(`${prefix}/editor/saved-queries`).set('X-ReDBox-Api-Version', '2.0');
      if (authorization) list.set('Authorization', authorization);
      await list.expect(403);
      const draft = supertest(activePortal().server).post(`${prefix}/editor/from-saved-query`).send({ id: '0123456789abcdef01234567', revision: 1 });
      if (authorization) draft.set('Authorization', authorization);
      await draft.expect(403);
    }
    await session.post(`${prefix}/editor/from-saved-query`).set('X-ReDBox-Api-Version', '2.0')
      .send({ id: '0123456789abcdef01234567', revision: 1 }).expect(403);
    const username = `${fixture}_researcher`;
    await firstValueFrom(selectedDomain('UsersService').addLocalUser(username, 'WP1 HTTP Researcher', `${username}@example.invalid`, 'GridTest123!'));
    const user = await fixtureRow('User', { username });
    assert.ok(user);
    {
      const brand = selectedDomain('BrandingService').getBrand('default');
      await firstValueFrom(selectedDomain('UsersService').updateUserRoles(user.id, selectedDomain('RolesService').getRoleIds(brand.roles, ['Researcher'])));
      const researcher = supertest.agent(activePortal().server);
      {
        const loginCsrf = (await researcher.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
        await researcher.post('/user/login_local').set('X-Source', 'jsclient').set('X-CSRF-Token', loginCsrf)
          .send({ username, password: 'GridTest123!', branding: 'default', portal: 'rdmp' }).expect(200);
        authenticated.add(researcher);
      }
      const researcherCsrf = (await researcher.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
      await researcher.get(`${prefix}/editor/saved-queries`).set('X-ReDBox-Api-Version', '2.0').expect(403);
      await researcher.post(`${prefix}/editor/from-saved-query`).set(headers()).set('X-CSRF-Token', researcherCsrf)
        .send({ id: '0123456789abcdef01234567', revision: 1 }).expect(403);
    }
  });
  it('requires independent destination CREATE for both preparation modes and actual save despite explorer access', async () => {
    const brand = selectedDomain('BrandingService').getBrand('default');
    const rules = selectedDomain('PathRulesService').getRulesFromPath(prefix, brand);
    assert.ok(rules?.length);
    const paths = rules.map(rule => rule.path).filter((path): path is string => typeof path === 'string');
    const matching = await db()
      .collection('pathrule')
      .find({ path: { $in: paths } })
      .toArray();
    assert.ok(matching.length);
    try {
      for (const row of matching)
        await db()
          .collection('pathrule')
          .updateOne({ _id: row._id }, { $set: { can_read: true, can_update: false } });
      await selectedDomain('PathRulesService').loadRules();
      await session.get(grids).set(headers()).expect(200);
      const page = await session.get('/default/rdmp/admin/data-grids').expect(200);
      assert.ok(page.text.includes('can-create-named-query="false"'));
      const before = [await fixtureCount('NamedQuery', {}), await fixtureCount('SavedGrid', {})];
      await session.post(`${prefix}/editor/from-saved-query`).set(headers())
        .send({ id: '0123456789abcdef01234567', revision: 1 }).expect(403);
      for (const exploration of [visual(), raw()]) {
        const response = await session
          .post(`${prefix}/editor/from-explorer`)
          .set(headers())
          .send({ exploration })
          .expect(403);
        assert.equal(response.body.errors[0].code, 'NAMED_QUERY_CREATE_FORBIDDEN');
        assert.ok(!JSON.stringify(response.body).includes('query Current'));
      }
      await session
        .post(prefix)
        .set(headers())
        .send({
          name: `${fixture}_denied`,
          collectionName: 'record',
          mongoQuery: {},
          queryParams: {},
          resultObjectMapping: {},
        })
        .expect(403);
      assert.deepEqual([await fixtureCount('NamedQuery', {}), await fixtureCount('SavedGrid', {})], before);
    } finally {
      await releaseAll(
        ...matching.map(row => () => db().collection('pathrule').replaceOne({ _id: row._id }, row)),
        () => selectedDomain('PathRulesService').loadRules(),
      );
    }
  });
  it('refuses anonymous/no-CSRF preparation and invalid saves without revising the original', async () => {
    await supertest(activePortal().server)
      .post(`${prefix}/editor/from-explorer`)
      .send({ exploration: raw() })
      .expect(403);
    await supertest(activePortal().server)
      .post(`${prefix}/editor/from-explorer`)
      .set('Authorization', `Bearer ${token}`)
      .send({ exploration: raw() })
      .expect(403);
    await session
      .post(`${prefix}/editor/from-explorer`)
      .set('X-ReDBox-Api-Version', '2.0')
      .send({ exploration: raw() })
      .expect(403);
    const before = [await fixtureCount('NamedQuery', {}), await fixtureCount('SavedGrid', {})];
    const prepared = await prepare(raw());
    const invalid = classify(prepared, `${fixture}_invalid`);
    invalid.graphql.document = 'query { privateSentinel }';
    await session.post(prefix).set(headers()).send(invalid).expect(400);
    assert.deepEqual([await fixtureCount('NamedQuery', {}), await fixtureCount('SavedGrid', {})], before);
    const response = await session
      .post(`${prefix}/editor/from-explorer`)
      .set(headers())
      .send({ exploration: { ...visual(), columns: ['missing'] } })
      .expect(400);
    assert.equal(response.body.errors[0].code, 'schema-changed');
  });
});
