import { BrandingModel } from '../../../src/model/storage/BrandingModel';
import { browserOnly, family, faultCase, intercept, mutationDomains, jobId, partyRequest, csv,
  documentBody, documentText, downloadText, successStatus } from './mutationDomains';
import type { ConfiguredAction } from '../../../src/http/actions/configuredActions';
import { HarvestRunServiceError } from '../../../src/HarvestRunService';
import { Services as Reports } from '../../../src/queries/Reports';
import { Services as Dashboard } from '../../../src/dashboards/DashboardConfig';
import {
  wire,
  session,
  seedMutationState,
  settleMutationWork,
  mutationJobs as jobs,
  type Fixture,
  type Wire,
  normalizeMutation as normalize,
  dashboardMutationPayload,
  mutationCollections as collections,
} from './mutationDifferentialSupport';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { ObjectId, type Document } from 'mongodb';
import sinon from 'sinon';
import { mutationDeclarations, recordMutationRoutes, harvestMutationRoutes, configurationWriteRoutes, queryWriteRoutes } from '../../../src/http/mutationRoutes';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes';
import { recordQueryReadDeclarations } from '../../../src/http/readRoutes';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { formatRecordEntityTag } from '../../../src/RecordEntityTag';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture';
import { retainedMutationExpress } from './retainedMutationExpress';

type Route = (typeof mutationDeclarations)[number];
assert.equal(mutationDeclarations.length, 85);
assert.equal(mutationDeclarations.filter(r => r.controller === 'webservice/RecordController' && r.action === 'updateMeta').length, 1);
assert.equal(new Set(mutationDeclarations.map(r => r.method + ' ' + r.path)).size, 85);
const routes = mutationDeclarations.filter(
  route =>
    process.env.FM027_BODY_SWEEP ||
    !(route.controller === 'webservice/RecordController' && route.action === 'updateMeta')
);
const modes = ['retained', 'express', 'fastify'] as const;
const scope = [...referenceReadDeclarations, ...recordQueryReadDeclarations, ...mutationDeclarations];
const scenarios = [
  'body-empty',
  'body-absent',
  'body-object',
  'success',
  'session',
  'bearer-only',
  'anonymous',
  'invalid-bearer',
  'reader',
  'foreign-role',
  'foreign-brand',
  'unknown-brand',
  'no-csrf',
  'bad-csrf',
  'foreign-origin',
  'array-body',
  'invalid-body',
  'invalid-parameter',
  'nested-query',
  'duplicate-query',
  'parser-before-auth',
  'missing-actor',
  'domain-failure',
  'safe-version',
  'version-toString',
  'schema-conflict',
  'invalid-if-match',
  'stale-if-match',
  'missing-object',
  'private-object',
  'foreign-object',
  'array-version',
  'mixed-version',
  'header-version-priority',
  'typed-denial',
  'typed-missing',
  'serialization-failure',
  'invalid-body-anonymous',
  'invalid-body-brand',
  'invalid-body-csrf',
  'invalid-body-missing-actor',
] as const;
type Scenario = (typeof scenarios)[number];
const cases: { key: string; route: Route; scenario: Scenario; version: string; reduced: boolean }[] = [];
for (const reduced of [false, true])
  for (const route of routes)
    for (const version of ['1.0', '2.0'])
      for (const scenario of reduced ? (['anonymous', 'missing-actor', 'reader', 'invalid-body'] as const) : scenarios)
        if (
          (!scenario.startsWith('body-') || ['post', 'put'].includes(route.method)) &&
          (!process.env.FM026_SCENARIOS || process.env.FM026_SCENARIOS.split(',').includes(scenario))
        )
          cases.push({
            key: `${reduced ? 'reduced' : 'default'} ${route.method} ${route.path} ${version} ${scenario}`,
            route,
            scenario,
            version,
            reduced,
          });
type Observation = { wire: Wire; state: Record<string, unknown[]>; calls: unknown[] };
const observations = new Map<string, Observation[]>();

