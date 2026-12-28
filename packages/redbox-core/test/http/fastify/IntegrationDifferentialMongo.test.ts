import { imageWire, localPorts, panelBody } from './integrationLocalPorts';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { open } from 'node:fs/promises';
import { ObjectId, type Document } from 'mongodb';
import { integrationDeclarations } from '../../../src/http/integrationRoutes';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes';
import { recordQueryReadDeclarations } from '../../../src/http/readRoutes';
import { identityAdministrationDeclarations } from '../../../src/http/identityRoutes';
import { mutationDeclarations } from '../../../src/http/mutationRoutes';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture';
import { retainedIntegrationExpress } from './retainedIntegrationExpress';
import { integrationProviderFixture } from './integrationProviderFixture';
import {
  wire,
  session,
  settleMutationWork,
  mutationJobs,
  type Fixture,
  type Wire,
} from './mutationDifferentialSupport';
import {
  seedIntegrations,
  normalizeIntegrations,
  stateCollections,
  type IntegrationIds,
} from './integrationDifferentialSupport';
type Route = (typeof integrationDeclarations)[number];
const scope = [
  ...referenceReadDeclarations,
  ...recordQueryReadDeclarations,
  ...identityAdministrationDeclarations,
  ...mutationDeclarations,
  ...integrationDeclarations,
];
const panel = (route: Route) => route.controller === 'webservice/FigshareAdminController';
const reports = (route: Route) => route.controller === 'webservice/ReportingController';
// The session boundary runs before nocache. An action-level 401 runs after it.
const panelSessionDenial = (scenario: string) =>
  ['anonymous', 'invalid-body-anonymous', 'missing-actor', 'invalid-body-missing-actor',
    'bearer-session', 'reader', 'foreign-role', 'invalid-bearer', 'foreign-brand'].includes(scenario);
const browserOnly = (route: Route) => panel(route) || route.action === 'updateSource';
const scenarios = [
  'success',
  'session',
  'anonymous',
  'missing-actor',
  'reader',
  'foreign-role',
  'foreign-brand',
  'invalid-bearer',
  'no-csrf',
  'foreign-origin',
  'invalid-body',
  'invalid-body-anonymous',
  'invalid-body-missing-actor',
  'nested-query',
  'duplicate-query',
  'safe-version',
  'version-toString',
  'header-version-priority',
  'array-version',
  'missing-object',
  'head',
  'conditional-get',
  'conditional-head',
] as const;
const providerActions = new Set([
  'import',
  'sync',
  'listCatalogues',
  'createPreview',
  'createSourcePreview',
  'externalEntries',
  'serviceEntries',
  'sendNotification',
]);
const cases: { key: string; route: Route; scenario: string; version: string; reduced: boolean }[] = [];
for (const reduced of [false, true])
  for (const route of integrationDeclarations)
    for (const version of ['1.0', '2.0']) {
      const selected: string[] = reduced
        ? ['anonymous', 'missing-actor', 'invalid-body-anonymous', 'invalid-body-missing-actor', 'reader']
        : [...scenarios];
      if (['post', 'put'].includes(route.method)) selected.push('body-empty', 'body-absent', 'body-object');
      if (!reduced && (panel(route) || reports(route))) selected.push('typed-failure', 'masked-failure');
      if (!reduced && panel(route)) {
        selected.push('hidden-portal', 'hidden-anonymous', 'bearer-session');
        if (route.method === 'post') selected.push('duplicate-json');
      }
      if (!reduced && reports(route)) {
        selected.push('bearer-only');
        if (route.method === 'post') selected.push('unknown-field', 'malformed-json');
      }
      if (!reduced && route.action === 'updateSource') selected.push('bearer-session', 'stale-revision');
      if (!reduced && providerActions.has(route.action) && !route.controller.includes('Branding'))
        selected.push(
          'upstream-error',
          'malformed',
          'invalid-json',
          'disconnect',
          ...(route.action === 'externalEntries' ? [] : ['timeout'])
        );
      if (!reduced && route.action === 'children') selected.push('invalid-parent', 'missing-parent');
      if (!reduced && ['import', 'sync'].includes(route.action)) selected.push('malformed-tree');
      for (const scenario of selected) {
        if (['head', 'conditional-get', 'conditional-head'].includes(scenario) && route.method !== 'get') continue;
        if (process.env.FM027_SCENARIOS && !process.env.FM027_SCENARIOS.split(',').includes(scenario)) continue;
        cases.push({
          key: `${reduced ? 'reduced' : 'default'} ${route.method} ${route.path} ${version} ${scenario}`,
          route,
          scenario,
          version,
          reduced,
        });
      }
    }
