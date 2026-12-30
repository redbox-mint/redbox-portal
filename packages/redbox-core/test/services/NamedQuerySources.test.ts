import { createRecordYoga } from '../../src/record-graphql/schema.js';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as sinon from 'sinon';
import type { GraphqlNamedQueryDefinition } from '@researchdatabox/sails-ng-common';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import type { NamedQueryDefinitionRow } from '../../src/persistence/reference/ReferenceRepositories.js';
import { readNamedQueryConfig, type NamedQueriesInput } from '../../src/queries/NamedQueries.js';
import { GraphqlNamedQueryValidationError } from '../../src/services/named-query/graphql-validation.js';
import { namedQueryFixture } from './namedQueryFixture.js';
import { DATABASE_NAMED_QUERY_FIELDS, NamedQueryDefinitionError } from '../../src/services/named-query/definition.js';

const graphql: GraphqlNamedQueryDefinition = {
  source: 'graphql',
  description: 'Detached lookup',
  graphql: {
    document:
      'query Lookup($search: String = "rdmp", $fixed: [RecordFilterInput!], $omitted: [RecordSortInput!], $first: Int, $after: String) { matches: records(recordType: $search, filters: $fixed, sort: $omitted, first: $first, after: $after) { nodes { oid workflowStep } hasNextPage } }',
    operationName: 'Lookup',
    variables: {
      search: { ownership: 'consumer', parameter: 'search', inputType: 'String', required: false, defaultValue: '' },
      fixed: { ownership: 'fixed', value: [{ field: 'title', eq: { text: '' }, exists: false }] },
      omitted: { ownership: 'omitted' },
    },
    resultPath: ['matches', 'nodes'],
    mappings: { oid: ['oid'], title: ['workflowStep'], metadata: [] },
    lookup: {
      mode: 'firstPage',
      collectionPath: ['matches'],
      hasNextPagePath: ['matches', 'hasNextPage'],
      firstVariable: 'first',
      afterVariable: 'after',
      searchParameter: 'search',
    },
    provenance: { explorerId: 'detached-grid', explorerRevision: 2 },
  },
};
const schema = createRecordYoga([], { getRecord: async () => null, hasViewAccess: () => false }).schema;
const database = { collectionName: 'record', mongoQuery: {}, queryParams: {}, resultObjectMapping: {} };
const brand = { id: 'brand-1', name: 'brand-1', css: '', roles: [] };

const caller = { brand, portal: 'rdmp', user: { username: 'author' }, roles: [] };

