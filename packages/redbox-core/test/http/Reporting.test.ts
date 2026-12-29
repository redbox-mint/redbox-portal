import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { reportingApiRoutes } from '../../src/api-routes/groups/reporting';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { PathRules } from '../../src/authorization/PathRules';
import { auth } from '../../src/config/auth.config';
import { ownedHttpDeclarations } from '../../src/http/express/apiManifest';
import { createHttpAuthentication } from '../../src/http/express/authentication';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { HttpIdentity } from '../../src/http/express/identity';
import { createHttpPolicies } from '../../src/http/express/policies';
import { mountReporting, reportingParser, reportingRequest } from '../../src/http/express/reporting';
import { reporting } from '../../src/config/reporting.config';
import { resolveReportingRegistry } from '../../src/reporting/registry';
import { ReportingError, type ReportingPrincipal } from '../../src/reporting/types';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const base = '/default/portal/api/reporting/';
const schema = base + 'schema/rdmp';
const query = base + 'query';
const count = { operation: 'count', recordType: 'rdmp' };
const v2 = { 'x-redbox-api-version': '2.0' };
const detail = 'Reporting request could not be completed.';
const bearer = { authorization: 'Bearer synthetic', stateless: '1', 'skip-token': '1' };

async function fixture(role = 'Researcher', deny = false) {
  const policy = httpPolicyFixture();
  const brand = policy.brand;
  const scoped = { id: role, name: role, branding: brand.id };
  const actor = { id: 'persisted', username: 'alice', type: 'oidc', roles: [{ id: role, brandId: brand.id, name: role }] };
  const principal = { brand: { ...brand, roles: [scoped] }, user: { ...actor, roles: [scoped] }, roles: [scoped] };
  const identity = sinon.createStubInstance(HttpIdentity);
  identity.bearer.resolves(false);
  identity.bearer.withArgs('synthetic').resolves(actor);
  const authentication = createHttpAuthentication(identity);
  const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: token => identity.bearer(token) });
  const session = { branding: brand.name, portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 };
  const grants = auth.rules.filter(rule => rule.path.includes('/api/reporting') || rule.path === '/:branding/:portal/api(/*)')
    .map(rule => ({ ...rule, branding: brand }));
  const pathRules = new PathRules(async () => grants);
  await pathRules.loadRules();
  const resolvePrincipal = sinon.stub().resolves(principal);
  const getReportingSchema = sinon.stub().resolves({ recordType: 'rdmp', fields: [] });
  const execute = sinon.stub().resolves({ count: 1 });
  const translate = sinon.stub().returns('translated');
  const app = express();
  app.disable('etag');
  const router = express.Router();
  router.use(reportingParser);
  router.use((req, _res, next) => {
    if (!reportingRequest(req)) return next();
    Reflect.set(req, 'session', structuredClone(session));
    if (!req.get('stateless')) Reflect.set(req, 'user', req.get('different') ? { ...actor, id: 'another' } : actor);
    Reflect.set(req, 'isAuthenticated', () => !!req.user);
    if (!req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  const policyConfiguration = portalHttpPolicies();
  if (deny) policyConfiguration['webservice/ReportingController'] = { query: false };
  mountReporting(router, {
    policies: createHttpPolicies({ ...policy.input, pathRules, authenticate: req => authentication.authenticate(req) }),
    policyConfiguration, csrf, pathRules, translate, reporting: { resolvePrincipal, service: { getReportingSchema, execute } },
  });
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  const port = address.port;
  async function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
    const post = path.split('?')[0].endsWith('/query');
    const response = await fetch('http://127.0.0.1:' + port + path, {
      method: post ? 'POST' : 'GET', headers: { ...(post ? { 'content-type': 'application/json' } : {}), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    assert.doesNotMatch(text, /private-|synthetic|provider exception/);
    assert.match(response.headers.get('cache-control') ?? '', /no-cache|no-store/);
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
  }
  return { request, resolvePrincipal, principal, getReportingSchema, execute, session, identity, grants, pathRules,
    translate, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

describe('Mounted reporting HTTP operations', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  afterEach(async () => { await f.close(); });

  it('dispatches the two declarations once with refreshed identity, validated data and REST audit', async () => {
    f = await fixture();
    for (const route of reportingApiRoutes) {
      assert.equal(route.csrf, false);
      assert.deepEqual(ownedHttpDeclarations.filter(r => r.method === route.method && r.path === route.path), [route]);
    }
    const data = { recordType: 'rdmp', fields: [] };
    assert.deepEqual((await f.request(schema)).body, data);
    assert.deepEqual((await f.request(schema + '?apiVersion=2.0')).body, { data, meta: {} });
    assert.deepEqual(f.getReportingSchema.firstCall.args, [f.principal, { recordType: 'rdmp' }, { channel: 'rest' }]);
    assert.deepEqual((await f.request(query, count, v2)).body, { data: { count: 1 }, meta: {} });
    assert.deepEqual((await f.request(query + '?apiVersion=1.0', count, v2)).body, { count: 1 });
    assert.deepEqual(f.execute.firstCall.args, [f.principal, count, { channel: 'rest' }]);
    assert.equal(f.resolvePrincipal.callCount, 4);
    assert.deepEqual(f.resolvePrincipal.lastCall.args, ['default', 'persisted']);
  });

  it('verifies independent bearer credentials and enforces session CSRF and origins', async () => {
    f = await fixture('Librarians');
    assert.equal((await f.request(schema, undefined, { 'skip-token': '1' })).status, 200);
    assert.equal((await f.request(query, count, { 'skip-token': '1' })).status, 403);
    assert.equal((await f.request(query, count, { ...bearer, origin: 'https://other.invalid' })).status, 403);
    assert.equal((await f.request(query, count, { authorization: 'Bearer invalid' })).status, 401);
    assert.equal((await f.request(schema, undefined, { stateless: '1' })).status, 401);
    assert.equal((await f.request(query, count, { ...bearer, stateless: '', different: '1' })).status, 401);
    f.identity.bearer.resetHistory();
    assert.equal((await f.request(query, count, bearer)).status, 200);
    assert.equal(f.identity.bearer.callCount, 2);
    assert.equal((await f.request(schema, undefined, bearer)).status, 200);
    assert.equal(f.execute.callCount, 1);
  });

  it('rejects mismatched URL, session, persisted user and brand before dispatch', async () => {
    f = await fixture('Admin');
    assert.equal((await f.request(schema)).status, 200);
    assert.equal((await f.request(schema.replace('/portal/', '/missing/'))).status, 404);
    assert.equal((await f.request(schema.replace('/portal/', '/other/'))).status, 403);
    assert.equal((await f.request(schema.replace('/default/', '/other/'))).status, 403);
    f.session.branding = 'other';
    assert.equal((await f.request(query, count)).status, 403);
    f.session.branding = 'default';
    assert.equal(f.resolvePrincipal.callCount, 1);
    f.resolvePrincipal.resolves({ ...f.principal, user: { ...f.principal.user, id: 'other' } });
    assert.equal((await f.request(query, count)).status, 401);
    f.resolvePrincipal.resolves({ ...f.principal, brand: { ...f.principal.brand, id: 'other' } });
    assert.equal((await f.request(query, count)).status, 403);
    assert.equal(f.execute.callCount, 0);
  });

  it('requires a positive deployment path grant for both snapshots', async () => {
    f = await fixture();
    const guest = { id: 'Guest', name: 'Guest', branding: 'brand-1' };
    f.principal.brand.roles.push(guest);
    f.principal.roles = [guest];
    assert.equal((await f.request(schema)).status, 403);
    f.grants.length = 0;
    await f.pathRules.loadRules();
    assert.equal((await f.request(query, count)).status, 403);
    assert.equal(f.resolvePrincipal.callCount, 1);
    assert.equal(f.execute.callCount + f.getReportingSchema.callCount, 0);
  });

  it('retains deployment policy denial even for an administrator', async () => {
    f = await fixture('Admin', true);
    assert.equal((await f.request(query, count)).status, 403);
    assert.equal(f.resolvePrincipal.callCount + f.execute.callCount, 0);
  });

  it('validates unprojected JSON and route parameters before lookup without disclosing rejected values', async () => {
    f = await fixture();
    for (const body of [undefined, '{bad', {}, [], { ...count, principal: 'private-id' },
      { ...count, 'private-selector': {} }, { ...count, filters: [{ field: 'name', operator: 'eq', value: 1, raw: true }] },
      { operation: 'records', recordType: 'rdmp', pagination: { limit: 101 } }]) {
      const result = await f.request(query + '?apiVersion=1.0', body, v2);
      assert.equal(result.status, 400);
      assert.ok(result.body.errors.length);
      assert.deepEqual(result.body.meta, {});
    }
    assert.equal((await f.request(schema.replace('rdmp', 'invalid.path'))).status, 400);
    assert.equal((await f.request(schema + '?actor=private-id')).status, 400);
    assert.equal((await f.request(query, count, { 'content-type': 'text/plain' })).status, 400);
    assert.equal(f.resolvePrincipal.callCount + f.getReportingSchema.callCount + f.execute.callCount, 0);
  });

  it('keeps disabled reporting unavailable without resolving any form', async () => {
    f = await fixture();
    const visible = sinon.stub();
    f.execute.callsFake((principal: ReportingPrincipal) =>
      resolveReportingRegistry(principal, 'rdmp', { ...reporting, enabled: false }, {}, visible));
    assert.deepEqual(await f.request(query, count), { status: 503, body: { message: 'UNAVAILABLE', details: detail } });
    assert.equal(visible.callCount, 0);
  });

  it('maps only known reporting errors, preserving v1 details and translated v2 errors', async () => {
    f = await fixture();
    for (const [code, status] of [['INVALID_QUERY', 400], ['AUTHENTICATION_REQUIRED', 401], ['FORBIDDEN', 403],
      ['NOT_FOUND', 404], ['LIMIT_EXCEEDED', 413], ['UNAVAILABLE', 503]] as const) {
      f.execute.rejects(new ReportingError(code));
      f.getReportingSchema.rejects(new ReportingError(code));
      assert.deepEqual(await f.request(query, count), { status, body: { message: code, details: detail } });
      assert.deepEqual(await f.request(schema, undefined, v2),
        { status, body: { errors: [{ code, detail: 'translated' }], meta: {} } });
    }
    assert.deepEqual(f.translate.lastCall.args, [detail, 'default', 'en']);
    f.execute.rejects(Object.assign(new Error('provider exception'), { code: 'NOT_FOUND' }));
    assert.deepEqual(await f.request(query, { operation: 'get_record', recordType: 'rdmp', oid: 'private-oid' }),
      { status: 503, body: { message: 'UNAVAILABLE', details: detail } });
    f.resolvePrincipal.rejects(new Error('private-identity'));
    assert.equal((await f.request(schema)).status, 503);
    assert.equal(f.getReportingSchema.callCount, 6);
  });
});
