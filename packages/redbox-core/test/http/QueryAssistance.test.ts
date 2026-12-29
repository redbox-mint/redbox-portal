import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { buildSchema } from 'graphql';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpAuthentication } from '../../src/http/express/authentication';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { mountFormVocabularyRoutes, type FormVocabularyHttpInput } from '../../src/http/express/formVocabulary';
import { Services as Lookups } from '../../src/vocabulary/FormVocabulary';
import { HttpIdentity } from '../../src/http/express/identity';
import { httpBodyParser } from '../../src/http/express/middleware';
import { createHttpPolicies } from '../../src/http/express/policies';
import { assistanceParser, assistanceRequest, mountQueryAssistance, queryAssistanceRoutes } from '../../src/http/express/queryAssistance';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../src/http/express/queryReads';
import { mountQueryWriteRoutes, type QueryWriteHttpInput } from '../../src/http/express/queryWrites';
import { Services as Fields, FieldDescriptionError } from '../../src/queries/FieldDescriptions';
import { Services as Queries, type NamedQueriesInput } from '../../src/queries/NamedQueries';
import { Services as Editors } from '../../src/queries/NamedQueryEditor';
import { Services as Reports } from '../../src/queries/Reports';
import { RecordGraphqlDisabledError } from '../../src/record-graphql/RecordGraphql';
import { SavedGridError } from '../../src/queries/savedGrid';
import { GraphqlNamedQueryExecutionError } from '../../src/services/named-query/owned-execution';
import { GraphqlNamedQueryInputError } from '../../src/services/named-query/graphql-input';
import { graphqlDiagnostic, GraphqlNamedQueryValidationError } from '../../src/services/named-query/owned-validation';
import { GraphqlReportError } from '../../src/services/reports/owned';
import { NamedQueryAssistanceError, NamedQueryExecutionBudget } from '../../src/utilities/NamedQueryPreview';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { handlebarsInstance } from '@researchdatabox/sails-ng-common';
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
  const session = { portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 };
  const router = express.Router();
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
  mountQueryAssistance(router, shared);
  mountQueryReadRoutes(router, { ...shared, explorerSources: async (_scope: unknown, items: unknown[]) => items } as unknown as QueryReadHttpInput);
  mountQueryWriteRoutes(router, { ...shared, validationError: GraphqlNamedQueryValidationError,
    log: { error: sinon.spy() }, audit: sinon.stub().resolves() } as unknown as QueryWriteHttpInput);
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
  return { issuedToken: () => lastToken, request, lookup, reportPreview, policy, review, report, preview, describe, validate, hasCreateAccess, describeStage, getForm,
    graph, run, log, getType, collection, cursor, findByKey, reviseDefinition, saved, usage, editor, actor,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Owned named-query assistance', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => { await f.close(); });

  for (const version of ['1.0', '2.0']) {
    it('keeps all nine private operations scoped and separates explicit execution in ' + version, async () => {
      assert.equal(queryAssistanceRoutes.length, 9);
      const request = async (path: string, body?: unknown) => {
        const result = await f.request(path, body, { 'x-redbox-api-version': version });
        assert.equal(result.status, 200, path);
        assert.equal(result.cache, 'no-store');
        if (version === '2.0') assert.deepEqual(result.body.meta, {});
        return version === '2.0' ? result.body.data : result.body;
      };
      assert.match((await request('named-query/editor/graphql-schema')).sdl, /allowed/);
      const caller = f.graph.getReadSchema.firstCall.args[0];
      assert.equal(caller.brand.id, 'brand-1');
      assert.equal(caller.portal, 'portal');
      assert.equal(caller.user.username, 'alice');
      assert.deepEqual(caller.roles.map((role: { id: string }) => role.id), ['role']);
      const targets = await request('named-query/editor/schema-targets');
      assert.equal(targets.recordTypes.length, 1);
      assert.equal(targets.recordTypes[0].stages[0].id, 'draft');
      const fields = await request(fieldsPath);
      assert.equal(fields.completeness, 'partial');
      assert.match(JSON.stringify(fields.mappingFields), /record.metadata.title/);
      assert.equal(f.describeStage.firstCall.args[0].targetStep, 'draft');
      assert.equal((await request('named-query/editor/validate', { definition: null })).valid, false);
      assert.equal(f.validate.callCount, 1);
      await request('named-query/editor/describe', draft);
      assert.deepEqual(f.describe.firstCall.args[3], draft);
      await request('named-query/example/description?recordType=plan&stage=draft');
      assert.equal(f.findByKey.firstCall.args[0], 'brand-1_example');
      const report = await request(reportPath);
      assert.ok(report.templateContexts.display && report.templateContexts.csv);
      assert.deepEqual(f.report.firstCall.args.slice(3), ['a/b', 'metadata.title', true, draft.guidance]);
      const review = await request('named-query/example/review-update', draft);
      assert.ok(review.required && review.confirmation);
      assert.deepEqual(f.review.firstCall.args[2], definition);
      assert.equal(f.run.callCount + f.graph.execute.callCount + f.reviseDefinition.callCount, 0);
      const result = await request('named-query/editor/preview', draft);
      assert.equal(result.limits.rows, 100);
      assert.equal(f.run.callCount, 1);
      assert.equal(f.run.firstCall.args[2].id, 'brand-1');
      assert.equal(f.run.firstCall.args[4], 100);
      assert.ok(f.run.firstCall.args[6] instanceof NamedQueryExecutionBudget);
      assert.deepEqual(f.run.firstCall.args[1], draft.parameters);
      for (const read of [f.collection.countDocuments, f.collection.find]) {
        assert.equal(read.callCount, 1);
        assert.equal(read.firstCall.args[0]['metaMetadata.brandId'], 'brand-1');
        const { maxTimeMS } = read.firstCall.args[1];
        assert.ok(maxTimeMS > 0 && maxTimeMS <= 5000);
      }
      assert.equal(f.cursor.limit.firstCall.args[0], 100);
      const blocked = await request('named-query/editor/preview', { definition: { ...definition, expandRelations: true } });
      assert.equal(blocked.valid, false);
      assert.match(JSON.stringify(blocked.diagnostics), /PREVIEW_DEADLINE_UNSUPPORTED/);
      assert.equal(f.run.callCount, 1);
    });
  }

  it('keeps saved vocabulary schema drift private in both API versions', async () => {
    f.graph.getReadSchema.resolves(buildSchema(`
      type Query { records(filters: String!, first: Int, after: String): Page! }
      type Page { nodes: [Item!]!, hasNextPage: Boolean! }
      type Item { oid: ID!, title: String! }
    `));
    const body = { parameters: { search: 'plan' }, definition: { source: 'graphql', graphql: {
      document: 'query Q($search: String!, $first: Int, $after: String) { records(filters: $search, first: $first, after: $after) { nodes { oid title private_note } hasNextPage } }',
      variables: { search: { ownership: 'consumer', parameter: 'search', inputType: 'String!', required: true } },
      resultPath: ['records', 'nodes'], mappings: { oid: ['oid'], title: ['title'] },
      lookup: { mode: 'firstPage', collectionPath: ['records'], hasNextPagePath: ['records', 'hasNextPage'],
        firstVariable: 'first', afterVariable: 'after', searchParameter: 'search' },
    } } };
    f.findByKey.resolves({ key: f.saved.key, name: 'example', branding: f.saved.branding,
      source: 'graphql', graphql: JSON.stringify(body.definition.graphql) });
    const code = 'INVALID_GRAPHQL_NAMED_QUERY';
    for (const version of ['1.0', '2.0']) {
      const response = await f.lookup(version);
      assert.equal(response.status, 422);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('pragma'), 'no-cache');
      assert.equal(response.headers.get('expires'), '0');
      assert.deepEqual(await response.json(), version === '1.0'
        ? { message: code, details: '' }
        : { errors: [{ code, title: code }], meta: {} });
    }
    assert.ok(f.findByKey.alwaysCalledWithExactly('brand-1_example'));
    assert.equal(f.run.callCount, 2);
    for (const call of f.run.getCalls()) {
      await assert.rejects(call.returnValue, (error: unknown) => error instanceof GraphqlNamedQueryValidationError &&
        error.diagnostics.some(item => item.code === 'GRAPHQL_SCHEMA'));
    }
    assert.equal(f.graph.getReadSchema.callCount, 2);
    assert.equal(f.graph.execute.callCount, 0);
  });

  it('distinguishes identical codes on execution and untrusted lookup errors', async () => {
    const code = 'INVALID_GRAPHQL_NAMED_QUERY';
    f.findByKey.rejects(new GraphqlNamedQueryExecutionError(code, 422));
    for (const version of ['1.0', '2.0']) {
      const response = await f.lookup(version);
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), version === '1.0'
        ? { message: code }
        : { errors: [{ code, title: code, status: '422' }], meta: {} });
    }
    f.findByKey.rejects(Object.assign(new Error('PRIVATE_DATA'), { code, status: 422 }));
    const response = await f.lookup('2.0');
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      errors: [{ code: 'query-vocab-failed', title: 'query-vocab-failed', detail: 'Vocabulary lookup failed' }], meta: {},
    });
    assert.equal(f.run.callCount, 0);
  });

  it('executes only explicit first-page GraphQL preview and refuses partial data', async () => {
    f.graph.getReadSchema.resolves(buildSchema(`
      type Query { records(filters: String!, first: Int, after: String): Page! }
      type Page { nodes: [Item!]!, hasNextPage: Boolean! }
      type Item { oid: ID!, title: String! }
    `));
    const body = { parameters: { search: 'plan' }, definition: { source: 'graphql', graphql: {
      document: 'query Q($search: String!, $first: Int, $after: String) { records(filters: $search, first: $first, after: $after) { nodes { oid title } hasNextPage } }',
      variables: { search: { ownership: 'consumer', parameter: 'search', inputType: 'String!', required: true } },
      resultPath: ['records', 'nodes'], mappings: { oid: ['oid'], title: ['title'] },
      lookup: { mode: 'firstPage', collectionPath: ['records'], hasNextPagePath: ['records', 'hasNextPage'],
        firstVariable: 'first', afterVariable: 'after', searchParameter: 'search' },
    } } };
    const data = { records: { nodes: [], hasNextPage: false } };
    f.graph.execute.resolves({ status: 200, data: { data } });
    assert.equal((await f.request('named-query/editor/validate', body)).body.data.valid, true);
    assert.equal((await f.request('named-query/editor/describe', body)).status, 200);
    assert.equal(f.graph.execute.callCount, 0);
    const result = await f.request('named-query/editor/preview', body);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.limits.rows, 25);
    assert.equal(result.body.data.summary.numFound, null);
    const [caller, operation, deadline] = f.graph.execute.firstCall.args;
    assert.equal(caller.brand.id, 'brand-1');
    assert.equal(operation.variables.first, 25);
    assert.equal(operation.variables.after, null);
    assert.ok(Number.isFinite(deadline));
    f.graph.execute.resolves({ status: 200, data: { data, errors: [{ message: 'private-sample' }] } });
    const failed = await f.request('named-query/editor/preview', body);
    assert.equal(failed.status, 422);
    assert.doesNotMatch(failed.text, /private-sample|nodes/);
    assert.equal(f.graph.execute.callCount, 2);
    assert.equal(f.run.callCount, 0);
  });

  it('keeps collection and resource reads and leaves the explorer unmounted', async () => {
    assert.deepEqual((await f.request('named-query/collections')).body.data, ['record']);
    assert.equal(f.findByKey.callCount, 0);
    assert.equal((await f.request('named-query/editor')).status, 200);
    assert.equal(f.findByKey.firstCall.args[0], 'brand-1_editor');
    assert.equal((await f.request('named-query/editor/saved-queries')).status, 404);
  });

  it('requires each feature grant independently and never falls back after a denied field read', async () => {
    f.policy.getRulesFromPath.callsFake((path: string) => path.includes('/report-config/') ? [{ role: 'role' }] : null);
    assert.equal((await f.request(fieldsPath)).status, 403);
    assert.equal((await f.request(reportPath)).status, 200);
    f.policy.getRulesFromPath.callsFake((path: string) => path.includes('/named-query/editor/') ? [{ role: 'role' }] : null);
    assert.equal((await f.request(reportPath)).status, 403);
    assert.equal(f.report.callCount, 1);
    f.hasCreateAccess.resolves(false);
    assert.equal((await f.request(fieldsPath)).status, 403);
    assert.deepEqual((await f.request('named-query/editor/schema-targets')).body.data.recordTypes, []);
    f.hasCreateAccess.resolves(true);
    f.describeStage.resolves({ kind: 'unavailable', code: 'forbidden' });
    assert.equal((await f.request(fieldsPath)).status, 403);
    assert.equal(f.getForm.callCount, 0);
    f.policy.canRead.returns(false);
    assert.equal((await f.request('named-query/editor/graphql-schema')).status, 403);
    assert.equal(f.graph.getReadSchema.callCount, 0);
  });

  for (const action of ['validate', 'describe', 'preview'] as const) {
    it('keeps the same private refusal for CSRF, origin and policy on editor ' + action, async () => {
      const path = 'named-query/editor/' + action;
      const calls = () => f[action].callCount;
      const sameOrigin = { origin: 'https://portal.example' };
      assert.equal((await f.request(path, draft, sameOrigin)).status, 200);
      const token = f.issuedToken();
      assert.ok(token.length > 0);
      const missing = { ...sameOrigin, 'skip-token': '1' };
      const valid = { ...missing, 'x-csrf-token': token };
      const denied = async (headers: Record<string, string>) => {
        const before = calls();
        const result = await f.request(path, draft, headers);
        assert.equal(result.status, 403);
        assert.equal(result.cache, 'no-store');
        assert.deepEqual(result.body, {
          errors: [{ code: 'FORBIDDEN', title: 'FORBIDDEN', status: '403' }],
          meta: {},
        });
        assert.equal(calls(), before);
      };

      assert.equal(calls(), 1);
      await denied(missing);
      await denied({ ...missing, 'x-csrf-token': 'incorrect' });
      await denied({ ...valid, origin: 'https://other.example' });
      assert.equal((await f.request(path, draft, valid)).status, 200);
      assert.equal(calls(), 2);
      f.policy.canRead.returns(false);
      await denied(valid);
      f.policy.canRead.returns(true);
      assert.equal((await f.request(path, draft, valid)).status, 200);
      assert.equal(calls(), 3);
    });
  }

  it('enforces origin and session tokens and accepts only verified matching bearer identities', async () => {
    for (const path of ['named-query/example/review-update', 'named-query/editor/preview', 'named-query/editor/describe', 'named-query/editor/validate']) {
      assert.equal((await f.request(path, draft, { 'skip-token': '1' })).status, 403);
      assert.equal((await f.request(path, draft, { origin: 'https://other.example' })).status, 403);
    }
    assert.equal(f.review.callCount + f.preview.callCount + f.describe.callCount + f.validate.callCount, 0);
    const path = 'named-query/editor/validate';
    const bearer = { authorization: 'Bearer synthetic', 'skip-token': '1' };
    assert.equal((await f.request(path, draft, { ...bearer, stateless: '1' })).status, 200);
    assert.equal((await f.request(path, draft, bearer)).status, 200);
    assert.equal((await f.request(path, draft, { ...bearer, different: '1' })).status, 401);
    assert.equal((await f.request(path, draft, { ...bearer, origin: 'https://other.example' })).status, 403);
    assert.equal((await f.request(path, draft, { authorization: 'Bearer invalid' })).status, 401);
    assert.equal(f.validate.callCount, 2);
  });

  it('keeps review and report preview session-bound even with a verified bearer', async () => {
    const review = 'named-query/example/review-update';
    const preview = 'report-config/preview';
    const mixed = { authorization: 'Bearer synthetic', 'skip-token': '1' };
    const bearer = { ...mixed, stateless: '1' };
    const badOrigin = { origin: 'https://other.example' };
    const report = { name: 'sample', title: 'Sample', reportSource: 'database',
      databaseQuery: { queryName: 'example' }, filter: [], columns: [] };
    for (const [path, body] of [[review, draft], [preview, report]] as const) {
      for (const headers of [mixed, { ...mixed, 'x-csrf-token': 'incorrect' },
        { authorization: mixed.authorization, ...badOrigin }, { ...bearer, ...badOrigin }]) {
        assert.equal((await f.request(path, body, headers)).status, 403);
      }
    }
    assert.equal(f.review.callCount + f.run.callCount + f.findByKey.callCount, 0);
    for (const headers of [bearer, { authorization: mixed.authorization }]) {
      assert.equal((await f.request(review, draft, headers)).status, 200);
      const result = await f.request(preview, report, headers);
      assert.equal(result.status, 200);
      assert.equal(result.body.data.valid, true);
      assert.equal(result.body.data.success, true);
      assert.equal(result.body.data.deadlineEnforced, true);
      // An authenticated request must still pass report body validation.
      assert.equal((await f.request(preview, { name: 'missing-title' }, headers)).status, 400);
    }
    assert.equal(f.reportPreview.callCount, 2);
    for (const call of f.reportPreview.getCalls()) {
      assert.equal(call.args[3]?.graphqlCaller?.portal, 'portal');
      assert.equal(call.args[3]?.graphqlCaller?.user.username, f.actor.username);
    }
    assert.equal(f.preview.callCount, 2);
    assert.equal(f.collection.countDocuments.callCount, 2);
    assert.equal(f.collection.find.callCount, 2);
    assert.equal(f.review.callCount, 2);
    assert.equal(f.run.callCount, 2);
  });

  it('returns the comparison CSRF envelope before session mutations reach persistence', async () => {
    for (const [method, path] of [
      ['POST', 'named-query'], ['PUT', 'named-query/example'], ['DELETE', 'named-query/example'],
      ['POST', 'report-config'], ['PUT', 'report-config/example'], ['DELETE', 'report-config/example'],
    ]) {
      for (const authorization of ['', 'Bearer synthetic']) {
        const headers = { 'skip-token': '1', ...(authorization ? { authorization } : {}) };
        const response = await f.request(path, method === 'DELETE' ? undefined : definition, headers, method);
        assert.equal(response.status, 403);
        assert.deepEqual(response.body, { error: { code: 'CSRF_MISMATCH' } });
      }
    }
    assert.equal(f.findByKey.callCount + f.reviseDefinition.callCount, 0);
    const auth = { authorization: 'Bearer synthetic', stateless: '1', 'skip-token': '1' };
    const put = (headers: Record<string, string>) => f.request('named-query/example', definition, headers, 'PUT');
    assert.equal((await put({ ...auth, origin: 'https://other.example' })).status, 403);
    assert.equal((await put(auth)).status, 409);
    assert.equal(f.reviseDefinition.callCount, 0);
  });

  it('binds review to saved state, proposed changes and usage on the existing PUT', async () => {
    const result = await f.request('named-query/example/review-update', draft);
    const headers = { 'x-redbox-named-query-confirmation': result.body.data.confirmation };
    const put = (body: unknown, confirmation = headers) => f.request('named-query/example', body, confirmation, 'PUT');
    assert.equal((await f.request('named-query/example', definition, {}, 'PUT')).status, 409);
    assert.equal((await put({ ...definition, description: 'changed' })).status, 409);
    f.actor.username = 'another';
    assert.equal((await put(definition)).status, 409);
    f.actor.username = 'alice';
    f.saved.updatedAt++;
    assert.equal((await put(definition)).status, 409);
    f.saved.updatedAt--;
    f.usage.resolves({ example: [{ type: 'form', name: 'Plan', path: '/plan' }] });
    assert.equal((await put(definition)).status, 409);
    f.usage.resolves({});
    assert.equal(f.reviseDefinition.callCount, 0);
    assert.equal((await put(definition)).status, 200);
    assert.equal(f.reviseDefinition.callCount, 1);
    assert.equal(f.reviseDefinition.firstCall.args[0], 'brand-1_example');
  });

  it('bounds both sides and keeps failures independent of draft and internal text', async () => {
    const path = 'named-query/editor/preview';
    assert.equal((await f.request(path, { parameters: [] })).status, 400);
    assert.equal((await f.request(path, { definition: { text: 'a'.repeat(131072) } })).status, 413);
    assert.equal((await f.request(path, { definition: { keys: Array(4001).fill(0) } })).status, 413);
    assert.equal(f.preview.callCount, 0);
    const stub = sinon.stub(f.editor, 'graphqlSchema');
    stub.resolves({ sdl: 'a'.repeat(524288) });
    assert.equal((await f.request('named-query/editor/graphql-schema')).status, 413);
    for (const [error, status, code] of [
      [new RecordGraphqlDisabledError(), 503, 'GRAPHQL_DISABLED'],
      [new NamedQueryAssistanceError('PREVIEW_TIMEOUT', 408), 408, 'PREVIEW_TIMEOUT'],
      [new GraphqlNamedQueryExecutionError('UNAVAILABLE', 503), 503, 'UNAVAILABLE'],
      [new GraphqlNamedQueryInputError('parameters.value'), 400, 'INVALID_GRAPHQL_PARAMETER'],
      [new GraphqlNamedQueryValidationError([graphqlDiagnostic('INVALID', 'definition', 'Check the operation.')]), 422, 'INVALID_GRAPHQL_NAMED_QUERY'],
      [new Error('private-sample'), 500, 'ASSISTANCE_UNAVAILABLE'],
    ] as const) {
      stub.rejects(error);
      const response = await f.request('named-query/editor/graphql-schema');
      assert.equal(response.status, status);
      assert.equal(response.body.errors[0].code, code);
      assert.doesNotMatch(response.text, /private-sample/);
      if (status === 400 || status === 422) assert.equal(response.body.meta.diagnostics.length, 1);
    }
  });
});

