import { getConfigurationRepositories } from '../../../src/persistence/configuration/runtime';
import { adminUsersApiRoutes } from '../../../src/api-routes/groups/admin-users';
import { adminTranslationApiRoutes } from '../../../src/api-routes/groups/admin-translation';
import { generationModelAdminRoutes } from '../../../src/api-routes/groups/ai-models';
import { generationProfileAdminRoutes } from '../../../src/api-routes/groups/ai-profiles';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { ObjectId, type Document } from 'mongodb';
import { of, throwError } from 'rxjs';
import sinon from 'sinon';
import { identityAdministrationDeclarations as routes } from '../../../src/http/identityRoutes';
import { queryReadRoutes } from '../../../src/http/readRoutes';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { HttpIdentity } from '../../../src/http/express/identity';
import { PersistenceError } from '../../../src/persistence/errors';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime';
import { RoleModel } from '../../../src/model/storage/RoleModel';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture';
import { retainedIdentityExpress } from './retainedIdentityExpress';
import type { createPortalFastifyApplication } from '../../../src/application/portal/application';

type Fixture = Awaited<ReturnType<typeof referenceProductionFixture>>;
type Route = (typeof routes)[number];
type Wire = { status: number; headers: Record<string, unknown>; text: string; aborted?: boolean };
type Scenario = {
  name: string;
  auth?: string | false;
  cookie?: boolean;
  csrf?: boolean;
  login?: 'foreign' | 'linked' | 'reader';
  version?: string;
  query?: string;
  method?: string;
  target?: 'alias' | 'disabled' | 'foreign' | 'shared' | 'missing' | 'bad';
  body?: 'array' | 'invalid' | 'parser' | 'empty' | 'absent' | 'object';
  brand?: 'other' | 'unknown';
  origin?: string;
  fault?: 'domain' | 'audit' | 'roles' | 'serialization' | 'once';
  stale?: boolean;
  control?: string;
};
const modes = ['retained', 'express', 'fastify'] as const;
const ids = {
  admin: '000000000000000000000015',
  reader: '000000000000000000000017',
  foreign: '000000000000000000000018',
  primary: '000000000000000000000051',
  secondary: '000000000000000000000052',
  alias: '000000000000000000000053',
  disabled: '000000000000000000000054',
  shared: '000000000000000000000055',
  aliasAdmin: '000000000000000000000056',
  disabledAdmin: '000000000000000000000057',
  orphan: '000000000000000000000058',
  cyclic: '000000000000000000000059',
  otherTarget: '000000000000000000000060',
  otherSecondary: '000000000000000000000061',
};
const baseScenarios: Scenario[] = [
  { name: 'v1' },
  { name: 'case-trailing' },
  { name: 'v2', version: '2.0' },
  { name: 'query-v2', query: 'apiVersion=2.0' },
  { name: 'conflicting-version', version: '2.0', query: 'apiVersion=1.0' },
  { name: 'browser-session', auth: false, cookie: true, csrf: true },
  { name: 'API-bearer-only', auth: 'pilot-api-token', cookie: false, csrf: false },
  { name: 'session-no-csrf', auth: false, cookie: true, csrf: false },
  { name: 'session-invalid-bearer', auth: 'invalid', cookie: true, csrf: true },
  { name: 'distinct-browser-and-API-actors', auth: 'reader-token', cookie: true, csrf: true },
  { name: 'AJAX-with-CSRF', auth: false, cookie: true, csrf: true },
  { name: 'anonymous', auth: false, cookie: false, csrf: false },
  { name: 'missing-actor', auth: false, cookie: true, csrf: true, stale: true },
  { name: 'reader', auth: 'reader-token', cookie: false },
  { name: 'foreign-role', auth: 'foreign-token', cookie: false },
  { name: 'foreign-brand-denied', brand: 'other' },
  { name: 'other-brand-success', brand: 'other', auth: 'foreign-token', cookie: true, csrf: true, login: 'foreign' },
  { name: 'unknown-brand', brand: 'unknown' },
  { name: 'foreign-target', target: 'foreign' },
  { name: 'shared-target', target: 'shared' },
  { name: 'missing-target', target: 'missing' },
  { name: 'bad-target', target: 'bad' },
  { name: 'linked-target', target: 'alias' },
  { name: 'disabled-target', target: 'disabled' },
  { name: 'linked-actor', auth: 'alias-admin-token', cookie: false, csrf: true },
  { name: 'disabled-actor', auth: 'disabled-admin-token', cookie: false },
  { name: 'linked-browser-actor', auth: false, cookie: true, csrf: true, login: 'linked' },
  { name: 'disabled-browser-actor', auth: false, cookie: true, csrf: true },
  { name: 'linked-disabled-browser-actor', auth: false, cookie: true, csrf: true, login: 'linked' },
  { name: 'orphan-actor', auth: 'orphan-token', cookie: false },
  { name: 'cyclic-actor', auth: 'cyclic-token', cookie: false },
  { name: 'foreign-origin', origin: 'https://foreign.invalid' },
  { name: 'array-body', body: 'array' },
  { name: 'invalid-body', body: 'invalid' },
  { name: 'parser-before-auth', auth: false, cookie: false, body: 'parser' },
  { name: 'nested-query', query: 'id[bad]=x&primaryUserId[bad]=x&searchBy[bad]=x&query[bad]=x&page[bad]=2' },
  { name: 'duplicate-query', query: 'id=x&id=y&query=x&query=y&page=1&page=2' },
  { name: 'domain-failure', fault: 'domain' },
  { name: 'domain-failure-v2', fault: 'domain', version: '2.0' },
  { name: 'audit-failure', fault: 'audit' },
  { name: 'role-failure', fault: 'roles' },
  { name: 'version-array', query: 'apiVersion[]=2.0' },
  { name: 'version-mixed', query: 'apiVersion[0]=2.0&apiVersion[1][toString]=bad', control: 'safe-version' },
  { name: 'version-alias', query: 'apiversion[toString]=bad', control: 'safe-version' },
  { name: 'linked-disabled-actor', auth: 'alias-admin-token', cookie: false },
  { name: 'include-disabled', query: 'includeDisabled=true' },
  { name: 'pagination', query: 'page=2&pageSize=1' },
  { name: 'unfiltered-users', query: 'searchBy=&query=&includeDisabled=true' },
  { name: 'safe-version', query: 'apiVersion[unknown]=invalid' },
  ...Object.getOwnPropertyNames(Object.prototype).map(key => ({
    name: 'version-' + key,
    query: `apiVersion[${key}]=bad`,
    control: 'safe-version',
  })),
];
const scopedRoutes = new Set<Route>([
  ...adminUsersApiRoutes, ...adminTranslationApiRoutes, ...generationModelAdminRoutes, ...generationProfileAdminRoutes,
]);
assert.equal(scopedRoutes.size, 36);
assert.equal(new Set([...scopedRoutes].map(route => route.method + ' ' + route.path)).size, 36);
const translationImport = { json: JSON.stringify({ greeting: 'Updated greeting' }), keepUnknown: false };
function scopedCases(route: Route): Scenario[] {
  const bearer = (name: string) => {
    const scenario = baseScenarios.find(item => item.name === name);
    assert(scenario && scenario.auth);
    return scenario.auth;
  };
  const scenarios: Scenario[] = [
    { name: 'admin-action' },
    { name: 'admin-anonymous', cookie: false, csrf: false },
    { name: 'admin-role-revoked' },
    { name: 'admin-reader', login: 'reader' },
    { name: 'admin-foreign', login: 'foreign' },
    { name: 'admin-conflict', auth: bearer('distinct-browser-and-API-actors') },
    { name: 'admin-bearer', auth: bearer('API-bearer-only'), cookie: false, csrf: false },
  ];
  if (route.method !== 'get') {
    scenarios.push(
      { name: 'admin-csrf', csrf: false },
      { name: 'admin-origin', origin: 'https://outside.invalid' },
      { name: 'admin-conflict-parser', auth: bearer('distinct-browser-and-API-actors'), body: 'parser' },
      { name: 'admin-parser-before-session', cookie: false, csrf: false, body: 'parser' },
      { name: 'admin-parser-before-csrf', csrf: false, body: 'parser' }
    );
  }
  if (route.controller === 'AdminController' && route.method === 'get')
    scenarios.push({ name: 'admin-version', version: '2.0' });
  if (route.action === 'getUsers') scenarios.push(
    { name: 'admin-page', query: 'page=1&pageSize=1&query=primary&sort=username' },
    { name: 'admin-invalid-query', query: 'page=0' },
    { name: 'admin-policy-before-query', login: 'foreign', query: 'page=0' }
  );
  if (route.action === 'exportBundle') scenarios.push({ name: 'admin-invalid-query', query: 'overridesOnly=maybe' });
  if (['updateRoleDescription', 'updateDisplayName', 'createConnection', 'create'].includes(route.action))
    scenarios.push({ name: 'admin-invalid-body', body: 'object' },
      { name: 'admin-policy-before-body', login: 'foreign', body: 'object' });
  return scenarios;
}
function scopedBody(action: string) {
  switch (action) {
    case 'updateRoleDescription': return { description: 'Fixture administrators' };
    case 'updateUserRoles': return { userid: ids.primary, roles: ['Admin'] };
    case 'updateDisplayName': return { displayName: 'Fixture English' };
    case 'revertEntry': return { key: 'greeting' };
    case 'previewImport': case 'applyImport': return translationImport;
    case 'createConnection': return { key: 'fixture', name: 'Fixture', adapterId: 'fake',
      enabled: true, authStrategy: 'none', timeoutMs: 1000 };
    case 'create': return { name: 'Fixture profile', sourceRecordType: 'dataRecord', targetFormName: 'dataRecord' };
    // Provider operations never receive a usable connection or prompt.
    default: return {};
  }
}
function checkScoped(route: Route, s: Scenario, wire: Wire, state: Record<string, unknown[]>) {
  const users = route.controller === 'AdminController';
  assert(!wire.aborted);
  const sweep = s.name.startsWith('body-');
  if (s.name === 'admin-conflict-parser') {
    // Translation and generation reject Authorization before their private JSON parsers.
    assert.equal(wire.status, users ? 400 : 403);
    return;
  }
  if (sweep && !route.controller.startsWith('Generation')) {
    if (route.action === 'removeRoleMember') {
      assert.equal(wire.status, 200);
      const response = JSON.parse(wire.text);
      assert.equal((s.version === '2.0' ? response.data : response).status, true);
      assert.match(JSON.stringify(state.useraudit), /remove-role-member/);
    } else {
      assert.equal(wire.status, 400);
      if (users) {
        const error = JSON.parse(wire.text);
        if (s.version === '2.0') {
          assert.deepEqual(error.meta, {});
          assert.equal(error.errors[0].detail, 'Invalid administration request');
        } else assert.equal(error.message, 'Invalid administration request');
      }
    }
    return;
  }
  if (s.name.startsWith('admin-parser') || s.name.startsWith('admin-invalid')) {
    if (route.controller.startsWith('Generation'))
      assert.equal(JSON.parse(wire.text).error.code, 'GENERATION_REQUEST_INVALID');
    if (route.controller === 'TranslationController')
      assert.equal(JSON.parse(wire.text).message, 'Invalid translation request');
    assert.equal(wire.status, 400);
    return;
  }
  if (!sweep && !['admin-action', 'admin-page', 'admin-version'].includes(s.name)) {
    const credentials = ['admin-anonymous', 'admin-bearer', 'admin-conflict'].includes(s.name);
    assert.equal(wire.status, users && credentials ? 401 : 403);
    assert.equal(state.useraudit.length, 0);
    if (users && s.name === 'admin-origin') assert.match(wire.text, /Cross-origin request denied/);
    if (users && s.name === 'admin-csrf') assert.match(wire.text, /Invalid CSRF token/);
    if (route.controller.startsWith('Generation'))
      assert.equal(JSON.parse(wire.text).error.code, 'GENERATION_SOURCE_FORBIDDEN');
    if (route.controller === 'TranslationController')
      assert.equal(JSON.parse(wire.text).message, 'Brand Admin permission required');
    return;
  }
  const envelope = JSON.parse(wire.text);
  if (s.name === 'admin-version') {
    assert.deepEqual(Object.keys(envelope).sort(), ['data', 'meta']);
    assert.deepEqual(envelope.meta, {});
  }
  const result = s.name === 'admin-version' ? envelope.data : envelope;
  if (route.controller.startsWith('Generation') && (sweep || !['overview', 'create', 'createConnection'].includes(route.action))) {
    if (route.controller === 'GenerationProfileAdminController' && route.action === 'retire') {
      assert.equal(wire.status, 409);
      assert.equal(result.error.code, 'GENERATION_INVALID_STATE');
      return;
    }
    const invalid = ['create', 'createConnection', 'testConnection', 'createModel', 'updateDraft', 'publish', 'tryPrompt', 'duplicate', 'save'].includes(route.action);
    assert.equal(wire.status, invalid ? 400 : 404);
    assert.equal(result.error.code, invalid ? 'GENERATION_REQUEST_INVALID' : 'GENERATION_ACTION_NOT_AVAILABLE');
    return;
  }
  assert.equal(wire.status, 200);
  assert(result && !result.error);
  switch (route.action) {
    case 'getUsers':
      if (s.name === 'admin-page') {
        assert.equal(result.summary.page, 1);
        assert.equal(result.records.length, 1);
        assert.equal(result.records[0].username, 'primary');
      } else {
        assert(Array.isArray(result) && result.some(row => row.username === 'primary'));
        assert(!result.some(row => row.username === 'secondary'));
      }
      break;
    case 'getBrandRoles':
      assert(Array.isArray(result) && result.some(row => row.name === 'Admin'));
      assert(!result.some(row => row.name === 'Researcher'));
      break;
    case 'getUserOptions': assert(result.signInMethods.includes('local')); break;
    case 'updateRoleDescription': case 'removeRoleMember': case 'updateUserRoles': {
      assert.equal(result.status, true);
      const action = route.action === 'updateRoleDescription' ? 'update-role-description'
        : route.action === 'removeRoleMember' ? 'remove-role-member' : 'update-user-roles';
      assert(JSON.stringify(state.useraudit).includes(action));
      if (route.action === 'updateRoleDescription') assert.match(JSON.stringify(state.role), /Fixture administrators/);
      if (route.action === 'removeRoleMember') assert.deepEqual(result.roles.map((role: { name: string }) => role.name), ['Researcher']);
      break;
    }
    case 'languageSummaries': assert(Array.isArray(result) && result.some(row => row.code === 'en')); break;
    case 'editorEntries': assert(Array.isArray(result) && result.some(row => row.key === 'greeting')); break;
    case 'updateDisplayName':
      assert.equal(result.displayName, 'Fixture English');
      assert.match(JSON.stringify(state.i18nbundle), /Fixture English/);
      break;
    case 'previewImport': assert.equal(result.counts.changed, 1); break;
    case 'applyImport':
      assert.equal(result.applied, 1);
      assert.equal(result.failed, 0);
      assert.match(JSON.stringify(state.i18nbundle), /Updated greeting/);
      break;
    case 'revertEntry': assert.match(JSON.stringify(state.i18nbundle), /"greeting":"Hello"/); break;
    case 'exportBundle': assert.match(JSON.stringify(result), /Fixture greeting/); break;
    case 'overview':
      if (route.controller === 'GenerationModelAdminController') {
        assert(Array.isArray(result.connections) && result.adapters.includes('fake'));
      } else assert(Array.isArray(result.profiles) && Array.isArray(result.forms));
      break;
    case 'createConnection':
      assert.equal(result.adapterId, 'fake');
      assert.equal(state.generationmodelconnection.length, 1);
      break;
    case 'create':
      assert.equal(result.name, 'Fixture profile');
      assert.equal(result.versions[0].status, 'draft');
      assert.equal(result.versions[0].createdBy, ids.admin);
      assert.equal(state.generationprofile.length, 1);
      assert.equal(state.generationprofileversion.length, 1);
      break;
    default: assert.fail('Unclassified scoped action ' + route.action);
  }
}
const observations = new Map<string, unknown[]>();
const flows = new Map<string, unknown[]>();
const cases: { key: string; route: Route; scenario: Scenario; reduced: boolean }[] = [];
for (const reduced of [false, true])
  for (const route of routes) {
    const scenarios: Scenario[] = scopedRoutes.has(route) ? scopedCases(route) : reduced
      ? [
          { name: 'anonymous-v1', auth: false, cookie: false, csrf: false, body: 'invalid' },
          { name: 'anonymous-v2', auth: false, cookie: false, csrf: false, body: 'invalid', version: '2.0' },
          { name: 'missing-actor-v1', auth: false, cookie: true, csrf: true, stale: true, body: 'invalid' },
          {
            name: 'missing-actor-v2',
            auth: false,
            cookie: true,
            csrf: true,
            stale: true,
            body: 'invalid',
            version: '2.0',
          },
        ]
      : [
          ...baseScenarios,
          ...(['listSystemRoles', 'getBrandRoles', 'getAppConfig'].includes(route.action)
            ? [
                { name: 'serialization-once', fault: 'once' as const },
                { name: 'serialization-failure', fault: 'serialization' as const },
              ]
            : []),
          ...(route.method === 'get'
            ? [
                { name: 'HEAD', method: 'HEAD' },
                { name: 'conditional-GET', query: 'apiVersion=2.0', method: 'GET' },
                { name: 'conditional-HEAD', method: 'HEAD' },
              ]
            : []),
        ];
    if (!reduced && ['post', 'put'].includes(route.method))
      for (const version of ['1.0', '2.0'])
        for (const body of ['empty', 'absent', 'object'] as const)
          scenarios.push({ name: 'body-' + body + '-' + version, body, version, cookie: true, csrf: true });
    for (const scenario of scenarios.filter(s => !process.env.FM027_BODY_SWEEP || s.name.startsWith('body-')))
      cases.push({
        key: `${reduced ? 'reduced' : 'default'} ${route.method} ${route.path} ${scenario.name}`,
        route,
        scenario,
        reduced,
      });
  }
