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
function snapshotMethod(target: any, name: string) {
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  return () => {
    if (descriptor) Object.defineProperty(target, name, descriptor);
    else delete target[name];
  };
}

import { mongoDatabase } from '@researchdatabox/redbox-core/dist/persistence/runtime.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';


// Native fixtures must use the BSON version pinned by the managed storage client.
const { Decimal128, Long, ObjectId }: Pick<typeof import('mongodb'), 'Decimal128' | 'Long' | 'ObjectId'> =
  createRequire(require.resolve('@researchdatabox/redbox-core/package.json'))('mongodb');

describe('GraphQL grid over Express and Mongo', function () {
  this.timeout(180_000);
  const suffix = randomUUID().replace(/-/g, '');
  const path = '/default/rdmp/api/graphql';
  const username = `grid-${suffix}`;
  const token = randomUUID();
  const oids = ['a', 'hidden-b', 'c', 'hidden-d', 'e', 'f', 'foreign', 'unregistered-stage', 'published'].map(
    key => `grid-${key}-${suffix}`
  );
  let app;

  let formBefore;
  let formId;
  let userId;
  let ruleId;
  let brand;
  const prefixRows: Array<{ oid: string; title: unknown; visible: boolean }> = [];
  const unicodeCases: Array<[string, string[], string[]]> = [
    ['ΟΣΑ', ['ΟΣ'], ['οσ', 'ος']],
    ['UON-ΟΣΑ', ['uon-ΟΣ'], ['uon-οσ', 'uon-ος']],
    ['École', ['É'], ['é', 'E\u0301']],
    ['İSTANBUL', ['İs'], ['is', 'i\u0307']],
    ['ıSTANBUL', ['ıs'], ['is', 'İ']],
    ['ßeta', ['ßE'], ['ss', 'ẞ']],
    ['ẞeta', ['ẞE'], ['ss', 'ß']],
    ['SSeta', ['ss', 'SS'], ['ß', 'ẞ']],
    ['E\u0301cole', ['e\u0301'], ['é', 'É']],
    ['ＡBc', ['Ａb'], ['ａ', 'Ab']],
    ['A—B\u00a0C', ['a—b\u00a0'], ['a-b', 'a—b ']],
    ['\t\n\0\x7fAb', ['\t\n\0\x7fa'], [' Ab']],
    ['😀Ab', ['😀a'], ['😁']],
  ];
  const literalPrefixes = ['*', '?', '\\', '"', '[brackets]', ':', '/', ' ', 'OR *:*', '{!prefix f=id v=*}'];
  const prefixPage = (p: unknown, first = 25, extra: object[] = []) =>
    send(page, {
      first,
      filters: [{ field: 'metadata:/title', iprefix: p }, ...extra],
    });
  function prefixRow(title: unknown, visible = true) {
    const row = { oid: `grid-prefix-${String(prefixRows.length).padStart(3, '0')}-${suffix}`, title, visible };
    prefixRows.push(row);
    return row;
  }
  const unicodeRows = unicodeCases.map(([stored]) => prefixRow(stored));
  const literalRows = literalPrefixes.map(p => prefixRow(`${p}Tail`));
  const boundaryRows = Array.from({ length: 26 }, (_, i) =>
    prefixRow(`Boundary-${i < 25 ? 'Exact25' : 'Other'}-${suffix}`)
  );
  prefixRow(`Boundary-Exact25-${suffix}`, false);
  const sparsePrefix = `Sparse-${suffix}`;
  for (let i = 0; i < 201; i++) prefixRow(sparsePrefix, false);
  const emptyRows = ['', null, 42, { nested: 'text' }].map(value => prefixRow(value));
  const send = (query: string, variables: object = {}, bearer = token) =>
    supertest(app)
      .post(path)
      .set('Authorization', `Bearer ${bearer}`)
      .set('Accept', 'application/graphql-response+json')
      .send({ query, variables });
  const catalogue = `query { recordFields(recordType:"dataPublication",workflowStages:["draft"],ids:["metadata:/title","metadata:/amount","metadata:/active","metadata:/eventDate"]) { revision fields { id label labelKey scalarType filterable operators sortable selections { selection responsePath } } } }`;
  const page = `query($after:String,$filters:[RecordFilterInput!],$sort:[RecordSortInput!],$first:Int=2) { records(recordType:"dataPublication", workflowStages:["draft"], filters:$filters,sort:$sort,first:$first,after:$after) { nodes { oid workflowStep } hasNextPage endCursor } }`;
  const onlyOurRows = [{ field: 'metadata:/title', eq: { text: `Equal-${suffix}` } }];

  let foreignBrand: any;
  before(async () => {
    foreignBrand = await fixtureCreate('BrandingConfig', { name: `grid-foreign-${suffix}` });
    app = nativeFixture().server;
    brand = service('BrandingService').getDefault();
    configureGraph();
    nativeFixture().config.recordGraphql = { ...recordGraphql, enabled: true, cursorSecret: randomUUID() };
    const form = await firstValueFrom<any>(service('FormsService').getFormByName('dataPublication-1.0-draft', true, brand.id));
    assert.ok(form?.configuration);
    formBefore = form.configuration;
    formId = form.id;
    await fixturePatchOne('Form', { id: formId }, {
      configuration: {
        ...form.configuration,
        componentDefinitions: [
          ...form.configuration.componentDefinitions,
          {
            name: 'details',
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'note',
                    component: { class: 'SimpleInputComponent' },
                    model: { class: 'SimpleInputModel', config: {} },
                  },
                ],
              },
            },
          },
          {
            name: 'people',
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: 'person',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'name',
                          component: { class: 'SimpleInputComponent' },
                          model: { class: 'SimpleInputModel', config: {} },
                        },
                      ],
                    },
                  },
                },
              },
            },
            model: { class: 'RepeatableModel', config: {} },
          },
          {
            name: 'count',
            component: { class: 'SimpleInputComponent', config: { type: 'number' } },
            model: { class: 'SimpleInputModel', config: { validators: [{ class: 'integer' }] } },
          },
          {
            name: 'amount',
            component: { class: 'SimpleInputComponent', config: { type: 'number', label: 'Amount' } },
            model: { class: 'SimpleInputModel', config: {} },
          },
          {
            name: 'active',
            component: { class: 'CheckboxInputComponent', config: { booleanMode: true } },
            model: { class: 'CheckboxInputModel', config: {} },
          },
          {
            name: 'eventDate',
            component: { class: 'DateInputComponent' },
            model: { class: 'DateInputModel', config: {} },
          },
          {
            name: 'colours',
            component: {
              class: 'CheckboxInputComponent',
              config: {
                options: [
                  { label: 'Red', value: 'red' },
                  { label: 'Blue', value: 'blue' },
                  { label: 'Green', value: 'green' },
                ],
              },
            },
            model: { class: 'CheckboxInputModel', config: {} },
          },
          {
            name: 'keywords',
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: 'keyword',
                  component: { class: 'SimpleInputComponent' },
                  model: { class: 'SimpleInputModel', config: {} },
                },
              },
            },
            model: { class: 'RepeatableModel', config: {} },
          },
        ],
      },
    });
    const role = service('RolesService').getRole(brand, 'Researcher');
    assert.ok(role?.id, 'Researcher role must exist on this brand');
    const user = await firstValueFrom<any>(
      service('UsersService').addLocalUser(username, 'Grid viewer', `${username}@example.edu.au`, 'V9!a' + randomUUID())
    );
    userId = user.id;
    await firstValueFrom<any>(service('UsersService').updateUserRoles(userId, [role.id]));
    await firstValueFrom<any>(service('UsersService').setUserKey(userId, token));
    const rule = await fixtureCreate('PathRule', { path, role: role.id, branding: brand.id, can_read: true });
    ruleId = rule.id;
    await service('PathRulesService').loadRules();
    for (const [index, oid] of oids.entries()) {
      await fixtureCreate('Record', {
        redboxOid: oid,
        metadata: {
          title: `Equal-${suffix}`,
          amount: index === 5 ? null : index,
          active: index % 2 === 0,
          details: { note: 'nested-value' },
          people: [{ name: 'One' }, { name: 'Two' }],
          eventDate: `2026-01-0${index + 1}T00:00:00.000Z`,
        },
        metaMetadata: {
          brandId: index === 6 ? foreignBrand.id : brand.id,
          type: 'dataPublication',
          form: index === 8 ? 'dataPublication-1.0-published' : 'dataPublication-1.0-draft',
          searchCore: 'default',
        },
        workflow: { stage: index === 7 ? `unregistered-${suffix}` : index === 8 ? 'published' : 'draft' },
        authorization: { view: index === 1 || index === 3 ? [] : [username], edit: [], viewRoles: [], editRoles: [] },
      });
    }
    await fixtureCreateMany('Record',
      prefixRows.map(row => ({
        redboxOid: row.oid,
        metadata: { title: row.title },
        metaMetadata: {
          brandId: brand.id,
          type: 'dataPublication',
          form: 'dataPublication-1.0-draft',
          searchCore: 'default',
        },
        workflow: { stage: 'draft' },
        authorization: { view: row.visible ? [username] : [], edit: [], viewRoles: [], editRoles: [] },
      }))
    );
  });
  after(async () => {
    // Raw BSON ACL/date cases cannot be decoded as JSON during fixture teardown.
    await release(
      async () => {
        const records = (await mongoDatabase(nativeFixture().owner, 'redboxStorage')).collection('record');
        await records.deleteMany({ redboxOid: { $in: [...oids, ...prefixRows.map(row => row.oid)] } });
      },
      async () => formId && formBefore && fixturePatchOne('Form', { id: formId }, { configuration: formBefore }),
      async () => foreignBrand && fixtureRemove('BrandingConfig', { id: foreignBrand.id }),
      async () => userId && fixtureRemove('User', { id: userId }),
      async () => ruleId && fixtureRemove('PathRule', { id: ruleId }),
      async () => restoreGraph?.(),
      async () => service('PathRulesService').loadRules());
  });
  it('uses real bearer authentication and route rules for both collection and catalogue', async () => {
    for (const query of [catalogue, '{ records(recordType:"dataPublication"){hasNextPage} }']) {
      assert.equal((await send(query, {}, 'invalid')).status, 401);
      const response = await send(query);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
    }
  });
  it('executes matching discovery revisions in Mongo and rejects stale first-page revisions', async () => {
    const discovery = await send(catalogue);
    assert.equal(discovery.body.errors, undefined, JSON.stringify(discovery.body));
    const revision = discovery.body.data.recordFields.revision;
    const query = page
      .replace('query(', 'query($revision:String,')
      .replace('records(recordType:', 'records(revision:$revision,recordType:');
    const valid = await send(query, { revision, filters: onlyOurRows });
    assert.equal(valid.body.errors, undefined, JSON.stringify(valid.body));
    assert.equal(valid.body.data.records.nodes.length, 2);
    const stale = await send(query, { revision: `${revision}-stale`, filters: onlyOurRows });
    assert.equal(stale.body.errors?.[0].extensions.code, 'CATALOGUE_CHANGED');
    assert.equal(stale.body.data.records, null);
  });
  it('uses the default Mongo-backed page size when first is explicitly null', async () => {
    const filters = [{ field: 'metadata:/title', iprefix: `Boundary-` }];
    const response = await send(page, { first: null, filters });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
    const result = response.body.data.records;
    assert.deepEqual(
      result.nodes.map(row => row.oid),
      boundaryRows.slice(0, 25).map(row => row.oid)
    );
    assert.equal(result.hasNextPage, true);
    assert.equal(typeof result.endCursor, 'string');
  });
  it('requires route read permission for both discovery and collections', async () => {
    await fixturePatchOne('PathRule', { id: ruleId }, { can_read: false });

    try {
      await service('PathRulesService').loadRules();
      for (const query of [catalogue, page]) {
        const response = await send(query);
        assert.equal(response.status, 403, JSON.stringify(response.body));
        assert.equal(response.body.data, undefined);
      }
    } finally {
      await fixturePatchOne('PathRule', { id: ruleId }, { can_read: true });
      await service('PathRulesService').loadRules();
    }
  });
  it('discovers contract capabilities and executes server-generated metadata selections', async () => {
    const response = await send(catalogue);
    assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
    const entries = response.body.data.recordFields.fields;
    const title = entries.find(field => field.id === 'metadata:/title');
    assert.equal(title.sortable, true);
    assert.equal(title.labelKey, '@title');
    assert.ok(title.operators.includes('EQ'));
    assert.ok(title.operators.includes('IPREFIX'));
    assert.ok(!entries.find(field => field.id === 'metadata:/amount').operators.includes('IPREFIX'));
    assert.equal(entries.find(field => field.id === 'metadata:/eventDate').scalarType, 'DATETIME');
    const result = await send(
      `query($filters:[RecordFilterInput!]) { records(recordType:"dataPublication",workflowStages:["draft"],filters:$filters,first:1) { nodes { oid metadata { ${title.selections[0].selection} } } } }`,
      { filters: onlyOurRows }
    );
    assert.equal(result.body.errors, undefined, JSON.stringify(result.body));
    const value = title.selections[0].responsePath.reduce(
      (value, key) => value[key],
      result.body.data.records.nodes[0]
    );
    assert.equal(value, `Equal-${suffix}`);
  });
  it('executes ASCII-insensitive prefix rather than substring and retains current caller visibility', async () => {
    for (const p of [`EQUAL-${suffix}`, `eQuAl-${suffix}`, 'e']) {
      const result = await prefixPage(p, 50);
      assert.equal(result.body.errors, undefined, JSON.stringify(result.body));
      const ids = result.body.data.records.nodes.map(row => row.oid);
      assert.ok(ids.includes(oids[0]) && ids.includes(oids[2]));
      for (const excluded of [oids[1], oids[3], oids[6], oids[7], oids[8]]) assert.ok(!ids.includes(excluded));
    }
    const substring = await prefixPage(`qual-${suffix}`);
    assert.equal(substring.body.errors, undefined, JSON.stringify(substring.body));
    assert.deepEqual(substring.body.data.records.nodes, []);
    // A permission change takes effect without indexing.
    const authorization = (await service('RecordsService').getMeta(oids[0])).authorization;
    await fixturePatchOne('Record', { redboxOid: oids[0] }, { authorization: { ...authorization, view: [] } });
    try {
      const result = await prefixPage(`equal-${suffix}`, 50);
      assert.equal(result.body.errors, undefined, JSON.stringify(result.body));
      assert.ok(!result.body.data.records.nodes.some(row => row.oid === oids[0]));
    } finally {
      await fixturePatchOne('Record', { redboxOid: oids[0] }, { authorization });
    }
  });
  it('matches positive literal wildcard, quote, backslash, bracket and search-syntax prefixes in real Mongo', async () => {
    for (const [i, p] of literalPrefixes.entries()) {
      const response = await prefixPage(p, 50);
      assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
      assert.deepEqual(
        response.body.data.records.nodes.map(row => row.oid),
        [literalRows[i].oid],
        JSON.stringify(p)
      );
    }
    for (const p of [`Equal-${suffix}*`, `Equal-${suffix}?`, '" OR *:*', '{!lucene}*:*']) {
      const response = await prefixPage(p);
      assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
      assert.deepEqual(response.body.data.records.nodes, []);
    }
  });
  it('preserves exact non-ASCII case, combining sequences, supplementary characters and controls', async () => {
    for (const [i, [, matches, misses]] of unicodeCases.entries()) {
      const scope = [{ field: 'record:oid', eq: { text: unicodeRows[i].oid } }];
      for (const p of [...matches, ...misses]) {
        const response = await prefixPage(p, 25, scope);
        assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
        assert.deepEqual(
          response.body.data.records.nodes.map(row => row.oid),
          matches.includes(p) ? [unicodeRows[i].oid] : [],
          JSON.stringify(p)
        );
      }
    }
    for (const row of emptyRows) {
      const response = await prefixPage('a', 25, [{ field: 'record:oid', eq: { text: row.oid } }]);
      assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
      assert.deepEqual(response.body.data.records.nodes, []);
    }
  });
  it('proves 25 versus 26 visible prefix matches and excludes sparse inaccessible records in Mongo', async () => {
    const exact = await prefixPage(`boundary-exact25-${suffix}`);
    assert.equal(exact.body.errors, undefined, JSON.stringify(exact.body));
    assert.deepEqual(
      exact.body.data.records.nodes.map(row => row.oid),
      boundaryRows.slice(0, 25).map(row => row.oid)
    );
    assert.equal(exact.body.data.records.hasNextPage, false);
    assert.equal(exact.body.data.records.endCursor, null);
    const more = await prefixPage('boundary-');
    assert.equal(more.body.errors, undefined, JSON.stringify(more.body));
    assert.equal(more.body.data.records.nodes.length, 25);
    assert.equal(more.body.data.records.hasNextPage, true);
    assert.ok(more.body.data.records.endCursor);
    assert.ok(!JSON.stringify(more.body).includes('total'));
    const sparse = await prefixPage(sparsePrefix);
    assert.equal(sparse.body.errors, undefined, JSON.stringify(sparse.body));
    assert.deepEqual(sparse.body.data.records.nodes, []);
    assert.equal(sparse.body.data.records.hasNextPage, false);
  });
  it('discovers form-declared scalar lists and filters/sorts them by element over HTTP with cursor paging', async () => {
    const discovery = await send(
      '{recordFields(recordType:"dataPublication",workflowStages:["draft"],ids:["metadata:/colours","metadata:/keywords","metadata:/people","metadata:/title"]){revision fields{id cardinality repeating scalarType filterable sortable operators choices{label value}}}}'
    );
    assert.equal(discovery.body.errors, undefined, JSON.stringify(discovery.body));
    const [colours, keywords, people, title] = discovery.body.data.recordFields.fields;
    for (const field of [colours, keywords]) {
      assert.equal(field.cardinality, 'LIST', field.id);
      assert.equal(field.repeating, true, field.id);
      assert.equal(field.scalarType, 'STRING', field.id);
      assert.equal(field.filterable, true, field.id);
      assert.equal(field.sortable, true, field.id);
    }
    // Configured option labels apply to list choices; order follows the compiled enum, as for scalars.
    assert.deepEqual(colours.choices.map(choice => [choice.label, choice.value]).sort(), [
      ['Blue', 'blue'],
      ['Green', 'green'],
      ['Red', 'red'],
    ]);
    assert.equal(people.cardinality, 'LIST');
    assert.equal(people.filterable, false);
    assert.equal(people.sortable, false);
    assert.equal(title.cardinality, 'SCALAR');
    const rows = [
      { colours: ['red', 'blue'], keywords: ['b', 'y'] },
      { colours: ['green'], keywords: ['a'] },
      { colours: 'red', keywords: [] },
      { colours: [['red']], keywords: null },
      { colours: ['red'], keywords: ['0'], denied: true },
      { colours: ['blue', 'red'], keywords: ['b', 'c', 'z'] },
    ];
    const ids = rows.map((_, index) => `grid-list-${index}-${suffix}`);
    try {
      await fixtureCreateMany('Record',
        rows.map(({ denied, ...metadata }, index) => ({
          redboxOid: ids[index],
          metadata: { title: `List-${suffix}`, ...metadata },
          metaMetadata: { brandId: brand.id, type: 'dataPublication', form: 'dataPublication-1.0-draft' },
          workflow: { stage: 'draft' },
          authorization: { view: denied ? [] : [username], edit: [], viewRoles: [], editRoles: [] },
        }))
      );
      const scope = idsFilter(ids);
      for (const [filter, expected] of [
        [{ field: colours.id, eq: { text: 'red' } }, [ids[0], ids[5]]],
        [{ field: colours.id, in: [{ text: 'green' }, { text: 'purple' }] }, [ids[1]]],
        [{ field: colours.id, exists: false }, [ids[2], ids[3]]],
        [{ field: keywords.id, iprefix: 'Y' }, [ids[0]]],
      ] as const) {
        const response = await send(page, { filters: [scope, { ...filter, expectedCardinality: 'LIST' }], first: 50 });
        assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
        assert.deepEqual(resultIds(response), expected, JSON.stringify(filter));
      }
      for (const [direction, expected] of [
        // ASC uses each record's smallest value; DESC its largest. Missing/empty sort as null with OID ties.
        ['ASC', [ids[2], ids[3], ids[1], ids[0], ids[5]]],
        ['DESC', [ids[5], ids[0], ids[1], ids[2], ids[3]]],
      ] as const) {
        const seen: string[] = [];
        let after: string | null = null;
        for (let n = 0; n < 5; n++) {
          const response = await send(page, {
            filters: [scope],
            sort: [{ field: keywords.id, direction, expectedCardinality: 'LIST' }],
            first: 2,
            after,
          });
          assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
          seen.push(...resultIds(response));
          if (n === 2) {
            assert.equal(resultIds(response).length, 1);
            assert.equal(response.body.data.records.hasNextPage, false);
            assert.equal(response.body.data.records.endCursor, null);
          }
          if (!response.body.data.records.hasNextPage) {
            assert.equal(n, 2);
            break;
          }
          after = response.body.data.records.endCursor;
        }
        assert.deepEqual(seen, expected, direction);
      }
      // Sort keys use all values regardless of a filter matching only one of them.
      const filtered = await send(page, {
        filters: [scope, { field: keywords.id, eq: { text: 'b' } }],
        sort: [{ field: keywords.id, direction: 'DESC' }],
        first: 50,
      });
      assert.deepEqual(resultIds(filtered), [ids[5], ids[0]]);
    } finally {
      await fixtureRemove('Record', { redboxOid: ids });
    }
  });
  it('rejects empty, malformed and oversized query prefixes and unsupported bindings through HTTP', async () => {
    for (const p of ['', '\ud800', '\udfff', 'x\ud800y', 'a'.repeat(257), 'é'.repeat(129), null]) {
      const response = await prefixPage(p);
      assert.equal(response.body.errors?.[0].extensions.code, 'INVALID_FILTER_VALUE', JSON.stringify(response.body));
      assert.equal(response.body.data.records, null);
    }
    for (const p of ['a'.repeat(256), 'é'.repeat(128), '😀'.repeat(64)]) {
      const response = await prefixPage(p);
      assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
      assert.deepEqual(response.body.data.records.nodes, []);
    }
    for (const field of ['metadata:/amount', 'metadata:/active', 'metadata:/eventDate']) {
      const response = await send(page, { filters: [{ field, iprefix: 'a' }] });
      assert.equal(response.body.errors?.[0].extensions.code, 'UNSUPPORTED_FILTER', JSON.stringify(response.body));
      assert.equal(response.body.data.records, null);
    }
  });
  it('fills stable pages across inaccessible equal-sort hits without exposing counts', async () => {
    const variables = { filters: onlyOurRows, sort: [{ field: 'metadata:/title', direction: 'ASC' }] };
    const first = await send(page, variables);
    assert.equal(first.body.errors, undefined, JSON.stringify(first.body));
    assert.equal(first.body.data.records.nodes.length, 2);
    assert.equal(first.body.data.records.hasNextPage, true);
    assert.deepEqual((await send(page, variables)).body.data.records.nodes, first.body.data.records.nodes);
    const second = await send(page, { ...variables, after: first.body.data.records.endCursor });
    assert.equal(second.body.errors, undefined, JSON.stringify(second.body));
    const rows = [...first.body.data.records.nodes, ...second.body.data.records.nodes];
    assert.deepEqual(rows.map(row => row.oid).sort(), [oids[0], oids[2], oids[4], oids[5]].sort());
    assert.equal(second.body.data.records.hasNextPage, false);
    assert.equal(second.body.data.records.endCursor, null);
    assert.ok(!JSON.stringify(first.body).includes('total'));
    assert.ok(!JSON.stringify(rows).includes(oids[1]));
  });
  it('executes typed numeric, date and boolean filters in Mongo with explicit sorting', async () => {
    const result = await send(page, {
      filters: [
        ...onlyOurRows,
        { field: 'metadata:/amount', between: { from: { number: 2 }, to: { number: 5 } } },
        { field: 'metadata:/active', eq: { boolean: true } },
        { field: 'metadata:/eventDate', gt: { dateTime: '2026-01-02T12:00:00+12:00' } },
      ],
      sort: [{ field: 'metadata:/amount', direction: 'DESC' }],
      first: 50,
    });
    assert.equal(result.body.errors, undefined, JSON.stringify(result.body));
    assert.deepEqual(
      result.body.data.records.nodes.map(row => row.oid),
      [oids[4], oids[2]]
    );
  });
  it('executes literal contains, IN, missing-value and exclusive range semantics', async () => {
    for (const filter of [
      { field: 'metadata:/title', contains: suffix.slice(0, 10) },
      { field: 'metadata:/title', in: [{ text: `Equal-${suffix}` }, { text: 'other' }] },
    ]) {
      const response = await send(page, { filters: [...onlyOurRows, filter], first: 50 });
      assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
      assert.equal(response.body.data.records.nodes.length, 4);
    }
    const missing = await send(page, { filters: [...onlyOurRows, { field: 'metadata:/amount', exists: false }] });
    assert.equal(missing.body.errors, undefined, JSON.stringify(missing.body));
    assert.deepEqual(
      missing.body.data.records.nodes.map(row => row.oid),
      [oids[5]]
    );
    const range = await send(page, {
      filters: [
        ...onlyOurRows,
        { field: 'metadata:/amount', gt: { number: 0 } },
        { field: 'metadata:/amount', lt: { number: 4 } },
      ],
    });
    assert.equal(range.body.errors, undefined, JSON.stringify(range.body));
    assert.deepEqual(
      range.body.data.records.nodes.map(row => row.oid),
      [oids[2]]
    );
  });
  it('limits omitted and empty stage scopes to configured stages in Mongo and storage', async () => {
    const query = `query($stages:[String!],$filters:[RecordFilterInput!]){records(recordType:"dataPublication",workflowStages:$stages,filters:$filters,first:50){nodes{oid workflowStep} hasNextPage endCursor}}`;
    const filters = [{ field: 'record:oid', in: oids.map(text => ({ text })) }];
    for (const stages of [undefined, [], ['draft']]) {
      const response = await send(query, { filters, stages });
      assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
      const expected = [oids[0], oids[2], oids[4], oids[5], ...(stages?.length ? [] : [oids[8]])];
      assert.deepEqual(response.body.data.records.nodes.map(row => row.oid).sort(), expected.sort());
      assert.equal(response.body.data.records.hasNextPage, false);
      assert.equal(response.body.data.records.endCursor, null);
    }
  });
  it('rejects invalid timestamp components through the authenticated HTTP contract', async () => {
    for (const dateTime of ['2026-01-01T00:00:00+99:99', '2026-01-01T24:00:00Z', '2026-01-01T00:00:00-01:60']) {
      const response = await send(page, { filters: [{ field: 'metadata:/eventDate', eq: { dateTime } }] });
      assert.equal(response.body.errors?.[0].extensions.code, 'INVALID_FILTER_VALUE', JSON.stringify(response.body));
      assert.equal(response.body.data.records, null);
    }
  });
  it('keeps disabled endpoint behavior for collection and catalogue requests', async () => {
    nativeFixture().config.recordGraphql.enabled = false;
    try {
      for (const query of [catalogue, page]) assert.equal((await send(query)).status, 503);
    } finally {
      nativeFixture().config.recordGraphql.enabled = true;
    }
  });
  it('rejects injection syntax as literal data and rejects invalid capabilities and cursors', async () => {
    const literal = await send(page, { filters: [{ field: 'metadata:/title', eq: { text: '" OR *:*' } }] });
    assert.equal(literal.body.errors, undefined);
    assert.deepEqual(literal.body.data.records.nodes, []);
    for (const variables of [
      { filters: [{ field: 'metadata:/undeclared', exists: true }] },
      { sort: [{ field: 'metadata:/active', direction: 'ASC' }], after: 'invalid' },
      { first: 51 },
    ]) {
      const result = await send(page, variables);
      assert.ok(result.body.errors);
      assert.equal(result.body.data.records, null);
    }
  });
  async function fixture(
    metadata: object,
    authorization = { view: [username], edit: [], viewRoles: [], editRoles: [] },
    overrides: object = {}
  ) {
    const row = prefixRow('fixture');
    await fixtureCreate('Record', {
      redboxOid: row.oid,
      metadata,
      metaMetadata: { brandId: brand.id, type: 'dataPublication', form: 'dataPublication-1.0-draft' },
      workflow: { stage: 'draft' },
      authorization,
      ...overrides,
    });
    return row.oid;
  }
  const idsFilter = (ids: string[]) => ({ field: 'record:oid', in: ids.map(text => ({ text })) });
  const resultIds = response => {
    assert.equal(response.body.errors, undefined, JSON.stringify(response.body));
    return response.body.data.records.nodes.map(row => row.oid);
  };
  it('reads current Mongo writes while the configured search provider and Solr config are unavailable', async () => {
    const search = service('SolrSearchService');
    const records = service('RecordsService');
    const originalSearch = records.input.searchService;
    assert.equal(records.searchService === search, true);
    const solr = search.input.config;
    try {
      records.input.searchService = undefined;
      search.input.config = undefined;
      assert.ok(records.searchService === undefined);
      const oid = await fixture({ title: 'before-write', amount: 10 });
      const discovery = await send(catalogue);
      assert.equal(discovery.body.errors, undefined, JSON.stringify(discovery.body));
      const filters = [idsFilter([oid]), { field: 'metadata:/title', eq: { text: 'before-write' } }];
      assert.deepEqual(resultIds(await send(page, { filters })), [oid]);
      await fixturePatchOne('Record', { redboxOid: oid }, { metadata: { title: 'after-write', amount: 11 } });
      assert.deepEqual(resultIds(await send(page, { filters })), []);
      assert.deepEqual(
        resultIds(await send(page, { filters: [idsFilter([oid]), { field: 'metadata:/amount', eq: { number: 11 } }] })),
        [oid]
      );
    } finally {
      records.input.searchService = originalSearch;
      search.input.config = solr;
    }
  });
  it('applies ACLs inside Mongo before hydration even if the defensive access override is permissive', async () => {
    const restoreAccess = snapshotMethod(service('RecordsService'), 'hasViewAccess');

    const restoreRead = snapshotMethod(service('RecordsService'), 'getMeta');
    const originalRead = service('RecordsService').getMeta;
    const hydrated: string[] = [];
    try {
      service('RecordsService').hasViewAccess = () => true;
      service('RecordsService').getMeta = async oid => {
        hydrated.push(oid);
        return originalRead.call(service('RecordsService'), oid);
      };

      assert.deepEqual(
        resultIds(await send(page, { filters: [idsFilter(oids)], first: 50 })),
        [oids[0], oids[2], oids[4], oids[5]].sort()
      );
      for (const oid of [oids[1], oids[3], oids[6], oids[7], oids[8]]) assert.ok(!hydrated.includes(oid));
    } finally {
      restoreAccess();
      restoreRead();
    }
  });
  it('matches canonical role IDs, viewer/editor grants and legacy ACLs without implicit Admin or public access', async () => {
    const empty = { view: [], edit: [], viewRoles: [], editRoles: [] };
    const userView = await fixture({ title: 'acl' }, { ...empty, view: ['acl-reader'] });
    const userEdit = await fixture({ title: 'acl' }, { ...empty, edit: ['acl-reader'] });
    const researcher = await fixture({ title: 'acl' }, { ...empty, viewRoles: ['Researcher'] });
    const admin = await fixture({ title: 'acl' }, { ...empty, editRoles: ['Admin'] });
    const guest = await fixture({ title: 'acl' }, { ...empty, viewRoles: ['Guest'] });
    const nobody = await fixture({ title: 'acl' }, empty);
    const legacy = await fixture({ title: 'acl' }, null, { authorization_view: 'acl-reader' });
    // Nested authorization takes precedence over a legacy grant.
    const shadowed = await fixture({ title: 'acl' }, empty);
    const native = (await mongoDatabase(nativeFixture().owner, 'redboxStorage')).collection('record');
    await native.updateOne({ redboxOid: legacy }, { $set: { authorization_view: 'acl-reader' } });
    await native.updateOne({ redboxOid: shadowed }, { $set: { authorization_view: 'acl-reader' } });
    const ids = [userView, userEdit, researcher, admin, guest, nobody, legacy, shadowed];
    for (const [roleName, granted] of [
      ['Researcher', researcher],
      ['Admin', admin],
      ['Guest', guest],
    ]) {
      const role = service('RolesService').getRole(brand, roleName);
      assert.ok(role, roleName);
      const caller = {
        brand,
        portal: 'rdmp',
        user: { id: 'acl-reader', username: 'acl-reader' },
        roles: [{ id: role.id }],
      };
      const response = await service('RecordGraphqlService').execute(caller, {
        query: page,
        variables: { filters: [idsFilter(ids)], first: 50 },
      });
      assert.deepEqual(resultIds({ body: response.data }).sort(), [userView, userEdit, granted, legacy].sort());
      const impostor = await service('RecordGraphqlService').execute(
        { ...caller, roles: [{ id: 'wrong-id', name: roleName }] },
        { query: page, variables: { filters: [idsFilter(ids)], first: 50 } }
      );
      assert.deepEqual(resultIds({ body: impostor.data }).sort(), [userView, userEdit, legacy].sort());
    }
  });
  it('matches hasViewAccess for scalar role grants, legacy precedence and stringified owned IDs before hydration', async () => {
    const native = (await mongoDatabase(nativeFixture().owner, 'redboxStorage')).collection('record');
    const objectId = new ObjectId();
    const roleBrand = {
      ...brand,
      roles: [
        { id: '123', name: '123' },
        { id: 'fraction', name: '1.5' },
        { id: 'boolean', name: 'true' },
        { id: 'leading-zero', name: '01' },
        { id: 'exponent', name: '1e+21' },
        { id: objectId.toHexString(), name: 'Researcher' },
        { id: 'duplicate', name: '123' },
      ],
    };
    const roles = [
      { id: 123 },
      { id: 'fraction' },
      { id: 'boolean' },
      { id: 'leading-zero' },
      { id: 'exponent' },
      { id: objectId.toHexString() },
    ];
    const caller = {
      brand: roleBrand,
      portal: 'rdmp',
      user: { id: 'scalar-reader', username: 'scalar-reader' },
      roles,
    };
    const cases = [
      { authorization: { viewRoles: 123 } },
      { authorization: { editRoles: [123, 'unowned'] } },
      { authorization: { viewRoles: 1.5 } },
      { authorization: { viewRoles: true } },
      { authorization: { viewRoles: '01' } },
      { authorization: { viewRoles: 1e21 } },
      { authorization: { viewRoles: 'Researcher' } },
      { authorization: { view: 'scalar-reader' } },
      { authorization: null, authorization_viewRoles: 123 },
      { authorization: false, authorization_editRoles: true },
      { authorization: {}, authorization_viewRoles: 123 },
      { authorization: [], authorization_viewRoles: 123 },
      { authorization: { viewRoles: 1 } },
      { authorization: { viewRoles: 'unowned' } },
      { authorization: { view: 123 } },
      { authorization: { viewRoles: Long.fromNumber(123) } },
    ];
    const ids: string[] = [];
    for (const stored of cases) {
      const oid = await fixture({ title: 'scalar-acl' });
      await native.updateOne({ redboxOid: oid }, { $set: stored });
      ids.push(oid);
    }
    const stored = await native.find({ redboxOid: { $in: ids } }).toArray();
    const expected = stored
      .filter(record => service('RecordsService').hasViewAccess(roleBrand, caller.user, roles, record))
      .map(record => record.redboxOid)
      .sort();
    assert.equal(expected.length, 11);
    const restoreAccess = snapshotMethod(service('RecordsService'), 'hasViewAccess');
    const access = service('RecordsService').hasViewAccess;
    const hydrated: string[] = [];
    service('RecordsService').hasViewAccess = (...args) => {
      hydrated.push(args[3].redboxOid);
      return access.apply(service('RecordsService'), args);
    };
    try {
      const response = await service('RecordGraphqlService').execute(caller, {
        query: page,
        variables: { filters: [idsFilter(ids)], first: 50 },
      });
      assert.deepEqual(resultIds({ body: response.data }).sort(), expected);
      assert.deepEqual(hydrated.sort(), expected);
      const duplicate = await service('RecordGraphqlService').execute(
        { ...caller, roles: [{ id: 'duplicate' }] },
        { query: page, variables: { filters: [idsFilter(ids)], first: 50 } }
      );
      assert.deepEqual(resultIds({ body: duplicate.data }), [ids[7]]);
      // Only scalar IDs can grant access. An object with the same string representation cannot.
      const malformedRoles = [{ id: objectId }];
      assert.equal(access.call(service('RecordsService'), roleBrand, caller.user, malformedRoles,
        stored.find(record => record.redboxOid === ids[6])), false);
      hydrated.length = 0;
      const invalid = await service('RecordGraphqlService').execute(
        { ...caller, roles: malformedRoles },
        { query: page, variables: { filters: [idsFilter([ids[6]])], first: 50 } }
      );
      assert.deepEqual(resultIds({ body: invalid.data }), []);
      assert.deepEqual(hydrated, []);
    } finally {
      restoreAccess();
    }
    // Non-JSON grants that String(value) could coerce are intentionally excluded.
    const malformed: string[] = [];
    for (const grant of [['Researcher'], { name: 'Researcher' }, Decimal128.fromString('123.000')]) {
      const oid = await fixture({ title: 'malformed-acl' });
      await native.updateOne({ redboxOid: oid }, { $set: { authorization: { viewRoles: [grant] } } });
      malformed.push(oid);
    }
    const response = await service('RecordGraphqlService').execute(caller, {
      query: page,
      variables: { filters: [idsFilter(malformed)], first: 50 },
    });
    assert.deepEqual(resultIds({ body: response.data }), []);
  });
  it('paginates duplicate and null keys in both directions, treating invalid scalar storage as missing', async () => {
    const ids: string[] = [];
    for (const amount of [null, undefined, '3', [3], { value: 3 }, 3, 3, 8])
      ids.push(await fixture({ title: 'sort-null', ...(amount === undefined ? {} : { amount }) }));
    for (const direction of ['ASC', 'DESC']) {
      const rows: string[] = [];
      let after: string | null = null;
      for (let n = 0; n < 6; n++) {
        const response = await send(page, {
          filters: [idsFilter(ids)],
          sort: [{ field: 'metadata:/amount', direction }],
          first: 2,
          after,
        });
        const current = resultIds(response);
        assert.ok(current.length > 0, JSON.stringify(response.body));
        rows.push(...current);
        if (!response.body.data.records.hasNextPage) {
          assert.equal(response.body.data.records.endCursor, null);
          break;
        }
        after = response.body.data.records.endCursor;
        assert.ok(after);
      }
      assert.deepEqual(rows, direction === 'ASC' ? ids : [ids[7], ids[5], ids[6], ...ids.slice(0, 5)]);
      assert.equal(new Set(rows).size, ids.length);
    }
    assert.deepEqual(
      resultIds(
        await send(page, { filters: [idsFilter(ids), { field: 'metadata:/amount', gt: { number: 2 } }], first: 50 })
      ),
      ids.slice(5)
    );
    assert.deepEqual(
      resultIds(
        await send(page, { filters: [idsFilter(ids), { field: 'metadata:/amount', exists: false }], first: 50 })
      ),
      ids.slice(0, 5)
    );
  });
  it('enforces integer and boolean storage types with compound keyset sorting', async () => {
    const ids: string[] = [];
    for (const [count, active] of [
      [null, null],
      [2.5, 'true'],
      ['2', 1],
      [2, true],
      [2, false],
      [3, true],
    ])
      ids.push(await fixture({ title: 'compound', count, active }));
    const sort = [
      { field: 'metadata:/count', direction: 'ASC' },
      { field: 'metadata:/active', direction: 'DESC' },
    ];
    const first = await send(page, { filters: [idsFilter(ids)], sort, first: 3 });
    assert.deepEqual(resultIds(first), ids.slice(0, 3));
    assert.equal(first.body.data.records.hasNextPage, true);
    const last = await send(page, {
      filters: [idsFilter(ids)],
      sort,
      first: 3,
      after: first.body.data.records.endCursor,
    });
    assert.deepEqual(resultIds(last), ids.slice(3));
    assert.equal(last.body.data.records.hasNextPage, false);
    assert.deepEqual(
      resultIds(
        await send(page, {
          filters: [
            idsFilter(ids),
            { field: 'metadata:/count', in: [{ number: 2 }, { number: 3 }] },
            { field: 'metadata:/active', in: [{ boolean: true }] },
          ],
          first: 50,
        })
      ),
      [ids[3], ids[5]]
    );
    for (const number of [2.5, Number.MAX_SAFE_INTEGER + 1]) {
      const response = await send(page, { filters: [{ field: 'metadata:/count', eq: { number } }] });
      assert.equal(response.body.errors?.[0].extensions.code, 'INVALID_FILTER_VALUE');
    }
  });
  it('normalizes stored dates across BSON, offsets, UTC, date-only and legacy local formats', async () => {
    const ids: string[] = [];
    for (const eventDate of [
      '2026-01-02T12:00:00+12:00',
      '2026-01-02T00:00:00Z',
      '2026-01-02',
      '2026-01-02T00:00:00',
      '2026-02-30',
      '2026-01-02T24:00:00Z',
      1767312000000,
      ['2026-01-02'],
      null,
    ])
      ids.push(await fixture({ title: 'date-normalization', eventDate }));
    const bson = await fixture({ title: 'date-bson' });
    await (await mongoDatabase(nativeFixture().owner, 'redboxStorage')).collection('record')
      .updateOne({ redboxOid: bson }, { $set: { 'metadata.eventDate': new Date('2026-01-02T00:00:00Z') } });
    ids.push(bson);
    const match = await send(page, {
      filters: [idsFilter(ids), { field: 'metadata:/eventDate', eq: { dateTime: '2026-01-02T00:00:00Z' } }],
      first: 50,
    });
    assert.deepEqual(resultIds(match), [...ids.slice(0, 4), bson]);
    const missing = await send(page, {
      filters: [idsFilter(ids), { field: 'metadata:/eventDate', exists: false }],
      first: 50,
    });
    assert.deepEqual(resultIds(missing), ids.slice(4, 9));
    const sort = [{ field: 'metadata:/eventDate', direction: 'ASC' }];
    const seen: string[] = [];
    let after: string | null = null;
    for (let n = 0; n < 6; n++) {
      const response = await send(page, { filters: [idsFilter(ids)], sort, first: 2, after });
      const current = resultIds(response);
      assert.ok(current.length);
      seen.push(...current);
      if (!response.body.data.records.hasNextPage) break;
      after = response.body.data.records.endCursor;
      assert.ok(after);
    }
    assert.deepEqual(seen, [...ids.slice(4, 9), ...ids.slice(0, 4), bson]);
  });
  it('uses declared nested scalar paths and rejects arrays, undeclared paths and wrong filter types', async () => {
    const catalogueResponse = await send(
      '{recordFields(recordType:"dataPublication",workflowStages:["draft"]){fields{id path repeating filterable sortable selections{selection responsePath}}}}'
    );
    assert.equal(catalogueResponse.body.errors, undefined, JSON.stringify(catalogueResponse.body));
    const fields = catalogueResponse.body.data.recordFields.fields;
    assert.equal(fields.find(field => field.id === 'metadata:/details/note').filterable, true);
    assert.equal(fields.find(field => field.id === 'metadata:/people').filterable, false);
    assert.ok(fields.some(field => field.repeating && !field.filterable && !field.sortable));
    const valid = await fixture({ details: { note: '$literal.*[x]' } });
    const array = await fixture({ details: [{ note: '$literal.*[x]' }] });
    assert.deepEqual(
      resultIds(
        await send(page, {
          filters: [idsFilter([valid, array]), { field: 'metadata:/details/note', eq: { text: '$literal.*[x]' } }],
        })
      ),
      [valid]
    );
    for (const filter of [
      { field: 'metadata:/details/note', contains: '.*[x]' },
      { field: 'metadata:/details/note', iprefix: '$LITERAL.' },
    ])
      assert.deepEqual(resultIds(await send(page, { filters: [idsFilter([valid, array]), filter] })), [valid]);
    for (const filter of [
      { field: 'metadata:/people', exists: true },
      { field: 'metadata:/details.$where', exists: true },
      { field: 'metadata:/amount', eq: { text: '3' } },
      { field: 'metadata:/active', gt: { boolean: true } },
      { field: 'metadata:/eventDate', eq: { dateTime: '2026-02-30T00:00:00Z' } },
      { field: 'metadata:/amount', between: { from: { number: 3 }, to: { number: 2 } } },
    ]) {
      const response = await send(page, { filters: [filter] });
      assert.ok(response.body.errors, JSON.stringify(filter));
      assert.equal(response.body.data.records, null);
    }
  });
  it('binds encrypted continuations to actor, brand, scope, sort, filters and read schema', async () => {
    const variables = { filters: onlyOurRows, first: 1 };
    const response = await send(page, variables);
    const cursor = response.body.data.records.endCursor;
    assert.ok(cursor);
    for (const changed of [
      { after: cursor.slice(0, -6) + 'ABCDEF' },
      { after: cursor, filters: [...onlyOurRows, { field: 'metadata:/active', exists: true }] },
      { after: cursor, sort: [{ field: 'metadata:/title', direction: 'DESC' }] },
      { after: cursor, first: 2 },
    ]) {
      const result = await send(page, { ...variables, ...changed });
      assert.equal(result.body.errors?.[0].extensions.code, 'INVALID_CURSOR', JSON.stringify(result.body));
    }
    const role = service('RolesService').getRole(brand, 'Researcher');
    assert.ok(role?.id, 'Researcher role must exist on this brand');
    for (const caller of [
      { brand, portal: 'rdmp', user: { id: userId, username: 'different-actor' }, roles: [{ id: role.id }] },
      {
        brand: foreignBrand,
        portal: 'rdmp',
        user: { id: userId, username },
        roles: [{ id: role.id }],
      },
    ]) {
      const result = await service('RecordGraphqlService').execute(caller, {
        query: page,
        variables: { ...variables, after: cursor },
      });
      assert.equal(
        result.data.errors?.[0].extensions.code,
        caller.brand.id === brand.id ? 'INVALID_CURSOR' : 'UNKNOWN_RECORD_TYPE',
        JSON.stringify(result)
      );
    }
    const changedType = await send(page.replace('recordType:"dataPublication"', 'recordType:"rdmp"'), {
      ...variables,
      filters: [idsFilter(oids.slice(0, 2))],
      after: cursor,
    });
    assert.equal(changedType.body.errors?.[0].extensions.code, 'INVALID_CURSOR', JSON.stringify(changedType.body));
    const changedStage = await send(
      'query($after:String,$filters:[RecordFilterInput!]){records(recordType:"dataPublication",workflowStages:["published"],first:1,after:$after,filters:$filters){hasNextPage}}',
      { after: cursor, filters: onlyOurRows }
    );
    assert.equal(changedStage.body.errors?.[0].extensions.code, 'INVALID_CURSOR', JSON.stringify(changedStage.body));
    const form = await fixtureRow('Form', { id: formId });
    await fixturePatchOne('Form', { id: formId }, {
      configuration: {
        ...form.configuration,
        componentDefinitions: [
          ...form.configuration.componentDefinitions,
          { name: 'newSchemaField', component: { class: 'SimpleInputComponent' } },
        ],
      },
    });
    try {
      const changedSchema = await send(page, { ...variables, after: cursor });
      assert.equal(
        changedSchema.body.errors?.[0].extensions.code,
        'INVALID_CURSOR',
        JSON.stringify(changedSchema.body)
      );
    } finally {
      await fixturePatchOne('Form', { id: formId }, { configuration: form.configuration });
    }
  });
  it('exposes a missing type from the selected grid environment', async () => {
    const graph = service('RecordGraphqlService');
    const role = service('RolesService').getRole(brand, 'Researcher');
    const caller = { brand, portal: 'rdmp', user: { id: userId, username }, roles: [role] };
    await assert.rejects(
      () => graph.dependencies.getGridEnvironment(caller, 'missing-' + suffix, Date.now() + 5000),
      (error: any) => error?.message === 'Record type is unavailable.' && error.extensions?.code === 'UNKNOWN_RECORD_TYPE'
    );
  });
  it('fails clearly for unsupported providers', async () => {
    const storage = service('MongoStorageService');
    const execute = storage.executeRecordCollection;
    storage.executeRecordCollection = undefined;
    try {
      const result = await send(page);
      assert.equal(result.body.errors?.[0].extensions.code, 'COLLECTION_UNAVAILABLE', 'Unexpected collection error code');
      assert.equal(result.body.errors[0].message, 'Configured storage provider does not support record collections.');
    } finally {
      storage.executeRecordCollection = execute;
    }
  });
  it('checks storage failures and sparse overrides independently of capability errors', async () => {
    const storage = service('MongoStorageService');
    const execute = storage.executeRecordCollection;
    storage.executeRecordCollection = async () => {
      throw new Error('Mongo offline: private details');
    };
    try {
      const result = await send(page);
      assert.equal(result.body.errors?.[0].extensions.code, 'STORAGE_UNAVAILABLE', 'Unexpected collection error code');
      assert.ok(!JSON.stringify(result.body).includes('private details'));
    } finally {
      storage.executeRecordCollection = execute;
    }
    const restoreAccess = snapshotMethod(service('RecordsService'), 'hasViewAccess');
    const access = service('RecordsService').hasViewAccess;
    service('RecordsService').hasViewAccess = (...args) =>
      !String(args[3].metadata.title).startsWith('Boundary-') && access.apply(service('RecordsService'), args);
    try {
      const result = await prefixPage('boundary-');
      assert.deepEqual(resultIds(result), []);
      assert.equal(result.body.data.records.hasNextPage, false);
    } finally {
      restoreAccess();
    }
    // Work-bound exhaustion is an error, never a false empty page or continuation.
    const count = 201;
    const prefix = `override-${suffix}`;
    await fixtureCreateMany('Record',
      Array.from({ length: count }, () => {
        const row = prefixRow(prefix);
        return {
          redboxOid: row.oid,
          metadata: { title: prefix },
          metaMetadata: { brandId: brand.id, type: 'dataPublication', form: 'dataPublication-1.0-draft' },
          workflow: { stage: 'draft' },
          authorization: { view: [username] },
        };
      })
    );
    service('RecordsService').hasViewAccess = (...args) =>
      !String(args[3].metadata.title).startsWith(prefix) && access.apply(service('RecordsService'), args);
    try {
      const result = await prefixPage(prefix);
      assert.equal(result.body.errors?.[0].extensions.code, 'COLLECTION_LIMIT', JSON.stringify(result.body));
      assert.equal(result.body.data.records, null);
    } finally {
      restoreAccess();
    }
  });
});
