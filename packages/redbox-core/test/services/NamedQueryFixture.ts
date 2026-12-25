import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpAuthentication } from '../../src/http/express/authentication';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { HttpIdentity } from '../../src/http/express/identity';
import { httpBodyParser } from '../../src/http/express/middleware';
import { createHttpPolicies } from '../../src/http/express/policies';
import { assistanceParser, assistanceRequest, mountQueryAssistance } from '../../src/http/express/queryAssistance';
import { mountQueryReadRoutes } from '../../src/http/express/queryReads';
import { mountQueryWriteRoutes } from '../../src/http/express/queryWrites';
import { FieldDescriptionError } from '../../src/queries/FieldDescriptions';
import { Services as QueryDomain } from '../../src/queries/NamedQueries';
import { Services as EditorDomain } from '../../src/queries/NamedQueryEditor';
import { Services as ReportDomain } from '../../src/queries/Reports';
import { RecordGraphqlDisabledError } from '../../src/record-graphql/RecordGraphql';
import { SavedGridError } from '../../src/queries/savedGrid';
import { GraphqlNamedQueryExecutionError } from '../../src/services/named-query/owned-execution';
import { graphqlDiagnostic, GraphqlNamedQueryValidationError } from '../../src/services/named-query/owned-validation';
import { GraphqlReportError } from '../../src/services/reports/owned';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import type { ReadCaller } from '../../src/record-graphql/read-record';
import { recordGraphql } from '../../src/config/recordGraphql.config';

export const graphDefaults = {
  getConfig: () => recordGraphql,
  getContributorRegistry: () => undefined,
  getContributorRegistrationIssues: () => [],
  getCandidates: async () => [],
  getReusableDefinitions: () => ({}),
  getRecord: async () => null,
  hasViewAccess: () => false,
  getGridEnvironment: async (): Promise<never> => { throw new Error('Unexpected grid access'); },
};

export async function queryResponse(fx: ReturnType<typeof queryFixture>, action: string, version: string,
  body: unknown, caller?: ReadCaller) {
  const policy = httpPolicyFixture();
  const brand = caller?.brand ?? policy.brand;
  const portal = caller?.portal ?? 'portal';
  const actor = { ...policy.actor, id: String(caller?.user.id ?? policy.actor.id), username: String(caller?.user.username ?? policy.actor.username),
    roles: [{ id: 'role', name: 'Admin', brandId: brand.id }] };
  policy.getBrand.resolves(brand);
  policy.getRulesFromPath.returns([{ role: 'role' }]);
  const identity = sinon.createStubInstance(HttpIdentity);
  identity.bearer.resolves(false);
  const auth = createHttpAuthentication(identity);
  const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: token => identity.bearer(token) });
  const router = express.Router();
  router.use(assistanceParser);
  const ordinary = httpBodyParser();
  router.use((req, res, next) => {
    Reflect.set(req, 'session', { branding: brand.name, portal, passport: { user: actor.id }, authenticationVersion: 6 });
    Reflect.set(req, 'user', actor);
    Reflect.set(req, 'isAuthenticated', () => true);
    req.headers['x-csrf-token'] = csrf.generateToken(req);
    if (req.method === 'GET' && body) req.body = body;
    if (assistanceRequest(req)) return next();
    ordinary(req, res, next);
  });
  const queries = Object.assign(new QueryDomain.NamedQueryService(fx.queries), fx.bindings.NamedQueryService);
  const editor = Object.assign(new EditorDomain.NamedQueryEditor(fx.editor), fx.bindings.NamedQueryEditorService);
  const reports = new ReportDomain.Reports(fx.reports);
  const shared = {
    csrf, pathRules: policy.input.pathRules,
    policies: createHttpPolicies({ ...policy.input, portals: [portal], authenticate: auth.authenticate }),
    policyConfiguration: portalHttpPolicies(), editor, queries, reports, graphqlDiagnostic,
    queryErrors: { validation: GraphqlNamedQueryValidationError, execution: GraphqlNamedQueryExecutionError },
    fieldDescriptionError: FieldDescriptionError, savedGridError: SavedGridError,
    graphqlDisabled: RecordGraphqlDisabledError, graphqlReportError: GraphqlReportError, reportConfigError: ReportDomain.ReportConfigServiceError,
  };
  mountQueryAssistance(router, shared);
  mountQueryWriteRoutes(router, { ...shared, validationError: GraphqlNamedQueryValidationError,
    canCreate: () => true, log: fx.app().log, audit: sinon.stub().resolves() });
  mountQueryReadRoutes(router, { ...shared, explorerSources: sinon.stub(), returnFields: [],
    harvest: { listRuns: sinon.stub(), getRun: sinon.stub(), runExists: sinon.stub(), listRunEvents: sinon.stub(),
      getStatistics: sinon.stub(), listRunChunks: sinon.stub() },
    siem: { queryEvents: sinon.stub(), getDeliveryStatus: sinon.stub() }, siemConfig: sinon.stub(),
    audit: { audit: sinon.stub(), permissions: sinon.stub(), integrationAudit: sinon.stub(),
      integrationStatus: sinon.stub(), integrationLog: sinon.stub() },
    search: { searchFuzzy: sinon.stub() }, recordTypes: { get: sinon.stub() },
  });
  const csv = action === 'downloadCSV';
  const path = csv ? 'admin/downloadReportCSV?name=report' : 'api/named-query' +
    (action === 'previewDraft' ? '/editor/preview' : action === 'updateQuery' ? '/safe' : '');
  const server = express().use(router).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const response = await fetch(`http://127.0.0.1:${address.port}/${brand.name}/${portal}/${path}`, {
      method: csv ? 'GET' : action === 'updateQuery' ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json', 'x-redbox-api-version': version },
      body: csv ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers,
      body: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  }
}