if (!process.env.FM027_BODY_SWEEP) {
  for (const reduced of [false, true]) {
    const selected = cases.filter(test => test.reduced === reduced && test.scenario.name === 'admin-action');
    assert.equal(selected.length, scopedRoutes.size);
    assert.equal(new Set(selected.map(test => test.route)).size, scopedRoutes.size);
  }
}
assert.equal(new Set(cases.map(test => test.key)).size, cases.length, 'Differential titles must be unique');
async function wire(url: string, method: string, headers: Record<string, string> = {}, body = ''): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method, headers: { ...headers, ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) } },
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
async function session(f: Fixture, username = 'pilot-admin', password = 'pilot-password', branding = 'default') {
  const csrf = await wire(f.url + '/csrfToken', 'GET');
  const cookie = String((csrf.headers['set-cookie'] as string[])[0]).split(';')[0];
  const login = await wire(
    f.url + '/user/login_local',
    'POST',
    { Cookie: cookie, Origin: referenceOrigin, 'Content-Type': 'application/x-www-form-urlencoded' },
    new URLSearchParams({ username, password, branding, portal: 'rdmp', _csrf: JSON.parse(csrf.text)._csrf }).toString()
  );
  assert.equal(login.status, 302, login.text);
  const authenticatedCookie = String((login.headers['set-cookie'] as string[])[0]).split(';')[0];
  const token = JSON.parse((await wire(f.url + '/csrfToken', 'GET', { Cookie: authenticatedCookie })).text)._csrf;
  return { cookie: authenticatedCookie, token };
}
const stateCollections = ['user', 'role', 'role_users__user_roles', 'userlink', 'appconfig', 'record', 'recordaudit',
  'i18nbundle', 'i18ntranslation', 'generationmodelconnection', 'generationmodeldeployment',
  'generationprofile', 'generationprofileversion', 'generationbinding'];