// Report only schema labels. Never attach the assertion's raw actual/expected objects.
function divergence(host: string, actual: Observation, expected: Observation): string[] {
  try {
    assert.deepEqual(actual, expected);
    return [];
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error;
  }
  const groups: string[] = [];
  for (const key of ['status', 'text', 'aborted'] as const)
    if (!isDeepStrictEqual(actual.wire[key], expected.wire[key])) groups.push('wire.' + key);
  const left = actual.wire.headers, right = expected.wire.headers;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)]))
    if (Object.hasOwn(left, key) !== Object.hasOwn(right, key) || !isDeepStrictEqual(left[key], right[key]))
      groups.push('header.' + key);
  if (!isDeepStrictEqual(actual.calls, expected.calls)) groups.push('calls');
  const fields = ['_id', 'brandId', 'branding', 'action', 'eventType', 'source', 'category', 'userId',
    'username', 'additionalContext', 'additionalAttributes', 'requestContext', 'name', 'data', 'failReason',
    'metadata', 'metaMetadata', 'authorization', 'workflow', 'revision', 'incarnationId', 'referenceKey',
    'digest', 'status', 'createdAt', 'updatedAt', 'timestamp'];
  for (const collection of [...collections, 'partyTickets', 'jobs']) {
    const a = actual.state[collection], b = expected.state[collection];
    if (isDeepStrictEqual(a, b)) continue;
    const changed = new Set<string>();
    if (a?.length !== b?.length) changed.add('count');
    if (a && b) for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const x = a[i], y = b[i];
      if (!x || !y || typeof x !== 'object' || typeof y !== 'object') continue;
      for (const field of fields)
        if (!isDeepStrictEqual(Reflect.get(x, field), Reflect.get(y, field))) changed.add(field);
    }
    groups.push('state.' + collection + '.' + ([...changed].join(',') || 'other'));
  }
  return [host + ' ' + (groups.join(' ') || 'shape')];
}

function definitionTarget(route: Route) {
  return route.action === 'deleteQuery' ? 'removable' : 'definition';
}

