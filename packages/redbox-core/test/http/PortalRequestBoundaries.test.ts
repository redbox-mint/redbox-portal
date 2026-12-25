import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { createHttpPolicies } from '../../src/http/express/policies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createSinonStubLogger } from '../logger.test';
import { httpBodyParser, httpErrorHandler } from '../../src/http/express/middleware';
import { mountRecordActions, partyAdministrator } from '../../src/http/express/recordActions';
import { Services } from '../../src/identity/Users';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { PARTY_CSV_MAX_BYTES, partyImportHash } from '../../src/records/PartyImport';

const base = '/default/portal';
const prefix = base + '/admin/parties/import/';
const related = base + '/record/relatedMetadata/resolve';
const csv = 'name,email\nAlice,a@example.org';
const mapping = { fullName: 0, email: 1 };

async function actions() {
  const role = Object.assign(new RoleModel(), { id: 'admin-role', name: 'Admin' });
  const events: string[] = [];
  const session = {
    passport: { user: 'user-1' }, authenticationVersion: 6,
    partyImport: undefined as undefined | { expires: number; hash: string; token: string },
    save(callback: (error?: Error) => void) {
      events.push('save');
      callback(state.fail ? new Error('private failure') : undefined);
    },
  };
  const state = { session: true, fail: false, authenticated: true, username: 'alice', role: true };
  const claims = new Set<string>();
  const preview = sinon.stub().resolves({ valid: 1 });
  const consumePartyTicket = sinon.stub().callsFake(async (token, hash) => {
    events.push('claim');
    return claims.delete('party-import:' + token + hash);
  });
  const getMeta = sinon.stub().resolves(null);
  const context = httpPolicyFixture();
  context.authenticate.resolves({
    ...context.actor, roles: [{ id: role.id, name: role.name, brandId: context.brand.id }],
  });
  const app = express();
  const router = express.Router();
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  router.use(httpBodyParser(undefined, true, true));
  router.use((req, _res, next) => {
    Reflect.set(req, 'session', session);
    if (req.get('x-test-csrf') === 'pass') req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  router.use((req, _res, next) => {
    if (!state.session) Reflect.deleteProperty(req, 'session');
    Reflect.set(req, 'user', { id: 'user-1', username: state.username });
    Reflect.set(req, 'isAuthenticated', () => state.authenticated);
    next();
  });
  mountRecordActions(router, {
    policies: createHttpPolicies(context.input),
    policyConfiguration: { '*': ['brandingAndPortal', 'isWebServiceAuthenticated', 'brandActor', 'checkAuth'] },
    csrf: { protect: (req, res, next) => {
      if (req.session) csrf.protect(req, res, next);
      else next(); // Exercise the action's independent missing-session check.
    } },
    isAdmin: partyAdministrator({
      getRoleByName: (brand, name) => state.role && brand.id === 'brand-1' && name === 'Admin' ? role : undefined,
    }, Services.Users.prototype),
    types: { get: sinon.stub() }, forms: { getFormByStartingWorkflowStep: sinon.stub() },
    workflows: { getFirst: sinon.stub() },
    records: { getMeta, hasViewAccess: sinon.stub(), hasCreateAccess: sinon.stub(), resolveRelatedMetadata: sinon.stub() },
    parties: {
      inspect: sinon.stub().resolves({ total: 1 }), preview,
      apply: sinon.stub().callsFake(async () => { events.push('apply'); return { rows: [] }; }),
    },
    tickets: {
      expirePreviews: sinon.stub().resolves(),
      create: sinon.stub().callsFake(async entry => claims.add(entry.name + entry.data.hash)),
      consumePartyTicket,
    },
  });
  app.use('/nested/context', router);
  app.use(httpErrorHandler(createSinonStubLogger(sinon)));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const fixture = {
    ...context,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
    async request(path: string, options: { method?: string; headers: Record<string, string>; body?: unknown }) {
      const response = await fetch('http://127.0.0.1:' + address.port + '/nested/context' + path, {
        method: options.method ?? 'GET',
        headers: { 'content-type': 'application/json', ...options.headers },
        body: JSON.stringify(options.body),
      });
      const text = await response.text();
      return { status: response.status, headers: response.headers, text, body: text && JSON.parse(text) };
    },
  };
  const post = (action: string, body: unknown, headers = {}) => fixture.request(
    action === 'related' ? related : prefix + action,
    { method: 'POST', body, headers: { 'x-test-csrf': 'pass', ...headers } });
  return { ...fixture, session, state, events, post, getMeta, preview, consumePartyTicket, claims };
}

describe('Portal request boundaries', function () {
  afterEach(() => { sinon.restore(); });
  it('requires the same authenticated session on browser actions and keeps bearer API access', async function () {
    const f = await actions();
    try {
      const body = { oid: 'oid-1', relations: ['parent'] };
      const bearer = { authorization: 'Bearer token' };
      assert.equal((await f.post('related', body)).status, 404);
      assert.equal((await f.request(base + '/api/records/resolved/oid-1?relations=parent', { headers: bearer })).status, 404);
      assert.equal(f.getMeta.callCount, 2);
      for (const action of ['inspect', 'preview', 'apply', 'related']) {
        assert.equal((await f.post(action, {}, bearer)).status, 403);
        assert.equal((await f.post(action, {}, { 'x-test-csrf': 'fail' })).status, 403);
        f.state.session = false;
        assert.equal((await f.post(action, {})).status, 403);
        f.state.session = true;
        f.session.passport.user = 'other';
        assert.equal((await f.post(action, {})).status, 403);
        f.session.passport.user = 'user-1';
        f.session.authenticationVersion = 5;
        assert.equal((await f.post(action, {})).status, 403);
        f.session.authenticationVersion = 6;
        f.state.username = 'other';
        assert.equal((await f.post(action, {})).status, 403);
        f.state.username = 'alice';
        f.state.authenticated = false;
        assert.equal((await f.post(action, {})).status, 403);
        f.state.authenticated = true;
      }
      f.state.role = false;
      assert.equal((await f.post('inspect', { csv })).status, 403);
      f.state.role = true;
      f.authenticate.resolves({ ...f.actor, roles: [...f.actor.roles, { id: 'admin-role', name: 'Admin', brandId: 'other' }] });
      assert.equal((await f.post('inspect', { csv })).status, 403);
      assert.equal(f.getMeta.callCount, 2);
    } finally { await f.close(); }
  });

  it('denies unauthenticated and other-brand actors before touching import services', async () => {
    const f = await actions();
    try {
      f.state.authenticated = false;
      assert.equal((await f.post('preview', { csv, mapping })).status, 403);
      f.state.authenticated = true;
      f.authenticate.resolves({ ...f.actor, roles: [{ id: 'admin-role', name: 'Admin', brandId: 'other' }] });
      assert.equal((await f.post('preview', { csv, mapping })).status, 403);
      sinon.assert.notCalled(f.preview);
    } finally { await f.close(); }
  });

  it('rejects stale, altered and consumed previews and claims once before creation', async () => {
    const f = await actions();
    try {
      const { token } = (await f.post('preview', { csv, mapping })).body;
      const body = { csv, mapping, token };
      const hash = partyImportHash({ csv, mapping }, f.brand.id, f.actor.id);
      const ticket = f.session.partyImport!;
      assert.equal(ticket.hash, hash);
      ticket.hash = 'wrong';
      assert.equal((await f.post('apply', body)).status, 409);
      sinon.assert.notCalled(f.consumePartyTicket);
      ticket.hash = hash;
      assert.equal((await f.post('apply', body)).status, 200);
      assert.equal((await f.post('apply', body)).status, 409);
      sinon.assert.calledOnceWithExactly(f.consumePartyTicket, token, hash);
      assert.deepEqual(f.events, ['claim', 'save', 'apply']);
    } finally { await f.close(); }
  });

  it('does not create rows when another worker already deleted the preview claim', async () => {
    const f = await actions();
    try {
      const { token } = (await f.post('preview', { csv, mapping })).body;
      assert.equal(f.claims.delete('party-import:' + token + partyImportHash({ csv, mapping }, f.brand.id, f.actor.id)), true);
      assert.equal((await f.post('apply', { csv, mapping, token })).status, 409);
      sinon.assert.calledOnce(f.consumePartyTicket);
      assert.deepEqual(f.events, ['claim']);
    } finally { await f.close(); }
  });

  it('binds a preview to its bytes and mapping and saves the one-use claim before applying', async function () {
    const f = await actions();
    try {
      const inspect = await f.post('inspect', { csv }, { 'x-redbox-api-version': '2.0' });
      assert.equal(inspect.body.data.total, 1);
      assert.match(inspect.headers.get('cache-control') ?? '', /private/);
      const preview = await f.post('preview', { csv, mapping });
      const body = { csv, mapping, token: preview.body.token };
      assert.equal((await f.post('apply', { ...body, csv: csv + 'x' })).status, 409);
      assert.equal((await f.post('apply', { ...body, mapping: { ...mapping, email: 2 } })).status, 409);
      const ticket = f.session.partyImport!;
      ticket.expires = 0;
      assert.equal((await f.post('apply', body)).status, 409);
      ticket.expires = Date.now() + 60000;
      const requests = await Promise.all([f.post('apply', body), f.post('apply', body)]);
      assert.deepEqual(requests.map(r => r.status).sort(), [200, 409]);
      assert.deepEqual(f.events.slice(0, 3), ['claim', 'save', 'apply']);
      f.session.partyImport = ticket;
      assert.equal((await f.post('apply', body)).status, 409);
      const next = await f.post('preview', { csv, mapping });
      f.state.fail = true;
      const failure = await f.post('apply', { ...body, token: next.body.token });
      assert.equal(failure.status, 400);
      assert.doesNotMatch(failure.text, /private failure/);
      assert.equal(f.events.filter(event => event === 'apply').length, 1);
      assert.equal((await f.post('preview', { csv, mapping: { ...mapping, email: 50 } })).status, 400);
    } finally { await f.close(); }
  });

  it('counts decoded UTF-8 bytes independently of the JSON transport', async function () {
    this.timeout(20000);
    const f = await actions();
    try {
      const exact = 'é'.repeat(PARTY_CSV_MAX_BYTES / 2);
      assert.equal((await f.post('preview', { csv: exact, mapping })).status, 200);
      for (const action of ['inspect', 'preview', 'apply']) {
        const response = await f.post(action, { csv: exact + 'x' }, { 'x-redbox-api-version': '2.0' });
        assert.equal(response.status, 413);
        assert.equal(response.body.errors[0].code, 'size-limit');
        assert.doesNotMatch(response.text, /é/);
      }
      assert.equal((await f.post('inspect', { csv, privateKey: 'private value' })).status, 400);
      assert.equal((await f.post('preview', { csv, mapping: { ...mapping, email: '1' } })).status, 400);
    } finally { await f.close(); }
  });

  it('dispatches larger JSON only to portal POST imports under a custom context', async function () {
    this.timeout(20000);
    const app = express();
    const log = createSinonStubLogger(sinon);
    app.use('/nested/context', httpBodyParser(['/excluded'], true, true));
    app.use('/companion', httpBodyParser(undefined, false));
    app.use((req, res) => { res.json({ bytes: Buffer.byteLength(req.body?.csv ?? ''), mapping: req.body?.mapping }); });
    app.use(httpErrorHandler(log));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert(address && typeof address !== 'string');
      const url = 'http://127.0.0.1:' + address.port;
      const send = (path: string, body: string, method = 'POST', type = 'application/json') =>
        fetch(url + path, { method, headers: { 'content-type': type }, body });
      const path = '/nested/context' + prefix;
      const json = JSON.stringify({ csv: 'é'.repeat(PARTY_CSV_MAX_BYTES / 2), mapping });
      for (const action of ['inspect', 'preview', 'apply']) {
        const response = await send(path + action, json);
        assert.deepEqual(await response.json(), { bytes: PARTY_CSV_MAX_BYTES, mapping });
      }
      const escaped = JSON.stringify({ csv: '"'.repeat(PARTY_CSV_MAX_BYTES), mapping });
      assert.equal((await send(path + 'preview', escaped)).status, 200);
      for (const other of [path + 'apply/more', path + 'unknown', '/companion' + prefix + 'apply', '/nested/context/other'])
        assert.equal((await send(other, json)).status, 413);
      assert.equal((await send(path + 'apply', json, 'PUT')).status, 413);
      assert.equal((await send(path + 'apply', json, 'POST', 'application/x-www-form-urlencoded')).status, 413);
      assert.deepEqual(await (await send('/nested/context/excluded/test', json)).json(), { bytes: 0 });
      const invalid = await send(path + 'inspect', '{"private":');
      assert.equal(invalid.status, 400);
      assert.doesNotMatch(await invalid.text(), /private/);
      assert.equal((await send(path + 'preview', ' '.repeat(6 * PARTY_CSV_MAX_BYTES + 4097))).status, 413);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('passes validated dashboard fields, pagination, aliases and secondary sort to storage', async function () {
    const f = await httpRecordReadsFixture();
    try {
      const list = (query: string) => f.request(base + '/listRecords?' + query);
      f.storage.getRecords.resolves({ isSuccessful: () => true, items: [], totalItems: 0 });
      for (const mode of ['all', 'any', 'regex', 'equal']) {
        const response = await list('filterFields=metadata.a-b,title&filter=value&start=2&rows=4&secondarySort=date&filterMode=' + mode);
        assert.equal(response.status, 200);
        const args = f.storage.getRecords.lastCall.args;
        assert.deepEqual(args.slice(2, 4), [2, 4]);
        assert.deepEqual(args.slice(10), [['metadata.a-b', 'title'], 'value', mode, 'date']);
      }
      for (const query of ['filterFields=a.constructor', 'filterFields=prototype', 'filterFields=__proto__',
        'filterFields=a&filterFields=b', 'filterMode=bad', 'rows=1001', 'rows=0', 'start=-1'])
        assert.equal((await list(query)).status, 400);
      assert.equal(f.storage.getRecords.callCount, 4);
      assert.deepEqual((await list('apiVersion=2.0&filter=unused')).body.data.items, []);
      assert.equal(f.storage.getRecords.lastCall.args[11], undefined);
      f.storage.getRecords.resolves({ isSuccessful: () => false });
      assert.equal((await list('')).status, 500);
    } finally { await f.close(); }
  });
});