// Capture the caller before the asynchronous repository boundary drops its frame.
// Only fixed fixture stages and the synthetic seed key may enter this diagnostic.
function identityStage(stage: string) {
  const failure = new PersistenceError('identity-operation', 'Identity fixture failed at ' + stage);
  return (error: unknown): never => {
    if (error instanceof PersistenceError && error.code === 'identity-operation') throw failure;
    throw error;
  };
}
async function seed(f: Fixture) {
  const bundles = getConfigurationRepositories(f.owner).bundles;
  const uid = f.brand.id + ':en:translation';
  const existing = await bundles.findByUid(uid);
  const bundle = { uid, branding: f.brand.id, locale: 'en', namespace: 'translation', enabled: true,
    displayName: 'English', data: { greeting: 'Fixture greeting' } };
  if (existing) await bundles.reviseBundle(existing.id, bundle);
  else await bundles.createBundle(bundle);
  const repository = getIdentityRepositories(f.owner);
  for (const [key, username, roles, extra] of [
    ['primary', 'primary', ['000000000000000000000014'], {}],
    ['secondary', 'secondary', ['000000000000000000000014'], {}],
    [
      'alias',
      'linked-alias',
      ['000000000000000000000014'],
      { linkedPrimaryUserId: ids.primary, accountLinkState: 'linked-alias' },
    ],
    ['disabled', 'disabled', ['000000000000000000000014'], { loginDisabled: true }],
    ['shared', 'shared', ['000000000000000000000014', '000000000000000000000016'], {}],
    [
      'aliasAdmin',
      'alias-admin',
      ['000000000000000000000013'],
      { linkedPrimaryUserId: ids.admin, accountLinkState: 'linked-alias' },
    ],
    ['disabledAdmin', 'disabled-admin', ['000000000000000000000013'], { loginDisabled: true }],
    ['orphan', 'orphan', ['000000000000000000000013'], {}],
    ['otherTarget', 'other-target', ['000000000000000000000016'], {}],
    ['otherSecondary', 'other-secondary', ['000000000000000000000016'], {}],
    ['cyclic', 'cyclic', ['000000000000000000000013'], {}],
  ] as const)
    await repository.create('user', {
      id: ids[key],
      username,
      name: username,
      email: username + '@example.invalid',
      type: 'local',
      password: 'synthetic-password',
      token: createHash('sha256')
        .update(username + '-token')
        .digest('base64'),
      roles: [...roles],
      ...extra,
    }).catch(identityStage('seed ' + key));
  // Creation resolves pending access against a valid primary. Reproduce historical
  // broken links only after the real account and membership writes have completed.
  const identity = new HttpIdentity(repository);
  for (const [key, linkedPrimaryUserId] of [
    ['orphan', '000000000000000000000099'],
    ['cyclic', ids.cyclic],
  ] as const) {
    const result = await f.client.db().collection('user').updateOne(
      { _id: new ObjectId(ids[key]), accountLinkState: 'active' },
      { $set: { accountLinkState: 'linked-alias', linkedPrimaryUserId } }
    );
    assert.equal(result.matchedCount, 1);
    assert.equal(result.modifiedCount, 1);
    const scenario = baseScenarios.find(item => item.name === key + '-actor');
    assert(typeof scenario?.auth === 'string' && scenario.auth.length > 0 && scenario.cookie === false);
    const account = await repository.findByApiTokenHash(createHash('sha256').update(scenario.auth).digest('base64'));
    assert.equal(account?.id, ids[key]);
    assert.equal(account?.accountLinkState, 'linked-alias');
    assert.equal(account?.linkedPrimaryUserId, linkedPrimaryUserId);
    if (key === 'orphan') assert(!(await repository.one('user', { id: linkedPrimaryUserId })));
    assert((await identity.bearer(scenario.auth)) === false, 'Broken aliases must not authenticate');
  }
  for (const [oid, username] of [['reference-record', 'secondary']]) {
    await f.client
      .db()
      .collection('record')
      .updateOne(
        { redboxOid: oid },
        {
          $set: {
            authorization: {
              view: ['pilot-admin', username],
              edit: [username],
              viewPending: [username + '@example.invalid'],
              editPending: [username + '@example.invalid'],
              viewRoles: [],
              editRoles: [],
            },
          },
        }
      );
  }
}
async function settleEvents(f: Fixture) {
  // Link rewrites can return before detached audit finalization enqueues its
  // security event. Drain producers first so a momentarily empty queue is meaningful.
  await f.data.records.get().drain();
  // Await the real production queue's persisted capture jobs, rather than calling
  // a worker or injecting a replacement event writer into the fixture.
  const limit = Date.now() + 10000;
  while (true) {
    const pending = await f.client
      .db()
      .collection('agendaJobs')
      .countDocuments({
        name: /StoreSecurityEvent|ForwardSecurityEvents|storeRecordAudit/i,
        $or: [{ nextRunAt: { $ne: null } }, { lockedAt: { $ne: null } }],
      });
    if (!pending) return;
    assert(Date.now() < limit, 'Security capture/forwarding queue did not settle');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
function target(route: Route, s: Scenario) {
  if (scopedRoutes.has(route)) {
    const id = '000000000000000000000013';
    const path = route.path.replace('/:branding/:portal', '/default/rdmp')
      .replace(':id', id).replace(':userId', '000000000000000000000088')
      .replace(':locale', 'en').replace(':namespace', 'translation')
      .replace(/:(connectionId|deploymentId|versionId|key)/g, '000000000000000000000099');
    assert(!path.includes(':'));
    return { path: path + (s.query ? '?' + s.query : ''), id, normal: {} };
  }
  const id =
    s.target === 'bad'
      ? 'bad'
      : s.target === 'missing'
        ? '000000000000000000000099'
        : s.target
          ? ids[s.target]
          : s.brand === 'other'
            ? ids.otherTarget
            : ids.primary;
  let path = route.path
    .replace('/:branding/:portal', '/' + (s.brand ?? 'default') + '/rdmp')
    .replace(':id', id)
    .replace(':roleName', 'FixtureRole')
    .replace(':configKey', 'siem')
    .replace(':appConfigId', 'siem')
    .replace(':integration', 'oniPublishing');
  if (s.name === 'case-trailing') path = path.replace(/\/(api|admin|user)(?=\/)/g, value => value.toUpperCase()) + '/';
  const query = new URLSearchParams({
    id,
    primaryUserId: id,
    query:
      route.action === 'searchLinkCandidates'
        ? s.brand === 'other'
          ? 'other-secondary'
          : 'secondary'
        : s.brand === 'other'
          ? 'other-target'
          : 'primary',
    searchBy: 'username',
  });
  if (s.query) for (const key of new URLSearchParams(s.query).keys()) query.delete(key.split('[')[0]);
  const normal = Object.fromEntries(query);
  return { path: path + '?' + query + (s.query ? '&' + s.query : ''), id, normal };
}
function payload(route: Route, id: string, endpoint: string, other = false) {
  if (scopedRoutes.has(route)) return scopedBody(route.action);
  if (route.controller === 'AppConfigController') {
    if (route.action === 'testAuthorizedEmail')
      return { email: 'reader@example.invalid', provider: 'oidc', draft: { enabled: false } };
    if (route.action === 'resetAppConfig') return {};
    if (route.action === 'testConnection') return { draft: { defaultSite: '' } };
  }
  const role = other ? 'Admin' : 'Researcher';
  if (['createUser', 'addLocalUser'].includes(route.action)) {
    const details = {
      name: 'Created',
      email: 'created@example.invalid',
      password: 'synthetic-password',
      roles: [role],
    };
    return route.path.includes('/api/')
      ? { username: 'created-user', ...details }
      : { username: 'created-user', details };
  }
  if (['updateUser', 'updateUserDetails', 'update'].includes(route.action)) {
    const details = {
      name: 'Changed',
      email: 'changed@example.invalid',
      password: '',
      ...(route.controller !== 'UserController' ? { roles: [role] } : {}),
    };
    return route.path.includes('/api/') ? { id, ...details } : { userid: id, details };
  }
  if (route.action === 'linkAccounts')
    return { primaryUserId: id, secondaryUserId: other ? ids.otherSecondary : ids.secondary };
  if (route.action === 'updateUserRoles') return { userid: id, roles: [role] };
  if (route.action === 'testDestination')
    return {
      destination: {
        id: 'fixture',
        enabled: false,
        adapterType: 'splunk-hec-json',
        endpointUrl: endpoint,
        token: '********',
      },
    };
  if (['saveConfig', 'setAppConfig'].includes(route.action))
    return {
      enabled: true,
      destinations: [
        {
          id: 'fixture',
          enabled: false,
          adapterType: 'splunk-hec-json',
          endpointUrl: endpoint,
          token: 'synthetic-siem-secret',
        },
      ],
    };
  return { userid: id };
}
function faults(f: Fixture, route: Route, s: Scenario) {
  const stubs: sinon.SinonStub[] = [];
  let encodings = 0;
  const fail = () => {
    throw new Error('private-backend-password-token-marker');
  };
  // The connection service rate-limits per actor across otherwise independent
  // cases. Keep the HTTP contract deterministic and never launch an external probe.
  let verifyProbe: (() => void) | undefined;
  if (route.controller === 'AppConfigController' && route.action === 'testConnection') {
    const probe = sinon.stub(f.data.reference.appConfigs.get(), 'testConnection');
    if (s.fault === 'domain') probe.rejects(new Error('Connection test unavailable'));
    else probe.resolves({
      result: { ok: false, status: 'misconfigured', latencyMs: 0, message: 'No site configured' },
    });
    stubs.push(probe);
    verifyProbe = () => {
      if (['v1', 'browser-session', 'AJAX-with-CSRF', 'linked-browser-actor', 'other-brand-success'].includes(s.name))
        assert.equal(probe.callCount, 1);
      if (s.fault === 'domain') assert.equal(probe.callCount, 1);
      if (s.body === 'array' || s.body === 'parser') assert.equal(probe.callCount, 0);
      assert(probe.callCount <= 1);
      for (const { args } of probe.getCalls()) {
        assert.equal(args[0], s.brand ?? 'default');
        assert(args[1]);
        assert.equal(args[2], 'oniPublishing');
        // The request schema makes draft optional. The service supplies the
        // default only after invocation, so an empty JSON object passes undefined.
        if (s.body === undefined) assert.deepEqual(args[3], { defaultSite: '' });
        else assert.equal(args[3], undefined);
      }
    };
  }
  if (s.fault === 'serialization' || s.fault === 'once') {
    const value = Object.assign(new RoleModel(), { id: '000000000000000000000077', name: 'Serialization' });
    Object.defineProperty(value, 'toJSON', {
      value: () => {
        encodings++;
        if (s.fault === 'serialization') throw new Error('private-backend-password-token-marker');
        return {
          id: value.id,
          name: value.name,
          date: new Date('2020-01-02T03:04:05Z'),
          unicode: 'Ω',
          extra: null,
          large: 'λ'.repeat(65537),
        };
      },
    });
    if (route.action === 'getAppConfig')
      stubs.push(sinon.stub(f.data.reference.appConfigs.get(), 'getMaskedAppConfigurationForBrand').returns(value));
    else stubs.push(sinon.stub(f.data.reference.roles.get(), 'getRolesWithBrand').returns(of([value])));
  }
  if (s.fault === 'audit') stubs.push(sinon.stub(f.data.users.get(), 'addUserAuditEvent').callsFake(fail));
  if (s.fault === 'roles')
    stubs.push(sinon.stub(f.data.users.get(), 'updateUserRoles').callsFake(() => throwError(fail)));
  if (s.fault === 'domain' && !verifyProbe) {
    if (route.controller === 'webservice/AdminController' || route.controller === 'webservice/SiemController') {
      stubs.push(sinon.stub(f.data.reference.appConfigs.get(), 'getMaskedAppConfigurationForBrand').callsFake(fail));
      stubs.push(sinon.stub(f.data.reference.appConfigs.get(), 'createOrUpdateConfig').callsFake(fail));
      stubs.push(sinon.stub(f.data.reference.appConfigs.get(), 'getAppConfigByBrandAndKey').callsFake(fail));
      stubs.push(sinon.stub(f.data.reference.translation.get(), 'bootstrap').callsFake(fail));
    } else if (
      [
        'listUsers',
        'getUser',
        'getUsers',
        'searchLinkCandidates',
        'getUserLinks',
        'getUserAudit',
        'linkAccounts',
      ].includes(route.action)
    ) {
      stubs.push(sinon.stub(f.data.users.get(), 'requireUserInBrand').callsFake(fail));
      stubs.push(sinon.stub(f.data.users.get(), 'getUsersForBrand').callsFake(() => throwError(fail)));
      stubs.push(sinon.stub(f.data.users.get(), 'findUsersWithQuery').callsFake(() => throwError(fail)));
    } else stubs.push(sinon.stub(f.data.reference.roles.get(), 'getRolesWithBrand').callsFake(() => throwError(fail)));
  }
  return { verifyProbe, restore: () => stubs.forEach(stub => stub.restore()), encodings: () => encodings };
}
async function normalize(f: Fixture, wire: Wire, endpoint: string, generate: boolean, knownToken?: string) {
  const headers = { ...wire.headers };
  for (const key of ['date', 'connection', 'keep-alive', 'x-request-id']) delete headers[key];
  if (headers['set-cookie'])
    headers['set-cookie'] = (headers['set-cookie'] as string[]).map(value =>
      value.replace(/^([^=]+)=[^;]*/, '$1=<session>').replace(/Expires=[^;]+/i, 'Expires=<time>')
    );
  const map = new Map<string, string>();
  for (const name of [...stateCollections, 'useraudit'])
    for (const row of await f.client.db().collection(name).find({}).toArray()) {
      if (!String(row._id).startsWith('000000000000000000'))
        map.set(
          String(row._id),
          name + ':' + String(row.username ?? row.name ?? row.configKey ?? row.redboxOid ?? row.action ?? 'row')
        );
    }
  let rawToken: string | undefined = knownToken;
  if (generate && wire.status === 200) {
    const value = JSON.parse(wire.text);
    rawToken = (value.data ?? value).token ?? (value.data ?? value).message;
    assert.match(rawToken!, /^[0-9a-f-]{36}$/);
    const saved = await f.client
      .db()
      .collection('user')
      .findOne({ token: createHash('sha256').update(rawToken!).digest('base64') });
    assert(saved, 'Generated token is hashed in Mongo');
  }
  const clean = (value: unknown, key = ''): unknown => {
    if (value instanceof ObjectId) return map.get(value.toString()) ?? value.toString();
    if (Array.isArray(value)) return value.map(item => clean(item));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, k)]));
    if (key === 'durationMs') return '<duration>';
    if (typeof value !== 'string') return value;
    if (key === 'executionId') return '<execution>';
    if (key === 'requestId') return '<request>';
    if (
      [
        'createdAt',
        'updatedAt',
        'lastLogin',
        'occurredAt',
        'terminalAt',
        'dateCreated',
        'dateModified',
        'capturedAt',
        'linkedAt',
        'timestamp',
      ].includes(key)
    )
      return '<time>';
    if (key === 'eventId') return '<event>';
    if (key === 'incarnationId') return '<incarnation>';
    if (key === 'lastSaveDate') return '<time>';
    if (key === 'password' && /^\$2/.test(value)) return '<bcrypt>';
    if (
      key === 'token' &&
      generate &&
      value !== '' &&
      !new Set(
        [
          'pilot-api-token',
          'reader-token',
          'foreign-token',
          ...Object.keys(ids).map(k => k.replace(/[A-Z]/g, x => '-' + x.toLowerCase()) + '-token'),
        ].map(token => createHash('sha256').update(token).digest('base64'))
      ).has(value)
    )
      return '<token-hash>';
    let result = value.replace(/fixture-profile-[a-f0-9]{8}/g, 'fixture-profile-<suffix>').split(endpoint).join('<collector>');
    if (rawToken)
      result = result
        .split(rawToken)
        .join('<generated-token>')
        .split(createHash('sha256').update(rawToken).digest('base64'))
        .join('<token-hash>');
    for (const [id, label] of map) result = result.split(id).join(label);
    if (/^(additionalContext|additionalAttributes)$/.test(key)) {
      try {
        return JSON.stringify(clean(JSON.parse(result)));
      } catch {
        /* Existing scalar attributes remain scalar. */
      }
    }
    return result;
  };
  let text = wire.text;
  try {
    text = JSON.stringify(clean(JSON.parse(text)));
  } catch {
    /* Preserve non-JSON bodies. */
  }
  const state: Record<string, unknown> = {};
  for (const name of [...stateCollections, 'useraudit', 'securityevent']) {
    const rows = await f.client.db().collection(name).find({}).toArray();
    const cleaned = rows.map(row => {
      const value = clean(row) as Record<string, unknown>;
      if (name === 'useraudit' || name === 'securityevent') delete value._id;
      return value;
    });
    state[name] = cleaned.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return { wire: { ...wire, headers, text }, state };
}

