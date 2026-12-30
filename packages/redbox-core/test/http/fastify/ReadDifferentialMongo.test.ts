import { reportingApiRoutes } from '../../../src/api-routes/groups/reporting.js';
import { recordGraphqlApiRoutes } from '../../../src/api-routes/groups/record-graphql.js';
import { relatedRecordsApiRoutes } from '../../../src/api-routes/groups/related-records.js';
import { authorizationWitness } from './authorizationRequests.js';
import { exportJobRoutes } from '../../../src/api-routes/groups/export.js';
import { golden, goldenControls } from './goldenContracts.js';
import { assertProductionContract } from './productionContracts.js';
import assert from 'node:assert/strict';
import { mutationWitnessCases } from './mutationWitnessSelection.js';
import { request } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { ObjectId } from 'mongodb';
import { stringify } from 'qs';
import { of, throwError } from 'rxjs';
import {
  editorReadRoutes,
  pdfStatusRoute,
  recordQueryReadDeclarations,
  queryReadRoutes,
  recordSchemaReadRoutes,
} from '../../../src/http/readRoutes.js';
import { listHarvestRunsRoute, listHarvestRunEventsRoute } from '../../../src/api-routes/groups/harvest-runs.js';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies.js';
import { persistenceStatus } from '../../../src/persistence/runtime.js';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture.js';
import { assertNoObservedEffects, observeNoSideEffects, withoutSideEffects } from './noSideEffects.js';

import { getReferenceRepositories } from '../../../src/persistence/reference/runtime.js';
import { getHarvestRepositories } from '../../../src/persistence/harvest/runtime.js';
import { getSiemRepository } from '../../../src/persistence/siem/runtime.js';
import { BrandingModel } from '../../../src/model/storage/BrandingModel.js';
import { SiemReads } from '../../../src/queries/SiemReads.js';
import { AuditReadError } from '../../../src/queries/RecordAuditViews.js';
import { coreRouteName } from '../../../src/http/fastify/routes.js';
import { seedReadSearch } from '../seedReadSearch.js';
import {
  namedQueryDefaultDefinitions,
  namedQueryConversionCases,
  namedQueryLiteralCases,
  namedQueryDefaultInputs,
  defaultReport,
  defaultQueryTitle,
} from '../../helpers/namedQueryDefaults.js';
type Fixture = Awaited<ReturnType<typeof referenceProductionFixture>>;
type Route = (typeof recordQueryReadDeclarations)[number];
type Wire = {
  status: number;
  headers: Record<string, unknown>;
  text: string;
  aborted?: boolean;
};
type Scenario = {
  name: string;
  method?: string;
  headers?: Record<string, string>;
  query?: string;
  auth?: string | false;
  cookie?: boolean;
  csrf?: boolean;
  raw?: string;
  variant?:
    | 'missing'
    | 'private'
    | 'foreign-record'
    | 'foreign-brand'
    | 'unknown-brand'
    | 'portal'
    | 'case'
    | 'fault'
    | 'odd'
    | 'serialize-once'
    | 'serialize-failure'
    | 'csv'
    | 'bad-format'
    | 'invalid-schema'
    | 'unavailable-schema'
    | 'stream-failure';
  defaults?: {
    configuration: string;
    input: string;
  };
  conversion?: {
    titles: readonly string[];
    outcome?: 'refused' | 'mongo-error';
  };
  control?: string;
  security?: {
    operator: boolean;
    records?: number;
    retainedStatus?: number;
    retainedRecords?: number;
  };
  refusal?: 403 | 404;
};
const modes = ['fastify'] as const;
const snapshots = new Map<string, (Wire | undefined)[]>(),
  failures = new Map<string, string>(),
  calls = new Map<string, number[]>();
const state = new Map<string, unknown[]>();
const schemaEffects = new Map<string, string[]>();
const scenarios: Scenario[] = [
  { name: 'v1' },
  { name: 'v2', headers: { 'X-ReDBox-API-Version': '2.0' } },
  { name: 'query-v2', query: 'apiVersion=2.0' },
  { name: 'version-conflict', query: 'apiVersion=1.0', headers: { 'X-ReDBox-API-Version': '2.0' } },
  { name: 'anonymous', auth: false },
  { name: 'invalid-bearer', auth: 'invalid' },
  { name: 'reader', auth: 'reader-token' },
  { name: 'foreign-role', auth: 'foreign-token' },
  { name: 'foreign-brand', variant: 'foreign-brand' },
  { name: 'unknown-brand', variant: 'unknown-brand' },
  { name: 'unknown-portal', variant: 'portal' },
  { name: 'private-object', variant: 'private' },
  { name: 'foreign-object', variant: 'foreign-record' },
  { name: 'missing', variant: 'missing' },
  { name: 'case-trailing', variant: 'case' },
  { name: 'nested-pagination', query: 'rows[bad]=2&start[bad]=0&page[bad]=1&limit[bad]=1&offset[bad]=0' },
  { name: 'duplicate-pagination', query: 'rows=1&rows=2&start=0&start=1&page=1&page=2' },
  { name: 'nested-scalars', query: 'name[bad]=x&queryName[bad]=x&searchStr[bad]=x&sort[bad]=x&operation[bad]=x' },
  { name: 'negative-pagination', query: 'rows=-1&start=-1&page=-1&offset=-1' },
  { name: 'row-bounds', query: 'rows=101&limit=501' },
  {
    name: 'page-sort',
    query: 'rows=1&start=1&page=2&pageSize=1&limit=1&offset=1&sort=metadata.title&secondarySort=redboxOid',
  },
  { name: 'reverse-sort', query: 'rows=2&start=0&sort=metadata.title%20DESC' },
  { name: 'structured-sort', query: 'sort[$where]=bad&secondarySort[bad]=x' },
  { name: 'malicious-filter', query: 'filterFields=$where&filter=return%20true' },
  { name: 'foreign-brand-filter', query: 'filterFields=metaMetadata.brandId&filter=000000000000000000000012' },
  { name: 'search-or-injection', query: 'searchStr=' + encodeURIComponent('test OR *:*') },
  { name: 'exact-facet-fields', query: 'exact_full_text=test&facet_workflow_stage=draft' },
  { name: 'structured-search', query: 'exact_full_text[bad]=x&facet_workflow_stage[]=draft' },
  { name: 'malicious-search-field', query: 'exact_bad:field=x' },
  { name: 'dates-invalid', query: 'dateFrom=nope&dateTo=nope&startDate=nope&before=nope' },
  { name: 'dates-reversed', query: 'dateFrom=2030-01-01&dateTo=2000-01-01&startDate=2030-01-01&endDate=2000-01-01' },
  { name: 'relationships', query: 'include=relationships&includeRelationships=true&relationshipDepth=0' },
  { name: 'structured-relationships', query: 'relationshipDepth[bad]=x&relationshipIds[]=private-record' },
  { name: 'anonymous-invalid', auth: false, query: 'rows[bad]=2&queryName[bad]=x&operation[bad]=x' },
  { name: 'brand-invalid', variant: 'unknown-brand', query: 'rows[bad]=2&operation[bad]=x' },
  { name: 'parser-before-auth', auth: false, raw: '{', headers: { 'Content-Type': 'application/json' } },
  { name: 'session-csrf', auth: false, cookie: true, csrf: true, headers: { Origin: referenceOrigin } },
  { name: 'session', auth: false, cookie: true },
  { name: 'session-invalid-bearer', auth: 'invalid', cookie: true },
  { name: 'foreign-origin-session', auth: false, cookie: true, headers: { Origin: 'https://foreign.invalid' } },
  { name: 'domain-failure', variant: 'fault' },
  { name: 'domain-failure-v2', variant: 'fault', headers: { 'X-ReDBox-API-Version': '2.0' } },
];
const conditionals: Scenario[] = ['GET', 'HEAD'].flatMap(method =>
  [undefined, '2.0'].flatMap(version =>
    [
      ['none-wildcard', 'If-None-Match', '*'],
      ['none-match', 'If-None-Match', '<etag>'],
      ['none-weak', 'If-None-Match', 'W/<etag>'],
      ['none-miss', 'If-None-Match', '"fm024-miss"'],
      ['none-list', 'If-None-Match', '"fm024-miss", <etag>'],
      ['none-invalid', 'If-None-Match', 'invalid'],
      ['match-exact', 'If-Match', '<etag>'],
      ['match-weak', 'If-Match', 'W/<etag>'],
      ['match-miss', 'If-Match', '"fm024-miss"'],
      ['match-wildcard', 'If-Match', '*'],
      ['match-invalid', 'If-Match', 'invalid'],
      ['modified-future', 'If-Modified-Since', 'Wed, 01 Jan 2100 00:00:00 GMT'],
      ['modified-past', 'If-Modified-Since', 'Sat, 01 Jan 2000 00:00:00 GMT'],
    ].map(([name, header, value]) => ({
      name: `conditional-${method}-${version ?? '1.0'}-${name}`,
      method,
      headers: { [header]: value, ...(version ? { 'X-ReDBox-API-Version': version } : {}) },
    }))
  )
);
conditionals.push(
  ...['GET', 'HEAD'].map(method => ({
    name: `conditional-${method}-no-cache`,
    method,
    headers: { 'If-None-Match': '*', 'Cache-Control': 'no-cache' },
  }))
);
const versions: Scenario[] = [undefined, '2.0'].flatMap(version => {
  const headers = version ? { 'X-ReDBox-API-Version': version } : undefined;
  return [
    { name: `safe-version-${version ?? '1.0'}`, query: 'apiVersion[unknown]=invalid', headers },
    { name: `safe-alias-${version ?? '1.0'}`, query: 'apiversion[unknown]=invalid', headers },
    ...[
      ['object', 'apiVersion[bad]=2.0'],
      ['array', 'apiVersion[]=2.0'],
      ['mixed', 'apiVersion[0]=2.0&apiVersion[1][toString]=bad'],
      ['alias', 'apiversion[toString]=bad'],
      ...Object.getOwnPropertyNames(Object.prototype).map(key => [key, `apiVersion[${key}]=bad`]),
    ].map(([name, query]) => ({
      name: `version-${version ?? '1.0'}-${name}`,
      query,
      headers,
      control: `${name === 'alias' ? 'safe-alias' : 'safe-version'}-${version ?? '1.0'}`,
    })),
  ];
});
/** Genuine anonymous and stale-principal requests through the production policy
 * chain, including CSRF-valid POSTs. Never replace authentication or dispatch. */
