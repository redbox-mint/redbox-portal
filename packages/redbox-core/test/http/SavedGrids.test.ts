import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createHttpPolicies } from '../../src/http/express/policies';
import { savedGridErrors, savedGridParser, mountSavedGrids, savedGridRoutes } from '../../src/http/express/savedGrids';
import { portalOwnedHttpRoutes } from '../../src/http/express/ownedRoutes';
import { SavedGrids } from '../../src/queries/SavedGrids';
import type { SavedGridRepository, StoredGrid } from '../../src/persistence/saved-grid/SavedGridRepository';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const raw = { version: 1, mode: 'graphql', name: 'Plans', document: 'query Plans { records { nodes { oid } } }',
  variables: { tag: 'private-value' }, resultPath: ['records', 'nodes'] } as const;
const definition = { ...raw, resultPath: [...raw.resultPath] };
const scope = { brandId: 'brand-1', portal: 'portal' };
const key = (n: number) => n.toString(16).padStart(24, '0');
const field = { id: 'title', scalarType: 'STRING', selectable: true, filterable: true, repeating: false,
  cardinality: 'SCALAR', availableInAllVariants: true, operators: ['EQ'], sortable: true };
const visual = { version: 1, name: 'Test', recordType: 'plan', workflowStage: 'draft', columns: ['title'],
  pageSize: 25, filters: [{ fieldId: 'title', operator: 'eq', expectedScalarType: 'STRING', values: ['x'] }], sort: null };