describe('FM-025 retained production identity/administration raw-HTTP differential', function () {
  this.timeout(900000);
  before(async () => {
    const retained = await retainedIdentityExpress();
    const collector = createServer((req, res) => {
      req.resume();
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ code: 0, text: 'synthetic-siem-secret private-backend-password-token-marker' }));
    });
    collector.listen(0, '127.0.0.1');
    await once(collector, 'listening');
    const address = collector.address();
    assert(address && typeof address === 'object');
    const endpoint = 'http://127.0.0.1:' + address.port;
    try {
      for (const reduced of [false, true])
        for (const mode of modes) {
          if (!cases.some(c => c.reduced === reduced)) continue;
          const policies = portalHttpPolicies();
          if (reduced)
            for (const name of new Set(routes.map(r => r.controller)))
              policies[name] = ['noCache', 'brandingAndPortal'];
          const f = await referenceProductionFixture(
            mode === 'fastify',
            policies,
            mode === 'retained' ? retained.install : undefined,
            {
              // Include the inherited SIEM reads to prove there is one selected controller.
              declarations: [...routes, ...queryReadRoutes.filter(r => r.controller === 'webservice/SiemController')],
              configuration: {
                generation: { enabled: true, adapters: ['fake'], bootstrap: { enabled: false },
                  artifacts: { encryptionKeyRef: 'env:FM025_UNUSED_ARTIFACT_KEY' } },
                auth: {
                  roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
                  rules: [{ path: '/:branding/:portal(/*)', role: 'Admin', can_update: true }],
                  hiddenRoles: ['Researcher'],
                  hiddenUsers: ['secondary'],
                },
                brandingConfigurationDefaults: {
                  auth: {
                    active: ['local'],
                    local: {
                      default: {
                        adminUser: 'pilot-admin',
                        adminPw: 'pilot-password',
                        email: 'synthetic@example.invalid',
                        token: 'pilot-api-token',
                      },
                    },
                  },
                  siem: {
                    enabled: true,
                    destinations: [
                      {
                        id: 'fixture',
                        enabled: false,
                        adapterType: 'splunk-hec-json',
                        endpointUrl: endpoint,
                        token: 'synthetic-siem-secret',
                      },
                    ],
                  },
                },
              },
            }
          ).catch(identityStage('production fixture startup'));
          try {
            await seed(f);
            const login = await session(f);
            const logins = {
              reader: await session(f, 'reader'),
              foreign: await session(f, 'foreign', 'pilot-password', 'other'),
              linked: await session(f, 'alias-admin', 'synthetic-password'),
            };
            await settleEvents(f);
            const baseline = new Map<string, Document[]>();
            // Authentication can destroy a stale actor's session. Restore the real
            // host-specific session alongside domain state for each independent case.
            // Session representations intentionally differ and are not compared.
            for (const name of [...stateCollections, 'referenceSessions'])
              baseline.set(name, await f.client.db().collection(name).find({}).toArray());
            if (!reduced && !process.env.FM027_BODY_SWEEP) {
              const reset = async () => {
                for (const [name, rows] of baseline) {
                  await f.client.db().collection(name).deleteMany({});
                  if (rows.length) await f.client.db().collection(name).insertMany(rows);
                }
                for (const name of ['useraudit', 'securityevent', 'siemdeliveryattempt'])
                  await f.client.db().collection(name).deleteMany({});
                await f.data.reference.appConfigs.get().bootstrap();
              };
              const browserHeaders = {
                Cookie: login.cookie,
                Origin: referenceOrigin,
                'X-CSRF-Token': login.token,
                'X-Requested-With': 'XMLHttpRequest',
                'Content-Type': 'application/json',
              };
              const apiHeaders = {
                Authorization: 'Bearer pilot-api-token',
                Origin: referenceOrigin,
                'Content-Type': 'application/json',
                'X-ReDBox-API-Version': '2.0',
              };
              for (const flow of ['token freshness', 'linked disabled-account lifecycle']) {
                await reset();
                const steps: unknown[] = [];
                const flowValues = flows.get(flow) ?? [];
                flowValues[modes.indexOf(mode)] = steps;
                flows.set(flow, flowValues);
                let token: string | undefined;
                const call = async (
                  path: string,
                  method: string,
                  headers: Record<string, string>,
                  body: unknown,
                  status: number,
                  generate = false
                ) => {
                  const response = await wire(
                    f.url + '/default/rdmp' + path,
                    method,
                    headers,
                    body === undefined ? '' : JSON.stringify(body)
                  );
                  assert.equal(response.status, status, flow + ': ' + path + ': ' + response.text);
                  if (generate) token = JSON.parse(response.text).message;
                  await settleEvents(f);
                  steps.push(await normalize(f, response, endpoint, generate, token));
                  return JSON.parse(response.text || 'null');
                };
                if (flow === 'token freshness') {
                  await call('/user/genKey', 'POST', browserHeaders, {}, 200, true);
                  await call('/api/roles', 'GET', apiHeaders, undefined, 401);
                  await call('/api/roles', 'GET', { ...apiHeaders, Authorization: 'Bearer ' + token }, undefined, 200);
                  await call('/admin/roles/get', 'GET', browserHeaders, undefined, 200);
                  await call('/user/revokeKey', 'POST', browserHeaders, {}, 200);
                  await call('/api/roles', 'GET', { ...apiHeaders, Authorization: 'Bearer ' + token }, undefined, 401);
                } else {
                  const linked = await call(
                    '/api/users/link',
                    'POST',
                    apiHeaders,
                    { primaryUserId: ids.primary, secondaryUserId: ids.secondary },
                    200
                  );
                  assert.equal(linked.data.impact.recordsRewritten, 1);
                  await call('/api/users/' + ids.primary + '/links', 'GET', apiHeaders, undefined, 200);
                  await call('/api/users/' + ids.primary + '/audit', 'GET', apiHeaders, undefined, 200);
                  await call('/api/users/' + ids.secondary + '/disable', 'POST', apiHeaders, {}, 400);
                  await call('/api/users/' + ids.primary + '/disable', 'POST', apiHeaders, {}, 200);
                  const listed = await call(
                    '/api/users?includeDisabled=true&pageSize=100',
                    'GET',
                    apiHeaders,
                    undefined,
                    200
                  );
                  assert(
                    !listed.data.records.some((user: { id: string }) => user.id === ids.secondary),
                    'Retain the existing validated includeDisabled boolean/string mismatch'
                  );
                  const found = await call(
                    '/api/users/get?searchBy=username&query=secondary',
                    'GET',
                    apiHeaders,
                    undefined,
                    200
                  );
                  assert.equal(found.data.effectiveLoginDisabled, true);
                  await call('/api/users/' + ids.primary + '/enable', 'POST', apiHeaders, {}, 200);
                  assert.equal(
                    (await f.client
                      .db()
                      .collection('user')
                      .findOne({ _id: new ObjectId(ids.secondary) }))!.token,
                    ''
                  );
                }
              }
            }
            let resetConfig = false;
            for (const test of cases.filter(c => c.reduced === reduced)) {
              const { route, scenario: s, key } = test;
              for (const [name, rows] of baseline) {
                await f.client.db().collection(name).deleteMany({});
                if (rows.length) await f.client.db().collection(name).insertMany(rows);
              }
              for (const name of ['useraudit', 'securityevent', 'siemdeliveryattempt'])
                await f.client.db().collection(name).deleteMany({});
              if (scopedRoutes.has(route) && route.action === 'removeRoleMember') {
                await getIdentityRepositories(f.owner).create('user', {
                  id: '000000000000000000000088', username: 'role-member', name: 'Role member', type: 'local',
                  email: 'member@example.invalid', roles: ['000000000000000000000013', '000000000000000000000014'],
                }).catch(identityStage('create role member'));
              }
              if (resetConfig) await f.data.reference.appConfigs.get().bootstrap();
              if (['linked-disabled-actor', 'disabled-browser-actor', 'linked-disabled-browser-actor'].includes(s.name))
                await f.client
                  .db()
                  .collection('user')
                  .updateOne({ _id: new ObjectId(ids.admin) }, { $set: { loginDisabled: true } });
              if (s.stale)
                assert.equal(
                  (
                    await f.client
                      .db()
                      .collection('user')
                      .deleteOne({ _id: new ObjectId(ids.admin) })
                  ).deletedCount,
                  1
                );
              if (s.name === 'admin-role-revoked') {
                // Keep the authenticated session, but change the live membership before dispatch.
                const identities = getIdentityRepositories(f.owner);
                await identities.replaceMemberships('user', ids.admin, ['000000000000000000000014'])
                  .catch(identityStage('revoke admin role'));
                const memberships = await identities.memberships('user_roles', [ids.admin])
                  .catch(identityStage('read revoked memberships'));
                assert.deepEqual(memberships.map(row => row.role_users), ['000000000000000000000014'], key);
              }
              const browser = scopedRoutes.has(route) || !route.path.includes('/api/');
              const useCookie = s.cookie ?? browser;
              const auth = s.auth === undefined ? (browser ? false : 'pilot-api-token') : s.auth;
              const method = s.method ?? route.method.toUpperCase();
              const t = target(route, s);
              const credential = s.login ? logins[s.login] : login;
              const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                Origin: s.origin ?? referenceOrigin,
              };
              if (s.name === 'AJAX-with-CSRF') headers['X-Requested-With'] = 'XMLHttpRequest';
              if (useCookie) headers.Cookie = credential.cookie;
              if (s.csrf ?? browser) headers['X-CSRF-Token'] = credential.token;
              if (auth) headers.Authorization = 'Bearer ' + auth;
              if (s.version) headers['X-ReDBox-API-Version'] = s.version;
              if (s.name.startsWith('conditional')) headers['If-None-Match'] = '*';
              if (s.body === 'empty') headers['Content-Length'] = '0';
              if (s.body === 'absent') delete headers['Content-Type'];
              if (scopedRoutes.has(route)) {
                // Assert the wire profile independently of the path and credential defaults.
                const anonymous = ['admin-anonymous', 'admin-bearer', 'admin-parser-before-session'].includes(s.name);
                const withToken = !anonymous && !['admin-csrf', 'admin-parser-before-csrf'].includes(s.name);
                const withBearer = ['admin-bearer', 'admin-conflict', 'admin-conflict-parser'].includes(s.name);
                const actor = s.login ? logins[s.login] : login;
                assert(anonymous ? !Object.hasOwn(headers, 'Cookie') : !!actor.cookie && headers.Cookie === actor.cookie, key);
                assert(withToken ? !!actor.token && headers['X-CSRF-Token'] === actor.token
                  : !Object.hasOwn(headers, 'X-CSRF-Token'), key);
                assert(withBearer ? !!s.auth && headers.Authorization === 'Bearer ' + s.auth
                  : !Object.hasOwn(headers, 'Authorization'), key);
                assert.equal(headers.Origin, s.name === 'admin-origin' ? 'https://outside.invalid' : referenceOrigin, key);
                assert.equal(headers['X-ReDBox-API-Version'], s.version, key);
              }
              let body =
                method === 'GET' || method === 'HEAD'
                  ? ''
                  : s.body === 'empty' || s.body === 'absent'
                    ? ''
                    : s.body === 'object'
                      ? '{}'
                      : s.body === 'parser'
                        ? '{'
                        : JSON.stringify(
                            s.body === 'array'
                              ? []
                              : s.body === 'invalid'
                                ? {}
                                : payload(route, t.id, endpoint, s.brand === 'other')
                          );
              if (route.action === 'applyImport' && s.name === 'admin-action') {
                const preview = await wire(f.url + t.path.replace('/import/apply', '/import/preview'), 'POST', headers, body);
                assert.equal(preview.status, 200, key);
                const { previewToken } = JSON.parse(preview.text);
                assert.match(previewToken, /^[a-f0-9]{64}$/);
                body = JSON.stringify({ ...translationImport, previewToken });
              }
              const fault = faults(f, route, s);
              const cache =
                mode === 'fastify' && route.action === 'refreshCachedResources'
                  ? (f.portal as Awaited<ReturnType<typeof createPortalFastifyApplication>>).installation.assetCache
                  : undefined;
              if (cache) {
                cache.cssResponseCache.set('fixture', { css: 'body{}', etag: 'fixture', createdAt: 0 });
                cache.fontResponseCache.set('fixture', Buffer.from('font'));
                cache.fontResponseCacheBytes = 4;
              }
              let response;
              try {
                response = await wire(f.url + t.path, method, headers, body);
              } catch (error) {
                if (s.control) response = { status: 0, headers: {}, text: '', aborted: true };
                else throw new Error(key + ': ' + error);
              } finally {
                fault.restore();
                fault.verifyProbe?.();
              }
              if (cache) {
                // Invalidation precedes the required audit, so its failure keeps
                // the committed cache change just as the retained action does.
                const size = response.status < 400 || s.fault === 'audit' ? 0 : 1;
                assert.equal(cache.cssResponseCache.size, size, key + ': installed CSS cache');
                assert.equal(cache.fontResponseCache.size, size, key + ': installed font cache');
                assert.equal(cache.fontResponseCacheBytes, size * 4, key + ': installed cache bytes');
              }
              resetConfig = route.action === 'resetAppConfig' ||
                (['saveConfig', 'setAppConfig'].includes(route.action) && response.status < 300);
              await settleEvents(f);
              if (['API-bearer-only', 'linked-actor'].includes(s.name)) {
                const principals = (rows: Document[]) =>
                  rows.map(row => JSON.parse(row.session).passport?.user ?? null).sort();
                assert.deepEqual(
                  principals(await f.client.db().collection('referenceSessions').find({}).toArray()),
                  principals(baseline.get('referenceSessions')!),
                  'Bearer authentication must not create or replace browser login sessions'
                );
              }
              const value = {
                ...(await normalize(
                  f,
                  response,
                  endpoint,
                  ['generateAPIToken', 'generateUserKey'].includes(route.action)
                )),
                encodings: fault.encodings(),
              };
              if (s.name === 'admin-action' && ['updateUserRoles', 'removeRoleMember'].includes(route.action)) {
                const removing = route.action === 'removeRoleMember';
                const id = removing ? '000000000000000000000088' : ids.primary;
                const saved = await getIdentityRepositories(f.owner).one('user', { id }, { populate: ['roles'] })
                  .catch(identityStage('verify role change'));
                assert(saved && Array.isArray(saved.roles), key);
                assert.deepEqual(saved.roles.map(role => {
                  assert(role && typeof role === 'object');
                  return Reflect.get(role, 'name');
                }), [removing ? 'Researcher' : 'Admin'], key);
              }
              const values = observations.get(key) ?? [];
              values[modes.indexOf(mode)] = value;
              observations.set(key, values);
            }
          } finally {
            await f.close();
          }
          if (process.env.FM025_HTTP_REPORT)
            process.stdout.write(`FM-025 completed ${reduced ? 'reduced' : 'default'} ${mode}\n`);
        }
    } finally {
      await retained.close();
      await new Promise<void>((resolve, reject) => collector.close(error => (error ? reject(error) : resolve())));
      if (process.env.FM025_HTTP_REPORT)
        await writeFile(
          process.env.FM025_HTTP_REPORT,
          JSON.stringify(
            {
              retained: retained.hashes,
              observations: Object.fromEntries(observations),
              flows: Object.fromEntries(flows),
            },
            null,
            2
          )
        );
    }
  });
  for (const { key, route, scenario: s, reduced } of cases)
    it(key, () => {
      const values = observations.get(key)!;
      assert.equal(values.length, 3);
      const expected = values[0] as { wire: Wire; state: Record<string, unknown[]> };
      const browser = scopedRoutes.has(route) || !route.path.includes('/api/');
      if (scopedRoutes.has(route)) checkScoped(route, s, expected.wire, expected.state);
      if (route.controller === 'AppConfigController' && route.action === 'testConnection' && s.fault === 'domain') {
        assert.equal(expected.wire.status, 500);
        assert.deepEqual(JSON.parse(expected.wire.text), { message: 'Settings operation failed' });
      }
      if (reduced && s.stale)
        assert.equal(expected.wire.status, 401, 'Missing actor guard must precede declared validation');
      if (!reduced && ['API-bearer-only', 'linked-actor'].includes(s.name) && browser)
        assert.equal(
          expected.wire.status,
          route.method === 'get' ? 200 : 403,
          'Browser writes retain CSRF requirements even for a valid bearer'
        );
      if (!reduced && ['browser-session', 'AJAX-with-CSRF'].includes(s.name))
        assert.equal(
          expected.wire.status,
          ['createUser', 'updateUser'].includes(route.action) ? 201 : 200,
          'Session authentication retains the route CSRF requirements'
        );
      if (!reduced && s.name === 'distinct-browser-and-API-actors')
        assert.equal(expected.wire.status, 403, 'Explicit bearer identity must not inherit browser-session roles');
      if (!reduced && s.name === 'v1' && ['listSystemRoles', 'getBrandRoles'].includes(route.action)) {
        const roles = JSON.parse(expected.wire.text);
        assert.equal(
          (browser ? roles : roles.records).some((role: { name: string }) => role.name === 'Researcher'),
          !browser,
          'Configured hidden roles apply to the browser response'
        );
      }
      if (!reduced && s.name === 'unfiltered-users' && ['listUsers', 'getUsers'].includes(route.action)) {
        const users = JSON.parse(expected.wire.text);
        assert.equal(
          (browser ? users : users.records).some((user: { username: string }) => user.username === 'secondary'),
          !browser,
          'Configured hidden users apply to the browser response'
        );
      }
      if (
        !reduced &&
        ['v1', 'other-brand-success', 'linked-browser-actor'].includes(s.name) &&
        !(s.name === 'linked-browser-actor' && route.path.includes('/api/'))
      ) {
        assert.equal(
          expected.wire.status,
          ['createUser', 'updateUser'].includes(route.action) ? 201 : 200,
          'The success control must succeed'
        );
        const writes = route.method !== 'get' || route.action === 'refreshCachedResources';
        if (route.controller === 'AppConfigController' && route.action !== 'resetAppConfig') {
          // Both settings checks return directly without persisting an administration audit.
          assert.equal(expected.state.useraudit.length, 0);
          const result = JSON.parse(expected.wire.text);
          if (route.action === 'testAuthorizedEmail') assert.deepEqual(result, { allowed: true, reason: 'disabled' });
          else assert.deepEqual(result, { ok: false, status: 'misconfigured', latencyMs: 0, message: 'No site configured' });
        } else if (writes) {
          assert(expected.state.useraudit.length > 0, 'Success must persist an audit');
          assert(expected.state.securityevent.length > 0, 'Success must persist a security event');
        }
        if (route.action === 'linkAccounts') {
          const value = JSON.parse(expected.wire.text);
          assert.equal(
            (value.data ?? value).impact.recordsRewritten,
            s.brand === 'other' ? 0 : 1,
            'Account linking rewrites the persisted record ACL'
          );
          if (s.brand !== 'other')
            assert(expected.state.recordaudit.length > 0, 'The ACL rewrite must persist record audit history');
        }
      }
      for (const value of values as { state: Record<string, unknown[]> }[]) {
        const events = JSON.stringify([value.state.useraudit, value.state.securityevent]);
        for (const secret of ['synthetic-password', 'synthetic-siem-secret', 'private-backend-password-token-marker'])
          assert(!events.includes(secret), 'Audit/security events must redact ' + secret);
      }
      if (expected.wire.aborted && s.control) {
        const controlKey = `${reduced ? 'reduced' : 'default'} ${route.method} ${route.path} ${s.control}`;
        const control = observations.get(controlKey)!;
        assert.deepEqual(control[1], control[0]);
        assert.deepEqual(control[2], control[0]);
        assert.deepEqual(values[1], control[0]);
        assert.deepEqual(values[2], control[0]);
      } else {
        // Distinguish wire and persistence drift without printing either snapshot.
        if (route.action === 'linkAccounts' || route.controller.startsWith('Generation')) {
          const compareHost = (host: 'express' | 'fastify', observed: unknown) => {
            assert(observed && typeof observed === 'object' && 'wire' in observed && 'state' in observed);
            const response = observed.wire;
            assert(response && typeof response === 'object' && 'status' in response);
            if (host === 'express') assert.equal(response.status, expected.wire.status, 'Express status');
            else assert.equal(response.status, expected.wire.status, 'Fastify status');
            assert('headers' in response && isDeepStrictEqual(response.headers, expected.wire.headers), 'Response headers differ');
            assert('text' in response && isDeepStrictEqual(response.text, expected.wire.text), 'Response text differs');
            const state = observed.state;
            assert(state && typeof state === 'object');
            assert('user' in state && isDeepStrictEqual(state.user, expected.state.user), 'User state differs');
            assert('userlink' in state && isDeepStrictEqual(state.userlink, expected.state.userlink), 'Link state differs');
            assert('record' in state && isDeepStrictEqual(state.record, expected.state.record), 'Record state differs');
            assert('recordaudit' in state && isDeepStrictEqual(state.recordaudit, expected.state.recordaudit), 'Record audit differs');
            assert('useraudit' in state && isDeepStrictEqual(state.useraudit, expected.state.useraudit), 'User audit differs');
            assert('securityevent' in state && Array.isArray(state.securityevent));
            const events: unknown[] = state.securityevent;
            const baseline = expected.state.securityevent;
            if (!isDeepStrictEqual(events, baseline)) {
              // Only schema field names may leave this comparison, never event data.
              if (events.length !== baseline.length) {
                if (host === 'express') assert.fail('Express securityevent fields length');
                else assert.fail('Fastify securityevent fields length');
              }
              const fields = ['eventId', 'brandId', 'portalId', 'eventType', 'category', 'severity', 'occurredAt',
                'source', 'actor', 'subject', 'resource', 'requestContext', 'payload', 'correlationId', 'traceId',
                'deliveryState', 'leaseToken', 'leaseExpiresAt', 'nextEligibleAt', 'terminalAt', 'destinationStates',
                'createdAt', 'updatedAt'];
              const changed = fields.filter(field => events.some((row, index) => {
                const other = baseline[index];
                return !row || typeof row !== 'object' || !other || typeof other !== 'object' ||
                  Object.hasOwn(row, field) !== Object.hasOwn(other, field) ||
                  !isDeepStrictEqual(Reflect.get(row, field), Reflect.get(other, field));
              }));
              const detail = changed.join(',') || 'other';
              if (host === 'express') assert.fail('Express securityevent fields ' + detail);
              else assert.fail('Fastify securityevent fields ' + detail);
            }
            assert(isDeepStrictEqual(state, expected.state), 'Persisted state differs');
          };
          compareHost('express', values[1]);
          compareHost('fastify', values[2]);
        }
        assert.deepEqual(values[1], values[0], 'shared Express differs');
        assert.deepEqual(values[2], values[0], 'native Fastify differs');
      }
      if (s.fault === 'once' || s.fault === 'serialization')
        for (const value of values as { encodings: number }[])
          assert.equal(value.encodings, 1, key + ': serialize once inside the shared guard');
      assert(!JSON.stringify(values[2]).includes('private-backend-password-token-marker'));
    });
  for (const flow of process.env.FM027_BODY_SWEEP ? [] : ['token freshness', 'linked disabled-account lifecycle'])
    it(flow, () => {
      const values = flows.get(flow)!;
      assert.equal(values.length, 3);
      assert.deepEqual(values[1], values[0], 'shared Express lifecycle differs');
      assert.deepEqual(values[2], values[0], 'native Fastify lifecycle differs');
    });
});