function endpoint(route: Route, scenario: Scenario) {
  const replacements: Record<string, string> = {
    branding:
      scenario === 'foreign-brand'
        ? 'other'
        : scenario === 'unknown-brand' || scenario === 'invalid-body-brand'
          ? 'missing'
          : 'default',
    portal: 'rdmp',
    recordType: 'dataRecord',
    oid: route.action.includes('Deleted') || route.action === 'restoreRecord' ? 'deleted-record' : 'reference-record',
    targetStep: 'published',
    appConfigId: 'systemMessage',
    locale: 'en',
    namespace: route.action.includes('Entry') || route.action === 'deleteEntry' ? 'translation' : 'owned',
    recordTypeName: 'dataRecord',
    stage: 'draft',
    view: 'referenceView',
    step: 'draft',
    workflowStage: 'draft',
    viewName: 'referenceView',
    stepName: 'draft',
    id: scenario === 'missing-object' ? '22222222-2222-4222-8222-222222222222' : jobId,
    documentId: 'document-1',
    name: definitionTarget(route),
    action: scenario === 'typed-missing' ? 'missing' : 'owned',
  };
  if (scenario === 'invalid-parameter')
    for (const key of ['recordType', 'oid', 'appConfigId', 'locale', 'name', 'id', 'documentId']) replacements[key] = 'bad%00parameter';
  if (scenario === 'missing-object') replacements.oid = 'missing-record';
  if (scenario === 'private-object') replacements.oid = 'private-record';
  if (scenario === 'foreign-object') replacements.oid = 'foreign-record';
  return route.path
    .replace(':key*', '*key')
    .replace(/:([A-Za-z]+)/g, (_match, key) => replacements[key] ?? 'missing')
    .replace('*key', 'owned%2Fkey');
}
async function payload(f: Fixture, route: Route): Promise<unknown> {
  const action = route.action;
  if (action === 'launch') return { bindingKey: 'fixture-run', sourceOid: 'reference-record' };
  if (action === 'execute') return { answers: [], targetForm: { recordType: 'dataRecord', mode: 'create' }, targetDraft: {} };
  if (action === 'commit') return { targetOid: 'reference-record', candidateDigest: 'a'.repeat(64),
    appliedFieldIds: ['title'], reviewedFieldIds: ['title'] };
  if (action === 'createJob') return { format: 'csv', recType: 'dataRecord' };
  if (action === 'inspect') return { csv };
  if (action === 'preview') return partyRequest;
  if (action === 'apply') return { ...partyRequest, token: jobId };
  if (action === 'resolveRelatedMetadata') return { oid: 'reference-record', relations: ['owned'] };
  if (action === 'bulkDeletedRecords') {
    const row = await f.data.records.get().getDeletedRecordMeta('deleted-record', Object.assign(new BrandingModel(), f.brand));
    assert(row && row.revision !== undefined);
    return { action: 'restore', items: [{ oid: 'deleted-record', entityTag: formatRecordEntityTag('deleted-record', row.revision) }] };
  }
  if (family(route) === 'assistance') return route.method === 'post' ? {
    definition: { name: 'definition', collectionName: 'record', brandIdFieldPath: 'metaMetadata.brandId',
      resultObjectMapping: {}, mongoQuery: {}, queryParams: {} },
  } : {};
  if (action === 'saveAppConfig') return { enabled: true, message: 'Mutation λ' };
  if (['setEntry', 'setEntryApp'].includes(action)) return { value: 'Mutation λ', category: 'test' };
  if (['setBundle', 'setBundleApp'].includes(action))
    return { data: { value: 'Mutation λ' }, splitToEntries: true, overwriteEntries: true };
  if (action === 'updateBundleEnabled') return { enabled: false };
  if (route.controller.includes('DashboardConfigController')) return dashboardMutationPayload(f, action);
  if (action.endsWith('Query'))
    return {
      name: action === 'createQuery' ? 'createdDefinition' : definitionTarget(route),
      collectionName: 'record',
      brandIdFieldPath: 'metaMetadata.brandId',
      resultObjectMapping: {},
      mongoQuery: {},
      queryParams: {},
    };
  if (['createConfig', 'updateConfig'].includes(action))
    return {
      name: action === 'createConfig' ? 'createdDefinition' : 'definition',
      title: 'Mutation',
      reportSource: 'database',
      databaseQuery: { queryName: 'definition' },
      solrQuery: null,
      filter: [],
      columns: [],
    };
  if (action === 'create')
    return route.controller === 'RecordController' ? { title: 'Mutation' } : { metadata: { title: 'Mutation' } };
  if (action === 'update') return { title: 'Mutation' };
  if (action === 'updateObjectMeta') return { ...(await f.data.storage().getMeta('reference-record')).metaMetadata };
  if (/(User|Role)(Edit|View)$/.test(action))
    return { users: ['reader'], roles: ['Researcher'], pendingUsers: ['pending@example.invalid'] };
  if (action === 'harvest')
    return {
      sourceRunId: 'fm026-run',
      sourceName: 'fm026',
      chunk: { index: 0 },
      records: [{ harvestId: 'fm026-harvest', operation: 'create', recordRequest: { metadata: { title: 'Harvest' } } }],
    };
  if (action === 'legacyHarvest')
    return { records: [{ harvest_id: 'fm026-legacy', metadata: { data: { title: 'Legacy' } } }] };
  return {};
}
function fault(f: Fixture, route: Route, scenario: Scenario) {
  const a = route.action;
  if (a === 'retiredOperation') return undefined;
  if (route.controller === 'ActionController') return undefined;
  const configuration = configurationWriteRoutes.some(r => r.controller === route.controller && r.action === a);
  const query = queryWriteRoutes.some(r => r.controller === route.controller && r.action === a);
  assert(configuration || query || [...recordMutationRoutes, ...harvestMutationRoutes].some(
    r => r.controller === route.controller && r.action === a), 'Unclassified mutation ' + a);
  const domain = configuration
    ? route.controller.includes('Dashboard')
      ? f.data.reference.dashboardConfig.get()
      : route.controller.includes('Translation')
        ? f.data.reference.entries.get()
        : f.data.reference.appConfigs.get()
    : query
      ? a.endsWith('Query')
        ? f.data.reference.queries.get()
        : f.data.reference.reports.get()
      : a === 'harvest' || a === 'legacyHarvest'
        ? f.data.harvest.get()
        : f.data.records.get();
  const methods: Record<string, string> = {
    saveAppConfig: 'createOrUpdateConfig',
    resetAppConfig: 'resetConfigOverride',
    setEntryApp: 'setEntry',
    setBundleApp: 'setBundle',
    saveWorkflowTarget: 'saveTargetSettings',
    saveViewTarget: 'saveTargetSettings',
    validateSettings: 'validateTargetSettings',
    harvest: 'submitChunk',
    legacyHarvest: 'submitLegacyRecords',
    update: 'updateMeta',
    stepTo: 'updateMeta',
    transitionWorkflow: 'updateMeta',
    delete: 'delete',
    deleteRecord: 'delete',
    updateObjectMeta: 'updateMeta',
    createQuery: 'create',
    updateQuery: 'update',
    deleteQuery: 'delete',
  };
  const method = methods[a] ?? (/^(add|remove)/.test(a) ? 'updateMeta' : a);
  assert.equal(typeof Reflect.get(domain, method), 'function', a + ' fault seam');
  const stub = {
    resolves: (value: unknown) => intercept(domain, method, async () => value),
    rejects: (error: Error) => intercept(domain, method, async () => { throw error; }),
  };
  if (scenario === 'serialization-failure')
    return stub.resolves({
      toJSON() {
        throw new Error('private-backend-password-token-marker');
      },
    });
  const status = scenario === 'typed-denial' ? 403 : 404;
  if (scenario === 'typed-denial' || scenario === 'typed-missing') {
    if (query && !a.endsWith('Query'))
      return stub.rejects(new Reports.ReportConfigServiceError(status, 'Typed domain refusal'));
    if (a === 'harvest' || a === 'legacyHarvest')
      return stub.rejects(new HarvestRunServiceError('Typed domain refusal', status));
    if (configuration && route.controller.includes('Dashboard'))
      return stub.rejects(
        new Dashboard.DashboardConfigError(
          scenario === 'typed-denial' ? 'stale-revision' : 'target-not-found',
          'Typed domain refusal'
        )
      );
  }
  return stub.rejects(new Error('private-backend-password-token-marker'));
}