const actorRefusalSuite = 'FM-024 retained query actor-refusal differential';
describe(actorRefusalSuite, function () {
  this.timeout(300000);
  const profiles = ['default', 'reduced-report', 'reduced-query'] as const;
  const subjects = ['anonymous', 'missing-actor'] as const;
  const versions = ['1.0', '2.0'];
  const observations = new Map<string, Wire[]>();
  const id = (profile: string, route: Route, subject: string, version: string) =>
    `${profile} ${route.method} ${route.path} ${subject} v${version}`;
  before(async () => {
    try {
      for (const profile of profiles)
        for (const mode of modes) {
          const policyConfiguration = portalHttpPolicies();
          if (profile !== 'default')
            for (const controller of new Set(queryReadRoutes.map(route => route.controller)))
              if (profile === 'reduced-query' || controller === 'ReportController')
                policyConfiguration[controller] = ['noCache', 'brandingAndPortal'];
          const f = await referenceProductionFixture(mode === 'fastify', policyConfiguration, undefined, {
            declarations: recordQueryReadDeclarations,
          });
          try {
            const cookie = await session(f);
            const csrf = JSON.parse((await wire(f.url + '/csrfToken', 'GET', { Cookie: cookie })).text)._csrf;
            // A previously authenticated session whose persisted actor no longer
            // exists exercises fresh identity resolution, rather than a fake context.
            assert.equal(
              (await f.client.db().collection('user').deleteOne({ username: 'pilot-admin' })).deletedCount,
              1
            );
            for (const route of queryReadRoutes)
              for (const subject of subjects)
                for (const version of versions) {
                  const title = id(profile, route, subject, version);
                  if (!mutationWitnessCases(actorRefusalSuite, [title], name => name).length) continue;
                  const method = route.method.toUpperCase();
                  const headers: Record<string, string> = {
                    'X-ReDBox-API-Version': version,
                    ...(subject === 'missing-actor'
                      ? { Cookie: cookie, 'x-csrf-token': csrf, Origin: referenceOrigin }
                      : {}),
                    ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
                  };
                  const body =
                    method === 'POST'
                      ? JSON.stringify({
                          name: 'preview',
                          title: 'Preview',
                          reportSource: 'database',
                          databaseQuery: { queryName: 'records' },
                          filter: [],
                          columns: [],
                        })
                      : '';
                  const response = await normalized(
                    f,
                    await authorizationWitness(`${actorRefusalSuite} ${title}`, () =>
                      wire(
                        f.url + target(route, { name: subject }, '000000000000000000000099', 'a'.repeat(64)),
                        method,
                        headers,
                        body
                      )
                    )
                  );
                  const key = id(profile, route, subject, version),
                    values = observations.get(key) ?? [];
                  values[modes.indexOf(mode)] = response;
                  observations.set(key, values);
                }
          } finally {
            await f.close();
            assert.equal(persistenceStatus(f.owner).pools, 0);
          }
        }
    } finally {
    }
    if (process.env.FM024_HTTP_REPORT)
      await writeFile(
        process.env.FM024_HTTP_REPORT + '.actors.json',
        JSON.stringify(Object.fromEntries(observations), null, 2)
      );
  });
  for (const profile of profiles)
    for (const route of queryReadRoutes)
      for (const subject of subjects)
        for (const version of versions)
          it(id(profile, route, subject, version), () => {
            const values = observations.get(id(profile, route, subject, version));
            assert(values && values.length === modes.length);
            // The newer harvest endpoints use the same controller and actor policy as listRuns.
            const contract = ['listRunChunks', 'getStatistics'].includes(route.action) ? listHarvestRunsRoute : route;
            const actorGuardReached =
              profile === 'reduced-query' || (profile === 'reduced-report' && route.controller === 'ReportController');
            const contractId = id(profile, contract, subject, version);
            if (actorGuardReached && route.action === 'previewConfig' && subject === 'missing-actor') {
              // Report preview now uses the editor's no-store policy even on a denial.
              // Earlier authentication and CSRF refusals retain their original headers.
              const expected = golden('read-actor', contractId) as Wire;
              assert.equal(expected.headers['cache-control'], 'no-cache, private');
              assert.deepEqual(values[0], {
                ...expected,
                headers: { ...expected.headers, 'cache-control': 'no-store' },
              });
            } else assertProductionContract('read-actor', contractId, values[0]);

            if (actorGuardReached && (route.method === 'get' || subject === 'missing-actor')) {
              assert.equal(values[0].status, 403);
              assert.equal(
                values[0].text,
                version === '2.0'
                  ? '{"errors":[{"detail":"view-error-no-permissions"}],"meta":{}}'
                  : '{"message":"view-error-no-permissions","details":""}'
              );
              assert.equal(values[0].headers['content-disposition'], undefined);
            }
          });
});
function forRoute(route: Route): Scenario[] {
  // These routes postdate the captured host and have dedicated native HTTP suites.
  if (
    [
      pdfStatusRoute,
      ...reportingApiRoutes,
      ...editorReadRoutes,
      ...recordGraphqlApiRoutes,
      ...relatedRecordsApiRoutes,
    ].some(item => item === route)
  )
    return [];
  // Background job mutations and stored downloads have their own Fastify suite.
  if (exportJobRoutes.some(job => job === route)) return [];
  const read = route.method === 'get' || route.method === 'all';
  const extra: Scenario[] =
    route.action === 'downloadRecs'
      ? [
          { name: 'csv', variant: 'csv' },
          { name: 'unsupported-format', variant: 'bad-format' },
          { name: 'source-error-after-bytes', variant: 'stream-failure' },
        ]
      : [];
  if (queryReadRoutes.includes(route as (typeof queryReadRoutes)[number]))
    for (const refusal of [403, 404] as const)
      for (const version of ['1.0', '2.0'])
        extra.push({
          name: `domain-refusal-${refusal}-v${version}`,
          variant: 'fault',
          refusal,
          cookie: route.method === 'post',
          csrf: route.method === 'post',
          headers: { 'X-ReDBox-API-Version': version, ...(route.method === 'post' ? { Origin: referenceOrigin } : {}) },
        });
  if (route.controller === 'webservice/RecordSchemaController')
    extra.push(
      { name: 'invalid-schema', variant: 'invalid-schema' },
      { name: 'schema-unavailable', variant: 'unavailable-schema' },
      { name: 'invalid-operation', query: 'operation=unsupported' }
    );
  if (['listConfigs', 'getCollections', 'getQuery', 'getConfig', 'getRun'].includes(route.action))
    for (const version of [undefined, '2.0'])
      for (const variant of ['odd', 'serialize-once', 'serialize-failure'] as const)
        extra.push({
          name: `${variant}-${version ?? '1.0'}`,
          variant,
          headers: {
            ...(version ? { 'X-ReDBox-API-Version': version } : {}),
            ...(variant === 'serialize-failure' ? { 'If-None-Match': '*' } : {}),
          },
        });
  if (route.action === 'executeNamedQuery') {
    for (const version of ['1.0', '2.0']) {
      for (const [query, operator, records, retainedStatus, retainedRecords] of [
        ['queryName=typed-string&title=Référence%20🌏', false, 1],
        ['queryName=typed-string&title[$ne]=x', true, undefined, 200, 2],
        ['queryName=typed-string&title[$regex]=.*', true, undefined, 200, 2],
        ['queryName=typed-string&title[]=x', false],
        ['queryName=typed-string', false],
        ['queryName=typed-number&value[$ne]=0', true],
        ['queryName=typed-number&value=NaN', false],
        ['queryName=typed-number&value=1', false, 2],
        ['queryName=typed-boolean&value[$ne]=false', true],
        ['queryName=typed-boolean&value=yes', false],
        ['queryName=typed-boolean&value=true', false, 1],
        ['queryName=typed-date&value[$ne]=x', true],
        ['queryName=typed-date&value=invalid', false],
        ['queryName=typed-date&value=2026-01-01T00:00:00.000Z', false, 2],
        ['queryName=typed-array&value[$in]=x', true],
        ['queryName=typed-array&value[0]=x&value[1][$ne]=literal', true],
        ['queryName=typed-object&value[$ne]=literal', true, undefined, 200, 2],
        ['queryName=typed-object&value[$regex]=.*', true],
        ['queryName=typed-array&value=' + encodeURIComponent('["x",{"$ne":"literal"}]'), true],
        ['queryName=typed-object&value=' + encodeURIComponent('{"$ne":"literal"}'), true, undefined, 200, 2],
        ['queryName=typed-object&value=' + encodeURIComponent('{"$regex":".*"}'), true],
        ['queryName=typed-string&title[ordinary]=x', true],
        ['queryName=typed-string&title[a.b]=x', true],
        ['queryName=typed-string&title[0]=x&title[1][nested][$ne]=x', true],
        ['queryName=typed-array&value[0]=a&value[1]=b', false],
        ['queryName=typed-object&value=' + encodeURIComponent('{"label":"literal"}'), true],
      ] as const)
        extra.push({
          name: `security-${version}-${query}`,
          query,
          headers: { 'X-ReDBox-API-Version': version },
          security: { operator, records, retainedStatus, retainedRecords },
        });
    }
  }
  if (route.action === 'executeNamedQuery')
    for (const item of namedQueryLiteralCases)
      for (const version of ['1.0', '2.0'])
        extra.push({
          name: `raw-operand-${item.name}-${version}`,
          query: 'queryName=conversion-' + item.name + '&' + stringify({ term: JSON.parse(item.value) }),
          headers: { 'X-ReDBox-API-Version': version },
          conversion: { titles: item.titles, outcome: item.outcome },
        });
  if (route.action === 'executeNamedQuery' || ['getResults', 'downloadCSV', 'previewConfig'].includes(route.action)) {
    for (const item of [...namedQueryConversionCases, ...namedQueryLiteralCases])
      for (const version of ['1.0', '2.0'])
        extra.push({
          name: `conversion-${item.name}-${version}`,
          query:
            `${route.action === 'executeNamedQuery' ? 'queryName' : 'name'}=conversion-${item.name}` +
            (item.value !== undefined && route.action !== 'previewConfig'
              ? '&term=' + encodeURIComponent(item.value)
              : ''),
          headers: {
            'X-ReDBox-API-Version': version,
            ...(route.action === 'previewConfig' && route.controller === 'ReportController'
              ? { Origin: referenceOrigin }
              : {}),
          },
          ...(route.action === 'previewConfig' && route.controller === 'ReportController'
            ? { auth: false as const, cookie: true, csrf: true }
            : {}),
          ...(route.action === 'previewConfig'
            ? {
                raw: JSON.stringify({
                  ...defaultReport(item.name),
                  name: 'conversion-' + item.name,
                  databaseQuery: { queryName: 'conversion-' + item.name },
                  ...(item.value === undefined ? {} : { term: item.value }),
                }),
              }
            : {}),
          conversion: { titles: item.titles, outcome: item.outcome },
        });
    for (const definition of namedQueryDefaultDefinitions)
      for (const input of namedQueryDefaultInputs)
        for (const version of ['1.0', '2.0'])
          extra.push({
            name: `defaults-${definition.name}-${input.name}-${version}`,
            query:
              `${route.action === 'executeNamedQuery' ? 'queryName' : 'name'}=defaults-${definition.name}` +
              (input.query && route.action !== 'previewConfig' ? '&' + input.query : ''),
            headers: {
              'X-ReDBox-API-Version': version,
              ...(route.action === 'previewConfig' && route.controller === 'ReportController'
                ? { Origin: referenceOrigin }
                : {}),
            },
            ...(route.action === 'previewConfig' && route.controller === 'ReportController'
              ? { auth: false as const, cookie: true, csrf: true }
              : {}),
            ...(route.action === 'previewConfig'
              ? {
                  raw: JSON.stringify({
                    ...defaultReport(definition.name),
                    ...(input.name === 'omitted' ? {} : { term: input.value }),
                  }),
                }
              : {}),
            defaults: { configuration: definition.name, input: input.name },
          });
  }
  if (route.method === 'all')
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND'])
      extra.push({ name: `workspace-${method}`, method });
  if (['post', 'put', 'all'].includes(route.method))
    for (const version of ['1.0', '2.0'])
      for (const body of ['empty', 'absent', 'object'])
        extra.push({
          name: 'body-' + body + '-' + version,
          method: route.method === 'all' ? 'POST' : undefined,
          raw: body === 'object' ? '{}' : '',
          headers: {
            'X-ReDBox-API-Version': version,
            ...(body === 'absent' ? {} : { 'Content-Type': 'application/json' }),
            ...(body === 'empty' ? { 'Content-Length': '0' } : {}),
          },
        });
  return [
    ...scenarios,
    ...(read
      ? [
          { name: 'HEAD-v1', method: 'HEAD' },
          { name: 'HEAD-v2', method: 'HEAD', headers: { 'X-ReDBox-API-Version': '2.0' } },
          ...conditionals,
        ]
      : []),
    ...versions,
    ...extra,
  ].filter(s => !process.env.FM027_BODY_SWEEP || s.name.startsWith('body-'));
}
const key = (route: Route, s: Pick<Scenario, 'name'>) => coreRouteName(route.method, route.path) + ':' + s.name;
async function wire(
  url: string,
  method: string,
  headers: Record<string, string> = {},
  body = '',
  target?: string
): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        ...(target ? { path: target } : {}),
        headers: { ...headers, ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('aborted', () =>
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            text: Buffer.concat(chunks).toString(),
            aborted: true,
          })
        );
        res.on('error', reject);
        res.on('end', () =>
          resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString() })
        );
      }
    );
    req.setTimeout(10000, () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    req.end(body);
  });
}
const auth = { Authorization: 'Bearer pilot-api-token' };
async function session(f: Fixture) {
  const token = await wire(f.url + '/csrfToken', 'GET');
  const cookie = String((token.headers['set-cookie'] as string[])[0]).split(';')[0];
  const login = await wire(
    f.url + '/user/login_local',
    'POST',
    { Cookie: cookie, Origin: referenceOrigin, 'Content-Type': 'application/x-www-form-urlencoded' },
    new URLSearchParams({
      username: 'pilot-admin',
      password: 'pilot-password',
      _csrf: JSON.parse(token.text)._csrf,
    }).toString()
  );
  assert.equal(login.status, 302, login.text);
  return String((login.headers['set-cookie'] as string[])[0]).split(';')[0];
}
function target(route: Route, s: Scenario, runId: string, digest: string) {
  const missing = s.variant === 'missing';
  const oid = missing
    ? 'missing'
    : s.variant === 'private'
      ? 'private-record'
      : s.variant === 'foreign-record'
        ? 'foreign-record'
        : route.action === 'getDeletedRecord'
          ? 'deleted-record'
          : 'reference-record';
  const params: Record<string, string> = {
    branding: s.variant === 'foreign-brand' ? 'other' : s.variant === 'unknown-brand' ? 'missing' : 'default',
    portal: s.variant === 'portal' ? 'missing' : 'rdmp',
    oid,
    name: missing ? 'missing' : route.action === 'getMetaDefault' ? 'dataRecord' : 'records',
    recordType: missing ? 'missing' : 'dataRecord',
    type: missing ? 'missing' : 'dataRecord',
    format: s.variant === 'csv' ? 'csv' : s.variant === 'bad-format' ? 'exe' : 'json',
    digest: missing ? 'a'.repeat(64) : s.variant === 'invalid-schema' ? 'bad' : digest,
    id: missing ? '000000000000000000000099' : runId,
  };
  let path = route.path.replace(/:([A-Za-z]+)/g, (_m, name) => params[name]);
  if (s.variant === 'case') path = path.toUpperCase() + '/';
  const base = new URLSearchParams();
  if (route.action === 'executeNamedQuery') base.set('queryName', missing ? 'missing' : 'records');
  if (['get', 'getResults', 'downloadCSV'].includes(route.action) && route.controller === 'ReportController')
    base.set('name', missing ? 'missing' : 'records');
  if (route.action === 'downloadRecs') base.set('recType', 'dataRecord');
  if (['listRecords', 'listDeletedRecords', 'getRecordList', 'getDeletedRecordList'].includes(route.action))
    base.set('rows', '2');
  if (route.action === 'search') {
    base.set('type', 'dataRecord');
    base.set('searchStr', 'test');
    base.set('rows', '2');
  }
  if (s.query) for (const name of new URLSearchParams(s.query).keys()) base.delete(name);
  return path + '?' + base + (s.query ? '&' + s.query : '');
}
function replace(domain: object, method: string, fn: (...args: unknown[]) => unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(domain, method);
  Object.defineProperty(domain, method, { configurable: true, writable: true, value: fn });
  return () => {
    if (descriptor) Object.defineProperty(domain, method, descriptor);
    else Reflect.deleteProperty(domain, method);
  };
}
function faultTarget(f: Fixture, route: Route): [object, string, boolean] | undefined {
  const ref = f.data.reference,
    storage = f.data.storage();
  if (route.controller === 'webservice/RecordSchemaController')
    return [ref.schema.get(), 'resolve' + route.action[0].toUpperCase() + route.action.slice(1), false];
  if (route.controller.includes('Export')) return [storage, 'exportAllPlans', false];
  if (route.controller.includes('Siem'))
    return route.action === 'getConfig'
      ? [ref.appConfigs.get(), 'getAppConfigByBrandAndKey', false]
      : [SiemReads.prototype, route.action === 'getEvents' ? 'queryEvents' : 'getDeliveryStatus', false];
  if (route.controller.includes('NamedQuery') || route.action === 'executeNamedQuery')
    return [
      ref.queries.get(),
      (
        {
          listQueries: 'list',
          getCollections: 'getSupportedCollections',
          getQuery: 'getNamedQueryConfig',
          executeNamedQuery: 'getNamedQueryConfig',
        } as Record<string, string>
      )[route.action],
      false,
    ];
  if (route.controller.includes('Report'))
    return [
      ref.reports.get(),
      (
        {
          get: 'get',
          getResults: 'getResults',
          downloadCSV: 'getCSVResult',
          listConfigs: 'listConfigs',
          getConfig: 'getConfig',
          previewConfig: 'previewConfig',
        } as Record<string, string>
      )[route.action],
      false,
    ];
  if (route.controller.includes('Harvest')) return [f.data.harvest.get(), route.action, false];
  if (route.action === 'search') return [f.data.search.get(), 'searchFuzzy', false];
  if (route.action === 'getMetaDefault') return [ref.forms.get(), 'getFormByStartingWorkflowStep', true];
  if (route.action === 'listWorkspaces') return undefined;
  return [
    storage,
    ['listRecords', 'getRecordList', 'listDeletedRecords', 'getDeletedRecordList'].includes(route.action)
      ? 'getRecordSort'
      : route.action === 'getDeletedRecord'
        ? 'getDeletedRecordMeta'
        : 'getMeta',
    false,
  ];
}
const identityMaps = new WeakMap<Fixture, [string, string][]>();
async function normalized(f: Fixture, value: Wire) {
  const headers = { ...value.headers };
  for (const name of ['date', 'connection', 'keep-alive', 'x-request-id']) delete headers[name];
  if (headers['set-cookie'])
    headers['set-cookie'] = (headers['set-cookie'] as string[]).map(cookie =>
      cookie.replace(/^([^=]+)=[^;]*/, '$1=<session>').replace(/Expires=[^;]+/i, 'Expires=<time>')
    );
  let text = value.text.replace(
    /"(createdAt|updatedAt|lastSaveDate|dateCreated|dateModified|dateGenerated)":\s*"[^"]*"/g,
    '"$1":"<time>"'
  );
  let identities = identityMaps.get(f);
  if (!identities) {
    identities = [];
    for (const { name } of await f.client.db().listCollections().toArray()) {
      if (/session|agenda|job/i.test(name)) continue;
      for (const row of await f.client.db().collection(name).find({}).toArray()) {
        const label =
          name +
          ':' +
          String(row.redboxOid ?? row.eventId ?? row.name ?? row.sourceRunId ?? row.username ?? row.action ?? 'row');
        const id = String(row._id);
        if (/^[a-f0-9]{24}$/.test(id)) identities.push([id, label]);
        if (typeof row.incarnationId === 'string')
          identities.push([row.incarnationId, 'incarnation:' + String(row.redboxOid ?? 'row')]);
      }
    }
    identityMaps.set(f, identities);
  }
  for (const [id, label] of identities) text = text.replaceAll(id, label);
  return { status: value.status, headers, text, ...(value.aborted ? { aborted: true } : {}) };
}
async function seed(f: Fixture) {
  const refs = getReferenceRepositories(f.owner),
    brand = Object.assign(new BrandingModel(), f.brand);
  await refs.recordTypes.reviseDefinition('000000000000000000000021', { searchCore: 'default' });
  await f.data.reference.queries.get().create(brand, 'records', {
    collectionName: 'record',
    mongoQuery: {},
    sort: [{ 'metadata.title': 'ASC' }],
    queryParams: {},
    resultObjectMapping: { oid: 'redboxOid', title: 'metadata.title' },
  });
  await f.data.reference.reports.get().createConfig(brand, {
    name: 'records',
    title: 'Records',
    reportSource: 'database',
    databaseQuery: { queryName: 'records' },
    filter: [],
    columns: [{ label: 'Title', property: 'title' }],
    solrQuery: null,
    readOnly: false,
    canEdit: true,
    canDelete: true,
    canPreview: true,
  });
  for (const [name, type, path, format] of [
    ['typed-string', 'string', 'metadata.title'],
    ['typed-number', 'number', 'recordVersion'],
    ['typed-boolean', 'boolean', 'metadata.active'],
    ['typed-date', 'date', 'dateCreated', 'ISODate'],
    ['typed-array', 'array', 'metadata.literalArray'],
    ['typed-object', 'object', 'metadata.literalObject'],
  ] as const)
    await f.data.reference.queries.get().create(brand, name, {
      collectionName: 'record',
      mongoQuery: {},
      sort: [],
      resultObjectMapping: { oid: 'redboxOid' },
      queryParams: {
        [name === 'typed-string' ? 'title' : 'value']: { type, path, required: true, whenUndefined: 'ignore', format },
      },
    });
  for (const definition of namedQueryDefaultDefinitions) {
    await f.data.reference.queries.get().create(brand, 'defaults-' + definition.name, {
      collectionName: 'record',
      mongoQuery: {},
      sort: [{ 'metadata.title': 'ASC' }],
      resultObjectMapping: {},
      queryParams: { term: definition.parameter },
    });
    await f.data.reference.reports.get().createConfig(brand, defaultReport(definition.name));
  }
  for (const item of [...namedQueryConversionCases, ...namedQueryLiteralCases]) {
    await f.data.reference.queries.get().create(brand, 'conversion-' + item.name, {
      collectionName: 'record',
      mongoQuery: {},
      sort: [{ 'metadata.title': 'ASC' }],
      resultObjectMapping: {},
      queryParams: { term: item.parameter },
    });
    await f.data.reference.reports.get().createConfig(brand, {
      ...defaultReport(item.name),
      name: 'conversion-' + item.name,
      databaseQuery: { queryName: 'conversion-' + item.name },
    });
  }
  const storage = f.data.storage();
  await f.client
    .db()
    .collection('record')
    .updateOne(
      { redboxOid: 'reference-record' },
      {
        $set: {
          workflow: { stage: 'draft' },
          metadata: {
            title: 'Référence 🌏',
            active: true,
            defaultArray: ['a', 'b'],
            rank: 0,
            testDate: '2026-01-02T03:04:05.000Z',
            literalArray: ['x', { $ne: 'literal' }],
            literalObject: { $ne: 'literal' },
            literalschema: { $schema: 'https://example.org/schema' },
            literalschemaArray: [{ $schema: 'https://example.org/schema' }],
            memberschema: { kind: 'literal', $schema: 'https://example.org/schema' },
            literaldotted: { 'schema.org': 'Dataset' },
            literaldottedArray: [{ 'schema.org': 'Dataset' }],
            memberdotted: { kind: 'literal', 'schema.org': 'Dataset' },
            odd: {
              date: '2026-01-02T03:04:05.678Z',
              objectId: '0123456789abcdef01234567',
              unicode: '研究 🌏 café',
              nil: null,
            },
          },
        },
      }
    );
  await storage.create(
    brand,
    {
      redboxOid: 'private-record',
      metadata: { title: 'Private', active: false, defaultArray: [], rank: 10, testDate: '2025-01-02T03:04:05.000Z' },
      metaMetadata: { brandId: f.brand.id, type: 'dataRecord', form: 'dataRecord' },
      authorization: { view: ['somebody-else'], edit: [], viewRoles: [], editRoles: [] },
      workflow: { stage: 'draft' },
    },
    'dataRecord'
  );
  await f.client
    .db()
    .collection('record')
    .updateMany({}, { $set: { dateCreated: '2026-01-01T00:00:00.000Z', lastSaveDate: '2026-01-01T00:00:00.000Z' } });
  const snapshot = await storage.getMeta('reference-record');
  await f.client
    .db()
    .collection('deletedrecord')
    .insertOne({
      redboxOid: 'deleted-record',
      revision: 2,
      brandId: f.brand.id,
      lifecycleState: 'deleted',
      dateDeleted: '2026-01-03T00:00:00Z',
      deletedRecordMetadata: { ...snapshot, redboxOid: 'deleted-record', metadata: { title: 'Deleted title' } },
    });
  await storage.createRecordAudit!({
    redboxOid: 'reference-record',
    action: 'created' as never,
    user: { username: 'pilot-admin' },
    record: { metadata: { title: 'Référence 🌏' } },
    occurredAt: '2026-01-01T00:00:00Z',
  });
  const run = await getHarvestRepositories(f.owner).runs.createRun({
    brandId: f.brand.id,
    sourceRunId: 'source-1',
    recordType: 'dataRecord',
    sourceName: 'fixture',
    status: 'completed',
    startedAt: '2026-01-01T00:00:00Z',
  });
  await getSiemRepository(f.owner).capture({
    eventId: 'fm024-event',
    brandId: f.brand.id,
    eventType: 'fixture',
    category: 'test',
    severity: 'info',
    occurredAt: '2026-01-01T00:00:00Z',
    source: 'fixture',
    deliveryState: 'pending',
  });
  await seedReadSearch(f);
  const schema = await wire(f.url + '/default/rdmp/api/records/schemas/create/dataRecord', 'GET', auth);
  assert.equal(schema.status, 200, schema.text);
  assert.match(String(schema.headers.etag), /^"sha256:[a-f0-9]{64}"$/);
  return { runId: String(run.id), digest: String(schema.headers.etag).slice(8, -1) };
}
// Keep every original wire assertion, extending only the three successful
// viewer responses with the capabilities and references of the seeded rows.
function withViewerMetadata(route: Route, scenario: Scenario, expected: Wire): Wire {
  if (expected.status !== 200 || scenario.variant === 'serialize-once') return expected;
  const head = scenario.method === 'HEAD';
  const source = head
    ? (golden(
        'read',
        key(route, { name: scenario.name.endsWith('v2') || scenario.name.endsWith('2.0') ? 'v2' : 'v1' })
      ) as Wire)
    : expected;
  if (!source.text) return expected;
  const envelope = JSON.parse(source.text);
  const data = envelope.data ?? envelope;
  function usage(query: { name: string }) {
    const name = route.action === 'getQuery' ? 'records' : query.name;
    const title =
      name === 'records'
        ? 'Records'
        : /^(defaults|conversion)-/.test(name)
          ? 'Defaults ' + name.slice(name.indexOf('-') + 1)
          : '';
    return { ...query, usedBy: title ? [{ type: 'report', name: title, path: '/admin/report/' + name }] : [] };
  }
  const updated =
    route.action === 'listQueries'
      ? data.map(usage)
      : route.action === 'getQuery'
        ? usage(data)
        : {
            title: data.title,
            name: data.name,
            reportSource: 'database',
            querySource: 'database',
            databaseQuery: { queryName: 'records' },
            filter: data.filter,
            columns: data.columns.map((column: object) => ({ ...column, sortable: true })),
          };
  const text = JSON.stringify(envelope.data ? { ...envelope, data: updated } : updated);
  return {
    ...expected,
    headers: {
      ...expected.headers,
      'content-length': String(
        Number(expected.headers['content-length']) + Buffer.byteLength(text) - Buffer.byteLength(source.text)
      ),
    },
    text: head ? '' : text,
  };
}

