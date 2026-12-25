import { explorerParser, mountQueryExplorer } from '../../../src/http/express/queryExplorer';
import { PathRules } from '../../../src/authorization/PathRules';
import { resolveEffectivePolicies } from '../../../src/http/express/policies';
import { reportsApiRoutes } from '../../../src/api-routes/groups/reports';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { buildSchema } from 'graphql';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { createHttpAuthentication } from '../../../src/http/express/authentication';
import { createHttpCsrf } from '../../../src/http/express/csrf';
import { mountFormVocabularyRoutes, type FormVocabularyHttpInput } from '../../../src/http/express/formVocabulary';
import { Services as Lookups } from '../../../src/vocabulary/FormVocabulary';
import { HttpIdentity } from '../../../src/http/express/identity';
import { httpBodyParser } from '../../../src/http/express/middleware';
import { createHttpPolicies } from '../../../src/http/express/policies';
import { assistanceParser, assistanceRequest, mountQueryAssistance, queryAssistanceRoutes } from '../../../src/http/express/queryAssistance';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../../src/http/express/queryReads';
import { mountQueryWriteRoutes, type QueryWriteHttpInput } from '../../../src/http/express/queryWrites';
import { Services as Fields, FieldDescriptionError } from '../../../src/queries/FieldDescriptions';
import { Services as Queries, type NamedQueriesInput } from '../../../src/queries/NamedQueries';
import { Services as Editors } from '../../../src/queries/NamedQueryEditor';
import { Services as Reports } from '../../../src/queries/Reports';
import { RecordGraphqlDisabledError } from '../../../src/record-graphql/RecordGraphql';
import { SavedGridError } from '../../../src/queries/savedGrid';
import { GraphqlNamedQueryExecutionError } from '../../../src/services/named-query/owned-execution';
import { GraphqlNamedQueryInputError } from '../../../src/services/named-query/graphql-input';
import { graphqlDiagnostic, GraphqlNamedQueryValidationError, validateGraphqlNamedQuery } from '../../../src/services/named-query/owned-validation';
import { GraphqlReportError } from '../../../src/services/reports/owned';
import { NamedQueryAssistanceError, NAMED_QUERY_PREVIEW_LIMITS } from '../../../src/utilities/NamedQueryPreview';
import { httpPolicyFixture } from '../../helpers/httpPolicyFixture';
import { createRecordYoga } from '../../../src/record-graphql/schema';
const definition = { collectionName: 'record', mongoQuery: {}, queryParams: {}, resultObjectMapping: {} };
const draft = { definition, guidance: { recordType: 'plan', stage: 'draft' }, parameters: { value: 'private-sample' } };
const fieldsPath = 'named-query/editor/fields?collectionName=record&recordType=plan&stage=draft';
const reportPath = 'report-config/named-query/a%2Fb/description?recordType=plan&stage=draft&property=metadata.title&multivalue=true';