describe('Named-query assistance response and preview boundaries', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => { await f.close(); });

  it('sizes only the negotiated diagnostics, including repeated detail and the complete v2 wrapper', async () => {
    const v1 = { 'x-redbox-api-version': '1.0' };
    const path = 'named-query/editor/graphql-schema';
    const large = new GraphqlNamedQueryValidationError(Array.from({ length: 50 }, () =>
      graphqlDiagnostic('INVALID_DEFAULT', 'graphql.' + 'x'.repeat(1000), 'Repair input. '.repeat(1000))));
    f.graph.getReadSchema.rejects(large);
    const legacy = await f.request(path, undefined, v1);
    assert.equal(legacy.status, 422);
    assert.match(legacy.body.details, /^graphql:/);
    assert.ok(legacy.body.details.length <= 770);
    assert.equal(legacy.body.meta, undefined);
    const overflow = await f.request(path);
    assert.equal(overflow.status, 413);
    assert.equal(overflow.body.errors[0].code, 'RESPONSE_LIMIT');
    assert.doesNotMatch(overflow.text, /Repair input/);
    f.findByKey.rejects(large);
    const review = await f.request('named-query/example/review-update', draft, v1);
    assert.equal(review.status, 400);
    assert.equal(review.body.details, legacy.body.details);
    f.graph.getReadSchema.rejects(new GraphqlNamedQueryInputError('parameters.name'));
    const input = await f.request(path, undefined, v1);
    assert.equal(input.status, 400);
    assert.match(input.body.details, /^parameters.name:/);

    const diagnostic = graphqlDiagnostic('INVALID_DEFAULT', 'graphql', 'x'.repeat(512));
    f.graph.getReadSchema.rejects(new GraphqlNamedQueryValidationError([diagnostic]));
    const initial = await f.request(path);
    assert.equal(initial.status, 422);
    assert.deepEqual(initial.body.meta.diagnostics, [diagnostic]);
    assert.equal(initial.body.errors[0].detail, 'graphql: ' + diagnostic.reason);
    // Padding beyond 512 characters grows only the metadata, one byte per ASCII character.
    diagnostic.reason += 'x'.repeat(524288 - Buffer.byteLength(initial.text));
    const exact = await f.request(path);
    assert.equal(exact.status, 422);
    assert.equal(Buffer.byteLength(exact.text), 524288);
    assert.equal(exact.body.meta.diagnostics[0].reason, diagnostic.reason);
    diagnostic.reason += 'x';
    const over = await f.request(path);
    assert.equal(over.status, 413);
    assert.equal(over.body.errors[0].code, 'RESPONSE_LIMIT');
  });

  for (const version of ['1.0', '2.0']) {
    it('distinguishes omitted, empty, selected and unknown workflow stages in ' + version, async () => {
      const headers = { 'x-redbox-api-version': version };
      const request = async (path: string) => {
        const response = await f.request(path, undefined, headers);
        assert.equal(response.status, 200);
        return version === '2.0' ? response.body.data : response.body;
      };
      const fields = 'named-query/editor/fields?collectionName=record&recordType=plan';
      const saved = 'named-query/example/description?recordType=plan';
      const report = 'report-config/named-query/example/description?recordType=plan';
      for (const suffix of ['&stage=', '&stage=unknown']) {
        const invalid = await f.request(fields + suffix, undefined, headers);
        assert.equal(invalid.status, 400);
        assert.equal(version === '2.0' ? invalid.body.errors[0].code : invalid.body.message, 'INVALID_SCHEMA_TARGET');
        if (suffix === '&stage=') assert.equal(f.getType.callCount, 0);
        assert.equal((await request(saved + suffix)).result.completeness, 'unavailable');
        assert.equal(f.hasCreateAccess.callCount + f.describeStage.callCount + f.getForm.callCount, 0);
      }
      for (const suffix of ['', '&stage=draft']) {
        assert.equal((await request(fields + suffix)).stage, 'draft');
        assert.equal((await request(saved + suffix)).result.completeness, 'partial');
        assert.equal((await request(report + suffix)).result.completeness, 'partial');
      }
      assert.equal((await request(report + '&stage=')).result.completeness, 'partial');
      assert.deepEqual(f.report.lastCall.args[6], { recordType: 'plan' });
      assert.equal((await request(report + '&stage=unknown')).result.completeness, 'unavailable');
      assert.equal(f.getForm.callCount, 0);
    });

    it('keeps real parameter and row helper exceptions out of logs and responses in ' + version, async () => {
      const shared = handlebarsInstance();
      const name = 'queryAssistancePrivateFailure';
      const previous = shared.helpers[name];
      const attempted: string[] = [];
      shared.registerHelper(name, (value: string) => {
        attempted.push(value);
        const error = new Error('private-message-' + value, { cause: new Error('private-cause') });
        error.name = 'PrivateHelperFailure';
        error.stack = 'private-stack-' + value;
        throw error;
      });
      try {
        f.cursor.toArray.resolves([{ redboxOid: 'example', metadata: { title: 'private-row' } }]);
        const parameter = { path: 'metadata.title', type: 'string', template: '{{queryAssistancePrivateFailure value}}' };
        const mapping = { title: '{{queryAssistancePrivateFailure record.metadata.title}}' };
        for (const change of [{ queryParams: { title: parameter } }, { resultObjectMapping: mapping }]) {
          const response = await f.request('named-query/editor/preview',
            { definition: { ...definition, ...change }, parameters: { title: 'private-parameter' } },
            { 'x-redbox-api-version': version });
          assert.equal(response.status, 500);
          assert.equal(version === '2.0' ? response.body.errors[0].code : response.body.message, 'ASSISTANCE_UNAVAILABLE');
          assert.doesNotMatch(response.text, /private-|PrivateHelperFailure|queryAssistancePrivateFailure/);
        }
        assert.deepEqual(attempted, ['private-parameter', 'private-row']);
        assert.equal(f.cursor.toArray.callCount, 1);
        assert.equal(f.log.error.callCount, 0);
        const logs = JSON.stringify(Object.values(f.log).map(spy => spy.args));
        assert.match(logs, /namedQueryTemplateOutcome/);
        assert.doesNotMatch(logs, /private-|PrivateHelperFailure|queryAssistancePrivateFailure/);
      } finally {
        if (previous) shared.registerHelper(name, previous);
        else shared.unregisterHelper(name);
      }
    });
  }
});