// Keep the archived rows and model only the editor contract added since the capture.
// Policy, CSRF and parser refusals never reach the preview service.
function reportPreviewExpectation(scenario: Scenario, expected: Wire): Wire {
  const previewInput = scenario.conversion || scenario.defaults;
  if (expected.status !== 200 && expected.status !== 500 && !previewInput && !scenario.refusal) return expected;
  const envelope = JSON.parse(expected.text);
  const original = envelope.data ?? envelope;
  const v2 = !!(envelope.data || envelope.errors);
  const missing =
    scenario.defaults?.configuration === 'required' && ['empty', 'omitted'].includes(scenario.defaults.input);
  let status = expected.status;
  let text = expected.text;
  if (scenario.conversion?.outcome === 'refused') {
    assert.equal(status, 400);
    status = 422;
    const code = 'PREVIEW_UNSAFE_QUERY';
    text = JSON.stringify(v2 ? { errors: [{ code, detail: code }], meta: {} } : { message: code, details: '' });
  } else if (missing || status === 200) {
    if (missing) assert.equal(status, 500);
    status = 200;
    const result = missing ? { total: 0, pageNum: 1, recordsPerPage: 0, records: [], success: false } : original;
    const diagnostics = missing
      ? [
          {
            code: 'PREVIEW_UNSAFE_DEFINITION',
            field: 'parameters.term',
            reason: 'This query requires a preview parameter.',
            severity: 'error',
            line: 0,
            column: 0,
          },
        ]
      : previewInput
        ? []
        : ['oid', 'title'].map(field => ({
            code: 'UNKNOWN_FIELD',
            field: 'resultObjectMapping.' + field,
            reason: 'The selected guidance does not describe this path. Custom fields remain supported.',
            severity: 'warning',
            line: 0,
            column: 0,
          }));
    const data = {
      deadlineEnforced: true,
      ...result,
      valid: !missing,
      diagnostics,
      renderedRows: result.records.map(({ title }: { title: string }) => ({
        cells: previewInput ? [{ untrustedDisplayHtml: title, export: title }] : [],
      })),
      truncated: false,
      truncationReasons: [],
      limits: { rows: 100, responseBytes: 524288, inputBytes: 131072, timeMs: 5000 },
    };
    text = JSON.stringify(v2 ? { data, meta: {} } : data);
  } else if (original.status === false) {
    // Browser previews now use the same error envelope as API previews.
    const message = original.message;
    text = JSON.stringify(v2 ? { errors: [{ detail: message }], meta: {} } : { message, details: '' });
  }
  return {
    ...expected,
    status,
    headers: {
      ...expected.headers,
      'cache-control': 'no-store',
      'content-length': String(
        Number(expected.headers['content-length']) + Buffer.byteLength(text) - Buffer.byteLength(expected.text)
      ),
    },
    text,
  };
}

