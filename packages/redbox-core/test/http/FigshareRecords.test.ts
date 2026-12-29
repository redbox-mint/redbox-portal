import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as send } from 'node:http';
import express from 'express';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpAuthentication } from '../../src/http/express/authentication';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createFigshareBoundary, figshareRecordRoutes, mountFigshareRecords } from '../../src/http/express/figshareRecords';
import { figshareAdministrationRoutes } from '../../src/http/express/figshareAdministration';
import { HttpIdentity } from '../../src/http/express/identity';
import { createHttpPolicies } from '../../src/http/express/policies';
import { FigshareAdminError } from '../../src/services/figshare-v2/admin-decision';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const base = '/default/portal/api/figshare-admin/records';
const origin = 'https://portal.example';
const previewId = 'p'.repeat(43);
const snapshot = 's'.repeat(86);
const resume = { snapshot, action: 'resume', reason: '  private-reason  ', arguments: {}, acknowledgements: {} };
const applied = { state: 'applied', correctionRef: previewId, effect: 'sync_queued', refresh: true };

async function fixture(deny = false) {
  const policy = httpPolicyFixture();
  const account = { id: policy.actor.id, username: policy.actor.username, roles: [{ id: 'admin', name: 'Admin', branding: policy.brand.id }] };
  const one = sinon.stub().resolves(account);
  const bearer = sinon.stub().throws();
  const identity = new HttpIdentity({ one, findByApiTokenHash: bearer, verifyPassword: sinon.stub().throws() });
  const auth = createHttpAuthentication(identity);
  const csrf = createHttpCsrf({ origins: [origin], authenticateBearer: bearer });
  const session = { branding: policy.brand.name, portal: 'portal', passport: { user: account.id }, authenticationVersion: 6, langCode: 'fr' };
  const diagnostic = sinon.spy();
  const enabled = sinon.stub().callsFake(name => name === policy.brand.name);
  const adminId = sinon.stub().returns('admin');
  const boundary = createFigshareBoundary({
    csrf, enabled, portals: ['portal'], diagnostic, translate: (_brand, lang, key) => lang + '-' + key,
  });
  const state = { status: 'failed', syncRequested: 1, pendingCreation: false, pendingPublication: false, pendingMetadata: false, fileReceipts: 0 };
  const domain = {
    queue: sinon.stub().resolves({ rows: [], partial: false, nextCursor: null }),
    inspect: sinon.stub().rejects(new FigshareAdminError('record_not_found')),
    reconcile: sinon.stub().resolves({ outcome: 'none' }),
    preview: sinon.stub().resolves({ actor: account.username, target: { oid: 'a', title: null, articleId: null },
      action: 'resume', before: state, after: { ...state, status: 'queued', syncRequested: 2 },
      checks: ['record_access'], warnings: [], work: { kind: 'sync', increment: 1 }, nextStep: 'await_worker',
      previewId, expiresAt: '2026-01-01T00:10:00.000Z' }),
    apply: sinon.stub().resolves(applied), outcome: sinon.stub().resolves(applied),
  };
  const administration = sinon.spy(() => domain);
  const ordinary = sinon.spy();
  const router = express.Router();
  router.use(boundary.visibility);
  router.use((req, _res, next) => {
    if (!boundary.matches(req)) ordinary(req.path);
    Reflect.set(req, 'session', structuredClone(session));
    if (req.method === 'POST' && req.headers['x-csrf-token'] === undefined) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  router.use(auth.initialize, boundary.beforePassportSession, auth.session);
  const config = portalHttpPolicies();
  if (deny) config['webservice/FigshareAdminController'] = { queue: false };
  mountFigshareRecords(router, { boundary, adminId, administration, policyConfiguration: config,
    policies: createHttpPolicies({ ...policy.input, authenticate: req => auth.authenticate(req) }) });
  router.use(boundary.errors);
  const server = express().use('/context', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  async function request(suffix: string, body?: unknown, headers: Record<string, string> = {}, prefix = base, method = body === undefined ? 'GET' : 'POST') {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const req = send({ host: '127.0.0.1', port, path: '/context' + prefix + suffix, method,
      headers: { origin, 'content-type': 'application/json', ...(payload && { 'content-length': String(Buffer.byteLength(payload)) }), ...headers } });
    const response = once(req, 'response');
    req.end(payload);
    const [res] = await response;
    let text = '';
    for await (const part of res) text += part;
    assert.match(res.headers['cache-control'], /no-store/);
    assert.doesNotMatch(text, /private-|SyntaxError|stack|entity.parse|provider-body/);
    const result = text ? JSON.parse(text) : null;
    if (result?.errors) {
      assert.deepEqual(Object.keys(result).sort(), ['errors', 'meta']);
      assert.equal(result.meta.correlationId, res.headers['x-correlation-id']);
      assert.match(result.meta.correlationId, /^[a-f0-9-]{36}$/);
      assert.match(result.errors[0].title, /^fr-figshare-admin-/);
      assert.deepEqual(Object.keys(result.errors[0]).sort(), ['code', 'title']);
      assert.match(res.headers['cache-control'], /private/);
    }
    return { status: res.statusCode, result };
  }
  return { request, session, account, enabled, one, adminId, domain, diagnostic, administration, ordinary, policy, bearer,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Native Figshare record administration', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => {
    await f.close();
    sinon.assert.notCalled(f.bearer);
    sinon.assert.notCalled(f.ordinary);
    assert.doesNotMatch(JSON.stringify(f.diagnostic.args), /private-|provider-body|figshare-admin|records/);
  });

  it('dispatches the six declarations separately from vocabulary operations with direct v2 envelopes', async () => {
    assert.equal(figshareAdministrationRoutes.length, 20);
    assert.equal(figshareRecordRoutes.length, 6);
    assert.ok(figshareRecordRoutes.every(route => route.csrf === false));
    const actor = { brandId: f.policy.brand.id, brandName: 'default', userId: f.account.id, username: f.account.username };
    const queue = await f.request('?limit=3&query=example');
    assert.deepEqual(queue, { status: 200, result: { data: { rows: [], partial: false, nextCursor: null }, meta: {} } });
    sinon.assert.calledOnceWithExactly(f.domain.queue, actor, { limit: '3', query: 'example' });
    const hidden = await f.request('/a', undefined, { 'x-redbox-api-version': '2.0' });
    assert.equal(hidden.status, 404);
    assert.equal(hidden.result.errors[0].code, 'record_not_found');
    sinon.assert.calledOnceWithExactly(f.domain.inspect, actor, 'a');
    assert.deepEqual((await f.request('/a/reconcile', { snapshot })).result, { data: { outcome: 'none' }, meta: {} });
    sinon.assert.calledOnceWithExactly(f.domain.reconcile, actor, 'a', snapshot);
    assert.equal((await f.request('/a/previews', resume)).result.data.previewId, previewId);
    sinon.assert.calledOnceWithExactly(f.domain.preview, actor, 'a', { ...resume, reason: 'private-reason' });
    for (const action of ['apply', 'outcome'] as const) {
      const response = await f.request('/a/' + action, { previewId }, { 'x-redbox-api-version': '1.0' });
      assert.deepEqual(response.result, { data: applied, meta: {} });
      sinon.assert.calledOnceWithExactly(f.domain[action], actor, 'a', { previewId });
    }
  });

  for (const action of ['reconcile', 'previews', 'apply', 'outcome']) {
    it('hides disabled ' + action + ' and checks origin and token before Passport or parsing', async () => {
      const path = '/a/' + action;
      const malformed = '{"private-reason":';
      f.enabled.returns(false);
      assert.deepEqual(await f.request(path, malformed, { authorization: 'Bearer private-token' }),
        { status: 404, result: null });
      f.enabled.returns(true);
      const invalid: Record<string, string>[] = [
        { origin: '' }, { origin: 'https://other.example' }, { 'x-csrf-token': '' },
        { 'x-csrf-token': 'invalid' }, { 'sec-fetch-site': 'cross-site' },
      ];
      for (const headers of invalid) {
        const response = await f.request(path, malformed, headers);
        assert.equal(response.status, 403);
        assert.equal(response.result.errors[0].code, 'csrf_invalid');
      }
      sinon.assert.notCalled(f.one);
      assert.equal((await f.request(path, malformed)).result.errors[0].code, 'invalid_input');
      sinon.assert.calledOnce(f.one);
      sinon.assert.notCalled(f.administration);
    });
  }

  it('returns the closed inspection and delegates access again after a change', async () => {
    const inspection = {
      snapshot, summary: { oid: 'a', title: null, hasSyncRow: false, status: 'no_row', articleId: null, ownerId: null,
        ownerIdRequiredForLink: false, publication: 'unknown', embargoed: null, accessible: null, observedAt: null,
        nextCheckAt: null, leaseActive: false, leaseUntil: null, sourceIntent: 'none', sourceGeneration: null,
        blockingReason: 'no_row', nextAction: 'inspect' },
      publish: null, pendingMetadata: false, metadata: null, availableActions: ['inspect'], receipts: [],
      actionBlocks: { inspect: null, reconcile: null, resume: null, 'confirm-publication-return': null,
        'confirm-metadata-settlement': null, link: null, relink: null, 'bind-file': null, 'resume-upload': null },
      history: { limit: 50, corrections: [], workerObservation: null },
    };
    f.domain.inspect.onFirstCall().resolves(inspection);
    assert.deepEqual((await f.request('/a')).result, { data: inspection, meta: {} });
    assert.equal((await f.request('/a')).result.errors[0].code, 'record_not_found');
    sinon.assert.calledTwice(f.domain.inspect);
    sinon.assert.calledTwice(f.one);
  });

  it('requires the current matching browser account, scope and configured Admin', async () => {
    f.enabled.returns(false);
    assert.deepEqual(await f.request('/a'), { status: 404, result: null });
    f.enabled.returns(true);
    assert.equal((await f.request('', undefined, { authorization: 'Bearer private-token' })).status, 401);
    assert.equal((await f.request('', undefined, {}, '/default/other/api/figshare-admin/records')).status, 404);
    f.session.passport.user = '';
    assert.equal((await f.request('')).status, 401);
    f.session.passport.user = f.account.id;
    f.session.authenticationVersion = 5;
    assert.equal((await f.request('')).status, 401);
    f.session.authenticationVersion = 6;
    f.session.branding = 'foreign';
    assert.equal((await f.request('')).status, 401);
    f.session.branding = 'default';
    f.session.portal = 'foreign';
    assert.equal((await f.request('')).status, 401);
    f.session.portal = 'portal';
    sinon.assert.notCalled(f.one);
    f.session.passport.user = 'different';
    assert.equal((await f.request('')).status, 401);
    f.session.passport.user = f.account.id;
    f.one.resolves(null);
    assert.equal((await f.request('')).status, 401);
    f.one.resolves(f.account);
    f.adminId.returns('other');
    assert.equal((await f.request('')).status, 403);
    f.adminId.returns('admin');
    f.policy.getRulesFromPath.returns([{}]);
    f.policy.canRead.returns(false);
    assert.equal((await f.request('')).result.errors[0].code, 'forbidden_role');
    sinon.assert.notCalled(f.administration);
  });

  it('honours an effective deny mapping', async () => {
    await f.close();
    f = await fixture(true);
    assert.equal((await f.request('')).result.errors[0].code, 'forbidden_role');
    sinon.assert.notCalled(f.administration);
  });

  it('rejects framed reads, invalid OIDs, duplicate fields, wrong content and unexpected inputs', async () => {
    for (const suffix of ['?limit=0', '?query=%ZZ', '?limit=1&limit=2', '?actor=private-user', '/a?x=y',
      '/%20', '/%2F', '/%5C', '/%00', '/%ZZ', '/' + 'a'.repeat(257)])
      assert.equal((await f.request(suffix)).result.errors[0].code, 'invalid_input');
    assert.equal((await f.request('/a', '{}', {}, base, 'GET')).status, 400);
    for (const body of [{ previewId, actor: 'private-user' }, '{"previewId":"a","previewId":"b"}', 'x'.repeat(17000)])
      assert.equal((await f.request('/a/apply', body)).status, 400);
    assert.equal((await f.request('/a/previews', resume, { 'content-type': 'text/plain' })).status, 400);
    assert.equal((await f.request('/a/reconcile', { snapshot, extra: true })).status, 400);
    sinon.assert.notCalled(f.administration);
  });

  it('distinguishes Apply errors from Outcome states and keeps pending and unresolved responses', async () => {
    for (const result of [{ state: 'expired' }, { state: 'rejected', code: 'stale_snapshot' }]) {
      f.domain.apply.resolves(result);
      f.domain.outcome.resolves(result);
      const response = await f.request('/a/apply', { previewId });
      assert.equal(response.status, 409);
      assert.equal(response.result.errors[0].code, result.code ?? 'preview_expired');
      assert.deepEqual((await f.request('/a/outcome', { previewId })).result, { data: result, meta: {} });
    }
    for (const state of ['pending', 'unresolved']) {
      f.domain.apply.resolves({ state });
      assert.deepEqual((await f.request('/a/apply', { previewId })).result, { data: { state }, meta: {} });
    }
  });

  it('correlates safe diagnostics without reflecting arbitrary failures or provider fields', async () => {
    f.domain.queue.rejects(new Error('private-provider-body'));
    const response = await f.request('?query=private-search', undefined, { 'x-correlation-id': 'private-id' });
    assert.equal(response.status, 503);
    assert.equal(response.result.errors[0].code, 'service_unavailable');
    sinon.assert.calledOnceWithExactly(f.diagnostic, response.result.meta.correlationId);
    f.domain.queue.rejects(Object.assign(new FigshareAdminError('invalid_input'), { code: 'constructor' }));
    assert.equal((await f.request('')).status, 503);
    f.domain.queue.resolves({ rows: [], partial: false, nextCursor: null, secret: 'private-provider-body' });
    assert.equal((await f.request('')).status, 503);
    f.one.rejects(new Error('private-account'));
    assert.equal((await f.request('')).status, 503);
  });

  it('rejects a second delimiter as part of an unlisted query name before dispatch', async () => {
    for (const suffix of ['??limit=3', '??query=private-search', '/a??', '/a??private-field=1', '?limit=3&%6Cimit=4']) {
      const response = await f.request(suffix);
      assert.equal(response.status, 400);
      assert.equal(response.result.errors[0].code, 'invalid_input');
    }
    const post = await f.request('/a/outcome??', { previewId });
    assert.equal(post.status, 400);
    assert.equal(post.result.errors[0].code, 'invalid_input');
    sinon.assert.notCalled(f.administration);
  });

  it('preserves literal and encoded question marks in queue search text', async () => {
    const response = await f.request('?query=?what%3Fnext?&limit=3');
    assert.equal(response.status, 200);
    sinon.assert.calledOnce(f.domain.queue);
    assert.deepEqual(f.domain.queue.firstCall.args[1], { query: '?what?next?', limit: '3' });
  });
});