describe('named query source persistence boundaries', () => {
  let service: ReturnType<typeof namedQueryFixture>;
  let store: Map<string, NamedQueryDefinitionRow>;
  let input: NamedQueriesInput;
  let error: sinon.SinonStub;
  let sources: sinon.SinonStub;
  beforeEach(() => {
    store = new Map();
    error = sinon.stub();
    sources = sinon.stub().resolves([]);
    input = {
      config: {},
      log: { ...nothingLogger, error },
      savedGrids: { sources },
      defaultPortal: 'rdmp',
      recordGraphql: {
        getReadSchema: async () => schema,
        getBootstrapReadSchema: async (scope, portal) => {
          assert.equal(scope, brand);
          assert.equal(portal, 'rdmp');
          return schema;
        },
        execute: sinon.stub().throws(),
      },
      queries: {
        findByKey: async key => store.get(key) ?? null,
        listForBrand: async id => [...store.values()].filter(row => row.branding === id),
        createDefinition: async values => {
          const name = String(values.name);
          const branding = String(values.branding);
          const key = `${branding}_${name}`;
          const row = { ...values, id: key, name, branding, key };
          store.set(key, row);
          return row;
        },
        reviseDefinition: async (key, values, reviewed) => {
          const previous = store.get(key);
          assert.ok(previous);
          assert.deepEqual(previous, reviewed);
          const row = { ...previous, ...values };
          store.set(key, row);
          return row;
        },
        removeByKey: async key => {
          const row = store.get(key);
          store.delete(key);
          return row ?? null;
        },
      },
      usage: async () => ({}),
      execute: sinon.stub().throws(),
      target: name => ({ name, scope: { type: 'field', fieldPath: 'metaMetadata.brandId' } }),
    };
    service = namedQueryFixture(input);
  });
  afterEach(() => sinon.restore());

  for (const source of [undefined, 'database'] as const) {
    it(`preserves ${source ?? 'legacy omitted'} database source and all meaningful JSON through reload/edit/save`, async () => {
      const stored = {
        id: 'legacy',
        name: 'legacy',
        key: 'brand-1_legacy',
        branding: brand.id,
        ...(source ? { source } : {}),
        collectionName: 'record',
        brandIdFieldPath: 'metaMetadata.brandId',
        mongoQuery: '{ "hook": { "$custom": true } }',
        queryParams: '{ }',
        resultObjectMapping: '{ "title": "{{#if custom}}x{{/if}}" }',
        sort: '[ { "createdAt": "DESC" } ]',
        relatedRecordFilters: '[ ]',
        expandRelations: true,
      };
      store.set(stored.key, stored);
      const reloaded = await namedQueryFixture(input).getNamedQueryConfig(brand, 'legacy');
      assert.ok(reloaded);
      await service.update(brand, 'legacy', reloaded);
      const saved = store.get(stored.key)!;
      for (const key of [
        'source',
        'mongoQuery',
        'queryParams',
        'resultObjectMapping',
        'brandIdFieldPath',
        'sort',
        'relatedRecordFilters',
        'expandRelations',
      ] as const)
        assert.deepEqual(saved[key], stored[key]);
      assert.equal(Object.hasOwn(saved, 'source'), source !== undefined);
    });
  }

  it('creates, lists, reloads and updates GraphQL without resolving a database collection', async () => {
    const scope = sinon.spy(service, 'resolveBrandScope');
    await service.create(brand, 'graphql', graphql, caller);
    assert.equal(scope.called, false);
    assert.equal(store.get('brand-1_graphql')?.branding, brand.id);
    const [listed] = await service.list(brand);
    assert.ok(!('valid' in listed));
    assert.equal(listed.source, 'graphql');
    assert.deepEqual(listed.graphql, graphql.graphql);
    const reloaded = await namedQueryFixture(input).getNamedQueryConfig(brand, 'graphql');
    assert.ok(reloaded && reloaded.source === 'graphql');
    assert.deepEqual(reloaded.graphql, graphql.graphql);
    reloaded.graphql.document = reloaded.graphql.document.replace('query Lookup', 'query Changed');
    reloaded.graphql.operationName = 'Changed';
    await service.update(
      brand,
      'graphql',
      reloaded,
      caller,
      (await service.reviewUpdate(brand, 'graphql', reloaded, caller)).confirmation
    );
    assert.equal(scope.called, false);
    assert.equal((await service.getNamedQueryConfig(brand, 'graphql'))?.source, 'graphql');
    assert.equal(JSON.parse(store.get('brand-1_graphql')!.graphql!).document, reloaded.graphql.document);
    assert.equal(listed.graphql?.document, graphql.graphql.document);
  });

  it('clears inactive execution fields when either source is replaced', async () => {
    await service.create(brand, 'switch', database);
    await service.update(
      brand,
      'switch',
      graphql,
      caller,
      (await service.reviewUpdate(brand, 'switch', graphql, caller)).confirmation
    );
    assert.equal(store.get('brand-1_switch')?.mongoQuery, null);
    const gql = await service.getNamedQueryConfig(brand, 'switch');
    assert.ok(gql && !Object.hasOwn(gql, 'mongoQuery'));
    await service.update(
      brand,
      'switch',
      database,
      undefined,
      (await service.reviewUpdate(brand, 'switch', database)).confirmation
    );
    assert.equal(store.get('brand-1_switch')?.graphql, null);
    const db = await service.getNamedQueryConfig(brand, 'switch');
    assert.ok(db && db.source !== 'graphql');
    assert.deepEqual(db.mongoQuery, {});
    assert.equal(Object.hasOwn(db, 'graphql'), false);
  });

  for (const invalid of [
    { ...database, source: 'unknown' },
    { ...database, source: null },
    { ...database, source: '' },
    { ...database, graphql: graphql.graphql },
    { ...database, source: 'database', graphql: graphql.graphql },
    ...DATABASE_NAMED_QUERY_FIELDS.map(field => ({
      ...graphql,
      [field]: database[field as keyof typeof database] ?? false,
    })),
    { source: 'graphql', graphql: { ...graphql.graphql, variables: { search: { ownership: 'guess' } } } },
    { source: 'graphql', graphql: { ...graphql.graphql, resultPath: 'matches.nodes' } },
  ])
    it('rejects unknown/contradictory/malformed source definitions before CRUD writes', async () => {
      await assert.rejects(service.create(brand, 'invalid', invalid), NamedQueryDefinitionError);
      store.set('brand-1_invalid', { id: 'invalid', name: 'invalid', branding: brand.id });
      await assert.rejects(service.update(brand, 'invalid', invalid), NamedQueryDefinitionError);
      assert.deepEqual([...store.values()], [{ id: 'invalid', name: 'invalid', branding: brand.id }]);
    });

  it('imports both sources, individually reports invalid files and leaves valid/existing definitions intact', async () => {
    const root = await fs.mkdtemp(path.resolve('.tmp-named-query-bootstrap-'));
    await fs.mkdir(path.join(root, 'namedqueries'));
    const fixtures = {
      database,
      graphql,
      unknown: { source: 'remote' },
      malformed: { source: 'graphql', graphql: {} },
      schemaInvalid: { ...graphql, graphql: { ...graphql.graphql, document: '{ removedField }' } },
      contradictory: { ...graphql, mongoQuery: {} },
    };
    try {
      for (const [name, value] of Object.entries(fixtures))
        await fs.writeFile(path.join(root, 'namedqueries', `${name}.json`), JSON.stringify(value));
      input.config.bootstrap = { bootstrapDataPath: root };
      input.config.namedQuery = { queries: { database: { ...database, collectionName: 'user' } } };
      await service.bootstrapData(brand);
      assert.deepEqual([...store.keys()].sort(), ['brand-1_database', 'brand-1_graphql']);
      assert.equal(store.get('brand-1_database')?.collectionName, 'record');
      assert.equal(error.callCount, 4);
      for (const name of ['unknown', 'malformed', 'contradictory', 'schemaInvalid'])
        assert.ok(error.calledWithMatch(`Failed to bootstrap named query from file: ${name}.json`));
      const schemaFailure = error
        .getCalls()
        .find((call: sinon.SinonSpyCall) => String(call.args[0]).includes('schemaInvalid.json'));
      assert.match(String(schemaFailure?.args[1]), /GRAPHQL_SCHEMA at graphql.document/);
      assert.ok(!String(schemaFailure?.args[1]).includes('removedField'));
      const restarted = namedQueryFixture(input);
      assert.deepEqual((await restarted.getNamedQueryConfig(brand, 'graphql'))?.source, 'graphql');
      const original = store.get('brand-1_graphql');
      await restarted.bootstrapData(brand);
      assert.equal(store.get('brand-1_graphql'), original);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('reads schema-drifted saved documents without parsing or executing them', () => {
    const stale = readNamedQueryConfig({
      source: 'graphql',
      graphql: JSON.stringify({ ...graphql.graphql, document: 'query { removedPrivateField }' }),
    });
    assert.ok(stale.source === 'graphql');
    assert.equal(stale.graphql.document, 'query { removedPrivateField }');
  });

  it('fails closed for GraphQL and unknown sources before direct or accumulating database execution', async () => {
    const execute = sinon.spy(service, 'performNamedQuery');
    for (const config of [graphql, { ...database, source: 'unknown' }]) {
      await assert.rejects(service.performNamedQueryFromConfig(config, {}, brand, 0, 25));
      await assert.rejects(service.performNamedQueryFromConfigResults(config, {}, brand, 'blocked'));
    }
    assert.equal(execute.called, false);
  });

  it('seeds configured queries without a file directory and keeps administrator changes', async () => {
    input.config.bootstrap = { bootstrapDataPath: 'absent-named-query-test-directory' };
    input.config.namedQuery = { queries: { installed: database, custom: database } };
    await service.create(brand, 'custom', { ...database, description: 'local changes' });
    await service.bootstrapData(brand);
    assert.equal(store.get('brand-1_installed')?.collectionName, 'record');
    assert.equal(store.get('brand-1_custom')?.description, 'local changes');
  });

  it('validates GraphQL saves against the caller and checks only new explorer links', async () => {
    const linked = structuredClone(graphql);
    const id = '0123456789abcdef01234567';
    linked.graphql.provenance = { explorerId: id, explorerRevision: 3, explorerPortal: caller.portal };
    await assert.rejects(service.create(brand, 'q', linked), GraphqlNamedQueryValidationError);
    await assert.rejects(
      service.create(brand, 'q', linked, {
        ...caller,
        brand: { ...brand, id: 'other' },
      }),
      GraphqlNamedQueryValidationError
    );
    await assert.rejects(
      service.create(brand, 'q', linked, {
        ...caller,
        brand: { ...brand, name: 'other' },
      }),
      GraphqlNamedQueryValidationError
    );
    assert.equal(sources.called, false);
    sources.resolves([{ id, revision: 2 }]);
    await assert.rejects(service.create(brand, 'q', linked, caller), { code: 'revision-conflict' });
    assert.equal(store.size, 0);
    sources.resolves([{ id, revision: 3 }]);
    await service.create(brand, 'q', linked, caller);
    assert.deepEqual(sources.lastCall.args, [{ brandId: brand.id, portal: caller.portal }, [id]]);
    sources.resetHistory();
    sources.resolves([]);
    await service.update(brand, 'q', { ...linked, description: 'edited after deletion' }, caller);
    assert.equal(sources.called, false);
    assert.equal(store.get('brand-1_q')?.description, 'edited after deletion');
  });

  it('keeps an unknown stored source visible for deletion without allowing execution', async () => {
    const row = await service.create(brand, 'broken', database);
    Reflect.set(row, 'source', 'unknown');
    await service.create(brand, 'ok', graphql, caller);
    const [broken, ok] = await service.list(brand);
    assert.equal(broken.valid, false);
    assert.equal(ok.source, 'graphql');
    await assert.rejects(service.getNamedQueryConfig(brand, 'broken'), NamedQueryDefinitionError);
    await service.delete(brand, 'broken');
    assert.deepEqual([...store.keys()], ['brand-1_ok']);
  });

  it('requires review to repair malformed stored JSON and refuses to execute it', async () => {
    const row = await service.create(brand, 'repair', database);
    row.mongoQuery = '{';
    await assert.rejects(service.getNamedQueryConfig(brand, 'repair'), /Invalid stored named-query JSON/);
    await assert.rejects(service.update(brand, 'repair', database), { code: 'NAMED_QUERY_CONFIRMATION_REQUIRED' });
    const review = await service.reviewUpdate(brand, 'repair', database);
    await service.update(brand, 'repair', database, undefined, review.confirmation);
    assert.equal(store.get('brand-1_repair')?.mongoQuery, '{}');
  });

  it('limits confirmations to an application instance unless explicitly given a shared secret', async () => {
    await service.create(brand, 'q', database);
    const { confirmation } = await service.reviewUpdate(brand, 'q', graphql, caller);
    await assert.rejects(namedQueryFixture(input).update(brand, 'q', graphql, caller, confirmation), {
      code: 'NAMED_QUERY_CONFIRMATION_REQUIRED',
    });
    const shared = { ...input, confirmationSecret: 'fixture-shared-key' };
    const review = await namedQueryFixture(shared).reviewUpdate(brand, 'q', graphql, caller);
    await namedQueryFixture(shared).update(brand, 'q', graphql, caller, review.confirmation);
    assert.equal(store.get('brand-1_q')?.source, 'graphql');
  });
});
