import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createHttpPolicies } from '../../src/http/express/policies';
import { explorerErrors, explorerParser, mountQueryExplorer } from '../../src/http/express/queryExplorer';
import { createQueryExplorer } from '../../src/queries/QueryExplorer';
import { SavedGridError } from '../../src/queries/savedGrid';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const id = '000000000000000000000001';
const saved = { id, revision: 2 };
const scope = { brandId: 'brand-1', portal: 'portal' };
const raw = { version: 1, mode: 'graphql', name: 'Plans',
  document: 'query Q($type: String!) { records(recordType: $type) { nodes { identity: oid } } }',
  variables: { type: 'plan', private: 'private-value' }, resultPath: ['records', 'nodes'] };
const row = { ...saved, ...scope, definition: raw, updatedAt: '2026-01-01', updatedBy: { username: 'alice', displayName: 'Alice' } };
const field = { id: 'record:oid', scalarType: 'STRING', selectable: true, filterable: true, repeating: false,
  cardinality: 'SCALAR', availableInAllVariants: true, operators: ['EQ'], sortable: true,
  selections: [{ selection: 'oid', responsePath: ['oid'] }] };
const visual = { version: 1, name: '', recordType: 'plan', columns: [field.id], pageSize: 50,
  filters: [{ fieldId: field.id, expectedScalarType: 'STRING', operator: 'eq', values: ['private-value'] }],
  sort: { fieldId: field.id, expectedScalarType: 'STRING', direction: 'asc' } };