import { createDomainFixture, installRepositoryFixtures, restoreRepositoryFixtures } from './testHelper';
import type { NamedQueriesInput } from '../../src/queries/NamedQueries';
import type { ReportsInput } from '../../src/queries/Reports';
import type { Services as Editor } from '../../src/queries/NamedQueryEditor';
import { getReferenceRepositories, getIdentityRepositories, getConfigurationRepositories, mongoDatabase } from '../../src/persistence/runtime';
import { executeNamedQuery, namedQueryTarget } from '../../src/persistence/reference/NamedQueryExecution';
import { savedGridRepository } from '../../src/queries/savedGrid';
import type { SavedGridPorts } from '../../src/queries/SavedGrids';

type EditorInput = ConstructorParameters<typeof Editor.NamedQueryEditor>[0];
type Bindings = {
  NamedQueryService: ReportsInput['namedQueries'] & EditorInput['queries'];
  NamedQueryEditorService: ReportsInput['editor'];
  RecordGraphqlService: EditorInput['graph'] & NamedQueriesInput['graphql'] & NonNullable<ReturnType<SavedGridPorts['graph']>>;
  AppConfigService: NamedQueriesInput['appConfig'];
  BrandingService: { getFullPath: ReportsInput['portalUrl']; getBrand?(name: string): import('../../src/model').BrandingModel };
  FormsService: SavedGridPorts['forms'];
  WorkflowStepsService: SavedGridPorts['workflows'];
  RecordTypesService: SavedGridPorts['types'];
};

export function queryOwner<T extends object = Record<never, never>>(overrides?: T) {
  const { config, log } = createDomainFixture();
  const owner = Object.assign({ config, log, services: {}, models: {} }, overrides);
  const bootstrap: { bootstrapDataPath?: string } = {};
  return Object.assign(owner, { config: { ...config, bootstrap, ...owner.config } });
}

export function queryFixture() {
  const bindings: Partial<Bindings> = {};
  let current: import('../../src/persistence/owner').PersistenceOwner & {
    config: NamedQueriesInput['config'] & ReportsInput['config'];
    log: NamedQueriesInput['log'];
    models: object;
    services: object;
  } = queryOwner();
  const app = () => current;
  function setup(owner: typeof current = queryOwner()) {
    current = owner;
    installRepositoryFixtures();
  }
  function cleanup() {
    restoreRepositoryFixtures();
    current = queryOwner();
    for (const key of Object.keys(bindings)) Reflect.deleteProperty(bindings, key);
  }
  const queries: NamedQueriesInput = {
    get log() { return current.log; },
    get config() { return current.config; },
    get references() { return getReferenceRepositories(current); },
    get queries() { return this.references.namedQueries; },
    get identities() { return getIdentityRepositories(current); },
    get dashboards() { return getConfigurationRepositories(current).dashboards; },
    get graphql() { return bindings.RecordGraphqlService!; },
    get graphExecution() { return bindings.RecordGraphqlService; },
    get appConfig() { return bindings.AppConfigService!; },
    get records() { return Reflect.get(current.services, 'recordsservice'); },
    recordTypeSummary: (brand, type) => Reflect.get(current.services, 'recordsservice').getRecordTypeSummary(brand, type),
    target: name => namedQueryTarget(current, name),
    execute: (request, count) => executeNamedQuery(current, request, count),
    savedGrids: () => savedGridRepository(current),
    async readRecords<T>(read: ((collection: Parameters<Parameters<NamedQueriesInput['readRecords']>[0]>[0]) => Promise<T>)) {
      const model = Reflect.get(current.models, 'record');
      if (model?.native) {
        return new Promise<T>((resolve, reject) => model.native((error: unknown, collection: Parameters<typeof read>[0]) =>
          error ? reject(error) : resolve(read(collection))));
      }
      return read((await mongoDatabase(current, 'redboxStorage')).collection('record'));
    },
  };
  const editor: EditorInput = {
    get queries() { return bindings.NamedQueryService!; },
    get graph() { return bindings.RecordGraphqlService!; },
    get fields() { return Reflect.get(current.services, 'fielddescriptionsservice'); },
  };
  const reports: ReportsInput = {
    get reports() { return queries.references.reports; },
    get config() { return current.config; },
    get log() { return current.log; },
    get graphExecution() { return bindings.RecordGraphqlService; },
    get namedQueries() { return bindings.NamedQueryService!; },
    get editor() { return bindings.NamedQueryEditorService!; },
    get search() { return Reflect.get(current.services, 'solrsearchservice'); },
    portalUrl: req => bindings.BrandingService!.getFullPath(req),
  };
  const grids: SavedGridPorts = {
    repository: () => savedGridRepository(current),
    graph: () => bindings.RecordGraphqlService,
    get types() { return bindings.RecordTypesService!; },
    get workflows() { return bindings.WorkflowStepsService!; },
    get forms() { return bindings.FormsService!; },
  };
  return { app, setup, cleanup, bindings, queries, editor, reports, grids };
}
