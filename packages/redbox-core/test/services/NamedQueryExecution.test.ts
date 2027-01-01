import { BrandingModel } from '../../src/model/storage/BrandingModel.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { of } from 'rxjs';
import { Forms, type FormsInput } from '../../src/forms/Forms.js';
import { deliverForm, type FormDeliveryInput } from '../../src/forms/FormDelivery.js';
import { UserModel } from '../../src/model/storage/UserModel.js';
import { migrateFormConfigVerify } from '../../src/visitor/visitor-helpers.js';
import { ValidatorFormConfigVisitor } from '../../src/forms/ValidatorFormConfigVisitor.js';
import {
  nothingLogger,
  type FormConfigFrame,
  type GraphqlNamedQueryDefinition,
} from '@researchdatabox/sails-ng-common';
import { Services as Vocabulary } from '../../src/vocabulary/FormVocabulary.js';
import { GraphqlNamedQueryConfig } from '../../src/queries/NamedQueries.js';
import type { VocabQuery } from '../../src/config/vocab.config.js';
import { formVocabularyFailure, getRecords, type FormVocabularyInput } from '../../src/http/actions/formVocabulary.js';
import type { ReferenceRequest } from '../../src/http/actions/reference.js';
import { gridHarness, gridCaller } from '../fixtures/record-grid.fixtures.js';
import { metadataTypeName } from '../../src/record-graphql/renderer.js';
import {
  executeGraphqlNamedQuery,
  GraphqlNamedQueryExecutionError,
} from '../../src/services/named-query/graphql-execution.js';
import { NamedQueryExecutionBudget } from '../../src/utilities/NamedQueryPreview.js';
import type { ReadCaller } from '../../src/record-graphql/read-record.js';
import { namedQueryFixture } from './namedQueryFixture.js';