async function fixture() {
  const policy = httpPolicyFixture();
  const actor = { ...policy.actor, roles: [{ id: 'role', name: 'Admin', brandId: scope.brandId }] };
  policy.authenticate.resolves(actor);
  policy.getRulesFromPath.returns([{ role: 'role' }]);
  const session = { branding: 'default', portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 };
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  const router = express.Router();
  router.use(explorerParser);
  router.use((req, res, next) => {
    Reflect.set(req, 'session', session);
    if (!req.get('guest')) Reflect.set(req, 'user', actor);
    Reflect.set(req, 'isAuthenticated', () => !!req.user);
    if (!req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  const repo = { list: sinon.stub().resolves([]), read: sinon.stub().resolves(row),
    create: sinon.spy(), update: sinon.spy(), remove: sinon.spy() };
  const listForBrand = sinon.stub().resolves([]);
  const execute = sinon.stub().resolves({ status: 200, data: { data: { recordFields: { fields: [field] } } } });
  const explorer = createQueryExplorer({ grids: () => repo, listForBrand, graph: { execute }, label: type => type === 'plan' ? 'Plan' : null });
  const canCreate = sinon.stub().returns(true);
  mountQueryExplorer(router, { explorer, savedGridError: SavedGridError, csrf, adminId: () => 'role', canCreate,
    pathRules: policy.input.pathRules, policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies() });
  router.use(explorerErrors);
  const server = express().use('/context', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const request = async (path: string, body?: unknown, headers = {}, version = '2.0') => {
    const response = await fetch('http://127.0.0.1:' + address.port + '/context/default/portal/api/named-query/editor/' + path, {
      method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-redbox-api-version': version, ...headers },
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const text = await response.text();
    if (!response.ok || body === undefined) assert.doesNotMatch(text, /private-value|query Q|identity: oid/);
    const json = JSON.parse(text);
    if (version === '2.0') assert.deepEqual(json.meta, {});
    return { status: response.status, data: version === '2.0' ? json.data : json, code: json.errors?.[0].code ?? json.message };
  };
  return { repo, policy, actor, session, canCreate, execute, listForBrand, request,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Browser explorer catalogue and promotion', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => {
    await f.close();
    sinon.assert.notCalled(f.repo.create);
    sinon.assert.notCalled(f.repo.update);
    sinon.assert.notCalled(f.repo.remove);
  });

  for (const version of ['1.0', '2.0']) {
    it('pages scoped summaries without write permission in ' + version, async () => {
      f.canCreate.returns(false);
      const rows = Array.from({ length: 101 }, (_, i) => ({ ...row, id: (i + 1).toString(16).padStart(24, '0') }));
      f.repo.list.resolves(rows);
      const publication = (name: string, revision: number, portal = 'portal') => ({ name, source: 'graphql',
        graphql: JSON.stringify({ provenance: { explorerId: id, explorerPortal: portal, explorerRevision: revision } }) });
      f.listForBrand.resolves([publication('Z', 1), publication('A', 2), publication('foreign', 1, 'other')]);
      const after = '0'.repeat(24);
      const result = await f.request('saved-queries?q=%20.*%20&mode=graphql&after=' + after, undefined, {}, version);
      assert.equal(result.status, 200);
      sinon.assert.calledOnceWithExactly(f.repo.list, scope, after, { q: '.*', mode: 'graphql' });
      sinon.assert.calledOnceWithExactly(f.listForBrand, scope.brandId);
      assert.equal(result.data.grids.length, 100);
      assert.equal(result.data.next, rows[99].id);
      assert.deepEqual(result.data.grids[0], { ...saved, name: 'Plans', mode: 'graphql', recordType: 'plan', recordTypeLabel: 'Plan',
        updatedAt: row.updatedAt, updatedBy: row.updatedBy, publishedAs: [
          { name: 'A', publishedRevision: 2, changedSincePublished: false },
          { name: 'Z', publishedRevision: 1, changedSincePublished: true },
        ] });
      sinon.assert.notCalled(f.canCreate);
      sinon.assert.notCalled(f.execute);
    });

    it('detaches raw drafts without executing supplied documents in ' + version, async () => {
      for (const [path, body] of [['from-saved-query', saved], ['from-explorer', { exploration: raw }]] as const) {
        const { status, data } = await f.request(path, body, {}, version);
        assert.equal(status, 200);
        assert.deepEqual(data.variableValues, raw.variables);
        assert.deepEqual(data.definition.graphql.variables, {});
        assert.deepEqual(data.definition.graphql.resultPath, raw.resultPath);
        assert.deepEqual(data.definition.graphql.mappings, { oid: ['identity'] });
        if (path === 'from-saved-query') assert.deepEqual(data.definition.graphql.provenance,
          { explorerId: id, explorerRevision: 2, explorerPortal: 'portal' });
      }
      sinon.assert.calledOnceWithExactly(f.repo.read, scope, id);
      sinon.assert.notCalled(f.execute);
      f.repo.read.resolves(null);
      const missing = await f.request('from-saved-query', saved, {}, version);
      assert.equal(missing.status, 404);
      assert.equal(missing.code, 'grid-missing');
    });
  }

  for (const [path, body] of [['saved-queries', undefined], ['from-saved-query', saved], ['from-explorer', { exploration: visual }]] as const) {
    it('requires the matching browser, role and configured access for ' + path, async () => {
      const denied = async (headers = {}) => assert.equal((await f.request(path, body, headers)).status, 403);
      await denied({ guest: '1' });
      await denied({ guest: '1', authorization: 'Bearer synthetic' });
      await denied({ authorization: 'Bearer synthetic' });
      f.session.passport.user = 'different';
      await denied();
      f.session.passport.user = f.actor.id;
      f.session.portal = 'other';
      await denied();
      f.session.portal = 'portal';
      f.session.branding = 'other';
      await denied();
      f.session.branding = 'default';
      f.actor.roles[0].brandId = 'other';
      await denied();
      f.actor.roles[0].brandId = scope.brandId;
      f.actor.roles[0].id = 'different';
      await denied();
      f.actor.roles[0].id = 'role';
      f.policy.canRead.returns(false);
      await denied();
      f.policy.canRead.returns(true);
      if (body) {
        await denied({ 'skip-token': '1' });
        await denied({ origin: 'https://other.example' });
        sinon.assert.notCalled(f.canCreate);
        f.canCreate.returns(false);
        const refusal = await f.request(path, body);
        assert.equal(refusal.status, 403);
        assert.equal(refusal.code, 'NAMED_QUERY_CREATE_FORBIDDEN');
        sinon.assert.calledOnce(f.canCreate);
      }
      sinon.assert.notCalled(f.repo.list);
      sinon.assert.notCalled(f.repo.read);
      sinon.assert.notCalled(f.listForBrand);
      sinon.assert.notCalled(f.execute);
    });
  }

  it('rejects malformed selectors before access and refuses stale or corrupt rows', async () => {
    for (const query of ['after=wrong', 'mode=wrong', 'q=' + 'a'.repeat(500)])
      assert.equal((await f.request('saved-queries?' + query)).status, 400);
    for (const body of [{ ...saved, revision: '2' }, { ...saved, id: 'bad' }, { ...saved, extra: true }])
      assert.equal((await f.request('from-saved-query', body)).status, 400);
    sinon.assert.notCalled(f.repo.list);
    sinon.assert.notCalled(f.repo.read);
    const stale = await f.request('from-saved-query', { id, revision: 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.code, 'revision-conflict');
    f.repo.read.resolves({ ...row, revision: 0 });
    assert.equal((await f.request('from-saved-query', saved)).code, 'persistence-failed');
    f.repo.list.resolves([{ ...row, definition: {} }]);
    assert.equal((await f.request('saved-queries')).status, 503);
    sinon.assert.notCalled(f.listForBrand);
    sinon.assert.notCalled(f.execute);
  });

  it('discovers only current visual fields as the caller and safely classifies partial errors', async () => {
    const prepare = () => f.request('from-explorer', { exploration: visual });
    const result = await prepare();
    assert.equal(result.status, 200);
    const [caller, request] = f.execute.firstCall.args;
    assert.equal(caller.user.username, 'alice');
    assert.equal(caller.portal, scope.portal);
    assert.equal(caller.brand.id, scope.brandId);
    assert.match(request.query, /PromotionFields/);
    assert.doesNotMatch(request.query, /records\(|private-value/);
    assert.deepEqual(request.variables.ids, visual.columns);
    assert.deepEqual(result.data.variableValues.filters, [{ field: field.id, expectedCardinality: 'SCALAR', eq: { text: 'private-value' } }]);
    assert.deepEqual(result.data.variableValues.sort, [{ field: field.id, direction: 'ASC', expectedCardinality: 'SCALAR' }]);
    for (const [code, status, expected] of [['QUERY_TIMEOUT', 503, 'QUERY_TIMEOUT'], ['QUERY_LIMIT', 413, 'QUERY_LIMIT'],
      ['private-value', 400, 'schema-changed']] as const) {
      f.execute.resolves({ status: 200, data: { data: { recordFields: { fields: [field] } },
        errors: [{ message: 'private-value', extensions: { code } }] } });
      const failure = await prepare();
      assert.equal(failure.status, status);
      assert.equal(failure.code, expected);
    }
    f.execute.rejects(new Error('private-value'));
    const failure = await prepare();
    assert.equal(failure.status, 500);
    assert.equal(failure.code, 'PROMOTION_UNAVAILABLE');
    sinon.assert.notCalled(f.repo.read);
  });

  it('bounds transport and domain input before discovery', async () => {
    for (const [size, status] of [[66000, 400], [140000, 413]])
      assert.equal((await f.request('from-explorer', { exploration: { ...raw, document: 'x'.repeat(size) } })).status, status);
    sinon.assert.notCalled(f.execute);
  });
});