type Observation = {
  wire: Wire;
  state: object;
  domain: string[];
  providers: { calls: unknown[]; deliveries: unknown[] };
};
const observations = new Map<string, Observation[]>();
const hosts = ['retained', 'express', 'fastify'] as const;

// Never give Mocha the compared payloads, credentials or database rows.
function compareObservation(actual: Observation, expected: Observation, index: number, key: string) {
  if (isDeepStrictEqual(actual, expected)) return;
  const fields: string[] = [];
  function compareKeys(group: string, left: object, right: object) {
    for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (Object.hasOwn(left, name) !== Object.hasOwn(right, name) ||
          !isDeepStrictEqual(Reflect.get(left, name), Reflect.get(right, name)))
        fields.push(group + '.' + (/^[a-zA-Z0-9_-]{1,80}$/.test(name) ? name : 'other'));
    }
  }
  compareKeys('wire', actual.wire, expected.wire);
  compareKeys('header', actual.wire.headers, expected.wire.headers);
  compareKeys('state', actual.state, expected.state);
  compareKeys('provider', actual.providers, expected.providers);
  if (!isDeepStrictEqual(actual.domain, expected.domain)) fields.push('domain');
  assert.fail(key + ' host=' + hosts[index] + ' mismatch=' + (fields.join(',') || 'structure'));
}
// Only JSON writers that still coerce the version after the operation can
// abort here. Extracted vocabulary actions already use safe negotiation.
const legacyWriters = new Map<string, readonly string[]>([
  ['webservice/ReportingController', ['schema', 'query']],
  ['webservice/FigshareCrosswalkController', ['list', 'get', 'create', 'usage', 'listLocalEntries',
    'listMappings', 'saveMappings', 'approve']],
  ['webservice/FigshareVocabularyController', ['listCatalogues', 'listSources', 'updateSource', 'getSource',
    'listSourceCategories', 'createSourcePreview', 'cloneSource', 'listSyncRuns', 'createPreview',
    'getPreview', 'applyPreview']],
  ['webservice/SearchController', ['index', 'indexAll', 'removeAll']],
  ['EmailController', ['sendNotification']],
  ['FormVocabularyController', ['get', 'entries', 'children', 'expandPath', 'getRecords',
    'externalEntries', 'serviceEntries']],
  ['UserController', ['find']],
  ['BrandingController', ['createPreview']],
]);
const brandingJson = ['config', 'draft', 'deleteFace', 'useDefault', 'revert', 'preview', 'versions',
  'versionPreview', 'publish', 'restore', 'rollback'];