describe('FM-026 retained production mutation raw-HTTP differential', function () {
  this.timeout(2400000);
  before(async () => {
    const retained = await retainedMutationExpress();
    const domains = mutationDomains();
    try {
      for (const reduced of [false, true])
        for (const mode of modes) {
          if (!cases.some(test => test.reduced === reduced)) continue;
          const policies = portalHttpPolicies();
          if (reduced)
            for (const controller of new Set(routes.map(route => route.controller)))
              policies[controller] = ['noCache', 'brandingAndPortal'];
          const action: ConfiguredAction = { authorize: async () => true, execute: async () => ({ accepted: true }) };
          const f = await referenceProductionFixture(
            mode === 'fastify',
            policies,
            mode === 'retained' ? retained.install : undefined,
            { declarations: scope, actions: { owned: action } }
          );
          try {
            const login = await session(f);
            const reader = await session(f, 'reader');
            const foreign = await session(f, 'foreign', 'other');
            await seedMutationState(f, login, true);
            assert.equal(await f.client.db().collection('cacheentry').countDocuments({ name: /^party-import:/ }), 0);
            const baseline = new Map<string, Document[]>();
            for (const name of [...collections, 'user', 'referenceSessions'])
              baseline.set(name, await f.client.db().collection(name).find({}).toArray());
            let observed = 0;
            for (const test of cases.filter(c => c.reduced === reduced)) {
              for (const [name, rows] of baseline) {
                await f.client.db().collection(name).deleteMany({});
                if (rows.length) await f.client.db().collection(name).insertMany(rows);
              }
              await f.client.db().collection('agendaJobs').deleteMany({ name: jobs });
              await f.data.reference.appConfigs.get().bootstrap();
              const { route, scenario, version } = test;
              let body = await payload(f, route),
                query = route.action === 'getResolved' ? '?relations=owned' :
                  route.action === 'describeFields' ? '?collectionName=record&recordType=dataRecord' :
                  route.action === 'describeQuery' ? '?property=title' : '';
              if (route.action === 'apply' && !reduced) {
                const preview = await wire(f.url + '/default/rdmp/admin/parties/import/preview', 'POST',
                  { ...login, Origin: referenceOrigin, 'Content-Type': 'application/json', 'X-ReDBox-Api-Version': '2.0' },
                  JSON.stringify(partyRequest));
                assert.equal(preview.status, 200, preview.text);
                body = { ...partyRequest, token: JSON.parse(preview.text).data.token };
              }
              if (route.action === 'resolveRelatedMetadata' && ['missing-object', 'private-object', 'foreign-object'].includes(scenario))
                body = { oid: scenario.replace('-object', '-record'), relations: ['owned'] };
              const headers: Record<string, string> = {
                ...login,
                Authorization: 'Bearer pilot-api-token',
                Origin: referenceOrigin,
                'Content-Type': 'application/json',
                'X-ReDBox-Api-Version': version,
                'X-ReDBox-Save-Request-Id': 'fm026-request',
              };
              if (['session', 'missing-actor', 'invalid-body-missing-actor'].includes(scenario))
                delete headers.Authorization;
              if (
                scenario === 'bearer-only' ||
                scenario === 'anonymous' ||
                scenario === 'parser-before-auth' ||
                scenario === 'invalid-body-anonymous'
              ) {
                delete headers.Cookie;
                delete headers['X-CSRF-Token'];
              }
              if (
                scenario === 'anonymous' ||
                scenario === 'parser-before-auth' ||
                scenario === 'invalid-body-anonymous'
              )
                delete headers.Authorization;
              if (scenario === 'invalid-bearer') headers.Authorization = 'Bearer invalid';
              if (scenario === 'reader' || scenario === 'private-object') headers.Authorization = 'Bearer reader-token';
              if (scenario === 'foreign-role') headers.Authorization = 'Bearer foreign-token';
              if (browserOnly(route) && !['bearer-only', 'invalid-bearer'].includes(scenario)) {
                delete headers.Authorization;
                if (scenario === 'reader' || scenario === 'private-object') Object.assign(headers, reader);
                if (scenario === 'foreign-role') Object.assign(headers, foreign);
              }
              if (scenario === 'missing-actor' || scenario === 'invalid-body-missing-actor')
                assert.equal(
                  (
                    await f.client
                      .db()
                      .collection('user')
                      .deleteOne({ _id: new ObjectId('000000000000000000000015') })
                  ).deletedCount,
                  1
                );
              if (scenario === 'no-csrf') {
                delete headers['X-CSRF-Token'];
                delete headers.Authorization;
              }
              if (scenario === 'bad-csrf' || scenario === 'invalid-body-csrf') {
                headers['X-CSRF-Token'] = 'wrong';
                delete headers.Authorization;
              }
              if (scenario === 'foreign-origin') headers.Origin = 'https://foreign.invalid';
              if (scenario === 'array-body') body = [];
              if (scenario === 'invalid-body' || scenario.startsWith('invalid-body-'))
                body = { settings: false, value: 1, metadata: [], name: '__proto__', users: 42 };
              if (scenario === 'nested-query')
                query = '?targetStep[bad]=x&merge[bad]=x&operation[bad]=x&enabled[bad]=x&splitToEntries[bad]=x';
              if (scenario === 'duplicate-query')
                query = '?targetStep=draft&targetStep=published&merge=true&merge=false&operation=x&operation=y';
              if (scenario === 'safe-version' || scenario === 'version-toString') {
                delete headers['X-ReDBox-Api-Version'];
                query = scenario === 'safe-version' ? '?apiVersion[unknown]=invalid' : '?apiVersion[toString]=bad';
              }
              if (scenario === 'array-version') {
                delete headers['X-ReDBox-Api-Version'];
                query = '?apiVersion=1.0&apiVersion=2.0';
              }
              if (scenario === 'mixed-version') {
                delete headers['X-ReDBox-Api-Version'];
                query = '?apiVersion=2.0&apiVersion[unknown]=x';
              }
              if (scenario === 'header-version-priority') query = '?apiVersion=1.0&version=1.0';
              if (scenario === 'schema-conflict')
                headers['X-ReDBox-Record-Schema-If-Match'] = '"' + 'a'.repeat(64) + '"';
              if (scenario === 'invalid-if-match') headers['If-Match'] = 'invalid';
              if (scenario === 'stale-if-match') headers['If-Match'] = formatRecordEntityTag('reference-record', 0);
              const normalInput = !scenario.startsWith('body-') && !scenario.startsWith('invalid-body') &&
                scenario !== 'array-body' && scenario !== 'parser-before-auth';
              const upload = normalInput && route.action === 'addDocument';
              const empty = normalInput && (route.method === 'get' ||
                (route.method === 'delete' && !!family(route)));
              if (empty) delete headers['Content-Type'];
              if (upload) headers['Content-Type'] = 'multipart/form-data; boundary=fm026';
              const probe = domains.start(f, route, scenario);
              const stub = !probe && faultCase(scenario) ? fault(f, route, scenario) : undefined;
              if (route.controller === 'ActionController') {
                if (scenario === 'typed-denial') sinon.stub(action, 'authorize').resolves(false);
                if (scenario === 'domain-failure')
                  sinon.stub(action, 'execute').rejects(new Error('private-backend-password-token-marker'));
                if (scenario === 'serialization-failure')
                  sinon.stub(action, 'execute').resolves({
                    toJSON() {
                      throw new Error('private-backend-password-token-marker');
                    },
                  });
              }
              if (scenario === 'body-empty') headers['Content-Length'] = '0';
              if (scenario === 'body-absent') delete headers['Content-Type'];
              let result: Wire;
              try {
                result = await wire(
                  f.url + endpoint(route, scenario) + query,
                  route.method.toUpperCase(),
                  headers,
                  scenario === 'parser-before-auth'
                    ? '{'
                    : scenario === 'body-object'
                      ? '{}'
                      : scenario.startsWith('body-')
                        ? ''
                        : upload ? documentBody : empty ? '' : JSON.stringify(body)
                );
              } finally {
                probe?.restore();
                stub?.restore();
                sinon.restore();
              }
              await settleMutationWork(f);
              const value = { ...await normalize(f, result, undefined, family(route) === 'party'), calls: probe?.calls ?? [] };
              if (probe && browserOnly(route) && ['anonymous', 'bearer-only', 'invalid-bearer', 'parser-before-auth'].includes(scenario))
                assert.equal(probe.calls.length, 0, mode + ' ' + test.key);
              if (probe && !reduced && (scenario === 'success' || faultCase(scenario))) {
                const label = mode + ' ' + test.key + ' ' + result.text;
                assert.equal(probe.calls.length, upload ? 2 : 1, label);
                if (upload) assert.deepEqual(probe.calls[1], { filename: 'source.txt', bytes: documentText });
                if (family(route) === 'bulk') {
                  assert.equal(result.status, 200, label);
                  const response = JSON.parse(result.text);
                  assert.equal((response.data ?? response).results[0].status, scenario === 'success' ? 'succeeded' : 'unknown');
                } else if (scenario === 'typed-denial' || scenario === 'typed-missing')
                  assert.equal(result.status, scenario === 'typed-denial' ? 403 : 404, label);
                if (scenario === 'success') {
                  if (route.action === 'downloadJob') {
                    assert.equal(result.text, downloadText);
                    assert.match(String(result.headers['content-disposition']), /records\.csv/);
                    assert.equal(Number(result.headers['content-length']), Buffer.byteLength(downloadText));
                  }
                  if (route.action === 'createJob') assert(String(result.headers.location).endsWith('/' + jobId));
                  if (route.action === 'preview') {
                    assert.equal(value.state.partyTickets?.length, 1);
                    assert(value.wire.text.includes('<party-ticket>'));
                    assert(result.text.includes('invalid-email'));
                  }
                  if (route.action === 'apply') {
                    assert.equal(value.state.partyTickets, undefined);
                    assert(result.text.includes('skipped'));
                  }
                }
              }
              if (family(route) === 'party')
                await f.client.db().collection('cacheentry').deleteMany({ name: /^party-import:/ });
              const values = observations.get(test.key) ?? [];
              values.push(value);
              observations.set(test.key, values);
              if (++observed % 100 === 0)
                process.stdout.write(
                  'FM026 observations ' + mode + ' ' + (reduced ? 'reduced' : 'default') + ' ' + test.key + '\n'
                );
              if (scenario === 'success' && !reduced)
                assert.equal(
                  result.status,
                  successStatus(route),
                  mode + ' ' + test.key + ' ' + result.text
                );
            }
          } finally {
            await f.close();
          }
        }
    } finally {
      domains.close();
      await retained.close();
      if (process.env.FM026_HTTP_REPORT)
        await writeFile(process.env.FM026_HTTP_REPORT, JSON.stringify({ cases: [...observations] }, null, 2));
    }
  });
  for (const test of cases)
    it(test.key, () => {
      const values = observations.get(test.key)!;
      assert.equal(values?.length, 3, test.key);
      if (values[0].wire.aborted || values[1].wire.aborted) {
        assert.equal(test.scenario, 'version-toString', 'Only accepted FM-016 nested-version abort is permitted');
        const control = observations.get(test.key.replace(/version-toString$/, 'safe-version'))!;
        const differences = [
          ...divergence('fastify-vs-safe', values[2], control[2]),
          ...divergence('safe-fastify-vs-retained', control[2], control[0]),
          ...(!values[1].wire.aborted ? divergence('express-vs-safe', values[1], control[1]) : []),
        ];
        if (differences.length) assert.fail(differences.join(' | '));
      } else {
        const differences = [
          ...divergence('express-vs-retained', values[1], values[0]),
          ...divergence('fastify-vs-retained', values[2], values[0]),
        ];
        if (differences.length) assert.fail(differences.join(' | '));
      }
      if (test.scenario === 'parser-before-auth' && family(test.route) === 'export') {
        for (const { wire, calls } of values) {
          assert.equal(wire.status, 400);
          assert.equal(wire.headers['cache-control'], 'private, no-store');
          assert.equal(calls.length, 0);
        }
      }
      if (!test.reduced && test.scenario === 'invalid-body' && family(test.route) === 'party') {
        const code = 'invalid-input';
        const expected = test.version === '2.0' ? { errors: [{ code }], meta: {} } : { code };
        for (const { wire, calls } of values) {
          assert.equal(wire.status, 400);
          assert(isDeepStrictEqual(JSON.parse(wire.text), expected), 'Unexpected party validation failure body');
          assert.equal(calls.length, 0);
        }
      }
      if (test.scenario === 'serialization-failure') {
        const party = family(test.route) === 'party';
        const exportJson = family(test.route) === 'export' &&
          ['createJob', 'listJobs', 'getJob', 'cancelJob'].includes(test.route.action);
        if (party || exportJson) {
          const v2 = test.version === '2.0';
          const code = party ? 'import-failed' : 'export-request-failed';
          const detail = 'The export request could not be completed. Please try again.';
          const expected = v2
            ? { errors: [party ? { code } : { code, detail }], meta: {} }
            : party ? { code } : { message: code, details: detail };
          for (const { wire, state } of values) {
            assert.equal(wire.status, party ? 400 : 500);
            assert(isDeepStrictEqual(JSON.parse(wire.text), expected), 'Unexpected serialization failure body');
            assert(!Object.hasOwn(wire.headers, 'location'));
            assert(!Object.hasOwn(wire.headers, 'content-disposition'));
            assert.equal(wire.headers['content-type'], 'application/json; charset=utf-8');
            assert.equal(wire.headers['content-length'], String(Buffer.byteLength(wire.text)));
            if (party) assert.equal(state.partyTickets?.length ?? 0, test.route.action === 'preview' ? 1 : 0);
          }
        }
      }
      if (['domain-failure', 'serialization-failure'].includes(test.scenario))
        for (const value of values) assert(!JSON.stringify(value).includes('private-backend-password-token-marker'));
    });
});