async function fixture() {
  const policy = httpPolicyFixture();
  const actor = { ...policy.actor, roles: [
    { id: 'role', name: 'Admin', brandId: policy.brand.id }, { id: 'other', name: 'Admin', brandId: 'other' },
  ] };
  const identity = sinon.createStubInstance(HttpIdentity);
  identity.bearer.resolves(false);
  identity.bearer.withArgs('synthetic').resolves(actor);
  const auth = createHttpAuthentication(identity);
  const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: token => identity.bearer(token) });
  policy.getRulesFromPath.returns([{ role: 'role' }]);
  let lastToken = '';
  const session = { branding: 'default', portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 };
  const router = express.Router();
  router.use(explorerParser);
  router.use(assistanceParser);
  const ordinary = httpBodyParser();
  router.use((req, res, next) => {
    if (!req.get('stateless')) {
      Reflect.set(req, 'session', session);
      Reflect.set(req, 'user', req.get('different') ? { ...actor, id: 'other' } : actor);
    }
    Reflect.set(req, 'isAuthenticated', () => !!req.user);
    if (req.session && !req.get('skip-token')) {
      lastToken = csrf.generateToken(req);
      req.headers['x-csrf-token'] = lastToken;
    }
    if (assistanceRequest(req)) return next();
    ordinary(req, res, next);
  });
  const saved = { key: 'brand-1_example', name: 'example', branding: policy.brand.id, collectionName: 'record',
    queryParams: '{}', mongoQuery: '{}', resultObjectMapping: '{"previous":"record.metadata.title"}', updatedAt: 1 };
  const findByKey = sinon.stub().resolves(saved);
  const reviseDefinition = sinon.stub().resolves(saved);
  const cursor = { sort: sinon.stub().returnsThis(), skip: sinon.stub().returnsThis(),
    limit: sinon.stub().returnsThis(), toArray: sinon.stub().resolves([]) };
  const collection = { countDocuments: sinon.stub().resolves(1), find: sinon.stub().returns(cursor) };
  const log = { debug: sinon.spy(), info: sinon.spy(), warn: sinon.spy(), error: sinon.spy() };
  const graph = { execute: sinon.stub(), getReadSchema: sinon.stub().resolves(buildSchema('type Query { allowed: String }')) };
  const queries = new Queries.NamedQueryService({
    graphExecution: graph,
    log, readRecords: (read: (port: typeof collection) => unknown) => read(collection),
    queries: { findByKey, reviseDefinition }, target: () => ({ scope: { fieldPath: 'metaMetadata.brandId' } }),
    config: { namedQuery: { supportedCollections: ['record'] } }, confirmationSecret: 'deterministic-test-only',
  } as unknown as NamedQueriesInput);
  const usage = sinon.stub(queries, 'getUsage').resolves({});
  const run = sinon.spy(queries, 'performNamedQueryFromConfig');
  const review = sinon.spy(queries, 'reviewUpdate');
  const type = { name: 'plan', id: 'plan-id', branding: policy.brand.id };
  const hasCreateAccess = sinon.stub().resolves(true);
  const describeStage = sinon.stub().resolves({ kind: 'available', completeness: 'partial',
    document: { type: 'object', properties: { title: { type: 'string' } } } });
  const getForm = sinon.stub(), getType = sinon.stub().returns(of(type));
  const fields = new Fields.FieldDescriptions({
    config: {}, records: { hasCreateAccess }, schema: { describeStage }, forms: { getForm },
    types: { get: getType, getAll: () => of([type, { ...type, branding: 'other' }]) },
    workflows: { getAllForRecordTypeIncludingHidden: () => of([{ name: 'draft', starting: true, config: { form: 'plan' } }]) },
  } as unknown as ConstructorParameters<typeof Fields.FieldDescriptions>[0]);
  const editor = new Editors.NamedQueryEditor({ fields, graph, queries });
  const reports = new Reports.Reports({ editor, namedQueries: queries, graphExecution: graph, portalUrl: () => '/context/default/portal' } as unknown as ConstructorParameters<typeof Reports.Reports>[0]);
  const reportPreview = sinon.spy(reports, 'previewConfig');
  const report = sinon.spy(reports, 'describeQuery');
  const preview = sinon.spy(editor, 'previewDraft');
  const describe = sinon.spy(editor, 'describeDraft');
  const validate = sinon.spy(editor, 'validateDraft');
  const shared = {
    csrf, pathRules: policy.input.pathRules, policies: createHttpPolicies({ ...policy.input, authenticate: auth.authenticate }),
    policyConfiguration: portalHttpPolicies(), editor, queries, reports, graphqlDiagnostic,
    queryErrors: { validation: GraphqlNamedQueryValidationError, execution: GraphqlNamedQueryExecutionError },
    fieldDescriptionError: FieldDescriptionError, savedGridError: SavedGridError,
    graphqlDisabled: RecordGraphqlDisabledError, graphqlReportError: GraphqlReportError, reportConfigError: Reports.ReportConfigServiceError,
  };
  const lookups = new Lookups.FormVocabulary({
    queries, log, config: { queries: { party: {
      querySource: 'database', databaseQuery: { queryName: 'example' },
      queryField: { type: 'text', property: 'search' },
    } } },
  } as unknown as ConstructorParameters<typeof Lookups.FormVocabulary>[0]);
  mountFormVocabularyRoutes(router, { ...shared, lookups, log } as unknown as FormVocabularyHttpInput);
  const preparePromotion = sinon.stub().resolves({ definition: { source: 'graphql', name: '' }, variableValues: {} });
  mountQueryExplorer(router, { ...shared, adminId: () => 'role', canCreate: () => true,
    explorer: { preparePromotion, savedExplorations: sinon.stub(), prepareSavedExploration: sinon.stub() },
  } as unknown as Parameters<typeof mountQueryExplorer>[1]);
  mountQueryAssistance(router, shared);
  mountQueryReadRoutes(router, { ...shared, explorerSources: async (_scope: unknown, items: unknown[]) => items } as unknown as QueryReadHttpInput);
  mountQueryWriteRoutes(router, { ...shared, validationError: GraphqlNamedQueryValidationError,
    canCreate: () => true, log: { error: sinon.spy() }, audit: sinon.stub().resolves() } as unknown as QueryWriteHttpInput);
  const server = express().use('/context', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const request = async (path: string, body?: unknown, headers = {}, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch('http://127.0.0.1:' + address.port + '/context/default/portal/api/' + path, {
      method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-redbox-api-version': '2.0', ...headers },
    });
    const text = await response.text();
    return { status: response.status, text, cache: response.headers.get('cache-control'),
      body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : undefined };
  };
  const lookup = (version: string) => fetch(
    'http://127.0.0.1:' + address.port + '/context/default/portal/query/vocab/party?search=PRIVATE_SEARCH',
    { headers: { authorization: 'Bearer synthetic', stateless: '1', 'x-redbox-api-version': version } }
  );
  return { preparePromotion, fields, queries, reports, issuedToken: () => lastToken, request, lookup, reportPreview, policy, review, report, preview, describe, validate, hasCreateAccess, describeStage, getForm,
    graph, run, log, getType, collection, cursor, findByKey, reviseDefinition, saved, usage, editor, actor,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Named query and report assistance regressions', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => { await f.close(); sinon.restore(); });

  it('preserves feature authentication on draft and saved reads', async () => {
    assert.equal(queryAssistanceRoutes.length, 9);
    const saved = sinon.spy(f.editor, 'describeSaved');
    const targets = sinon.spy(f.editor, 'schemaTargets');
    const fields = sinon.spy(f.editor, 'describeFields');
    for (const [path, operation, body] of [
      ['named-query/editor/schema-targets', targets, undefined],
      [fieldsPath, fields, undefined],
      ['named-query/editor/validate', f.validate, draft],
      ['named-query/editor/describe', f.describe, draft],
      ['named-query/editor/preview', f.preview, draft],
      ['named-query/example/description?recordType=plan', saved, undefined],
      [reportPath, f.report, undefined],
    ] as const) {
      const result = await f.request(path, body);
      assert.equal(result.status, 200, path);
      assert.equal(result.cache, 'no-store');
      const args: readonly unknown[] = operation.lastCall.args;
      assert.equal(Reflect.get(Object(args[0]), 'id'), f.policy.brand.id);
      if (operation !== targets) assert.equal(args[1], 'portal');
      const caller = Reflect.get(Object(args[operation === targets ? 1 : 2]), 'user');
      assert.equal(caller.id, f.actor.id);
      if (operation === saved) assert.deepEqual(args[4], { recordType: 'plan' });
    }
    assert.deepEqual(f.report.firstCall.args.slice(3), ['a/b', 'metadata.title', true, draft.guidance]);
  });

  it('infers rdmp guidance for a saved description requested without query options', async () => {
    f.findByKey.resolves({ ...f.saved, mongoQuery: JSON.stringify({ 'metaMetadata.type': 'rdmp' }),
      resultObjectMapping: JSON.stringify({ total: 'record.metadata.count' }) });
    const fields = sinon.stub(f.fields, 'describeFields').resolves({
      recordType: 'rdmp', stage: 'draft', precision: 'record-schema', completeness: 'complete',
      fields: [{ path: 'count', type: 'number', required: false, isArray: false }],
    } as Awaited<ReturnType<typeof f.fields.describeFields>>);
    const response = await f.request('named-query/example/description');
    assert.equal(response.status, 200);
    assert.equal(response.body.data.result.fields.find((field: { path: string }) => field.path === 'metadata.total')?.type, 'number');
    assert.equal(fields.firstCall.args[3], 'rdmp');
  });

  it('bounds assistance responses before serializing repeated large values', async () => {
    f.describe.restore();
    const metadata = { payload: 'x'.repeat(600000) };
    sinon.stub(f.editor, 'describeDraft').resolves(Object.fromEntries(
      Array.from({ length: 1024 }, (_, i) => ['copy' + i, metadata])) as unknown as Awaited<ReturnType<typeof f.editor.describeDraft>>);
    const response = await f.request('named-query/editor/describe', draft);
    assert.equal(response.status, 413);
    assert.equal(response.body.errors[0].code, 'RESPONSE_LIMIT');
  });
  it('returns HTTP 200 with byte truncation for template amplification through the real executor', async () => {
    f.cursor.toArray.resolves([{ redboxOid: 'big', metadata: { payload: 'x'.repeat(600000), items: Array(1000).fill(0) } }]);
      for (const expression of [
        '{{#each record.metadata.items}}{{@root.record.metadata.payload}}{{/each}}',
        '{{#each record.metadata.items}}{{#each @root.record.metadata.items}}{{@root.record.metadata.payload}}{{/each}}{{/each}}',
        '{{#with record.metadata}}{{#each items}}{{@root.record.metadata.payload}}{{/each}}{{/with}}',
      ]) {

        const response = await f.request('named-query/editor/preview', {
          definition: { ...definition, resultObjectMapping: { expanded: expression } },
        });
        assert.equal(response.status, 200);
        const data = response.body.data;
        assert.deepEqual(data.records, []);
        assert.equal(data.truncated, true);
        assert.deepEqual(data.truncationReasons, ['bytes']);
        assert(Buffer.byteLength(JSON.stringify({ data })) <= NAMED_QUERY_PREVIEW_LIMITS.responseBytes);
      }

  });

  for (const code of ['INVALID_COLLECTION', 'INVALID_DEFINITION']) {
    it('serializes blocking diagnostics for ' + code, async () => {
      f.validate.restore();
      sinon.stub(f.editor, 'validateDraft').resolves({ valid: false, diagnostics: [{ code, severity: 'error' }] } as unknown as Awaited<ReturnType<typeof f.editor.validateDraft>>);
      const response = await f.request('named-query/editor/validate', draft);
      assert.equal(response.status, 200);
      assert.equal(response.body.data.diagnostics[0].code, code);
    });
  }
  it('maps guidance denial, missing saved query, size and timeout failures', async () => {
    f.preview.restore();
    f.report.restore();
    const preview = sinon.stub(f.editor, 'previewDraft');
    const describe = sinon.stub(f.reports, 'describeQuery');
    for (const [code, status] of [['FORBIDDEN', 403], ['QUERY_NOT_FOUND', 404], ['INPUT_LIMIT', 413], ['PREVIEW_TIMEOUT', 408]] as const) {
      preview.rejects(code === 'FORBIDDEN' ? new FieldDescriptionError(code) : new NamedQueryAssistanceError(code, status));
      describe.rejects(new NamedQueryAssistanceError(code, status));
      for (const result of [await f.request('named-query/editor/preview', draft), await f.request(reportPath)]) {
        assert.equal(result.status, status);
        assert.equal(result.body.errors[0].code, code);
      }
    }
    preview.rejects(new Error('PRIVATE SOURCE CONTENT'));
    describe.rejects(new Error('PRIVATE SOURCE CONTENT'));
    for (const result of [await f.request('named-query/editor/preview', draft), await f.request(reportPath)]) {
      assert.equal(result.status, 500);
      assert(!result.text.includes('PRIVATE'));
    }
  });
  it('returns the safe parameter diagnostic location through both API response versions', async () => {
    f.preview.restore();
    sinon.stub(f.editor, 'previewDraft').rejects(new GraphqlNamedQueryInputError('parameters.count'));
    for (const version of ['1.0', '2.0']) {
      const result = await f.request('named-query/editor/preview', { definition, parameters: { count: 'PRIVATE_INPUT' } },
        { 'x-redbox-api-version': version });
      assert.equal(result.status, 400);
      const response = result.body;
      if (version === '2.0') {
        assert.equal(response.meta.diagnostics[0].field, 'parameters.count');
        assert.equal(response.meta.diagnostics[0].code, 'INVALID_GRAPHQL_PARAMETER');
        assert.match(response.meta.diagnostics[0].reason, /declared input type/);
      } else {
        assert.equal(response.message, 'INVALID_GRAPHQL_PARAMETER');
        assert.match(response.details, /parameters.count: .*declared input type/);
      }
      assert.ok(!JSON.stringify(response).includes('PRIVATE_INPUT'));

    }
  });
  it('prepares only an authenticated explorer admin snapshot and returns safe no-store errors', async () => {
    const exploration = { version: 1, mode: 'graphql' };
    const prepare = f.preparePromotion;
    const request = (headers = {}) => f.request('named-query/editor/from-explorer', { exploration }, headers);
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.cache, 'no-store');
    assert.deepEqual(prepare.firstCall.args[0], exploration);
    assert.equal(prepare.firstCall.args[1].user.id, f.actor.id);
    assert.equal(prepare.firstCall.args[1].portal, 'portal');
    prepare.rejects(new NamedQueryAssistanceError('NAMED_QUERY_CREATE_FORBIDDEN', 403));
    assert.equal((await request()).status, 403);
    for (const [status, code] of [[503, 'GRAPHQL_DISABLED'], [503, 'UNAVAILABLE'], [503, 'QUERY_TIMEOUT'], [504, 'QUERY_TIMEOUT']] as const) {
      prepare.rejects(new SavedGridError(status, code));
      const result = await request();
      assert.equal(result.status, status);
      assert.equal(result.body.errors[0].code, code);
    }
    prepare.rejects(Object.assign(new TypeError('PRIVATE DOCUMENT/VALUES'), { code: 'PRIVATE CODE', name: 'PRIVATE CLASS' }));
    const failed = await request();
    assert.equal(failed.status, 500);
    assert.equal(failed.body.errors[0].code, 'PROMOTION_UNAVAILABLE');
    assert(!failed.text.includes('PRIVATE'));

    prepare.resetHistory();
    for (const headers of [{ stateless: '1' }, { 'skip-token': '1' }, { authorization: 'Bearer synthetic' }])
      assert.equal((await request(headers)).status, 403);
    sinon.assert.notCalled(prepare);
  });

  it('uses independent custom role and brand grants on query and report paths', async () => {
    const rules = new PathRules(async () => [
      { path: '/:branding/:portal/api/report-config(/*)', role: 'reports', branding: f.policy.brand, can_update: true },
      { path: '/:branding/:portal/api/named-query(/*)', role: 'queries', branding: f.policy.brand, can_update: true },
      { path: '/:branding/:portal/api/report-config(/*)', role: 'foreign', branding: { id: 'other', name: 'other' }, can_update: true },
    ]);
    await rules.loadRules();
    f.policy.getRulesFromPath.callsFake(rules.getRulesFromPath.bind(rules));
    f.policy.canRead.callsFake(rules.canRead.bind(rules));
    for (const role of ['reports', 'queries', 'foreign', 'unauthorized']) {
      f.actor.roles[0].id = role;
      f.actor.roles[0].name = 'Custom';
      for (const [path, body, grant] of [
        ['report-config/validate', { name: 'sample', title: 'Report', reportSource: 'database', databaseQuery: { queryName: 'example' }, filter: [], columns: [] }, 'reports'],
        ['report-config/preview', { name: 'sample', title: 'Report', reportSource: 'database', databaseQuery: { queryName: 'example' }, filter: [], columns: [] }, 'reports'],
        [reportPath, undefined, 'reports'],
        ['named-query/example/description', undefined, 'queries'],
        [fieldsPath, undefined, 'queries'],
        ['named-query/editor/validate', draft, 'queries'],
        ['named-query/editor/describe', draft, 'queries'],
        ['named-query/editor/preview', draft, 'queries'],
      ] as const) {
        const result = await f.request(path, body);
        assert.equal(result.status, role === grant ? 200 : 403, role + ' ' + path);
      }
    }
  });
  it('binds authentication, path checks and CSRF to assistance declarations', () => {
    for (const route of [...queryAssistanceRoutes, ...reportsApiRoutes.filter(r => ['previewConfig', 'validateConfig'].includes(r.action))]) {
      const chain = resolveEffectivePolicies(route, portalHttpPolicies());
      assert(chain.includes('iswebserviceauthenticated'));
      assert(chain.includes('checkauth'));
      assert(!chain.includes('emailtemplateadmin'));
      if (route.method === 'post') assert.equal(route.csrf, true);
    }
    assert(queryAssistanceRoutes.some(route => route.method === 'get' && route.action === 'describeQuery' &&
      route.path === '/:branding/:portal/api/report-config/named-query/:name/description'));
  });

  for (const action of ['previewDraft', 'createQuery', 'updateQuery'] as const)
    it(`${action} retains safe definition diagnostics through both API response versions`, async () => {
      const definition = {
        name: 'query-a',
        source: 'graphql',
        graphql: {
          document: 'query($count: Int) { records(recordType: "rdmp", first: $count) { nodes { oid } } }',
          variables: { count: { ownership: 'fixed', value: 'PRIVATE_INPUT' } },
          resultPath: ['records', 'nodes'],
        },
      };
      const schema = createRecordYoga([], { getRecord: async () => null, hasViewAccess: () => false }).schema;
      const validation = validateGraphqlNamedQuery(definition, schema).validation;
      assert.equal(validation.valid, false);
      const diagnostic = validation.diagnostics[0];
      assert.equal(diagnostic.code, 'INVALID_DEFAULT');
      const error = new GraphqlNamedQueryValidationError(validation.diagnostics);

      f.preview.restore();
      sinon.stub(f.editor, 'previewDraft').rejects(error);
      sinon.stub(f.queries, 'create').rejects(error);
      sinon.stub(f.queries, 'update').rejects(error);
      for (const version of ['1.0', '2.0']) {
        const headers = { 'x-redbox-api-version': version };
        const result = action === 'previewDraft'
          ? await f.request('named-query/editor/preview', { definition }, headers)
          : action === 'createQuery' ? await f.request('named-query', definition, headers)
          : await f.request('named-query/query-a', definition, headers, 'PUT');
        assert.equal(result.status, action === 'previewDraft' ? 422 : 400);
        const response = result.body;
          const expected = `${diagnostic.field}: ${diagnostic.reason}`;
          if (version === '2.0') {
            assert.deepEqual(response.meta.diagnostics, validation.diagnostics);
            assert.equal(response.errors[0].code, error.code);
            assert.equal(response.errors[0].detail, expected);
          } else {
            assert.equal(response.message, error.code);
            assert.equal(response.details, expected);
          }
          assert.ok(!JSON.stringify(response).includes('PRIVATE_INPUT'));

      }
    });
  it('bounds the definition diagnostic description independently of diagnostic count and text length', async () => {
    f.preview.restore();
    sinon.stub(f.editor, 'previewDraft').rejects(new GraphqlNamedQueryValidationError(
      Array.from({ length: 50 }, () => graphqlDiagnostic('INVALID_DEFAULT', 'graphql.' + 'x'.repeat(1000), 'Repair input. '.repeat(1000)))));
    const result = await f.request('named-query/editor/preview', draft, { 'x-redbox-api-version': '1.0' });
    assert.equal(result.status, 422);
    assert.match(result.body.details, /^graphql:/);
    assert.ok(result.body.details.length <= 770);
  });
});