legacyWriters.set('webservice/BrandingController', [...brandingJson, 'history']);
legacyWriters.set('BrandingAppController', [...brandingJson, 'resetDraft']);
function legacyVersionCase(route: Route, scenario: string, mode: typeof hosts[number]) {
  if (scenario !== 'version-toString' || mode === 'fastify') return false;
  if (['VocabularyController', 'webservice/VocabularyController'].includes(route.controller))
    return mode === 'retained' && ['list', 'get', 'create', 'update', 'reorder', 'import', 'sync'].includes(route.action);
  return legacyWriters.get(route.controller)?.includes(route.action) === true;
}
function verifyEmptyAbort(response: Wire, key: string): void {
  assert.deepEqual(response, { status: 0, headers: {}, text: '', aborted: true }, key);
}
function verifyObservations(test: (typeof cases)[number], values: Observation[]) {
  if (values.some(value => value.wire.aborted)) {
    const { key, route } = test;
    assert.equal(test.scenario, 'version-toString', key);
    assert(values[0].wire.aborted, key);
    const controls = observations.get(key.replace(/version-toString$/, 'safe-version'));
    assert(controls && controls.length === hosts.length, key);
    const safe = controls[0];
    assert(!safe.wire.aborted, key);
    // An independent repeated-version request also falls back to v1. Require
    // the same route-specific refusal and effects if the domain rejects input.
    if ([400, 404, 409, 422].includes(safe.wire.status)) {
      const repeated = observations.get(key.replace(/version-toString$/, 'array-version'));
      assert(repeated && repeated.length === hosts.length, key);
      compareObservation(safe, repeated[0], 0, key);
    } else {
      const created = ['create', 'createSourcePreview', 'cloneSource'].includes(route.action) ||
        (route.controller === 'webservice/FigshareVocabularyController' && route.action === 'createPreview');
      assert.equal(safe.wire.status, created ? 201 : 200, key);
    }
    for (const [index, value] of values.entries()) {
      compareObservation(controls[index], safe, index, key);
      if (value.wire.aborted) {
        assert(legacyVersionCase(route, test.scenario, hosts[index]), key);
        verifyEmptyAbort(value.wire, key);
        compareObservation({ ...value, wire: safe.wire }, safe, index, key);
      } else {
        compareObservation(value, controls[index], index, key);
      }
    }
  } else {
    for (let index = 1; index < values.length; index++)
      compareObservation(values[index], values[0], index, test.key);
  }
}
function verifyImmediate(test: (typeof cases)[number], value: Observation) {
  assert(!/provider-password-token-marker|private-review-marker|private-provider-marker|synthetic-provider-token|pilot-api-token|pilot-password/.test(value.wire.text), test.key);
  verifyPrivate(test, value);
  if (
    ['anonymous', 'missing-actor', 'invalid-body-anonymous', 'invalid-body-missing-actor'].includes(test.scenario)
  ) {
    // Visible panel requests have a stricter correlated 401 check in verifyPrivate.
    if (!panel(test.route)) assert([401, 403].includes(value.wire.status), test.key);
    assert.equal(value.providers.calls.length, 0, test.key);
    assert.deepEqual(value.domain, [], test.key);
  }
  if (
    ['upstream-error', 'timeout', 'malformed', 'invalid-json', 'disconnect', 'malformed-tree'].includes(test.scenario)
  )
    assert(value.providers.calls.length > 0, test.key + ': provider fault must cross the network boundary');
  if (test.scenario === 'invalid-parent' || test.scenario === 'missing-parent') {
    const code = 'invalid-parent-id';
    assert.equal(value.wire.status, 400, test.key);
    assert.deepEqual(
      JSON.parse(value.wire.text),
      test.version === '2.0'
        ? { errors: [{ code, title: code, detail: code }], meta: {} }
        : { message: code, details: code },
      test.key
    );
  }
  if (
    !test.reduced &&
    test.scenario.startsWith('body-') &&
    (test.route.controller === 'BrandingController' ||
      (test.route.controller === 'VocabularyController' && test.route.action === 'sync'))
  )
    assert.equal(value.wire.status, 200, test.key);
  if (test.scenario === 'success' && providerActions.has(test.route.action) && !test.route.controller.includes('Branding')) {
    assert(value.providers.calls.length > 0, test.key);
    if (test.route.action === 'sendNotification') assert.equal(value.providers.deliveries.length, 1, test.key);
  }
  if (test.scenario === 'success' && test.route.action === 'draftImage')
    assert.deepEqual(value.domain, ['draftImage'], test.key);
  if (test.scenario === 'success')
    assert([200, 201, 204].includes(value.wire.status), test.key);
  if (['conditional-get', 'conditional-head'].includes(test.scenario)) assert.equal(value.wire.status, 304, test.key);
}
function verifyPrivate(test: (typeof cases)[number], value: Observation) {
  const { route, scenario, key, version } = test;
  const { status, text } = value.wire;
  const action = route.action;
  if (['version-toString', 'safe-version'].includes(scenario) && (reports(route) || action === 'updateSource')) {
    // The raw Express abort and its effects are checked separately from HTTP responses.
    if (value.wire.aborted) {
      assert.equal(scenario, 'version-toString', key);
      if (reports(route)) assert.deepEqual(value.domain, [action], key);
      assert.equal(status, 0, key);
      assert.equal(text, '', key);
      return;
    }
    assert.equal(status, 200, key);
    if (reports(route)) assert.deepEqual(value.domain, [action], key);
  }
  if (action === 'updateSource') {
    if (scenario === 'success' || scenario === 'session') {
      assert.equal(status, 200, key);
      const result = JSON.parse(text);
      const source = version === '2.0' ? result.data : result;
      assert.equal(source.displayName, 'Revised catalogue', key);
      assert.equal(source.syncSchedule, 'manual', key);
      assert(source.settingsRevision > 0, key);
    }
    if (scenario === 'stale-revision') {
      assert.equal(status, 409, key);
      assert.match(text, /Conflict/, key);
    }
    if (['bearer-session', 'no-csrf', 'foreign-origin'].includes(scenario)) assert.equal(status, 403, key);
  }
  if (!panel(route) && !reports(route)) return;
  // F3 checks portal visibility before authentication, even without a cookie.
  if (scenario === 'hidden-portal' || scenario === 'hidden-anonymous') {
    assert(panel(route), key);
    assert.equal(value.providers.calls.length, 0, key);
    assert.equal(status, 404, key);
    assert.equal(text, '', key);
    assert.deepEqual(value.domain, [], key);
    return;
  }
  const post = route.method === 'post';
  if (scenario === 'success' || scenario === 'session' || scenario === 'bearer-only') {
    assert.equal(status, 200, key);
    assert.deepEqual(value.domain, [action], key);
    const result = JSON.parse(text);
    const data = panel(route) || version === '2.0' ? result.data : result;
    if (panel(route) || version === '2.0') assert.deepEqual(result.meta, {}, key);
    switch (action) {
      case 'query': assert.deepEqual(data, { count: 1 }, key); break;
      case 'schema': assert.equal(data.recordType, 'dataRecord', key); break;
      case 'inspect': assert.equal(data.summary.oid, 'reference-record', key); break;
      case 'queue': assert.deepEqual(data, { rows: [], partial: false, nextCursor: null }, key); break;
      case 'reconcile': assert.deepEqual(data, { outcome: 'none' }, key); break;
      case 'preview': assert.equal(data.action, 'resume', key); break;
      default: assert.equal(data.state, 'applied', key);
    }
  }
  if (scenario === 'typed-failure' || scenario === 'masked-failure') {
    const masked = scenario === 'masked-failure';
    assert.deepEqual(value.domain, [action], key);
    assert.equal(status, masked ? 503 : panel(route) ? 409 : 413, key);
    const result = JSON.parse(text);
    const code = panel(route) || version === '2.0' ? result.errors[0].code : result.message;
    assert.equal(code, panel(route) ? (masked ? 'service_unavailable' : 'stale_snapshot')
      : (masked ? 'UNAVAILABLE' : 'LIMIT_EXCEEDED'), key);
  } else assert(status < 500, key + ': unexpected service failure');
  if (reports(route) && ['unknown-field', 'malformed-json'].includes(scenario)) {
    assert.equal(status, 400, key);
    assert.deepEqual(value.domain, [], key);
  }
  if (post && scenario === 'no-csrf') {
    assert.equal(status, 403, key);
    assert.deepEqual(value.domain, [], key);
  }
  if (panel(route)) {
    let refusal: [number, string] | undefined;
    if (panelSessionDenial(scenario))
      refusal = [401, 'unauthenticated'];
    else if (post && ['foreign-origin', 'no-csrf'].includes(scenario)) refusal = [403, 'csrf_invalid'];
    else if (['duplicate-json', 'duplicate-query', 'nested-query'].includes(scenario) ||
      (post && (scenario.startsWith('body-') || scenario === 'invalid-body'))) refusal = [400, 'invalid_input'];
    else if (scenario === 'missing-object' && action !== 'queue') refusal = [404, 'record_not_found'];
    if (refusal) {
      assert.equal(status, refusal[0], key);
      assert.equal(JSON.parse(text).errors[0].code, refusal[1], key);
      if (scenario !== 'missing-object') assert.deepEqual(value.domain, [], key);
    }
  }
}
function endpoint(route: Route, ids: IntegrationIds, scenario: string) {
  const replacements: Record<string, string> = {
    branding: scenario === 'foreign-brand' ? 'other' : 'default',
    portal: scenario.startsWith('hidden-') ? 'not-installed' : 'rdmp',
    oid: 'reference-record',
    kind: 'logo',
    recordType: 'dataRecord',
    id: route.controller.includes('Figshare') ? ids.crosswalk : ids.vocabulary,
    sourceId: ids.source,
    runId: ids.run,
    versionId: ids.version,
    slot: 'regular',
    vocabIdOrSlug: 'owned',
    queryId: 'owned',
    serviceId: 'datacite',
    provider: 'fixture',
  };
  if (scenario === 'missing-object')
    for (const key of ['id', 'sourceId', 'runId', 'versionId', 'vocabIdOrSlug', 'queryId', 'serviceId', 'provider', 'oid', 'recordType'])
      replacements[key] = '000000000000000000000099';
  return route.path.replace(/:([A-Za-z]+)/g, (_match, key) => replacements[key] ?? 'missing');
}
async function payload(f: Fixture, route: Route, ids: IntegrationIds, scenario: string): Promise<unknown> {
  const a = route.action;
  if (panel(route)) return panelBody(a);
  if (reports(route)) return { operation: 'count', recordType: 'dataRecord' };
  if (a === 'updateSource') return { expectedRevision: ids.settingsRevision + (scenario === 'stale-revision' ? 1 : 0), displayName: 'Revised catalogue',
    scope: 'public', archived: false, syncSchedule: 'manual' };
  if (route.controller.includes('Branding')) {
    const state = await f.data.reference.branding.get().getAdminState('default');
    return { expectedDraftRevision: state.draft.revision, expectedVersion: state.active.version, variables: {} };
  }
  if (route.controller.includes('FigshareCrosswalk')) {
    if (a === 'create') return { name: 'New crosswalk', localVocabularyId: ids.vocabulary, sourceId: ids.source };
    return { revision: ids.revision, changes: [] };
  }
  if (route.controller.includes('FigshareVocabulary')) {
    if (a === 'applyPreview') {
      const preview = await f.portal.providers.figshareVocabulary
        .get()
        .getPreview(ids.run, {}, { brandId: f.brand.id, userId: 'pilot-admin' });
      return {
        remoteHash: ids.remoteHash,
        approvedProposalIds: preview.page.records.map(row => String(Reflect.get(Object(row), 'proposalId'))),
      };
    }
    return { scope: 'public', taxonomyId: '10', sourceId: ids.source, name: 'Cloned', slug: 'cloned' };
  }
  if (a === 'import') return { rvaId: '225' };
  if (a === 'sync') return { versionId: '1' };
  if (a === 'reorder') return { entryOrders: [{ id: ids.entry, order: 0 }] };
  if (a === 'sendNotification')
    return {
      to: 'recipient@example.invalid',
      from: 'sender@example.invalid',
      format: 'text',
      subject: 'Integration',
      template: 'test',
      data: { name: 'Alpha' },
    };
  if (a === 'serviceEntries') return { search: 'Alpha', rows: 5 };
  if (a === 'externalEntries') return { options: { query: 'Alpha' } };
  return {
    name: route.action === 'create' ? 'Created' : 'Updated',
    entries: [{ label: 'Beta', identifier: 'beta', value: 'B' }],
  };
}
describe('FM-027 retained production integration HTTP differential', function () {
  this.timeout(2400000);
  before(async () => {
    assert.equal(integrationDeclarations.length, 81);
    assert.equal(new Set(integrationDeclarations.map(r => r.method + ' ' + r.path)).size, 81);
    const retained = await retainedIntegrationExpress(),
      provider = await integrationProviderFixture();
    try {
      for (const reduced of [false, true])
        for (const mode of hosts) {
          if (!cases.some(c => c.reduced === reduced)) continue;
          const policies = portalHttpPolicies();
          if (reduced)
            for (const controller of new Set(integrationDeclarations.map(r => r.controller)))
              policies[controller] = ['noCache', 'brandingAndPortal'];
          provider.reset();
          const f = await referenceProductionFixture(
            mode === 'fastify',
            policies,
            mode === 'retained' ? retained.install : undefined,
            { declarations: scope, configuration: {
              ...provider.configuration,
              brandingConfigurationDefaults: {
                ...provider.configuration.brandingConfigurationDefaults,
                figsharePublishing: { ...provider.configuration.brandingConfigurationDefaults.figsharePublishing,
                  administrationEnabled: true },
              },
            } }
          );
          let ports: ReturnType<typeof localPorts> | undefined;
          try {
            const login = await session(f),
              ids = await seedIntegrations(f),
              baseline = new Map<string, Document[]>();
            for (const name of stateCollections)
              baseline.set(name, await f.client.db().collection(name).find({}).toArray());
            ports = localPorts(f);
            let observed = 0;
            for (const test of cases.filter(c => c.reduced === reduced)) {
              for (const [name, rows] of baseline) {
                await f.client.db().collection(name).deleteMany({});
                if (rows.length) await f.client.db().collection(name).insertMany(rows);
              }
              await f.client.db().collection('agendaJobs').deleteMany({ name: mutationJobs });
              provider.reset();
              const { route, scenario, version } = test;
              ports.reset(scenario);
              const send: typeof wire = route.action === 'draftImage' ? imageWire : wire;
              let body = await payload(f, route, ids, scenario);
              if (scenario === 'unknown-field')
                body = { operation: 'count', recordType: 'dataRecord', 'private-provider-marker': true };
              const headers: Record<string, string> = {
                ...login,
                Authorization: 'Bearer pilot-api-token',
                Origin: referenceOrigin,
                'Content-Type': 'application/json',
                'X-ReDBox-Api-Version': version,
              };
              if (browserOnly(route) && scenario !== 'bearer-session') delete headers.Authorization;
              if (scenario === 'bearer-only') {
                delete headers.Cookie;
                delete headers['X-CSRF-Token'];
              }
              if (['session', 'missing-actor', 'invalid-body-missing-actor', 'no-csrf'].includes(scenario))
                delete headers.Authorization;
              if (['hidden-anonymous', 'anonymous', 'invalid-body-anonymous'].includes(scenario)) {
                delete headers.Authorization;
                delete headers.Cookie;
                delete headers['X-CSRF-Token'];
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
              if (scenario === 'reader') headers.Authorization = 'Bearer reader-token';
              if (scenario === 'foreign-role') headers.Authorization = 'Bearer foreign-token';
              if (scenario === 'invalid-bearer') headers.Authorization = 'Bearer invalid';
              if (scenario === 'no-csrf') delete headers['X-CSRF-Token'];
              if (scenario === 'foreign-origin') headers.Origin = 'https://foreign.invalid';
              if (scenario.startsWith('invalid-body')) body = [];
              if (scenario === 'body-object') body = {};
              if (scenario === 'body-empty') headers['Content-Length'] = '0';
              if (scenario === 'body-absent') delete headers['Content-Type'];
              const query = new URLSearchParams();
              if (route.action === 'listCatalogues') query.set('scope', 'public');
              if (route.action === 'index') query.set('oid', 'reference-record');
              if (route.action === 'expandPath') query.set('notation', 'A');
              if (route.action === 'find') query.set('name', 'pilot');
              if (scenario === 'invalid-parent') query.set('parentId', 'not-a-valid-parent-id');
              if (scenario === 'missing-parent') query.set('parentId', '000000000000000000000099');
              let tail = query.toString();
              if (scenario === 'nested-query')
                tail += '&limit[bad]=x&offset[bad]=x&name[bad]=x&scope[bad]=x&oid[bad]=x';
              if (scenario === 'duplicate-query') tail += '&limit=1&limit=2&scope=public&scope=account&name=x&name=y';
              if (['safe-version', 'version-toString', 'array-version'].includes(scenario)) {
                delete headers['X-ReDBox-Api-Version'];
                tail +=
                  '&' +
                  (scenario === 'safe-version'
                    ? 'apiVersion[unknown]=invalid'
                    : scenario === 'version-toString'
                      ? 'apiVersion[toString]=bad'
                      : 'apiVersion=1.0&apiVersion=2.0');
              }
              if (scenario === 'header-version-priority') tail += '&apiVersion=1.0';
              const url = f.url + endpoint(route, ids, scenario) + (tail ? '?' + tail : '');
              const checkEntity = panel(route) || route.action === 'draftImage';
              let control: Wire | undefined;
              if (['conditional-get', 'conditional-head'].includes(scenario)) {
                control = await send(url, 'GET', headers);
                assert.equal(control.status, 200, control.text);
                headers['If-None-Match'] = panel(route) ? '*' : String(control.headers.etag ?? '*');
              }
              if (
                ['upstream-error', 'timeout', 'malformed', 'invalid-json', 'disconnect', 'malformed-tree'].includes(
                  scenario
                )
              )
                provider.setMode(scenario);
              const method = ['head', 'conditional-head'].includes(scenario) ? 'HEAD' : route.method.toUpperCase();
              const headControl =
                method === 'HEAD' ? await send(url, 'GET', { ...headers, 'If-None-Match': '' }) : undefined;
              const started = Date.now();
              const response = await send(
                url,
                method,
                headers,
                ['GET', 'HEAD'].includes(method) || ['body-empty', 'body-absent'].includes(scenario)
                  ? ''
                  : scenario === 'malformed-json' ? '{"private-provider-marker":'
                  : scenario === 'duplicate-json'
                    ? (['apply', 'outcome'].includes(route.action) ? '{"preview\\u0049d":"x",' : '{"snap\\u0073hot":"x",') +
                      JSON.stringify(body).slice(1)
                    : JSON.stringify(body),
                30000
              );
              ports.verify();
              if (checkEntity && (control || headControl)) {
                const entity = control ?? headControl;
                assert(entity && entity.status === 200 && !entity.aborted, test.key);
                if (headControl) {
                  assert.equal(headControl.status, 200, test.key);
                  assert.equal(headControl.headers.etag, entity.headers.etag, test.key);
                  assert.equal(headControl.text, entity.text, test.key);
                }
                assert.equal(response.status, control ? 304 : 200, test.key);
                assert.equal(response.text, '', test.key);
                assert.equal(response.headers.etag, entity.headers.etag, test.key);
                assert.equal(response.headers['cache-control'], panel(route) ? 'private, no-store' : 'no-store', test.key);
                assert.equal(response.headers['x-correlation-id'], undefined, test.key);
                if (control) {
                  for (const name of ['content-type', 'content-length', 'transfer-encoding'])
                    assert.equal(response.headers[name], undefined, test.key);
                } else {
                  for (const name of ['content-type', 'content-length'])
                    assert.equal(response.headers[name], entity.headers[name], test.key);
                }
                if (route.action === 'draftImage') assert.equal(response.headers['x-content-type-options'], 'nosniff', test.key);
              }
              const legacyAbort = response.aborted && legacyVersionCase(route, scenario, mode);
              if (legacyAbort) {
                assert.equal(tail, query.toString() + '&apiVersion[toString]=bad', test.key);
                assert.equal(headers['X-ReDBox-Api-Version'], undefined, test.key);
                verifyEmptyAbort(response, test.key);
              } else {
                assert(!response.aborted, test.key);
              }
              if (panel(route)) {
                assert.equal(response.headers['cache-control'], 'private, no-store', test.key);
                if (scenario.startsWith('hidden-')) {
                  for (const name of ['x-correlation-id', 'pragma', 'expires', 'cross-origin-opener-policy'])
                    assert(response.headers[name] === undefined, test.key + ' host=' + mode + ' header.' + name);
                } else {
                  const label = test.key + ' host=' + mode;
                  assert(response.headers.pragma === 'no-cache', label + ' header.pragma');
                  assert(response.headers['cross-origin-opener-policy'] === 'same-origin-allow-popups',
                    label + ' header.cross-origin-opener-policy');
                  const expires = response.headers.expires;
                  if (panelSessionDenial(scenario) || (route.method === 'post' &&
                      ['no-csrf', 'foreign-origin'].includes(scenario))) {
                    // Validate the configured HTTP date on each host before comparing lifetimes.
                    const configured = f.portal.config.redboxSession.cookie?.maxAge ?? 31536000000;
                    const age = configured > 0 ? configured : 31536000000;
                    const pathname = endpoint(route, ids, scenario);
                    if (configured > 0 && f.portal.config.page.noCache?.some((suffix: string) => pathname.endsWith(suffix))) {
                      assert(expires === new Date(0).toUTCString(), label + ' header.expires');
                    } else {
                      const time = Date.parse(String(expires));
                      assert(Number.isFinite(time) && new Date(time).toUTCString() === expires &&
                        time >= Math.floor((started + age) / 1000) * 1000 && time <= Date.now() + age,
                        label + ' header.expires');
                      response.headers.expires = '<page-expiry-ms:' + age + '>';
                    }
                  } else assert(expires === '0', label + ' header.expires');
                }
                if (!scenario.startsWith('hidden-') && response.status >= 400) {
                  const { errors, meta } = JSON.parse(response.text);
                  assert.equal(errors.length, 1, test.key);
                  assert.equal(typeof errors[0].code, 'string', test.key);
                  assert.equal(typeof errors[0].title, 'string', test.key);
                  assert.equal(typeof meta.correlationId, 'string', test.key);
                  assert.equal(meta.correlationId, response.headers['x-correlation-id'], test.key);
                  assert.deepEqual(JSON.parse(response.text), {
                    errors: [{ code: errors[0].code, title: errors[0].title }],
                    meta: { correlationId: meta.correlationId },
                  }, test.key);
                }
              }
              await settleMutationWork(f);
              // missing-object only replaces path identifiers. This POST has none
              // beyond branding and portal, so its body still selects the seeded source.
              if (route.method === 'post' && route.controller === 'webservice/FigshareVocabularyController' &&
                  route.action === 'createPreview' && (scenario === 'success' || scenario === 'missing-object')) {
                const collection = 'figsharevocabularysyncrun';
                const seeded = baseline.get(collection);
                assert(seeded, test.key);
                const before = seeded.filter(row => row.source === ids.source && row.state === 'previewed');
                const after = await f.client.db().collection(collection)
                  .find({ source: ids.source, state: 'previewed' }, { projection: { _id: 1 } }).toArray();
                const added = after.filter(row => !seeded.some(original => row._id.equals(original._id))).length;
                const label = test.key + ' host=' + mode;
                assert(response.status === 201 && after.length === before.length + 1 && added === 1,
                  label + ' status expected=201 actual=' + response.status +
                  ' previewed expected=' + (before.length + 1) + ' actual=' + after.length +
                  ' new previewed expected=1 actual=' + added);
              }
              if (route.action === 'updateSource') {
                const source = await f.client.db().collection('figsharevocabularysource').findOne({ _id: new ObjectId(ids.source) });
                assert(source, test.key);
                // The retained writer commits before negotiating the response.
                if (response.status === 200 || legacyAbort) {
                  assert.equal(source.displayName, 'Revised catalogue', test.key);
                  assert.equal(source.syncSchedule, 'manual', test.key);
                  assert.equal(source.settingsRevision, ids.settingsRevision + 1, test.key);
                } else {
                  const original = baseline.get('figsharevocabularysource')?.find(row => String(row._id) === ids.source);
                  assert.deepEqual(source, original, test.key);
                }
              }
              // A 304 has no entity. Its validator was checked against the GET
              // above, including the raw PNG bytes rather than a UTF-8 string.
              const headText = checkEntity && control ? undefined : headControl?.text;
              const value: Observation = {
                ...(await normalizeIntegrations(f, response, headText)),
                domain: [...ports.calls],
                providers: {
                  calls: provider.calls.map(c => ({ ...c, path: c.path.replace(/page%5B/gi, 'page[') })),
                  deliveries: provider.deliveries.map(text =>
                    text.replace(/^(Message-ID|Date):.*$/gm, '$1: <generated>')
                  ),
                },
              };
              const values = observations.get(test.key) ?? [];
              values.push(value);
              observations.set(test.key, values);
              verifyImmediate(test, value);
              if (!reduced && route.action === 'sendNotification' &&
                  (scenario === 'success' || scenario === 'array-version' || scenario === 'timeout')) {
                const label = test.key + ' host=' + mode;
                const timeout = scenario === 'timeout';
                const expectedEffects = timeout ? 0 : 1;
                assert(!value.wire.aborted, label + ' incomplete response');
                assert.equal(value.wire.status, timeout ? 500 : 200, label + ' status');
                assert(isDeepStrictEqual(value.providers.calls, [{ method: 'SMTP', path: 'connect' }]),
                  label + ' expected one SMTP connection');
                assert.equal(value.providers.deliveries.length, expectedEffects, label + ' delivery count');
                const seeded = baseline.get('useraudit');
                assert(seeded, label + ' missing audit baseline');
                const before = seeded.filter(row => row.action === route.action).length;
                const after = await f.client.db().collection('useraudit').countDocuments({ action: route.action });
                assert.equal(after - before, expectedEffects, label + ' audit count change');

                // Repeated query values replace the scalar header and fall back to v1.
                const v2 = version === '2.0' && scenario !== 'array-version';
                const detail = 'An error has occurred. Some effects may have completed; review current state before retrying.';
                const data = { message: 'Email sent successfully. Message Id: <generated>', details: '' };
                const expected = timeout
                  ? (v2 ? { errors: [{ detail }], meta: {} } : { message: detail, details: '' })
                  : (v2 ? { data, meta: {} } : data);
                // Keep generated IDs and response content out of parser and assertion diagnostics.
                let actual: unknown;
                try {
                  actual = JSON.parse(value.wire.text);
                } catch {
                  assert.fail(label + ' invalid JSON');
                }
                assert(isDeepStrictEqual(actual, expected), label + ' unexpected notification envelope');
              }
              if (++observed % 100 === 0)
                process.stdout.write(`FM027 ${mode} ${reduced ? 'reduced' : 'default'} ${observed}\n`);
            }
          } finally {
            ports?.restore();
            await f.close();
          }
        }
    } finally {
      await provider.close();
      await retained.close();
      if (process.env.FM027_HTTP_REPORT) {
        // Each observation includes full persisted state. Stream entries instead
        // of allocating one string beyond V8's maximum string length.
        const report = await open(process.env.FM027_HTTP_REPORT, 'w');
        try {
          await report.writeFile('{"cases":[');
          let separator = '';
          for (const entry of observations) {
            await report.writeFile(separator + JSON.stringify(entry));
            separator = ',';
          }
          await report.writeFile(']}\n');
        } finally {
          await report.close();
        }
      }
    }
  });
  for (const test of cases)
    it(test.key, () => {
      const values = observations.get(test.key)!;
      assert.equal(values?.length, 3);
      verifyObservations(test, values);
    });
});
