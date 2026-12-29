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
async function fixtureCreateMany(name: string, rows: readonly object[]): Promise<void> {
  for (const row of rows) await fixtureCreate(name, row);
}
const { ConstructFormConfigVisitor } = compiled('visitor/construct.visitor');
const { ValidatorFormConfigVisitor } = compiled('forms/ValidatorFormConfigVisitor');
const { VocabInlineFormConfigVisitor } = compiled('forms/VocabInlineFormConfigVisitor');
const { TemplateFormConfigVisitor } = compiled('visitor/template.visitor');
const { AttachmentFieldsVisitor } = compiled('visitor/attachment-fields.visitor');
const { ClientFormConfigVisitor } = compiled('visitor/client.visitor');
import { formValidatorsSharedDefinitions } from '@researchdatabox/sails-ng-common';
import { cloneDeep as _cloneDeep } from 'lodash';
async function migrateFormConfigVerify(formConfig, logger, lookupScope) {
  const reusableFormDefinitions = activePortal().config.reusableFormDefinitions;
  const constructVisitor = new ConstructFormConfigVisitor(logger);
  const constructResult = await constructVisitor.start({
    data: formConfig,
    formMode: 'edit',
    reusableFormDefs: reusableFormDefinitions,
  });

    await new VocabInlineFormConfigVisitor(logger, selectedDomain("FormsService").input.vocabulary).resolveVocabs(constructResult, lookupScope?.branding, {
      portal: lookupScope?.portal,
      validateLookupsOnly: true,
    });
  const templateVisitor = new TemplateFormConfigVisitor(logger);
  await templateVisitor.start({
    form: constructResult,
  });

  await new ValidatorFormConfigVisitor(logger, selectedDomain('RecordValidationService').input.html)
    .start({ form: constructResult, validatorDefinitions: formValidatorsSharedDefinitions });
  const attachmentFieldsVisitor = new AttachmentFieldsVisitor(logger);
  await attachmentFieldsVisitor.start(constructResult);

  // Client visitor mutates/prunes the supplied form config. Run it on a clone so
  // downstream verification steps operate on the full constructed form.
  const clientVisitor = new ClientFormConfigVisitor(logger);
  await clientVisitor.start({
    form: _cloneDeep(constructResult),
    formMode: 'edit',
    userRoles: ['Admin', 'Librarians', 'Researcher', 'Guest'],
  });

  return constructResult;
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
import sinon from 'sinon';
import { firstValueFrom } from 'rxjs';

/** Real Express policies, bearer/session auth and Mongo collection execution. */
describe('GraphQL named query execution over HTTP', function () {
  this.timeout(180_000);
  const suffix = randomUUID().replace(/-/g, '');
  const name = `execution_${suffix}`;
  const alias = `executionAlias_${suffix}`;
  const username = `named-viewer-${suffix}`;
  const token = `named-viewer-token-${suffix}`;
  const adminToken = `named-admin-token-${suffix}`;
  const base = '/default/rdmp';
  const main = `main-${suffix}`;
  const sparse = `sparse-${suffix}`;
  const ids = Array.from({ length: 28 }, (_, i) => `${main}-${String(i).padStart(3, '0')}`);
  const sparseIds = Array.from({ length: 201 }, (_, i) => `${sparse}-${String(i).padStart(3, '0')}`);
  const rules: string[] = [];
  let app;
  let brand;
  let foreign;
  let userId;
  let role;
  let admin;
  let restoreToken: (() => Promise<void>) | undefined;
  let restoreGraph: (() => void) | undefined;
  let originalConfig;
  let originalQueries;
  let restoreAliases: (() => void) | undefined;
  let foreignRole;
  const sandbox = sinon.createSandbox();
  const lookupConfig = () => selectedDomain('FormVocabularyService').input.config;
  let session: supertest.Agent;
  let csrf: string;
  let definition;
  const request = () => supertest(app);
  const auth = (bearer = token) => ({ Authorization: `Bearer ${bearer}`, 'X-ReDBox-Api-Version': '2.0' });
  const rest = (parameters: object = {}, bearer = token, root = base) =>
    request()
      .get(`${root}/api/report/namedQuery`)
      .set(auth(bearer))
      .query({ queryName: name, search: main, ...parameters });
  const vocab = (parameters: object = {}, bearer = token, root = base) =>
    request()
      .get(`${root}/query/vocab/${alias}`)
      .set(auth(bearer))
      .query({ search: main, ...parameters });
  const preview = (input = definition, parameters: object = { search: main }) =>
    session
      .post(`${base}/api/named-query/editor/preview`)
      .set({ ...auth(adminToken), 'X-CSRF-Token': csrf })
      .send({ definition: input, parameters });
  async function ruleFor(path: string, roleId = role.id, target = brand) {
    const rule = await fixtureCreate('PathRule', { path, role: roleId, branding: target.id, can_read: true });
    rules.push(String(rule.id));
  }
  before(async () => {
    app = activePortal().server;
    brand = selectedDomain('BrandingService').getDefault();
    originalConfig = activePortal().config.recordGraphql;
    restoreGraph = bindGraph();
    const vocabulary = selectedDomain('FormsService').input.vocabulary;
    assert.equal(typeof vocabulary.inspectNamedQueryLookup, 'function', 'Production Forms requires lookup inspection');
    assert.equal(typeof vocabulary.defaultPortal, 'function', 'Production Forms requires the portal resolver');
    assert.equal(vocabulary.defaultPortal(), 'rdmp');
    const lookup = lookupConfig();
    assert.equal(lookup, selectedDomain('NamedQueryService').input.config.vocab, 'Query and lookup owners must share the fixture vocabulary');
    originalQueries = lookup.queries;
    const prior = Object.getOwnPropertyDescriptor(lookup, 'queries');
    restoreAliases = () => {
      if (prior) Object.defineProperty(lookup, 'queries', prior);
      else delete lookup.queries;
    };
    activePortal().config.recordGraphql = { ...recordGraphql, enabled: true, cursorSecret: `named-query-secret-${suffix}` };
    admin = await fixtureRow('User', { username: 'admin' });
    restoreToken = await captureAdminToken(admin.id);
    await firstValueFrom(selectedDomain('UsersService').setUserKey(admin.id, adminToken));
    role = selectedDomain('RolesService').getRole(brand, 'Researcher');
    const user = await firstValueFrom(
      selectedDomain('UsersService').addLocalUser(username, 'Named query viewer', `${username}@example.edu.au`, 'RBTest123!')
    );
    userId = user.id;
    await firstValueFrom(selectedDomain('UsersService').updateUserRoles(userId, [role.id]));
    await firstValueFrom(selectedDomain('UsersService').setUserKey(userId, token));
    for (const portal of ['rdmp', 'alternate']) {
      await ruleFor(`/default/${portal}/api/report/namedQuery`);
      await ruleFor(`/default/${portal}/query/vocab/${alias}`);
    }
    foreign = await fixtureCreate('BrandingConfig', { name: `namedforeign${suffix}` });
    foreignRole = await fixtureCreate('Role', { name: 'Researcher', branding: foreign.id });
    await ruleFor(`/${foreign.name}/rdmp/api/report/namedQuery`, foreignRole.id, foreign);
    await ruleFor(`/${foreign.name}/rdmp/query/vocab/${alias}`, foreignRole.id, foreign);
    await firstValueFrom(selectedDomain('BrandingService').loadAvailableBrands(null));
    await selectedDomain('PathRulesService').loadRules();
    await fixtureCreateMany('Record',
      [...ids, ...sparseIds].map((oid, index) => ({
        redboxOid: oid,
        metadata: { title: `Label ${index}`, private_note: `PRIVATE_DATA_${suffix}` },
        metaMetadata: {
          brandId: index === 27 ? foreign.id : brand.id,
          type: 'dataPublication',
          form: 'dataPublication-1.0-draft',
          searchCore: 'default',
        },
        workflow: { stage: 'draft' },
        authorization: {
          view: index === 26 ? [] : index < 25 ? [username, 'admin'] : [username],
          edit: [],
          viewRoles: index === 26 ? [role.name] : [],
          editRoles: [],
        },
      }))
    );
    await fixturePatch('Record', { redboxOid: sparseIds }, {
      authorization: { view: [], edit: [], viewRoles: [], editRoles: [] },
    });
    definition = {
      name,
      source: 'graphql',
      graphql: {
        document: `query Lookup($search: String!, $first: Int = 50, $after: String = "bad-default") {
          matches: records(recordType:"dataPublication", workflowStages:["draft"], filters:[{field:"record:oid",contains:$search}], first:$first, after:$after) {
            items:nodes { id:oid label:workflowStep } more:hasNextPage cursor:endCursor
          }
        }`,
        variables: { search: { ownership: 'consumer', parameter: 'search', inputType: 'String!', required: true } },
        resultPath: ['matches', 'items'],
        mappings: { oid: ['id'], title: ['label'], metadata: [] },
        lookup: {
          mode: 'firstPage',
          collectionPath: ['matches'],
          hasNextPagePath: ['matches', 'more'],
          endCursorPath: ['matches', 'cursor'],
          firstVariable: 'first',
          afterVariable: 'after',
          searchParameter: 'search',
        },
      },
    };
    await request().post(`${base}/api/named-query`).set(auth(adminToken)).send(definition).expect(201);
    lookupConfig().queries = {
      ...originalQueries,
      [alias]: {
        querySource: 'database',
        databaseQuery: { queryName: name },
        queryField: { property: 'search', type: 'text' },
      },
    };
    {
      session = supertest.agent(app);
      const loginCsrf = (await session.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
      await session
        .post('/user/login_local')
        .set('X-Source', 'jsclient')
        .set('X-CSRF-Token', loginCsrf ?? '')
        .send({ username: 'admin', password: 'rbadmin', branding: 'default', portal: 'rdmp' })
        .expect(200);
      authenticated.add(session);
      csrf = (await session.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
    }
  });
  afterEach(() => sandbox.restore());
  after(async () => {
    await releaseAll(
      closeSessions,
      () => restoreAliases?.(),
      async () => { restoreGraph?.(); },
      async () => { if (restoreGraph) activePortal().config.recordGraphql = originalConfig; },
      async () => { await fixtureRemove('Record', { redboxOid: [...ids, ...sparseIds] }); },
      async () => { await fixtureRemove('NamedQuery', { name }); },
      async () => { await fixtureRemove('RBReport', { name }); },
      async () => { await fixtureRemove('User', userId ? { id: userId } : { username }); },
      () => restoreToken?.(),
      async () => { if (rules.length) await fixtureRemove('PathRule', { id: rules }); },
      async () => { if (foreignRole) await fixtureRemove('Role', { id: foreignRole.id }); },
      async () => { if (foreign) await fixtureRemove('BrandingConfig', { id: foreign.id }); },
      async () => { await firstValueFrom(selectedDomain('BrandingService').loadAvailableBrands(null)); },
      async () => { await selectedDomain('PathRulesService').loadRules(); },
    );
  });
  it('executes saved REST/vocabulary and direct-config preview under real ordinary/admin users', async () => {
    const engine = sandbox.spy(selectedDomain('RecordGraphqlService'), 'execute');
    for (const route of [rest, vocab]) {
      const initial = await route();
      assert.equal(
        initial.status,
        200,
        engine.called ? JSON.stringify(await engine.lastCall.returnValue) : JSON.stringify(initial.body)
      );
      assert.equal(initial.body.data.records.length, 25);
      const ordinary = await route({ rows: 100 }).expect(200);
      const result = ordinary.body.data;
      assert.equal(result.source, 'graphql');
      assert.equal(result.records.length, 25);
      assert.deepEqual(result.summary, { numFound: null, start: 0, page: 1 });
      assert.deepEqual(result.pagination, { mode: 'firstPage', hasNextPage: true });
      assert.ok(result.records.every(row => ids.slice(0, 27).includes(row.oid)));
      const caller = engine.lastCall.args[0];
      assert.equal(caller.user.username, username);
      assert.ok(caller.roles.some(r => r.id === role.id));
      assert.equal(caller.brand.id, brand.id);
      assert.equal(caller.portal, 'rdmp');
      assert.match(ordinary.headers['cache-control'], /no-store|no-cache/);
      await route({ rows: 2 }, adminToken).expect(200);
      assert.equal(engine.lastCall.args[0].user.username, 'admin');
      assert.equal((await route({ search: ids[25] }).expect(200)).body.data.records.length, 1);
      assert.deepEqual((await route({ search: ids[25] }, adminToken).expect(200)).body.data.records, []);
    }
    const direct = await preview().expect(200);
    assert.equal(direct.body.data.source, 'graphql');
    assert.equal(direct.body.data.records.length, 25);
    assert.equal(direct.body.data.summary.numFound, null);
    assert.equal(engine.lastCall.args[0].user.username, 'admin');
  });
  it('keeps zero, smaller, 25 and more-than-25 pages honest and rejects offset/fractional bounds', async () => {
    for (const route of [rest, vocab]) {
      const empty = (await route({ search: `no-match-${suffix}` }).expect(200)).body.data;
      assert.deepEqual(empty.records, []);
      assert.equal(empty.pagination.hasNextPage, false);
      assert.equal(empty.summary.numFound, null);
      const one = (await route({ search: ids[0], rows: 25 }).expect(200)).body.data;
      assert.equal(one.records.length, 1);
      assert.equal(one.pagination.hasNextPage, false);
      const small = (await route({ rows: 3 }).expect(200)).body.data;
      assert.equal(small.records.length, 3);
      assert.equal(small.pagination.hasNextPage, true);
      for (const parameters of [{ start: 1 }, { rows: 1.5 }, { rows: 'NaN' }]) await route(parameters).expect(400);
    }
  });
  it('preserves database lookup pages of 50, smaller pages and empty searches over HTTP', async () => {
    const databaseName = `${name}_database`;
    const databaseAlias = `${alias}_database`;
    try {
      await request().post(`${base}/api/named-query`).set(auth(adminToken)).send({
        name: databaseName, source: 'database', collectionName: 'record',
        brandIdFieldPath: 'metaMetadata.brandId', mongoQuery: { redboxOid: { contains: sparse } },
        queryParams: {}, resultObjectMapping: {},
      }).expect(201);
      lookupConfig().queries[databaseAlias] = {
        querySource: 'database', databaseQuery: { queryName: databaseName },
        queryField: { property: 'search', type: 'text' },
      };
      for (const search of [sparse, '', '   ']) {
        const response = await request().get(`${base}/query/vocab/${databaseAlias}`).set(auth(adminToken))
          .query({ search, start: 0, rows: 50 }).expect(200);
        assert.equal(response.body.data.records.length, 50);
        assert.equal(response.body.data.summary.numFound, sparseIds.length);
        assert.equal(response.body.data.pagination, undefined);
      }
      const small = await request().get(`${base}/query/vocab/${databaseAlias}`).set(auth(adminToken))
        .query({ search: sparse, start: 0, rows: 3 }).expect(200);
      assert.equal(small.body.data.records.length, 3);
    } finally {
      delete lookupConfig().queries[databaseAlias];
      await fixtureRemove('NamedQuery', { name: databaseName });
    }
  });
  it('suppresses empty lookup execution and inspects JSON-authored aliases before form use', async () => {
    const engine = sandbox.spy(selectedDomain('RecordGraphqlService'), 'execute');
    const empty = (await vocab({ search: '' }).expect(200)).body.data;
    assert.deepEqual(empty.records, []);
    assert.equal(empty.summary.numFound, null);
    assert.equal(empty.pagination.hasNextPage, false);
    assert.equal(engine.callCount, 0);
    await vocab({ search: '', start: 1 }).expect(400);
    const config = JSON.parse(JSON.stringify({ name: 'lookup-json', componentDefinitions: [{ name: 'lookup',
      component: { class: 'TypeaheadInputComponent', config: { sourceType: 'namedQuery', queryId: alias, minChars: 0 } },
      model: { class: 'TypeaheadInputModel', config: {} } }] }));
    await migrateFormConfigVerify(config, activePortal().log, { branding: 'default', portal: 'rdmp' });
    const compatible = await selectedDomain('FormsService').buildClientFormConfig(config, 'edit', ['Researcher'], {}, {}, 'default');
    assert.deepEqual(compatible.componentDefinitions[0].component.config.lookupDiagnostics, []);
    const before = lookupConfig().queries[alias];
    try {
      lookupConfig().queries[alias] = { ...before, queryField: { property: 'wrongSearch', type: 'text' } };
      await assert.rejects(
        migrateFormConfigVerify(config, activePortal().log, { branding: 'default', portal: 'rdmp' }),
        /Invalid named query lookup configuration: LOOKUP_SEARCH_BINDING/
      );
      const invalid = await selectedDomain('FormsService').buildClientFormConfig(config, 'edit', ['Researcher'], {}, {}, 'default');
      assert.equal(invalid.componentDefinitions[0].component.config.lookupDiagnostics[0].code, 'LOOKUP_SEARCH_BINDING');
      // The record validator must not block saves because a lookup alias drifted.
      const form = await new ConstructFormConfigVisitor(activePortal().log).start({ data: config, formMode: 'edit' });
      form.componentDefinitions[0].component.config.lookupDiagnostics = invalid.componentDefinitions[0].component.config.lookupDiagnostics;
      assert.deepEqual(await new ValidatorFormConfigVisitor(activePortal().log, selectedDomain('RecordValidationService').input.html).start({ form }), []);
      await vocab().expect(422);
      assert.equal(engine.callCount, 0);
    } finally { lookupConfig().queries[alias] = before; }
  });
  it('proves exhaustion at exactly 25 visible matches without inventing a total', async () => {
    const revoked = await fixtureRows('Record', { redboxOid: [ids[25], ids[26]] });
    try {
      await fixturePatch('Record', { redboxOid: [ids[25], ids[26]] }, { authorization: { view: [], edit: [], viewRoles: [], editRoles: [] } });
      const result = (await vocab().expect(200)).body.data;
      assert.equal(result.records.length, 25);
      assert.equal(result.pagination.hasNextPage, false);
      assert.equal(result.summary.numFound, null);
    } finally { for (const record of revoked) await fixturePatch('Record', { redboxOid: record.redboxOid }, { authorization: record.authorization }); }
  });
  it('rejects anonymous/invalid tokens and cannot override trusted identity/scope with REST parameters', async () => {
    for (const path of [`${base}/api/report/namedQuery?queryName=${name}`, `${base}/query/vocab/${alias}`]) {
      const result = await request()
        .get(path)
        .set('Accept', 'application/json')
        .set('Content-Type', 'application/json');
      assert.equal(result.status, 401, JSON.stringify(result.body));
      assert.equal(result.headers['www-authenticate'], 'Bearer');
      await request()
        .get(path)
        .set(auth('invalid'))
        .set('Accept', 'application/json')
        .set('Content-Type', 'application/json')
        .expect(401).expect('WWW-Authenticate', 'Bearer');
    }
    for (const key of ['user', 'roles', 'brand', 'portal']) await rest({ [key]: 'admin' }).expect(400);
  });
  it('propagates alternate portal scope and separates foreign brand query/schema caches', async () => {
    const schema = sandbox.spy(selectedDomain('RecordGraphqlService'), 'getReadSchema');
    const engine = sandbox.spy(selectedDomain('RecordGraphqlService'), 'execute');
    await rest().expect(200);
    // PortalHttp must be constructed with portals including both rdmp and alternate.
    const alternate = await rest({}, token, '/default/alternate');
    assert.equal(alternate.status, 200, 'Fixture prerequisite: pass portals [rdmp, alternate] to createPortalHost');
    assert.equal(engine.lastCall.args[0].portal, 'alternate');
    assert.equal(schema.lastCall.args[0].portal, 'alternate');
    await vocab({}, token, '/default/alternate').expect(200);
    assert.equal(engine.lastCall.args[0].portal, 'alternate');
    const foreignRoot = `/${foreign.name}/rdmp`;
    const reads = schema.callCount;
    const executions = engine.callCount;
    await rest({}, token, foreignRoot).expect(403);
    await vocab({}, token, foreignRoot).expect(403);
    assert.equal(schema.callCount, reads);
    assert.equal(engine.callCount, executions);
    await firstValueFrom(selectedDomain('UsersService').updateUserRoles(userId, [role.id, foreignRole.id]));
    try {
      await rest({}, token, foreignRoot).expect(400); // no cross-brand name lookup
      // Invalid imported definition in a brand with no configured read variants;
      // a warm default-brand schema must not validate/execute it in that brand.
      await fixtureCreate('NamedQuery', {
        name,
        source: 'graphql',
        branding: foreign.id,
        graphql: JSON.stringify(definition.graphql),
      });
      const rejected = await rest({}, token, foreignRoot).expect(422);
      assert.ok(!JSON.stringify(rejected.body).includes(main));
      assert.equal(schema.lastCall.args[0].brand.id, foreign.id);
      assert.equal(engine.lastCall.args[0].brand.id, brand.id);
    } finally {
      await firstValueFrom(selectedDomain('UsersService').updateUserRoles(userId, [role.id]));
    }
    await rest({}, token, foreignRoot).expect(403);
    await rest().expect(200);
  });
  it('uses current record/role ACLs on every call and never exposes foreign-brand records', async () => {
    const exact = (await rest({ search: ids[26] }).expect(200)).body.data;
    assert.equal(exact.records[0].oid, ids[26]); // role-only permission, no username grant
    await fixturePatchOne('Record', { redboxOid: ids[26] }, {
      authorization: { view: [], edit: [], viewRoles: [], editRoles: [] },
    });
    for (const route of [rest, vocab]) {
      assert.deepEqual((await route({ search: ids[26] }).expect(200)).body.data.records, []);
      assert.deepEqual((await route({ search: ids[27] }).expect(200)).body.data.records, []);
    }
    await fixturePatchOne('Record', { redboxOid: ids[25] }, {
      authorization: { view: [], edit: [], viewRoles: [], editRoles: [] },
    });
    const exactly25 = (await rest({ rows: 25 }).expect(200)).body.data;
    assert.equal(exactly25.records.length, 25);
    assert.equal(exactly25.pagination.hasNextPage, false);
    assert.equal(exactly25.summary.numFound, null);
    await rest({ search: ids[26] }, adminToken).expect(200);
  });
  it('fails context omission at the service boundary reached through real HTTP', async () => {
    const service = selectedDomain('NamedQueryService');
    const original = service.performNamedQueryFromConfig;
    const execute = sandbox.spy(selectedDomain('RecordGraphqlService'), 'execute');
    // Fault injection models a hook/adapter accidentally dropping trusted context.
    sandbox
      .stub(service, 'performNamedQueryFromConfig')
      .callsFake((config, params, scope, start, rows, user, budget) =>
        original.call(service, config, params, scope, start, rows, user, budget)
      );
    await rest().expect(401);
    await vocab().expect(401);
    assert.equal(execute.callCount, 0);
    const loaded = await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, name);
    await assert.rejects(
      selectedDomain('NamedQueryService').performNamedQueryFromConfig(loaded, { search: main }, brand, 0, 25, { username: 'admin' })
    );
  });
  it('rejects private fields and partial GraphQL data, and excludes inaccessible saved-query rows', async () => {
    const actual = await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, name);
    assert.equal(actual.source, 'graphql');
    const caller = { brand, portal: 'rdmp', user: { ...admin, roles: brand.roles }, roles: brand.roles };
    const sdl = await selectedDomain('RecordGraphqlService').describeReadSchema(caller);
    const type = /type (M_dataPublication_draft_[a-f0-9]+)/.exec(sdl)?.[1];
    assert.ok(type);
    const privateDefinition = structuredClone(definition);
    privateDefinition.graphql.document = privateDefinition.graphql.document.replace(
      'id:oid label:workflowStep',
      `id:oid label:workflowStep metadata { ... on ${type} { private_note } }`
    );
    await preview(privateDefinition).expect(422);
    await fixturePatchOne('NamedQuery', { key: `${brand.id}_${name}` }, {
      graphql: JSON.stringify(privateDefinition.graphql),
    });
    const denied = await rest().expect(422);
    assert.ok(!JSON.stringify(denied.body).includes('private_note'));
    assert.ok(!JSON.stringify(denied.body).includes(`PRIVATE_DATA_${suffix}`));
    // Keep the frontend's misconfiguration classification tied to the actual
    // versioned vocabulary error bodies for saved-definition/schema drift.
    for (const version of ['1.0', '2.0']) {
      const invalidLookup = await vocab().set('X-ReDBox-Api-Version', version).expect(422);
      assert.deepEqual(
        invalidLookup.body,
        version === '1.0'
          ? { message: 'INVALID_GRAPHQL_NAMED_QUERY', details: '' }
          : { errors: [{ code: 'INVALID_GRAPHQL_NAMED_QUERY', title: 'INVALID_GRAPHQL_NAMED_QUERY' }], meta: {} }
      );
    }
    await fixturePatchOne('NamedQuery', { key: `${brand.id}_${name}` }, { graphql: JSON.stringify(definition.graphql) });
    const partial = structuredClone(definition);
    partial.graphql.document = partial.graphql.document.replace(/}\s*$/, ` denied:record(oid:"${ids[27]}"){oid} }`);
    const failed = await preview(partial).expect(422); // admin still cannot read foreign brand
    assert.ok(!failed.body.data);
    for (const route of [rest, vocab]) {
      const empty = (await route({ search: sparse }).expect(200)).body.data;
      assert.deepEqual(empty.records, []);
      assert.equal(empty.pagination.hasNextPage, false);
    }
  });
  it('rejects unversioned reports and retains the first-page accumulation guard', async () => {
    const report = {
      name,
      title: 'Versioned GraphQL report',
      reportSource: 'database',
      databaseQuery: { queryName: name },
      columns: [],
      filter: [],
    };
    const execute = sandbox.spy(selectedDomain('RecordGraphqlService'), 'execute');
    const refused = await request().post(`${base}/api/report-config`).set(auth(adminToken)).send(report).expect(409);
    assert.equal(refused.body.errors[0].code, 'REPORT_QUERY_CHANGED');
    await fixtureCreate('RBReport', { ...report, branding: brand.id }); // legacy/imported report
    for (const path of ['admin/getReportResults', 'admin/downloadReportCSV']) {
      const response = await session.get(`${base}/${path}`).set(auth(adminToken)).query({ name }).expect(409);
      assert.equal(response.body.errors[0].code, 'REPORT_QUERY_CHANGED');
    }
    const saved = await selectedDomain('NamedQueryService').getNamedQueryConfig(brand, name);
    await assert.rejects(
      selectedDomain('NamedQueryService').performNamedQueryFromConfigResults(saved, {}, brand, name),
      /database\/report adapters do not support/
    );
    assert.equal(execute.callCount, 0);
  });
  it('runs cursor report pages and complete CSV as an authorized ordinary viewer over HTTP',async()=>{
    const description=await session.get(`${base}/api/report-config/named-query/${name}/description`).set(auth(adminToken)).expect(200);
    const version=description.body.data.queryVersion;assert.equal(typeof version,'string');
    const report={name,title:'GraphQL HTTP report fixture',reportSource:'database',databaseQuery:{queryName:name,queryVersion:version},solrQuery:null,filter:[{type:'text',paramName:'search',message:'Search',property:''}],columns:[{label:'OID',property:'oid'}]};
    await request().put(`${base}/api/report-config/${name}`).set(auth(adminToken)).send(report).expect(200);
    await session.post(`${base}/api/report-config/preview`).set('X-ReDBox-Api-Version', '2.0').query({search:main}).send(report).expect(403);
    await session.post(`${base}/api/report-config/preview`).set(auth(adminToken)).query({search:main}).send(report).expect(403);
    const previewed=await session.post(`${base}/api/report-config/preview`).set({...auth(adminToken),'X-CSRF-Token':csrf}).query({search:main}).send(report).expect(200);
    assert.equal(previewed.body.data.total,null);assert.equal(previewed.body.data.records.length,25);
    await fixturePatchOne('Record', {redboxOid:ids[25]}, {authorization:{view:[username],edit:[],viewRoles:[],editRoles:[]}});
    for(const path of ['admin/getReport','admin/getReportResults','admin/downloadReportCSV'])await ruleFor(`${base}/${path}`);
    await selectedDomain('PathRulesService').loadRules();
    const viewer=supertest.agent(app);const loginCsrf=(await viewer.get('/csrfToken?branding=default&portal=rdmp')).body._csrf;
    await viewer.post('/user/login_local').set({'X-Source':'jsclient','X-CSRF-Token':loginCsrf}).send({username,password:'RBTest123!',branding:'default',portal:'rdmp'}).expect(200);
    authenticated.add(viewer);
    const engine=sandbox.spy(selectedDomain('RecordGraphqlService'),'execute');
    const first=await viewer.get(`${base}/admin/getReportResults`).set('X-Source','jsclient').query({name,search:main,rows:25}).expect(200);
    assert.equal(first.body.total,null);assert.equal(first.body.records.length,25);assert.equal(first.body.pagination.hasNextPage,true);
    assert.equal(engine.lastCall.args[0].user.username,username);
    const cursor=first.body.pagination.nextCursor;
    const second=await viewer.get(`${base}/admin/getReportResults`).set('X-Source','jsclient').query({name,search:main,rows:25,cursor}).expect(200);
    assert.deepEqual(second.body.records.map(row=>row.oid),[ids[25]]);assert.equal(second.body.pagination.start,25);
    for(const candidate of [cursor.slice(0,20)+'!'+cursor.slice(21),cursor+'='])await viewer.get(`${base}/admin/getReportResults`).set('X-Source','jsclient').query({name,search:main,rows:25,cursor:candidate}).expect(400);
    await session.get(`${base}/admin/getReportResults`).set(auth(adminToken)).query({name,search:main,rows:25,cursor}).expect(400);
    const csv=await viewer.get(`${base}/admin/downloadReportCSV`).set('X-Source','jsclient').query({name,search:main}).expect(200);
    assert.match(csv.headers['content-type'],/text\/csv/);assert.equal(csv.text.trim().split('\n').length,27);assert.ok(csv.text.includes(ids[25]));assert.ok(!csv.text.includes(ids[26]));assert.ok(!csv.text.includes(ids[27]));
    const previous=activePortal().config.recordGraphql.reportExport;
    try {activePortal().config.recordGraphql.reportExport={maxRows:25,maxPages:400,timeoutMs:30000,maxBytes:16777216};
      const limited=await viewer.get(`${base}/admin/downloadReportCSV`).set('X-Source','jsclient').query({name,search:main}).expect(413);
      assert.equal(limited.body.message,'REPORT_EXPORT_ROW_LIMIT');assert.ok(!limited.headers['content-disposition']);
    } finally {activePortal().config.recordGraphql.reportExport=previous;}
    const changed={...definition.graphql,document:definition.graphql.document+' '};
    await fixturePatchOne('NamedQuery', {key:`${brand.id}_${name}`}, {graphql:JSON.stringify(changed)});
    try {await viewer.get(`${base}/admin/getReportResults`).set('X-Source','jsclient').query({name,search:main}).expect(409);}finally{await fixturePatchOne('NamedQuery', {key:`${brand.id}_${name}`}, {graphql:JSON.stringify(definition.graphql)});}
    await request().get(`${base}/admin/getReportResults`).set('Accept','application/json').query({name,search:main})
      .expect(401).expect('WWW-Authenticate', 'Bearer');
    const anonymous=await request().get(`${base}/admin/report/${name}`).set('Accept','text/html').expect(302);
    assert.match(anonymous.headers.location,/user\/login/);
  });

});