function reportSchemaRefusal(route: Route, scenario: Scenario) {
  if (route.controller !== 'ReportController' || !['get', 'getResults', 'downloadCSV'].includes(route.action))
    return undefined;
  if (scenario.name === 'nested-scalars')
    return { message: 'query.name', details: 'Invalid input: expected string, received array' };
  if (route.action === 'get') return undefined;
  if (scenario.name === 'nested-pagination' || scenario.name === 'duplicate-pagination') {
    const type = scenario.name === 'nested-pagination' ? 'object' : 'array';
    const message = 'Invalid input: expected string, received ' + type;
    return { message: message + ' | ' + message, details: '' };
  }
  return undefined;
}

const readSuiteTitle = 'FM-024 production record/query/schema differential over raw HTTP';
const readCaseTitle = (route: { controller: string; action: string; path: string }, scenario: { name: string }) =>
  `${route.controller}.${route.action} ${route.path} ${scenario.name}`;

// The API now accepts only scalar string filters. These cases stop at the
// request schema, before the historical query-conversion or storage responses.
const invalidNamedQueryShapes: Record<string, string[]> = {
  'nested-pagination': Array(5).fill('object'),
  'duplicate-pagination': Array(3).fill('array'),
  'nested-scalars': ['array', 'object', 'object', 'object', 'object'],
  'structured-sort': ['object', 'object'],
  'structured-search': ['object', 'array'],
  'structured-relationships': ['object', 'array'],
};