const definition = (): GraphqlNamedQueryDefinition => ({
  source: 'graphql',
  graphql: {
    document: `query Lookup($search: String = "a", $first: Int = 50, $after: String = "untrusted-default") {
      matches: records(recordType: "grid-fixture", workflowStages: ["draft"],
        filters: [{field:"metadata:/title", contains:$search}], first:$first, after:$after) {
        items:nodes { id:oid label:workflowStep dateCreated:createdOn lastSaveDate:lastModified } more:hasNextPage cursor:endCursor
      }
    }`,
    variables: { search: { ownership: 'consumer', parameter: 'search', inputType: 'String', required: false } },
    resultPath: ['matches', 'items'],
    mappings: {
      oid: ['id'],
      title: ['label'],
      metadata: [],
      dateCreated: ['dateCreated'],
      lastSaveDate: ['lastSaveDate'],
    },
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
});
const validData = (items: unknown[] = [{ id: 'a', label: 'A' }]) => ({
  data: { matches: { items, more: false, cursor: null } },
});
const code = (expected: string, status?: number) => (error: unknown) =>
  error instanceof GraphqlNamedQueryExecutionError &&
  error.code === expected &&
  (status === undefined || error.status === status);

describe('GraphQL named query execution boundary', () => {
  let h: ReturnType<typeof gridHarness>;
  let engine: { getReadSchema: sinon.SinonStub; execute: sinon.SinonStub };
  beforeEach(() => {
    h = gridHarness(Array.from({ length: 26 }, (_, i) => `a-${i}`));
    engine = { getReadSchema: sinon.stub().resolves(h.schema), execute: sinon.stub() };
    engine.execute.callsFake(async (scope: ReadCaller, body: { query: string; variables: Record<string, unknown> }) => {
      const result = await h.query(body.query, body.variables, scope);
      return { status: result.status, data: JSON.parse(JSON.stringify(result.body)) };
    });
  });
  afterEach(() => {
    sinon.restore();
  });
  const run = (
    input = definition(),
    params: Record<string, unknown> = {},
    start: number | undefined = 0,
    rows: number | undefined = 25,
    caller = gridCaller
  ) => executeGraphqlNamedQuery(engine, input, params, gridCaller.brand, start, rows, caller);

  describe('form vocabulary lookup', () => {
    const actor = {
      id: 'viewer',
      username: 'viewer',
      roles: [{ id: 'reader', name: 'Reader', brandId: gridCaller.brand.id }],
    };
    const request = (): ReferenceRequest => ({
      context: { brand: gridCaller.brand, portal: gridCaller.portal, actor },
      params: { queryId: 'plans' },
      query: { apiVersion: '2.0', search: 'a', rows: '2', username: 'ignored', portal: 'ignored' },
    });
    const fixture = (overrides: Partial<VocabQuery> = {}) => {
      const recordGraphql = { ...engine, getBootstrapReadSchema: sinon.stub().resolves(h.schema) };
      const queries = namedQueryFixture({ recordGraphql });
      const getConfig = sinon.stub(queries, 'getNamedQueryConfig').resolves(new GraphqlNamedQueryConfig(definition()));
      const plans: VocabQuery = {
        querySource: 'database',
        databaseQuery: { queryName: 'grid' },
        queryField: { type: 'text', property: 'search' },
        ...overrides,
      };
      const lookups = new Vocabulary.FormVocabulary({
        config: { queries: { plans }, services: {}, external: {} },
        log: nothingLogger,
        queries,
        recordGraphql,
        search: { searchAdvanced: sinon.stub().throws() },
        resolveLookup: () => undefined,
      });
      const input: FormVocabularyInput = {
        log: nothingLogger,
        lookups,
        vocabulary: {
          getByIdOrSlug: sinon.stub(),
          getEntries: sinon.stub(),
          getChildren: sinon.stub(),
          expandPaths: sinon.stub(),
        },
        users: { findUsersWithName: sinon.stub() },
      };
      const lookup = (req: ReferenceRequest = request()) =>
        getRecords(input, req).catch(error => formVocabularyFailure(input, req, error, 'getRecords'));
      const vocabulary = {
        defaultBrand: () => gridCaller.brand.name,
        getEntries: sinon.stub().throws(),
        inspectNamedQueryLookup: lookups.inspectNamedQueryLookup.bind(lookups),
      };
      return { lookup, getConfig, lookups, plans, recordGraphql, vocabulary };
    };

    const frame = (): FormConfigFrame => ({
      name: 'lookup-form',
      componentDefinitions: [
        {
          name: 'lookup',
          component: {
            class: 'TypeaheadInputComponent',
            config: { sourceType: 'namedQuery', queryId: ' plans ', lookupDiagnostics: [] },
          },
          model: { class: 'TypeaheadInputModel', config: {} },
        },
      ],
    });

    it('checks the alias, search binding, result fields and templates without executing a query', async () => {
      const { lookups, plans, getConfig } = fixture();
      const inspect = (fields = {}, alias = 'plans') =>
        lookups.inspectNamedQueryLookup(alias, gridCaller.brand, gridCaller.portal, fields);
      assert.equal((await inspect({}, 'missing'))[0].code, 'LOOKUP_ALIAS_UNKNOWN');
      plans.querySource = 'solr';
      assert.deepEqual(await inspect(), []);
      assert.equal(getConfig.callCount, 0);
      plans.querySource = 'database';
      assert.deepEqual(await inspect({ labelField: 'title', valueField: 'oid' }), []);
      plans.queryField.property = 'wrong';
      assert.equal((await inspect())[0].code, 'LOOKUP_SEARCH_BINDING');
      plans.queryField.property = 'search';
      assert.equal((await inspect({ valueField: 'title' }))[0].code, 'LOOKUP_RESULT_FIELDS');
      assert.equal((await inspect({ labelField: 'metadata.title' }))[0].code, 'LOOKUP_RESULT_FIELDS');
      plans.resultObjectMapping = { label: '{{title}}' };
      assert.equal((await inspect())[0].code, 'GRAPHQL_VOCAB_MAPPING_UNSUPPORTED');
      getConfig.resolves(null);
      assert.equal((await inspect())[0].code, 'LOOKUP_QUERY_UNKNOWN');
      getConfig.rejects(new Error('Invalid saved query'));
      assert.equal((await inspect())[0].code, 'LOOKUP_QUERY_INVALID');
      assert.equal(engine.execute.callCount, 0);
    });

    it('delivers recomputed diagnostics to the client under the authenticated portal without changing record validity', async () => {
      const { getConfig, recordGraphql, vocabulary, lookup } = fixture();
      const forms = new Forms({ config: {}, log: nothingLogger, vocabulary } as unknown as FormsInput);
      const form = { name: 'lookup-form', configuration: frame() };
      const input = {
        forms: {
          getFormByStartingWorkflowStep: () => of(form),
          buildClientFormConfig: forms.buildClientFormConfig.bind(forms),
          discoverValidationOperations: async () => [],
        },
        recordTypes: { get: () => of({ name: 'dataset' }) },
        workflowSteps: { getFirst: () => of({ name: 'draft' }) },
        prehydrate: { build: async () => undefined },
        fingerprint: async () => 'fingerprint',
      } as unknown as FormDeliveryInput;
      const user = Object.assign(new UserModel(), actor);
      const saved = definition();
      for (const compatible of [false, true]) {
        if (!compatible) {
          delete saved.graphql.lookup;
          saved.graphql.variables.first = { ownership: 'omitted' };
          saved.graphql.variables.after = { ownership: 'omitted' };
          getConfig.resolves(new GraphqlNamedQueryConfig(saved));
          assert.equal((await lookup()).status, 422);
        } else {
          getConfig.resolves(new GraphqlNamedQueryConfig(definition()));
        }
        const { data } = await deliverForm(input, {
          brand: gridCaller.brand,
          portal: 'alternate',
          user,
          edit: true,
          recordType: 'dataset',
          contextVariables: () => ({}),
        });
        const config = data.componentDefinitions[0].component.config;
        assert.ok(config && 'lookupDiagnostics' in config && Array.isArray(config.lookupDiagnostics));
        assert.equal(config.lookupDiagnostics.length > 0, !compatible);
        assert.ok(config.lookupDiagnostics.every(item => item.capability === 'lookup'));
        const validator = new ValidatorFormConfigVisitor(nothingLogger, {
          sanitizeWithProfile: value => value,
          htmlSanitizationMode: () => 'sanitize',
        });
        assert.deepEqual(await validator.start({ form: data }), []);
      }
      assert.ok(
        engine.getReadSchema.calledWithExactly({
          brand: gridCaller.brand,
          portal: 'alternate',
          user,
          roles: user.roles,
        })
      );
      assert.equal(recordGraphql.getBootstrapReadSchema.callCount, 0);
      assert.equal(engine.execute.callCount, 0);
    });

    it('checks migrated JSON in the supplied scope without reading inline choices or borrowing a caller', async () => {
      const { plans, recordGraphql, vocabulary } = fixture();
      const scope = { brand: gridCaller.brand, portal: 'alternate', vocabulary };
      const json = frame();
      json.componentDefinitions.push({
        name: 'inline-options',
        component: { class: 'DropdownInputComponent', config: { inlineVocab: true, vocabRef: 'never-read' } },
        model: { class: 'DropdownInputModel', config: {} },
      });
      const verify = () => migrateFormConfigVerify(structuredClone(json), nothingLogger, scope);
      await verify();
      plans.queryField.property = 'wrong';
      await assert.rejects(verify(), /Invalid named query lookup configuration: LOOKUP_SEARCH_BINDING/);
      assert.ok(recordGraphql.getBootstrapReadSchema.calledWithExactly(scope.brand, scope.portal));
      assert.equal(vocabulary.getEntries.callCount, 0);
      assert.equal(engine.getReadSchema.callCount, 0);
      assert.equal(engine.execute.callCount, 0);
    });

    it('warns when offline or the bootstrap schema is unavailable', async () => {
      const { recordGraphql, vocabulary } = fixture();
      const logger = { ...nothingLogger, warn: sinon.stub() };
      await migrateFormConfigVerify(frame(), logger);
      assert.ok(logger.warn.calledWithMatch(/offline config tooling/));
      assert.equal(recordGraphql.getBootstrapReadSchema.callCount, 0);
      recordGraphql.getBootstrapReadSchema.rejects(new Error('Unavailable'));
      await migrateFormConfigVerify(frame(), logger, {
        brand: gridCaller.brand,
        portal: gridCaller.portal,
        vocabulary,
      });
      assert.ok(logger.warn.calledWithMatch(/unverified: LOOKUP_CONFIG_UNAVAILABLE/));
      assert.equal(engine.execute.callCount, 0);
    });
    it('uses the authenticated actor and portal, respecting record visibility on every request', async () => {
      const { lookup, getConfig } = fixture({ resultObjectMapping: {} });
      const response = await lookup();
      assert.equal(response.status, 200);
      assert.equal(getConfig.firstCall.args[1], 'grid');
      const caller: ReadCaller = engine.execute.firstCall.args[0];
      assert.equal(caller.user.username, actor.username);
      assert.equal(caller.brand.id, gridCaller.brand.id);
      assert.equal(caller.portal, gridCaller.portal);
      assert.deepEqual(
        caller.roles.map(role => Reflect.get(role, 'id')),
        ['reader']
      );
      assert.equal(engine.execute.firstCall.args[1].variables.search, 'a');
      assert.equal((response.body as { data: { records: unknown[] } }).data.records.length, 2);
      h.records.forEach(record => h.denied.add(record.redboxOid));
      const denied = await lookup();
      assert.equal(denied.status, 200);
      assert.deepEqual((denied.body as { data: { records: unknown[] } }).data.records, []);
    });
    it('refuses anonymous and foreign-brand actors before resolving the named query', async () => {
      const { lookup, getConfig, lookups } = fixture();
      const req = request();
      assert.equal((await lookup({ ...req, context: { ...req.context, actor: undefined } })).status, 401);
      const foreign = { ...actor, roles: [{ id: 'admin', name: 'Admin', brandId: 'other' }] };
      assert.equal((await lookup({ ...req, context: { ...req.context, actor: foreign } })).status, 403);
      assert.equal(getConfig.called, false);
      await assert.rejects(
        lookups.findRecords('plans', gridCaller.brand, '', 0, 25, actor),
        code('GRAPHQL_CONTEXT_REQUIRED', 401)
      );
      assert.equal(engine.getReadSchema.called, false);
      assert.equal(engine.execute.called, false);
    });
    it('returns an empty first page for blank input and rejects offsets or invalid aliases without querying', async () => {
      const req = request();
      req.query.search = '  ';
      const { lookup } = fixture();
      assert.deepEqual((await lookup(req)).body, {
        data: {
          source: 'graphql',
          records: [],
          summary: { numFound: null, start: 0, page: 1 },
          pagination: { mode: 'firstPage', hasNextPage: false },
        },
        meta: {},
      });
      req.query.start = '1';
      assert.equal((await lookup(req)).status, 400);
      const invalid = fixture({ queryField: { type: 'text', property: 'other' } });
      const result = await invalid.lookup();
      assert.equal(result.status, 422);
      assert.deepEqual(result.body, {
        errors: [{ code: 'GRAPHQL_LOOKUP_CONFIG_INVALID', detail: 'GRAPHQL_LOOKUP_CONFIG_INVALID' }],
        meta: {},
      });
      const mapped = fixture({ resultObjectMapping: { oid: 'id' } });
      assert.equal((await mapped.lookup()).status, 422);
      assert.equal(engine.getReadSchema.called, false);
      assert.equal(engine.execute.called, false);
    });
  });

  it('uses in-process Yoga with alias mappings, clamps pages and overrides operation paging defaults', async () => {
    for (const requested of [undefined, 25, 1000, 3]) {
      const result = await run(definition(), {}, 0, requested);
      assert.equal(result.records.length, requested === 3 ? 3 : 25);
      assert.deepEqual(result.summary, { numFound: null, start: 0, page: 1 });
      assert.deepEqual(result.pagination, { mode: 'firstPage', hasNextPage: true });
      assert.equal(result.source, 'graphql');
      assert.equal(result.records[0].oid, 'a-0');
      assert.equal(result.records[0].title, 'draft');
      assert.equal(engine.execute.lastCall.args[0], gridCaller);
      assert.equal(engine.execute.lastCall.args[1].variables.after, null);
      assert.equal(Object.hasOwn(engine.execute.lastCall.args[1].variables, 'search'), false);
      assert.ok(engine.execute.lastCall.args[2] <= Date.now() + 5000);
    }
  });
  it('dispatches inline configuration by source without entering the database executor', async () => {
    const service = namedQueryFixture({ recordGraphql: { ...engine, getBootstrapReadSchema: sinon.stub() } });
    const database = sinon.spy(service, 'performNamedQuery');
    const result = await service.performNamedQueryFromConfig(
      definition(),
      { search: 'a', rows: '2' },
      gridCaller.brand,
      0,
      25,
      gridCaller.user,
      undefined,
      gridCaller
    );
    assert.equal(result.source, 'graphql');
    assert.equal(result.records.length, 2);
    assert.equal(database.called, false);
    await assert.rejects(
      service.performNamedQueryFromConfig(
        definition(),
        { start: '1' },
        gridCaller.brand,
        0,
        25,
        undefined,
        undefined,
        gridCaller
      ),
      code('GRAPHQL_OFFSET_UNSUPPORTED')
    );
  });
  it('fails missing user/role/brand/portal and mismatched brand before schema or execution', async () => {
    for (const property of ['user', 'roles', 'brand', 'portal']) {
      const scope = { ...gridCaller };
      Reflect.deleteProperty(scope, property);
      await assert.rejects(run(definition(), {}, 0, 25, scope), code('GRAPHQL_CONTEXT_REQUIRED'));
    }
    await assert.rejects(
      run(definition(), {}, 0, 25, {
        ...gridCaller,
        brand: Object.assign(new BrandingModel(), gridCaller.brand, { name: 'foreign' }),
      }),
      code('GRAPHQL_CONTEXT_REQUIRED')
    );
    const query = namedQueryFixture({ recordGraphql: { ...engine, getBootstrapReadSchema: sinon.stub() } });
    await assert.rejects(
      query.performNamedQueryFromConfig(definition(), {}, gridCaller.brand, 0, 25, gridCaller.user),
      code('GRAPHQL_CONTEXT_REQUIRED')
    );
    assert.equal(engine.getReadSchema.called, false);
    assert.equal(engine.execute.called, false);
  });
  it('rejects offsets and invalid row bounds without execution', async () => {
    for (const start of [-1, 1, 0.1, NaN, Infinity])
      await assert.rejects(run(definition(), {}, start), code('GRAPHQL_OFFSET_UNSUPPORTED'));
    for (const rows of [0, -1, 1.5, NaN, Infinity])
      await assert.rejects(run(definition(), {}, 0, rows), code('GRAPHQL_PAGE_INVALID'));
    assert.equal(engine.execute.called, false);
  });
  it('revalidates direct definitions and consumer inputs before dispatch', async () => {
    const invalid = definition();
    invalid.graphql.document = '{ privateField }';
    for (const input of [
      invalid,
      { ...definition(), graphql: { ...definition().graphql, mappings: { title: ['label'] } } },
    ])
      await assert.rejects(run(input));
    for (const params of [{ roles: [] }, { brand: 'other' }, { after: 'cursor' }, { search: { unsafe: 'value' } }])
      await assert.rejects(run(definition(), params));
    assert.equal(engine.execute.called, false);
  });
  it('returns empty success with unknown total and rechecks permissions rather than caching results', async () => {
    assert.equal((await run()).records.length, 25);
    h.records.forEach(record => h.denied.add(record.redboxOid));
    const result = await run();
    assert.deepEqual(result.records, []);
    assert.deepEqual(result.pagination, { mode: 'firstPage', hasNextPage: false });
    assert.equal(result.summary.numFound, null);
    assert.equal(engine.execute.callCount, 2);
  });
  it('preserves missing, null, false, zero, empty text and empty optional lists without placeholders', async () => {
    // Deliberately adversarial engine payloads exercise normalization separately
    // from schema typing; real schema/resolver/ACL behavior is covered above/HTTP.
    const input = definition();
    input.graphql.mappings!.metadata = ['dateCreated'];
    for (const value of [undefined, null, false, 0, '', []]) {
      engine.execute.resolves({
        status: 200,
        data: validData([{ id: 0, label: 'label', ...(value !== undefined ? { dateCreated: value } : {}) }]),
      });
      const row = (await run(input)).records[0];
      assert.equal(row.oid, '0');
      assert.equal(Object.hasOwn(row, 'metadata'), value !== undefined);
      assert.deepEqual(row.metadata, value);
      assert.equal(Object.hasOwn(row, 'lastSaveDate'), false);
    }
  });
  for (const target of ['dateCreated', 'lastSaveDate'] as const)
    it(`preserves real Yoga ${target} mapping values`, async () => {
      const input = definition();
      const document = input.graphql.document.replace(
        'dateCreated:createdOn lastSaveDate:lastModified',
        `values:metadata { ... on ${metadataTypeName(h.contracts[0])} { active } }`
      );
      delete input.graphql.mappings!.dateCreated;
      delete input.graphql.mappings!.lastSaveDate;
      input.graphql.mappings![target] = ['values', 'active'];
      for (const value of [undefined, null, true, false]) {
        // A conditional optional selection stays absent; selected nullable
        // Boolean values retain their actual Yoga values on the wire.
        input.graphql.document =
          value === undefined ? document.replace('active }', 'active @skip(if:true) }') : document;
        for (const record of h.records.values()) record.metadata.active = value;
        const result = await run(input, {}, 0, 1);
        const row = result.records[0];
        assert.equal(Object.hasOwn(row, target), value !== undefined);
        assert.deepEqual(row[target], value);
      }
    });
  it('rejects null, missing, inherited and invalid identifiers/labels as whole-result failures', async () => {
    for (const row of [
      null,
      [],
      'x',
      {},
      { id: null, label: 'L' },
      { id: '', label: 'L' },
      { id: ' ', label: 'L' },
      { id: {}, label: 'L' },
      { id: 1.5, label: 'L' },
      { id: 'x', label: null },
      { id: 'x', label: 42 },
      { id: 'x', label: ' ' },
      Object.create({ id: 'inherited', label: 'L' }),
    ]) {
      engine.execute.resolves({ status: 200, data: validData([{ id: 'good', label: 'Good' }, row]) });
      await assert.rejects(run(), code('GRAPHQL_ROW_INVALID'));
    }
  });
  it('rejects malformed list, continuation and overlong pages rather than trimming or inventing success', async () => {
    for (const data of [
      {},
      { data: null },
      { data: { matches: { items: null, more: false, cursor: null } } },
      { data: { matches: { items: {}, more: false, cursor: null } } },
      { data: { matches: { items: [], more: 'false', cursor: null } } },
      { data: { matches: { items: [], more: true, cursor: null } } },
      { data: { matches: { items: [], more: false, cursor: 'invented' } } },
      validData(Array.from({ length: 26 }, () => ({ id: 'x', label: 'L' }))),
    ]) {
      engine.execute.resolves({ status: 200, data });
      await assert.rejects(run(), code('GRAPHQL_RESULT_INVALID'));
    }
  });
  for (const [status, errorCode, expected, expectedStatus] of [
    [200, 'COLLECTION_LIMIT', 'COLLECTION_LIMIT', 422],
    [200, 'PRIVATE_FIELD', 'GRAPHQL_EXECUTION_FAILED', 422],
    [503, 'QUERY_TIMEOUT', 'QUERY_TIMEOUT', 503],
    [413, 'QUERY_LIMIT', 'QUERY_LIMIT', 413],
    [500, 'SECRET', 'GRAPHQL_EXECUTION_FAILED', 422],
    [503, 'GRAPHQL_DISABLED', 'GRAPHQL_DISABLED', 503],
    [503, 'UNAVAILABLE', 'UNAVAILABLE', 503],
    [500, 'UNAVAILABLE', 'GRAPHQL_EXECUTION_FAILED', 422],
    [200, 'GRAPHQL_DISABLED', 'GRAPHQL_EXECUTION_FAILED', 422],
  ] as const)
    it(`rejects partial/non-success ${status} ${errorCode} safely`, async () => {
      const response = {
        status,
        data: { ...validData(), errors: [{ message: 'PRIVATE QUERY VALUE', extensions: { code: errorCode } }] },
      };
      engine.execute.resolves(response);
      await assert.rejects(run(), error => code(expected, expectedStatus)(error) && !String(error).includes('PRIVATE'));
    });
  it('enforces response/mapped byte bounds and a deadline including schema validation', async () => {
    engine.execute.resolves({ status: 200, data: validData([{ id: 'x', label: 'x'.repeat(262144) }]) });
    await assert.rejects(run(), code('QUERY_LIMIT'));
    const expanded = definition();
    expanded.graphql.mappings!.dateCreated = ['label'];
    expanded.graphql.mappings!.lastSaveDate = ['label'];
    engine.execute.resolves({ status: 200, data: validData([{ id: 'x', label: 'x'.repeat(80000) }]) });
    await assert.rejects(run(expanded), code('QUERY_LIMIT'));
    engine.getReadSchema.callsFake(() => new Promise(resolve => setTimeout(() => resolve(h.schema), 25)));
    engine.execute.resetHistory();
    await assert.rejects(
      executeGraphqlNamedQuery(
        engine,
        definition(),
        {},
        gridCaller.brand,
        0,
        25,
        gridCaller,
        new NamedQueryExecutionBudget(5)
      ),
      code('QUERY_TIMEOUT')
    );
    assert.equal(engine.execute.called, false);
  });
  it('conceals unexpected validator/engine exceptions from ordinary consumers', async () => {
    engine.execute.rejects(new Error('PRIVATE GRAPHQL_DISABLED engine detail'));
    await assert.rejects(
      run(),
      error => code('GRAPHQL_EXECUTION_FAILED', 422)(error) && !String(error).includes('PRIVATE')
    );
  });
});