async function fixture() {
  const policy = httpPolicyFixture();
  const actor = { ...policy.actor, name: 'Alice', roles: [{ id: 'admin', name: 'Admin', brandId: scope.brandId }] };
  policy.authenticate.resolves(actor);
  policy.getRulesFromPath.returns([{ role: 'admin' }]);
  const canWrite = sinon.stub().returns(true);
  const session = { branding: 'default', portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 };
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  const router = express.Router();
  router.use(savedGridParser);
  router.use((req, res, next) => {
    Reflect.set(req, 'session', session);
    if (!req.get('guest')) Reflect.set(req, 'user', actor);
    Reflect.set(req, 'isAuthenticated', () => !!req.user);
    if (!req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  const rows = new Map<string, StoredGrid>();
  const scoped = (s: typeof scope, id: string) => {
    const row = rows.get(id);
    return row && row.brandId === s.brandId && row.portal === s.portal ? row : null;
  };
  let sequence = 0;
  const repo: SavedGridRepository = {
    async list(s, after) {
      return [...rows.values()].filter(row => scoped(s, row.id) && (!after || row.id > after)).slice(0, 101);
    },
    async read(s, id) { return scoped(s, id); },
    async create(row) {
      const saved = { ...row, id: key(++sequence) };
      rows.set(saved.id, saved);
      return saved;
    },
    async update(s, id, revision, changes) {
      const row = scoped(s, id);
      if (row?.revision !== revision) return null;
      const saved = { ...row, ...changes, revision: revision + 1 };
      rows.set(id, saved);
      return saved;
    },
    async remove(s, id, revision) { return scoped(s, id)?.revision === revision && rows.delete(id); },
    sources: sinon.stub().rejects(),
  };
  const listForBrand = sinon.stub().resolves([]);
  const execute = sinon.stub().resolves({ status: 200, data: { data: { recordFields: { fields: [field] } } } });
  const describeReadSchema = sinon.stub().resolves('type Query { record: String }');
  const get = sinon.stub().returns(of({ id: 'plan' }));
  const steps = sinon.stub().returns(of([
    { name: 'draft', config: { form: 'plan' } },
    { name: 'hidden', hidden: true, config: { form: 'plan', workflow: { stage: 'review' } } },
    { name: 'foreign', config: { form: 'elsewhere' } }, { name: 'unset', config: { form: 'empty' } },
  ]));
  const forms = sinon.stub().returns(of([
    { name: 'plan', branding: { id: scope.brandId }, configuration: {} },
    { name: 'elsewhere', branding: 'foreign', configuration: {} }, { name: 'empty', branding: scope.brandId },
  ]));
  const grids = new SavedGrids({ repository: () => repo, graph: () => ({ execute, describeReadSchema }),
    types: { get }, workflows: { getAllForRecordTypeIncludingHidden: steps }, forms: { listForms: forms } });
  const config = portalHttpPolicies();
  config.SavedGridController = { '*': ['namedQueryMutationCsrf'], read: false };
  const mount = (target: express.Router, deny: boolean) => mountSavedGrids(target, {
    grids, listForBrand, csrf, adminId: () => 'admin', pathRules: { ...policy.input.pathRules, canWrite },
    policies: createHttpPolicies(policy.input), policyConfiguration: deny ? config : portalHttpPolicies(),
  });
  const denied = express.Router();
  mount(denied, true);
  router.use((req, res, next) => req.get('deny') ? denied(req, res, next) : next());
  mount(router, false);
  const translate = sinon.stub().callsFake((code: string) => 'Display ' + code);
  router.use(savedGridErrors(translate));
  const server = express().use('/context', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  async function request(method = 'GET', suffix = '', body?: unknown, headers = {}, portal = 'portal', brand = 'default') {
    const url = 'http://127.0.0.1:' + port + '/context/' + brand + '/' + portal + '/app/data-grids' + suffix;
    const response = await fetch(url, { method, body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-redbox-api-version': '2.0', ...headers } });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    if (!response.ok) assert.doesNotMatch(text, /private-value|query Plans|stack/);
    const json = text ? JSON.parse(text) : {};
    if (json.errors) assert.equal(json.errors[0].status, String(response.status));
    return { status: response.status, data: json.data, code: json.errors?.[0].code, json, text };
  }
  return { request, translate, rows, repo, policy, actor, session, canWrite, listForBrand, execute, describeReadSchema, get, steps, forms,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Native saved grids', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => f.close());

  it('owns all seven operations and implicit reads, with literal schema and stage routes first', async () => {
    const owned = portalOwnedHttpRoutes({ server: { rootContext: '' }, companion: { enabled: false, route: '/companion' } });
    assert.equal(savedGridRoutes.length, 7);
    for (const route of savedGridRoutes)
      for (const method of route.method === 'get' ? ['get', 'head'] : [route.method])
        assert(owned.some(item => item.path === route.path && item.method === method));
    const schema = await f.request('GET', '/schema?recordType=plan&workflowStage=draft');
    assert.deepEqual(schema.json, { data: { sdl: 'type Query { record: String }' }, meta: {} });
    assert.deepEqual(f.describeReadSchema.firstCall.args[1], { recordType: 'plan', workflowStages: ['draft'] });
    assert.deepEqual((await f.request('GET', '/scopes/plan')).data, { stages: ['draft', 'review'] });
    sinon.assert.calledOnceWithExactly(f.forms, scope.brandId);
    sinon.assert.notCalled(f.execute);
    assert.equal((await f.request('GET', '/schema?workflowStage=draft')).status, 400);
    assert.equal((await f.request('GET', '/schema?unknown=x')).status, 400);
    f.describeReadSchema.resolves('é'.repeat(131073));
    assert.equal((await f.request('GET', '/schema')).code, 'schema-unavailable');
    f.steps.returns(of(Array(101).fill({})));
    assert.equal((await f.request('GET', '/scopes/plan')).code, 'catalogue-limit');
    f.get.returns(of(null));
    assert.equal((await f.request('GET', '/scopes/missing')).status, 404);
  });

  it('requires matching browser Admin, configured namespace, explicit path and mutation permissions', async () => {
    for (const headers of [{ authorization: 'Bearer sample' }, { guest: 'yes' }])
      assert.equal((await f.request('GET', '', undefined, headers)).status, 403);
    assert.equal((await f.request('GET', '', undefined, {}, 'unknown')).status, 403);
    assert.equal((await f.request('GET', '', undefined, {}, 'portal', 'foreign')).status, 403);
    assert.equal((await f.request('GET', '/' + key(1), undefined, { deny: 'yes' })).status, 403);
    f.session.passport.user = 'another';
    assert.equal((await f.request()).status, 403);
    f.session.passport.user = f.actor.id;
    f.actor.roles[0].brandId = 'foreign';
    assert.equal((await f.request()).status, 403);
    f.actor.roles[0].brandId = scope.brandId;
    f.canWrite.returns(false);
    assert.equal((await f.request('POST', '', { definition })).status, 403);
    f.policy.getRulesFromPath.returns([]);
    assert.equal((await f.request()).status, 403);
    f.policy.canRead.returns(false);
    assert.equal((await f.request()).status, 403);
    assert.equal(f.rows.size, 0);
  });

  it('protects every mutation, rejects malformed and oversized input and keeps failures private', async () => {
    const skip = { 'skip-token': 'yes' };
    for (const method of ['POST', 'PUT', 'DELETE'])
      assert.equal((await f.request(method, method === 'POST' ? '' : '/' + key(1), {}, skip)).status, 403);
    assert.equal((await f.request('GET', '', undefined, skip)).status, 200);
    const head = await f.request('HEAD', '', undefined, skip);
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
    assert.deepEqual((await f.request('GET', '', undefined, { 'x-redbox-api-version': '1.0' })).json, { grids: [], next: null });
    assert.equal((await f.request('POST', '', '{"private-value":')).status, 400);
    assert.equal((await f.request('POST', '', { definition, portal: 'other' })).status, 400);
    assert.equal((await f.request('POST', '', { definition: { ...definition, name: 'é'.repeat(33000) } })).status, 413);
    assert.equal((await f.request('POST', '', { definition: 'x'.repeat(140000) })).status, 413);
    assert.equal((await f.request('GET', '?after=no')).status, 400);
    sinon.stub(f.repo, 'list').rejects(new Error('private-value'));
    assert.equal((await f.request()).code, 'persistence-failed');
  });

  it('uses the URL scope for all CRUD, preserves author and publication and checks atomic revisions', async () => {
    const publication = (portal: string) => ({ source: 'graphql', name: portal,
      graphql: JSON.stringify({ provenance: { explorerId: key(1), explorerPortal: portal, explorerRevision: 1 } }) });
    f.listForBrand.resolves([publication('portal'), publication('other')]);
    const saved = (await f.request('POST', '', { definition })).data;
    assert.deepEqual(saved, { ...definition, id: key(1), revision: 1, updatedAt: f.rows.get(key(1))?.updatedAt,
      updatedBy: { username: 'alice', displayName: 'Alice' },
      publishedAs: [{ name: 'portal', publishedRevision: 1, changedSincePublished: false }] });
    assert.deepEqual((await f.request('GET', '?portal=other&brandId=foreign')).data, { grids: [saved], next: null });
    assert.deepEqual((await f.request('GET', '/' + saved.id)).data, saved);
    assert.equal((await f.request('POST', '', { definition }, {}, 'other')).status, 200);
    assert.equal(f.execute.lastCall.args[0].portal, 'other');
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const body = method === 'GET' ? undefined : method === 'PUT' ? { definition, revision: 1 } : { revision: 1 };
      assert.equal((await f.request(method, '/' + saved.id, body, {}, 'other')).code, 'grid-missing');
    }
    const update = () => f.request('PUT', '/' + saved.id, { definition, revision: 1 });
    const results = await Promise.all([update(), update()]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(results.find(r => r.status === 200)?.data.publishedAs[0].changedSincePublished, true);
    assert.equal((await f.request('DELETE', '/' + saved.id, { revision: 1 })).code, 'revision-conflict');
    assert.deepEqual((await f.request('DELETE', '/' + saved.id, { revision: 2 })).data, { deleted: true });
    assert.equal((await f.request('GET', '/' + saved.id)).status, 404);
    assert(f.listForBrand.alwaysCalledWithExactly(scope.brandId));
  });

  it('validates raw operations through the caller and rejects persisted cursors, deep variables and over-budget reads', async () => {
    const save = (changes: object) => f.request('POST', '', { definition: { ...definition, ...changes } });
    for (const document of ['{ records(after:"cursor") { nodes { oid } } }',
      'query Q($a:String="cursor"){ records(after:$a) { nodes { oid } } }'])
      assert.equal((await save({ document })).code, 'invalid-document');
    let value: unknown = 'x';
    for (let i = 0; i < 31; i++) value = [value];
    assert.equal((await save({ variables: { value } })).status, 400);
    sinon.assert.notCalled(f.execute);
    f.execute.resolves({ status: 400, data: { errors: [{}] } });
    assert.equal((await save({ document: 'mutation { save }' })).code, 'invalid-document');
    assert.equal(f.execute.firstCall.args[0].user.username, 'alice');
    f.execute.resolves({ status: 403, data: {} });
    assert.equal((await save({})).status, 403);
    f.execute.resolves({ status: 503, data: {} });
    assert.equal((await save({})).code, 'query-unavailable');
    f.execute.resolves({ status: 200, data: { data: 'x'.repeat(262145) } });
    assert.equal((await save({})).code, 'query-limit');
    assert.equal(f.rows.size, 0);
  });

  it('rechecks selection, filter and sort capabilities against permission-aware discovery', async () => {
    const save = (changes: object) => f.request('POST', '', { definition: { ...visual, ...changes } });
    assert.equal((await save({})).status, 200);
    assert.deepEqual(f.execute.firstCall.args[1].variables, { type: 'plan', stages: ['draft'] });
    assert.equal((await save({ columns: ['unknown'] })).code, 'schema-changed');
    assert.equal((await save({ filters: [{ ...visual.filters[0], expectedCardinality: 'LIST' }] })).code,
      'filter-cardinality-changed');
    assert.equal((await save({ sort: { fieldId: 'title', direction: 'asc', expectedScalarType: 'STRING', expectedCardinality: 'LIST' } })).code,
      'sort-cardinality-changed');
  });

  it('paginates beyond 500 with the last displayed id and a terminal null', async () => {
    for (let i = 1; i <= 502; i++) f.rows.set(key(i), { ...scope, id: key(i), revision: 1, definition });
    const ids = new Set<string>();
    let after = '';
    for (const count of [100, 100, 100, 100, 100, 2]) {
      const page = (await f.request('GET', after ? '?after=' + after : '')).data;
      assert.equal(page.grids.length, count);
      for (const grid of page.grids) ids.add(grid.id);
      assert.equal(page.next, count === 100 ? page.grids[99].id : null);
      after = page.next;
    }
    assert.equal(ids.size, 502);
  });

  for (const expectedScalarType of [undefined, 'NUMBER']) {
    it('rejects filter scalar type ' + expectedScalarType + ' before persistence', async () => {
      const filters = [{ ...visual.filters[0], expectedScalarType }];
      const result = await f.request('POST', '', { definition: { ...visual, filters } });
      assert.equal(result.status, 400);
      assert.equal(result.code, 'filter-type-changed');
      assert.equal(f.rows.size, 0);
    });

    it('rejects sort scalar type ' + expectedScalarType + ' before persistence', async () => {
      const sort = { fieldId: 'title', direction: 'asc', expectedScalarType };
      const result = await f.request('POST', '', { definition: { ...visual, sort } });
      assert.equal(result.status, 400);
      assert.equal(result.code, 'sort-type-changed');
      assert.equal(f.rows.size, 0);
    });
  }

  it('preserves full versioned domain errors and falls back safely without translations', async () => {
    const v1 = { 'x-redbox-api-version': '1.0' };
    const missing = '/' + key(1);
    const legacy = await f.request('GET', missing, undefined, v1);
    assert.equal(legacy.status, 404);
    assert.deepEqual(legacy.json, { message: 'grid-missing', details: '' });
    const invalid = await f.request('POST', '', { definition: {} }, v1);
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.json, { message: 'invalid-definition', details: '' });
    assert.equal(f.translate.called, false);

    const translated = await f.request('GET', missing);
    assert.equal(translated.status, 404);
    assert.deepEqual(translated.json, {
      errors: [{ status: '404', code: 'grid-missing', title: 'Display grid-missing' }], meta: {},
    });
    sinon.stub(f.repo, 'list').rejects(new Error('private-value'));
    const failure = await f.request();
    assert.equal(failure.status, 500);
    assert.deepEqual(failure.json, {
      errors: [{ status: '500', code: 'persistence-failed', title: 'Display persistence-failed' }], meta: {},
    });
    f.translate.throws(new Error('private-value'));
    const fallback = await f.request('POST', '', { definition: {} });
    assert.equal(fallback.status, 400);
    assert.deepEqual(fallback.json, {
      errors: [{ status: '400', code: 'invalid-definition', title: 'invalid-definition' }], meta: {},
    });
  });
});

describe('Saved grid session scope and stale updates', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => f.close());

  it('uses the route portal within the session brand and rejects cross-brand sessions', async () => {
    f.session.portal = 'other';
    const created = await f.request('POST', '', { definition });
    assert.equal(created.status, 200);
    const stored = f.rows.get(created.data.id);
    assert.equal(stored?.brandId, scope.brandId);
    assert.equal(stored?.portal, scope.portal);
    assert.equal((await f.request('GET', '/' + created.data.id, undefined, {}, 'other')).status, 404);

    f.session.branding = 'foreign';
    const denied = await f.request('POST', '', { definition });
    assert.equal(denied.status, 403);
    assert.equal(denied.code, 'auth-required');
    assert.equal(f.rows.size, 1);
  });

  it('rejects a body brand override before storage', async () => {
    const result = await f.request('POST', '', { definition, brandId: 'other-brand' });
    assert.equal(result.status, 400);
    assert.equal(f.rows.size, 0);
  });

  for (const version of ['1.0', '2.0']) {
    it('returns a private revision conflict without overwriting the winning PUT in ' + version, async () => {
      const created = await f.request('POST', '', { definition });
      assert.equal(created.status, 200);
      const path = '/' + created.data.id;
      const update = (name: string) => f.request('PUT', path, {
        definition: { ...definition, name }, revision: 1,
      }, { 'x-redbox-api-version': version });
      assert.equal((await update('Winner')).status, 200);
      const stale = await update('Discarded');
      assert.equal(stale.status, 409);
      if (version === '1.0') assert.deepEqual(stale.json, { message: 'revision-conflict', details: '' });
      else assert.deepEqual(stale.json, {
        errors: [{ status: '409', code: 'revision-conflict', title: 'Display revision-conflict' }], meta: {},
      });
      assert.doesNotMatch(stale.text, /Discarded|Winner|exception|stack/i);
      const persisted = await f.request('GET', path);
      assert.equal(persisted.status, 200);
      assert.equal(persisted.data.revision, 2);
      assert.equal(persisted.data.name, 'Winner');
    });
  }
});