function namedQueryValidation(scenario: Scenario) {
  const message = (type: string) => 'Invalid input: expected string, received ' + type;
  const shapes = invalidNamedQueryShapes[scenario.name];
  if (shapes) return { message: shapes.map(message).join(' | '), details: '' };
  for (const key of new URLSearchParams(scenario.query).keys()) {
    const match = /^(term|title|value|apiVersion|apiversion)\[([^\]]*)\]/.exec(key);
    if (!match) continue;
    const title = 'query.' + match[1];
    const detail = message(/^\d*$/.test(match[2]) ? 'array' : 'object');
    return scenario.headers?.['X-ReDBox-API-Version'] === '2.0'
      ? { errors: [{ title, detail }], meta: {} }
      : { message: title, details: detail };
  }
  return undefined;
}

describe(readSuiteTitle, function () {
  this.timeout(900000);
  before(async () => {
    // Search goldens assert the exact records seeded by this suite.
    const port = process.env.HTTP_READ_SOLR_PORT;
    assert(port, 'disposable Solr required');
    const reset = await fetch(`http://127.0.0.1:${port}/solr/redbox/update?commit=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delete: { query: '*:*' } }),
      signal: AbortSignal.timeout(15_000),
    });
    assert.equal(reset.status, 200, await reset.text());

    try {
      for (const mode of modes) {
        console.log('FM024 host ' + mode);
        const f = await referenceProductionFixture(mode === 'fastify', undefined, undefined, {
          declarations: recordQueryReadDeclarations,
          configuration: {
            api: { max_requests: 3 },
            // This suite reads the same pending event across many routes. A real
            // retry sweep marks it ignored when no destinations are configured.
            agendaQueue: {
              options: { processEvery: '0.05 seconds' },
              jobs: {
                'SiemForwardingService-RetryFailedDeliveries': {
                  fnName: 'siemforwardingservice.retryFailedDeliveries',
                  schedule: { method: 'every', intervalOrSchedule: '1 day', opts: { skipImmediate: true } },
                },
              },
            },
            record: {
              search: { returnFields: ['id', 'full_text', 'date_object_modified'], maxRecordsPerPage: 4 },
              contextVariables: {},
            },
            auth: {
              roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
              rules: [
                { path: '/:branding/:portal(/*)', role: 'Admin', can_update: true },
                { path: '/:branding/:portal/api(/*)', role: 'Researcher', can_update: true },
              ],
            },
          },
        });
        try {
          const { runId, digest } = await seed(f),
            cookie = await session(f);
          const csrf = JSON.parse((await wire(f.url + '/csrfToken', 'GET', { Cookie: cookie })).text)._csrf;
          {
            const installation = (
              f.portal as Awaited<
                ReturnType<typeof import('../../../src/application/portal/index.js').createPortalFastifyApplication>
              >
            ).installation;
            for (const route of recordQueryReadDeclarations) {
              const bound = installation.routePlan.routes.filter(
                item => item.declaration.name === coreRouteName(route.method, route.path)
              );
              assert.equal(bound.length, 1, route.path);
              assert.equal(bound[0].declaration.controller, route.controller);
              assert.equal(bound[0].declaration.action, route.action);
            }
          }
          for (const route of recordQueryReadDeclarations) {
            const prepared = mutationWitnessCases(readSuiteTitle, forRoute(route), scenario =>
              readCaseTitle(route, scenario)
            );
            if (!prepared.length) continue;
            console.log('FM024 ' + mode + ' ' + route.controller + '.' + route.action);
            const positive = await wire(
              f.url + target(route, { name: 'positive' }, runId, digest),
              route.method === 'all' ? 'GET' : route.method.toUpperCase(),
              auth,
              route.method === 'post'
                ? JSON.stringify({
                    name: 'preview',
                    title: 'Preview',
                    reportSource: 'database',
                    databaseQuery: { queryName: 'records' },
                    filter: [],
                    columns: [],
                  })
                : ''
            );
            const etag = typeof positive.headers.etag === 'string' ? positive.headers.etag : '"fm024-no-etag"';
            for (const scenario of prepared) {
              let serializations = 0;
              const targetFault = faultTarget(f, route);
              const restoreParameters = () => {};
              let restore = () => {};
              if (scenario.variant === 'fault' && targetFault) {
                const [domain, method, observable] = targetFault;
                restore = replace(domain, method, () => {
                  const error = scenario.refusal
                    ? new AuditReadError(scenario.refusal, 'controlled domain refusal')
                    : new Error('secret FM024 backend diagnostic');
                  if (observable) return throwError(() => error);
                  throw error;
                });
              }
              if (['odd', 'serialize-once', 'serialize-failure'].includes(scenario.variant ?? '') && targetFault) {
                const [domain, method, observable] = targetFault;
                const odd = {
                  date: new Date('2026-01-02T03:04:05.678Z'),
                  objectId: new ObjectId('0123456789abcdef01234567'),
                  unicode: '研究 🌏 café\u2028',
                  nil: null,
                  large: 'α'.repeat(65537),
                  extra: { unfiltered: true },
                  integer: 9007199254740991,
                };
                const value =
                  scenario.variant === 'odd'
                    ? odd
                    : {
                        toJSON() {
                          serializations++;
                          if (scenario.variant === 'serialize-failure')
                            throw new Error('secret FM024 serializer diagnostic');
                          return odd;
                        },
                      };
                restore = replace(domain, method, () => (observable ? of(value) : value));
              }
              if (scenario.variant === 'stream-failure' && targetFault) {
                const [domain, method] = targetFault;
                restore = replace(domain, method, () =>
                  Readable.from(
                    (async function* () {
                      yield Buffer.from('[');
                      await new Promise(resolve => setTimeout(resolve, 10));
                      throw new Error('secret FM024 stream failure');
                    })()
                  )
                );
              }
              if (scenario.variant === 'unavailable-schema' && targetFault) {
                const [domain, method] = targetFault;
                restore = replace(domain, method, () => ({ kind: 'unavailable' }));
              }
              try {
                const headers: Record<string, string> = {
                  ...(scenario.auth === false
                    ? {}
                    : { Authorization: 'Bearer ' + (scenario.auth ?? 'pilot-api-token') }),
                  ...(scenario.cookie ? { Cookie: cookie } : {}),
                  ...(scenario.csrf ? { 'x-csrf-token': csrf } : {}),
                  ...scenario.headers,
                };
                for (const name of ['If-None-Match', 'If-Match'])
                  if (headers[name]) headers[name] = headers[name].replace('<etag>', etag);
                const method = scenario.method ?? (route.method === 'all' ? 'GET' : route.method.toUpperCase());
                const raw =
                  scenario.raw ??
                  (method === 'POST' && route.action === 'previewConfig'
                    ? JSON.stringify({
                        name: 'preview',
                        title: 'Preview',
                        reportSource: 'database',
                        databaseQuery: { queryName: 'records' },
                        filter: [],
                        columns: [],
                      })
                    : '');
                if (raw && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
                const id = key(route, scenario),
                  values = snapshots.get(id) ?? [];
                // The create route has no OID parameter. This case repeats the authorized schema read.
                const expectedCreateSchemaGrantRefresh =
                  route.action === 'create' && scenario.name === 'private-object'
                    ? { digest, brand: 'default', portal: 'rdmp', recordType: 'dataRecord' }
                    : undefined;
                const observer =
                  route.controller.endsWith('RecordSchemaController') &&
                  ['private-object', 'unknown-brand', 'unknown-portal'].includes(scenario.name)
                    ? await observeNoSideEffects(f, { expectedCreateSchemaGrantRefresh })
                    : undefined;
                let value;
                try {
                  value = await normalized(
                    f,
                    await authorizationWitness(`${readSuiteTitle} ${readCaseTitle(route, scenario)}`, () =>
                      wire(f.url + target(route, scenario, runId, digest), method, headers, raw)
                    )
                  );
                  if (observer) schemaEffects.set(id, await observer.differences());
                } finally {
                  observer?.restore();
                }
                values[modes.indexOf(mode)] = value;
                snapshots.set(id, values);
                if (scenario.variant?.startsWith('serialize-'))
                  calls.set(id, [...(calls.get(id) ?? []), serializations]);
              } catch (error) {
                failures.set(mode + ':' + key(route, scenario), String(error));
              } finally {
                restoreParameters();
                restore();
              }
            }
          }
          state.set(mode, [
            await f.client.db().collection('record').countDocuments(),
            await f.client.db().collection('deletedrecord').countDocuments(),
            await f.client.db().collection('recordschemaartifact').countDocuments(),
            await f.client.db().collection('recordschemareference').countDocuments(),
            await f.client.db().collection('report').countDocuments(),
          ]);
        } finally {
          await f.close();
        }
      }
    } finally {
    }
  });
  after(async () => {
    if (process.env.FM024_HTTP_REPORT)
      await writeFile(
        process.env.FM024_HTTP_REPORT,
        JSON.stringify(
          {
            snapshots: Object.fromEntries(snapshots),
            failures: Object.fromEntries(failures),
            serializationCalls: Object.fromEntries(calls),
            state: Object.fromEntries(state),
          },
          null,
          2
        )
      );
  });
  for (const route of recordQueryReadDeclarations)
    for (const scenario of forRoute(route))
      it(readCaseTitle(route, scenario), () => {
        const values = snapshots.get(key(route, scenario));
        const effects = schemaEffects.get(key(route, scenario));
        if (effects) assertNoObservedEffects(effects);
        assert(values?.[0], JSON.stringify(modes.map(mode => [mode, failures.get(mode + ':' + key(route, scenario))])));
        const refusal =
          route.action === 'executeNamedQuery' ? namedQueryValidation(scenario) : reportSchemaRefusal(route, scenario);
        if (refusal) {
          const text = JSON.stringify(refusal);
          assert.deepEqual(values[0], {
            status: 400,
            headers: {
              'cross-origin-opener-policy': 'same-origin-allow-popups',
              'cache-control': 'no-cache, private',
              pragma: 'no-cache',
              expires: '0',
              'surrogate-control': 'no-store',
              'content-type': 'application/json; charset=utf-8',
              'content-length': String(Buffer.byteLength(text)),
            },
            text,
          });
          return;
        }
        if (route.action === 'previewConfig') {
          const expected = golden('read', key(route, scenario)) as Wire;
          assert.deepEqual(values[0], reportPreviewExpectation(scenario, expected));
        } else if (route.action === 'getRecordList' && scenario.name === 'malicious-filter') {
          const expected = golden('read', key(route, scenario)) as Wire;
          assert.equal(expected.text, '{"message":"Invalid filter field.","details":""}');
          assert.deepEqual(values[0], { ...expected, text: '{"message":"Invalid filter fields","details":""}' });
        } else if (route.action === 'getStatistics') {
          // The authenticated summary uses the same policy and version envelopes
          // as listRuns. It accepts no filters, and the sole seeded run is old
          // and has no completion timestamp.
          const listOnlyFilters = [
            'nested-pagination',
            'duplicate-pagination',
            'negative-pagination',
            'dates-invalid',
            'dates-reversed',
          ];
          const name = listOnlyFilters.includes(scenario.name) ? 'v1' : scenario.name;
          const expected = golden('read', key(listHarvestRunsRoute, { name })) as Wire;
          if (expected.status !== 200) assert.deepEqual(values[0], expected);
          else {
            const summary = { runsLast7Days: 0, failedLast7Days: 0, runningNow: 0, lastSuccessfulRun: null };
            const v2 = expected.text
              ? Object.hasOwn(JSON.parse(expected.text), 'data')
              : name === 'HEAD-v2' || name.startsWith('conditional-HEAD-2.0');
            const text = JSON.stringify(v2 ? { data: summary, meta: {} } : summary);
            const result: Wire = {
              status: 200,
              headers: { ...expected.headers, 'content-length': String(Buffer.byteLength(text)) },
              text: scenario.method === 'HEAD' ? '' : text,
            };
            assert.deepEqual(values[0], result);
          }
        } else if (route.action === 'listRunChunks') {
          // This run has no records or chunks. Both pages must have identical wire
          // results, except that chunks do not accept the event operation filter.
          const page = scenario.name === 'nested-scalars' ? { name: 'v1' } : scenario;
          assertProductionContract('read', key(listHarvestRunEventsRoute, page), values[0]);
        } else if (
          route.action === 'getRun' &&
          values[0].status === 200 &&
          !scenario.variant?.startsWith('serialize') &&
          scenario.variant !== 'odd'
        ) {
          // Preserve the original wire contract plus the two counts on this empty run.
          const expected = golden('read', key(route, scenario)) as Wire;
          const extra = ',"chunksTotal":0,"eventsTotal":0';
          const detail: Wire = {
            ...expected,
            headers: {
              ...expected.headers,
              'content-length': String(Number(expected.headers['content-length']) + Buffer.byteLength(extra)),
            },
            text: expected.text.replace(
              '"chunks":[],"events":[]',
              '"chunks":[],"chunksTotal":0,"events":[],"eventsTotal":0'
            ),
          };
          assert.deepEqual(values[0], detail);
        } else if (
          route.action === 'listQueries' ||
          route.action === 'getQuery' ||
          (route.controller === 'ReportController' && route.action === 'get')
        ) {
          assert.deepEqual(
            values[0],
            withViewerMetadata(route, scenario, golden('read', key(route, scenario)) as Wire)
          );
        } else assertProductionContract('read', key(route, scenario), values[0]);
        if (scenario.conversion) {
          assert(values[0]);
          if (scenario.conversion.outcome === 'refused') {
            const preview = route.action === 'previewConfig';
            assert.equal(values[0].status, preview ? 422 : 400, values[0].text);
            assert.match(values[0].text, preview ? /PREVIEW_UNSAFE_QUERY/ : /parameter/);
            assert.equal(values[0].headers['content-disposition'], undefined);
            return;
          }

          if (scenario.conversion.outcome === 'mongo-error') {
            // Retain each action's original safe error, including legacy browser
            // report/CSV 200 error envelopes. Never rewrite the $in predicate.
            assert.equal(values[0].status, ['getResults', 'downloadCSV'].includes(route.action) ? 200 : 500);
            assert.match(values[0].text, /Internal server error/);
            assert.doesNotMatch(values[0].text, /cannot nest|MongoServerError|\$schema/);
            assert.equal(values[0].headers['content-disposition'], undefined);
            return;
          }
          assert.equal(values[0].status, 200, values[0].text);
          const titles = scenario.conversion.titles;
          if (route.action === 'downloadCSV') {
            assert.match(String(values[0].headers['content-disposition']), /attachment/);
            assert.deepEqual(values[0].text.trimEnd().split(/\r?\n/), ['Title', ...titles]);
          } else {
            const body = JSON.parse(values[0].text),
              result = body.data ?? body;
            assert.equal(route.action === 'executeNamedQuery' ? result.summary.numFound : result.total, titles.length);
            assert.deepEqual(
              result.records.map((record: { title: string }) => record.title),
              titles
            );
          }
          return;
        }
        if (scenario.defaults) {
          assert(values[0]);

          const { configuration, input } = scenario.defaults;
          const report = route.action !== 'executeNamedQuery';
          // Report parameters historically normalize explicit empty filters to
          // undefined. Direct named-query requests preserve the empty string.
          const omitted = input === 'omitted' || (report && input === 'empty');
          const refused = input === 'operator' || (omitted && configuration === 'required');
          if (route.action === 'previewConfig' && omitted && configuration === 'required') {
            assert.equal(values[0].status, 200);
            const body = JSON.parse(values[0].text);
            assert.equal((body.data ?? body).valid, false);
            return;
          }
          const status =
            input === 'operator'
              ? 400
              : refused
                ? route.action === 'downloadCSV' || route.action === 'getResults'
                  ? 200
                  : 500
                : 200;
          assert.equal(values[0].status, status, values[0].text);
          if (refused) {
            assert.match(values[0].text, input === 'operator' ? /parameter/ : /Internal server error/);
            assert.equal(values[0].headers['content-disposition'], undefined);
            if (status === 200)
              assert.equal((JSON.parse(values[0].text).data ?? JSON.parse(values[0].text)).status, false);
          } else {
            const count = omitted
              ? configuration === 'no-default'
                ? 2
                : configuration === 'null-default'
                  ? 0
                  : 1
              : input === 'empty'
                ? 0
                : 1;
            if (route.action === 'downloadCSV') {
              assert.match(String(values[0].headers['content-disposition']), /attachment/);
              const expected = [
                'Title',
                ...(count === 2 ? ['Private', defaultQueryTitle] : count ? [defaultQueryTitle] : []),
              ];
              assert.deepEqual(values[0].text.trimEnd().split(/\r?\n/), expected);
            } else {
              const body = JSON.parse(values[0].text),
                result = body.data ?? body;
              assert.equal(route.action === 'executeNamedQuery' ? result.summary.numFound : result.total, count);
              assert.equal(result.records.length, count);
              if (count === 1) assert.equal(result.records[0].title, defaultQueryTitle);
            }
          }
          return;
        }
        if (scenario.security) {
          assert(values[0]);

          if (scenario.security.operator) {
            assert.equal(values[0].status, 400, values[0].text);
            assert.match(values[0].text, /parameter/);
            assert.equal(values[0].headers['content-disposition'], undefined);
          } else {
            if (scenario.security.records !== undefined) {
              const body = JSON.parse(values[0].text);
              assert.equal((body.data ?? body).summary.numFound, scenario.security.records);
            }
          }
          return;
        }
        assert(values[0], failures.get('fastify:' + key(route, scenario)));
        if (scenario.control && scenario.query?.includes('[toString]')) {
          const control = snapshots.get(key(route, { name: scenario.control }));
          assert(control?.[0]);
          assert.deepEqual(values[0], control[0], 'Structured version input keeps the safe default');
        }
        if (route.action === 'downloadRecs' && scenario.method === 'HEAD' && values[0].status === 200) {
          assert.equal(values[0].headers['transfer-encoding'], 'chunked');
          assert.equal(values[0].text, '');
        }
        if (scenario.variant === 'stream-failure') {
          assert.equal(values[0].aborted, true);
          assert.equal(values[0].text, '[');
        }
        if (
          scenario.name === 'private-object' &&
          [
            'getObjectMeta',
            'getMeta',
            'getDeletedRecord',
            'getPermissions',
            'getRelatedRecords',
            'getRecordAudit',
          ].includes(route.action) &&
          !route.path.includes('deletedrecords') &&
          route.action !== 'getDeletedRecord'
        )
          assert.equal(values[0].status, 403);
        if (
          scenario.name === 'foreign-object' &&
          ['getObjectMeta', 'getMeta', 'getPermissions', 'getRelatedRecords', 'getRecordAudit'].includes(route.action)
        )
          assert.equal(values[0].status, 404);
        if (
          scenario.name === 'private-object' &&
          route.controller === 'webservice/RecordSchemaController' &&
          route.action === 'update'
        )
          assert.equal(values[0].status, 404);
        if (scenario.name === 'page-sort' && route.action === 'listRecords') {
          const body = JSON.parse(values[0].text);
          assert.equal(body.summary.start, 1);
          assert.equal(body.records.length, 0);
        }
        if (
          scenario.name === 'row-bounds' &&
          ['listRecords', 'listDeletedRecords', 'getRecordList', 'getDeletedRecordList', 'search'].includes(
            route.action
          ) &&
          route.controller !== 'webservice/SearchController'
        )
          assert.equal(values[0].status, 400);
        if (scenario.name === 'search-or-injection' && route.action === 'search') {
          assert.equal(values[0].status, 200);
          const body = JSON.parse(values[0].text);
          assert.equal(body.totalItems, 1);
          assert.equal(body.records[0].id, 'visible');
        }
        if (scenario.method === 'HEAD') assert.equal(values[0].text, '');
        if (scenario.refusal) {
          assert.equal(
            values[0].status,
            route.controller === 'ReportController' && ['getResults', 'downloadCSV'].includes(route.action)
              ? 200
              : scenario.refusal
          );
          assert.match(values[0].text, /controlled domain refusal/);
        }
        if (values[0].status === 304) {
          assert.equal(values[0].text, '');
          for (const name of ['content-type', 'content-length', 'transfer-encoding'])
            assert.equal(values[0].headers[name], undefined);
        }
        if (scenario.name === 'v1')
          assert.equal(
            values[0].status,
            route.action === 'listWorkspaces'
              ? 302
              : route.action === 'previewConfig' && route.controller === 'ReportController'
                ? 403
                : 200,
            values[0].text
          );
        if (scenario.variant === 'fault' || scenario.variant === 'serialize-failure')
          assert(!/secret FM024/.test(values[0].text));
        if (
          scenario.variant === 'odd' &&
          values[0].status === 200 &&
          route.controller !== 'webservice/SiemController'
        ) {
          assert(values[0].text.includes('研究 🌏 café'));
          assert(values[0].text.includes('0123456789abcdef01234567'));
          assert(values[0].text.includes('2026-01-02T03:04:05.678Z'));
          assert(values[0].text.includes('"nil":null'));
          assert(values[0].text.includes('α'.repeat(65537)));
          assert(values[0].text.includes('"unfiltered":true'));
        }
        if (scenario.variant === 'serialize-once' && route.controller !== 'webservice/SiemController')
          assert.deepEqual(calls.get(key(route, scenario)), [1]);
      });
  it('preserves persisted read/discovery state against recorded native expectations', () => {
    assertProductionContract('read', 'persisted-state', { state: state.get('fastify') });
  });
});
/** Exact instances are part of the public problem contract: never sanitize them. */
const schemaTargetSuite = 'FM-031 schema request-target problem instances';
describe(schemaTargetSuite, function () {
  this.timeout(600000);
  for (const rootContext of ['/portal', ''])
    for (const reduced of [false, true]) {
      const cases = recordSchemaReadRoutes.flatMap(route =>
        ['action', 'validation', 'anonymous'].flatMap(kind =>
          ['GET', 'HEAD'].flatMap(method =>
            [false, true].map(absolute => {
              const relative = route.path
                .replace(':branding', 'default')
                .replace(':portal', 'rdmp')
                .replace(':recordType', 'missing-type')
                .replace(':oid', 'reference-record')
                .replace(':digest', kind === 'validation' ? 'invalid-digest' : 'a'.repeat(64));
              const pathname = rootContext + relative;
              const query =
                kind === 'validation' && route.action !== 'immutable'
                  ? '?operation[]=unsupported&probe=http://query.invalid/'
                  : '?probe=http://query.invalid/';
              return {
                route,
                kind,
                method,
                absolute,
                relative,
                pathname,
                target: (absolute ? 'http://attacker-controlled.invalid' : '') + pathname + query,
              };
            })
          )
        )
      );
      const profile = `root=${rootContext || '/'} reduced=${reduced}`;
      describe(profile, () => {
        const title = (c: (typeof cases)[number]) => `${c.route.action} ${c.kind} ${c.method} absolute=${c.absolute}`;
        const observations: Wire[][] = [[], [], []];
        before(async () => {
          try {
            for (const mode of modes) {
              const policies = portalHttpPolicies();
              if (reduced) policies['webservice/RecordSchemaController'] = ['noCache', 'brandingAndPortal'];
              const f = await referenceProductionFixture(mode === 'fastify', policies, undefined, {
                declarations: recordQueryReadDeclarations,
                rootContext,
              });
              try {
                const selected = mutationWitnessCases(`${schemaTargetSuite} ${profile}`, cases, title);
                for (const c of selected) {
                  const send = () =>
                    authorizationWitness(`${schemaTargetSuite} ${profile} ${title(c)}`, () =>
                      wire(
                        f.url,
                        c.method,
                        {
                          Accept: 'application/json',
                          ...(c.kind === 'anonymous' ? {} : auth),
                          ...(c.kind === 'validation' ? { 'If-None-Match': 'invalid' } : {}),
                        },
                        '',
                        c.target
                      )
                    );
                  const value = await normalized(
                    f,
                    c.kind === 'anonymous' && c.route.action !== 'immutable'
                      ? await withoutSideEffects(f, send)
                      : await send()
                  );
                  observations[modes.indexOf(mode)][cases.indexOf(c)] = value;
                }
              } finally {
                await f.close();
                assert.equal(persistenceStatus(f.owner).pools, 0);
              }
            }
          } finally {
          }
          if (process.env.FM031_RESULTS)
            await writeFile(
              process.env.FM031_RESULTS + `/schema-targets-${rootContext ? 'portal' : 'root'}-${reduced}.json`,
              JSON.stringify({ cases, observations }, null, 2)
            );
        });
        cases.forEach((c, index) =>
          it(title(c), () => {
            const values = observations.map(host => host[index]);

            const response = values[0];
            assert.equal(
              response.status,
              c.kind === 'validation'
                ? 400
                : c.kind === 'anonymous' || reduced
                  ? 401
                  : c.route.action === 'update'
                    ? 409
                    : 404
            );
            const get =
              observations[0][
                cases.findIndex(
                  item =>
                    item.route === c.route &&
                    item.kind === c.kind &&
                    item.absolute === c.absolute &&
                    item.method === 'GET'
                )
              ];
            assert.equal(response.headers['content-length'], get.headers['content-length']);
            if (c.method === 'HEAD') assert.equal(response.text, '');
            else {
              assert.equal(
                JSON.parse(response.text).instance,
                c.kind === 'anonymous' && !reduced ? c.relative : c.pathname
              );
              assert(!response.text.includes('attacker-controlled.invalid'));
              assert(!response.text.includes('query.invalid'));
            }
          })
        );
      });
    }
});

goldenControls('read');
goldenControls('read-actor');
