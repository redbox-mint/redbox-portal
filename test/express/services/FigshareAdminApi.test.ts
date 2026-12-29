import { escapeRegExp } from 'lodash';
const { current: selected, service } = require('../../helpers/portalFixture.cjs');
const runtime: typeof import('@researchdatabox/redbox-core/dist/persistence/runtime') =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
async function cleanAll(...tasks: Array<() => Promise<unknown>>) {
  let failed = 0;
  for (const task of tasks) {
    try { await task(); } catch { failed++; }
  }
  if (failed) throw new Error('Failed fixture cleanups ' + failed);
}
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await runtime.prismaDatabase(selected().owner, 'redboxStorage') : await runtime.prismaDatabase(selected().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}): Promise<any[]> {
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await cleanAll(...rows.map(row => async () => {
    if (name === 'User') await runtime.getIdentityRepositories(selected().owner).replaceMemberships('user', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }));
  return rows;
}
type Browser = { server: any; prefix: string; username: string; role: string; cookie: string; id: string };
const sessions = new Map<supertest.Agent, Browser>();
const origin = () => new URL(selected().config.server.publicUrl).origin;
const defaults = () => selected().config.brandingConfigurationDefaults.auth.local.default;
const adminName = () => process.env.RBPORTAL_TEST_ADMIN_USER ?? defaults().adminUser;
function cookieField(response: supertest.Response) {
  const key = (selected().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const fields = ([] as string[]).concat(response.headers['set-cookie'] ?? []).filter(x => x.startsWith(key));
  if (fields.length !== 1) throw new Error('Expected one session cookie');
  return fields[0];
}
function checkUser(user: any, state: Browser) {
  const brand = String(service('BrandingService').getDefault().id);
  const roles = Array.isArray(user?.roles) ? user.roles.filter((r: any) => String(r.branding?.id ?? r.branding) === brand) : [];
  if (!user?.id || user.username !== state.username || (state.id && String(user.id) !== state.id) ||
      !roles.some((r: any) => r.name === state.role) ||
      (state.role !== 'Admin' && roles.some((r: any) => r.name === 'Admin')))
    throw new Error('Unexpected browser identity or brand membership');
  state.id = String(user.id);
}
async function verifyCookie(state: Browser) {
  const profile = await supertest(state.server).get(state.prefix + '/default/rdmp/user/info')
    .set('Cookie', state.cookie).expect(200).catch(() => { throw new Error('Session profile unavailable'); });
  checkUser(profile.body.user, state);
}
async function handshake(agent: supertest.Agent, prefix: string) {
  const response = await agent.get(prefix + '/csrfToken').query({ branding: 'default', portal: 'rdmp' })
    .expect(200).catch(() => { throw new Error('CSRF handshake failed'); });
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token.trim()) throw new Error('Missing CSRF token');
  return { token, response };
}
async function csrfToken(agent: supertest.Agent): Promise<string> {
  return (await handshake(agent, sessions.get(agent)?.prefix ?? '')).token;
}
async function loginSession(username = adminName(), password = process.env.RBPORTAL_TEST_ADMIN_PASSWORD ?? defaults().adminPw,
                            role = 'Admin', id = '', server = selected().server, prefix = '') {
  if (!username || !password) throw new Error('Missing selected credentials');
  const agent = supertest.agent(server);
  const initial = await handshake(agent, prefix);
  const anonymous = cookieField(initial.response).split(';')[0];
  const state: Browser = { server, prefix, username, role, cookie: '', id };
  sessions.set(agent, state);
  const response = await agent.post(prefix + '/user/login_local').set('Origin', origin())
    .set('X-Source', 'jsclient').set('X-CSRF-Token', initial.token)
    .send({ username, password, branding: 'default', portal: 'rdmp' }).expect(200)
    .catch(() => { throw new Error('Browser login failed'); });
  state.cookie = cookieField(response).split(';')[0];
  if (anonymous.endsWith('=') || state.cookie.endsWith('=') || state.cookie === anonymous)
    throw new Error('Session rotation failed');
  checkUser(response.body.user, state);
  await verifyCookie(state);
  return agent;
}
async function logout(name?: string, prefix = '') {
  await cleanAll(...Array.from(sessions).filter(([, state]) => state.prefix === prefix && (!name || state.username === name))
    .map(([agent, state]) => async () => {
      let recognized = false;
      try { await verifyCookie(state); recognized = true; } catch { /* Logout still runs. */ }
      const token = await csrfToken(agent);
      const response = await agent.post(prefix + '/default/rdmp/user/logout').set('Origin', origin())
        .set('X-CSRF-Token', token).send({}).expect(302);
      const field = cookieField(response);
      const expires = field.match(/;\s*expires=([^;]+)/i)?.[1];
      const denied = await supertest(state.server).get(prefix + '/default/rdmp/user/info')
        .set('Cookie', state.cookie).expect(403);
      if (!recognized || denied.body.message !== 'error-please-login' || !expires || !(Date.parse(expires) <= Date.now()) ||
          field.split(';')[0] !== (selected().config.redboxSession.name ?? 'redbox.v6.sid') + '=')
        throw new Error('Session revocation failed');
      sessions.delete(agent);
    }));
}
import assert from 'node:assert/strict';
import { FigsharePublishing } from '@researchdatabox/redbox-core/dist/configmodels/FigsharePublishing';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Collection, Decimal128, Long } from 'mongodb';
import sinon from 'sinon';
import { firstValueFrom } from 'rxjs';
import supertest from 'supertest';

/** Exercise the Express routes, real Passport sessions, CSRF and contract policies. */
describe('Figshare administration HTTP routes', function () {
  this.timeout(60_000);
  const records = '/default/rdmp/api/figshare-admin/records';
  const root = records + '/fa-absent';
  // Preview storage follows the record adapter, which can use a separate database from FigshareSync.
  type Preview = { _id: string; oid: string; state: string; review?: unknown };
  let previews: Collection<Preview>;
  const cases = [
    ['reconcile', { snapshot: 'snapshot' }],
    ['previews', { snapshot: 'snapshot', action: 'resume', reason: 'Case', arguments: {}, acknowledgements: {} }],
    ['apply', { previewId: 'preview' }],
    ['outcome', { previewId: 'preview' }],
  ] as const;
  let admin: supertest.Agent;
  let csrf: string;
  let config: FigsharePublishing;
  const sandbox = sinon.createSandbox();

  before(async () => {
    config = new FigsharePublishing();
    previews = (await runtime.mongoDatabase(selected().owner, 'redboxStorage')).collection<Preview>('figshareadminpreview');
    admin = await loginSession();
    csrf = await csrfToken(admin);
    const original = service('AppConfigService').getAppConfigurationForBrand.bind(service('AppConfigService'));
    sandbox.stub(service('AppConfigService'), 'getAppConfigurationForBrand').callsFake((name: string) =>
      name === 'default' ? { ...original(name), figsharePublishing: config } : original(name));
  });
  after(() => cleanAll(() => logout(), async () => sandbox.restore()));
  beforeEach(() => { config.administrationEnabled = true; });

  it('returns the missing-route response before authentication and CSRF when disabled', async () => {
    config.administrationEnabled = false;
    const anonymous = supertest.agent(selected().server);
    // Unmatched branded paths can redirect guests to login. Compare with the signed-in missing route.
    const missing = await admin.get('/default/rdmp/api/missing-fa-route').accept('json').expect(404);
    assert.equal(missing.text, '');
    for (const url of [records, root]) {
      for (const session of [anonymous, admin]) {
        const disabled = await session.get(url).accept('json').expect(404);
        assert.equal(disabled.text, missing.text);
        assert.match(disabled.headers['cache-control'], /no-store/);
      }
    }
    for (const [suffix] of cases) {
      const response = await admin.post(root + '/' + suffix).set('Origin', origin()).accept('json').send({ apply: true }).expect(404);
      assert.equal(response.text, missing.text);
      assert.match(response.headers['cache-control'], /no-store/);
    }
  });

  it('hides a foreign record even with explicit edit rights on the queue and all record routes', async () => {
    const oid = 'fa20-hidden-' + Date.now();
    const url = records + '/' + oid;
    const search = async () => (await admin.get(records).query({ query: oid }).expect(200)).body.data;
    const absent = await search();
    assert.deepEqual(absent.rows, []);
    await fixtureCreate('Record', {
      redboxOid: oid, metaMetadata: { brandId: 'foreign-brand', type: 'rdmp' },
      metadata: { title: 'Synthetic restricted title' },
      authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] }
    });
    try {
      assert.deepEqual(await search(), absent);
      const responses = [await admin.get(url).expect(404)];
      for (const [suffix, body] of cases) {
        responses.push(await admin.post(url + '/' + suffix).set('Origin', origin()).set('X-CSRF-Token', csrf).send(body).expect(404));
      }
      for (const response of responses) {
        assert.equal(response.body.errors[0].code, 'record_not_found');
        assert.doesNotMatch(response.text, /foreign-brand|fa20-hidden|restricted title/);
        assert.match(response.headers['cache-control'], /no-store/);
      }
    } finally {
      await fixtureRemove('Record', { redboxOid: oid });
    }
  });

  it('rejects GET payloads and gives unversioned clients translated errors with stable codes', async () => {
    const redboxOid = 'fa03-inspect-' + Date.now();
    const url = '/default/rdmp/api/figshare-admin/records/' + redboxOid;
    await fixtureCreate('Record', {
      redboxOid, metaMetadata: { brandId: service('BrandingService').getDefault().id, type: 'rdmp' },
      metadata: { title: 'FA-03 inspection fixture' },
      authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] },
    });
    try {
      const allowed = await admin.get(url).expect(200);
      assert.equal(allowed.body.data.summary.oid, redboxOid);
      assert.ok(!('migrate' in allowed.body.data.actionBlocks));
      assert.equal(allowed.body.data.summary.status, 'no_row');
      assert.equal(allowed.body.data.actionBlocks.link, 'configuration_unavailable');
      assert.match(allowed.headers['cache-control'], /no-store/);
      const stale = await admin.post(url + '/reconcile').set('Origin', origin()).set('X-CSRF-Token', csrf).send({ snapshot: 'invalid' }).expect(409);
      assert.equal(stale.body.errors[0].code, 'stale_snapshot');
      assert.equal(stale.body.errors[0].title, 'This record changed while you were reviewing. Refresh the status and try again.');
      assert.equal(stale.headers['x-correlation-id'], stale.body.meta.correlationId);
      assert.equal(await runtime.getFigshareSyncRepository(selected().owner).get(redboxOid), null);
      const invalid = await admin.get(url).send({ username: 'spoofed' }).expect(400);
      assert.equal(invalid.body.errors[0].code, 'invalid_input');
      assert.match(invalid.headers['cache-control'], /no-store/);
    } finally {
      await fixtureRemove('Record', { redboxOid });
    }
  });

  it('inspects locally and reconciles a unique draft using only original-owner reads', async () => {
    const oid = 'fa04-draft-' + Date.now();
    const url = '/default/rdmp/api/figshare-admin/records/' + oid;
    const store = runtime.getFigshareSyncRepository(selected().owner);
    const brandId = service('BrandingService').getDefault().id;
    const calls: string[] = [];
    const draft = { id: 81002, account_id: 103, title: 'ReDBox draft synthetic-fa04' };
    const server = createServer((req, res) => {
      const path = new URL(req.url!, 'http://localhost');
      calls.push([req.method, path.pathname, path.searchParams.get('impersonate')].join(' '));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(path.pathname === '/account' ? { id: 1 } : path.pathname === '/account/articles' ? [draft] : draft));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    config.enabled = true;
    config.connection.token = 'synthetic-loopback';
    config.connection.baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      await fixtureCreate('Record', {
        redboxOid: oid, metaMetadata: { brandId, type: 'rdmp' }, metadata: { title: 'Project synthetic-fa04' },
        authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] }
      });
      await store.initialise(oid, brandId);
      await store.change(oid, state => {
        state.binding = { accountId: '1', ownerId: '103', namespace: config.connection.baseUrl };
        state.create = { token: 'synthetic-fa04', binding: state.binding, startedAt: new Date().toISOString(), outcome: 'uncertain' };
      });
      const before = await store.get(oid);
      const queue = await admin.get('/default/rdmp/api/figshare-admin/records').query({ query: oid }).expect(200);
      assert.equal(queue.body.data.rows[0].hasSyncRow, true);
      assert.equal(queue.body.data.rows[0].title, null);
      assert.doesNotMatch(queue.text, /synthetic-fa04/);
      const panel = await admin.get(url).expect(200);
      assert.equal(panel.body.data.summary.blockingReason, 'unresolved_create');
      assert.deepEqual(calls, []);
      const result = await admin.post(url + '/reconcile').set('Origin', origin()).set('X-CSRF-Token', csrf)
        .send({ snapshot: panel.body.data.snapshot }).expect(200);
      assert.deepEqual(result.body.data, { outcome: 'unique', articleId: '81002' });
      assert.deepEqual(calls, ['GET /account ', 'GET /account/articles 103', 'GET /account/articles/81002 103']);
      assert.doesNotMatch(panel.text + result.text, /synthetic-|ReDBox draft/);
      assert.match(result.headers['cache-control'], /no-store/);
      assert.deepEqual(await store.get(oid), before);
    } finally {
      config.enabled = false;
      config.connection.token = '';
      config.connection.baseUrl = '';
      await cleanAll(
        () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        () => fixtureRemove('FigshareSync', { oid }),
        () => fixtureRemove('Record', { redboxOid: oid })
      );
    }
  });

  it('queues one resume when two session requests apply the same preview under a live lease', async () => {
    const oid = 'fa08-review-' + Date.now();
    const url = '/default/rdmp/api/figshare-admin/records/' + oid;
    const post = (suffix: string, body: object) => admin.post(url + '/' + suffix).set('Origin', origin()).set('X-CSRF-Token', csrf).send(body);
    const store = runtime.getFigshareSyncRepository(selected().owner);
    const brandId = service('BrandingService').getDefault().id;
    const calls: string[] = [];
    let limited = false;
    const leasedRead = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const server = createServer(async (req, res) => {
      calls.push(req.method + ' ' + req.url);
      // The first account read is Preview. Hold the leased Apply read while the second request arrives.
      if (calls.length === 2) {
        leasedRead.resolve();
        await release.promise;
      }
      res.setHeader('Content-Type', 'application/json');
      res.statusCode = limited ? 429 : 200;
      res.end(JSON.stringify(limited ? { message: 'synthetic-provider-error' } : { id: 1 }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    config.enabled = true;
    config.connection.token = 'synthetic-loopback';
    config.connection.baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      await fixtureCreate('Record', {
        redboxOid: oid, metaMetadata: { brandId, type: 'rdmp' }, metadata: { title: 'Resume fixture' },
        authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] }
      });
      const review = async () => ({
        ...cases[1][1], snapshot: (await admin.get(url).expect(200)).body.data.snapshot, reason: '  Support case 208  '
      });
      const denied = await post('previews', await review()).expect(422);
      assert.equal(denied.body.errors[0].code, 'missing_sync_policy');
      assert.equal(await store.get(oid), null);
      assert.deepEqual(calls, []);
      await store.importSource(oid, brandId, {
        generation: 1, pending: false, readiness: 'ready', saveToken: 'synthetic-save',
        requestedBy: adminName(), requestedAt: new Date().toISOString(),
        intents: [{ kind: 'sync', policyId: 'fixture', condition: 'synthetic-policy' }]
      });
      await store.change(oid, state => {
        state.status = 'repair_required';
        state.work.sync.dueAt = null;
        state.binding = { namespace: config.connection.baseUrl, accountId: '1', ownerId: '103', articleId: '81003' };
        state.pendingMetadata = { articleId: '81003', attempt: 'synthetic-attempt', hash: 'synthetic-hash' };
      });
      const before = await store.get(oid);
      const input = await review();
      const preview = await post('previews', input).expect(200);
      const { previewId, actor, after } = preview.body.data;
      assert.match(previewId, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(actor, adminName());
      assert.equal(after.syncRequested, 2);
      assert.equal(after.pendingMetadata, true);
      assert.deepEqual(await store.get(oid), before);
      await post('apply', { previewId, ...input }).expect(400);
      await post('outcome', { previewId, reason: input.reason }).expect(400);
      const pending = await post('outcome', { previewId }).expect(200);
      assert.deepEqual(pending.body.data, { state: 'pending' });
      const first = Promise.resolve(post('apply', { previewId }).expect(200));
      try {
        await Promise.race([leasedRead.promise, first.then(() => assert.fail('Apply skipped its leased account read'))]);
        const duplicate = await post('apply', { previewId }).expect(200);
        assert.deepEqual(duplicate.body.data, { state: 'pending' });
        assert.equal((await store.get(oid))?.work.sync.requested, 1);
        const claimed = await previews.findOne({ _id: previewId, oid });
        assert.equal(claimed?.state, 'applying');
        assert.equal(claimed.review, undefined);
      } finally {
        release.resolve();
        await first;
      }
      const applied = await first;
      const outcome = await post('outcome', { previewId }).expect(200);
      assert.deepEqual(outcome.body.data, { state: 'applied', correctionRef: previewId, effect: 'sync_queued', refresh: true });
      assert.deepEqual(applied.body, outcome.body);
      for (const response of [preview, pending, applied, outcome]) {
        assert.match(response.headers['cache-control'], /no-store/);
        assert.doesNotMatch(response.text, /synthetic-|Support case/);
      }
      const saved = await store.get(oid);
      assert.equal(saved?.work.sync.requested, 2);
      assert.deepEqual(saved?.pendingMetadata, before?.pendingMetadata);
      assert.equal(saved?.corrections?.length, 1);
      assert.equal(saved?.corrections?.[0].reason, 'Support case 208');
      assert.deepEqual(calls, ['GET /account', 'GET /account']);

      const second = await post('previews', await review()).expect(200);
      const secondId = { previewId: second.body.data.previewId };
      limited = true;
      const blocked = await post('apply', secondId).expect(429);
      assert.equal(blocked.body.errors[0].code, 'rate_limited');
      assert.equal(blocked.body.errors[0].title, 'Too many requests. Wait a moment and try again.');
      assert.doesNotMatch(blocked.text, /synthetic-provider-error/);
      const refusal = await post('outcome', secondId).expect(200);
      assert.deepEqual(refusal.body.data, { state: 'rejected', code: 'rate_limited' });
      assert.deepEqual((await store.get(oid))?.work, saved?.work);
      assert.ok(calls.every(call => call === 'GET /account'));
    } finally {
      config.enabled = false;
      config.connection.token = '';
      config.connection.baseUrl = '';
      await cleanAll(
        () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        () => previews.deleteMany({ oid }),
        () => fixtureRemove('FigshareSync', { oid }),
        () => fixtureRemove('Record', { redboxOid: oid })
      );
    }
  });

  it('rechecks the account article before clearing a reviewed return and never queues sync', async () => {
    const oid = 'fa10-return-' + Date.now();
    const url = '/default/rdmp/api/figshare-admin/records/' + oid;
    const post = (suffix: string, body: object) => admin.post(url + '/' + suffix).set('Origin', origin()).set('X-CSRF-Token', csrf).send(body);
    const store = runtime.getFigshareSyncRepository(selected().owner);
    const brandId = service('BrandingService').getDefault().id;
    const calls: string[] = [];
    const article = { id: 81004, account_id: 103, version: 3, is_public: true, published_date: '2026-01-01',
      review_status: 'returned' };
    const originalLock = config.article.curationLock;
    config.article.curationLock = { enabled: true, statusField: 'review_status', targetValue: 'curating' };
    const server = createServer((req, res) => {
      calls.push(req.method + ' ' + req.url);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(req.url === '/account' ? { id: 1 } : article));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    config.enabled = true;
    config.connection.token = 'synthetic-loopback';
    config.connection.baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      await fixtureCreate('Record', {
        redboxOid: oid, metaMetadata: { brandId, type: 'rdmp' }, metadata: { title: 'Return fixture' },
        authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] }
      });
      await store.initialise(oid, brandId);
      const before = await store.change(oid, row => {
        row.status = 'repair_required';
        row.binding = { namespace: config.connection.baseUrl, accountId: '1', ownerId: '103', articleId: '81004' };
        row.publish = { generation: 17, previousVersion: 3, submittedAt: '2026-01-02T03:04:05.000Z',
          outcome: 'uncertain', hash: 'synthetic-publication' };
      });
      const panel = (await admin.get(url).expect(200)).body.data;
      const body = { snapshot: panel.snapshot, action: 'confirm-publication-return', reason: 'Support case 210',
        arguments: {}, acknowledgements: { permanentReturn: true } };
      assert.equal(panel.publish.confirmationRequired, true);
      await post('previews', { ...body, arguments: { submittedAt: panel.publish.submittedAt } }).expect(400);
      const refused = await post('previews', { ...body, acknowledgements: {} }).expect(422);
      assert.equal(refused.body.errors[0].code, 'return_unconfirmed');
      article.review_status = '';
      assert.equal((await post('previews', body).expect(422)).body.errors[0].code, 'evidence_unmet');
      article.review_status = 'returned';
      article.version = 2;
      assert.equal((await post('previews', body).expect(422)).body.errors[0].code, 'evidence_unmet');
      article.version = 3;
      const preview = (await post('previews', body).expect(200)).body.data;
      assert.deepEqual(preview.before.publish, panel.publish);
      assert.equal(preview.after.publish, null);
      assert.deepEqual(preview.work, { kind: 'none', increment: 0 });
      const id = { previewId: preview.previewId };
      const applied = await post('apply', id).expect(200);
      assert.deepEqual(applied.body.data, { state: 'applied', correctionRef: id.previewId, effect: 'publication_cleared', refresh: true });
      assert.deepEqual((await post('outcome', id).expect(200)).body.data, applied.body.data);
      const saved = await store.get(oid);
      assert.equal(saved?.publish, undefined);
      assert.deepEqual(saved?.work, before.work);
      assert.equal(saved?.corrections?.[0].confirmedAttempt, before.publish!.submittedAt);

      const next = await store.change(oid, row => {
        row.publish = { ...before.publish!, submittedAt: '2026-01-03T03:04:05.000Z' };
      });
      const snapshot = (await admin.get(url).expect(200)).body.data.snapshot;
      const second = await post('previews', { ...body, snapshot }).expect(200);
      article.version++;
      const secondId = { previewId: second.body.data.previewId };
      const blocked = await post('apply', secondId).expect(422);
      assert.equal(blocked.body.errors[0].code, 'newer_version_visible');
      assert.match(blocked.body.errors[0].title, /A newer version is visible/);
      assert.deepEqual((await post('outcome', secondId).expect(200)).body.data, { state: 'rejected', code: 'newer_version_visible' });
      assert.deepEqual((await store.get(oid))?.publish, next.publish);
      assert.deepEqual(calls, Array(6).fill(['GET /account', 'GET /account/articles/81004']).flat());
    } finally {
      config.article.curationLock = originalLock;
      config.enabled = false;
      config.connection.token = '';
      config.connection.baseUrl = '';
      await cleanAll(
        () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        () => previews.deleteMany({ oid }),
        () => fixtureRemove('FigshareSync', { oid }),
        () => fixtureRemove('Record', { redboxOid: oid })
      );
    }
  });

  it('requires both attestations and settles only the reviewed metadata PUT through the session routes', async () => {
    const oid = 'fa11-settle-' + Date.now();
    const url = '/default/rdmp/api/figshare-admin/records/' + oid;
    const post = (suffix: string, body: object) => admin.post(url + '/' + suffix).set('Origin', origin()).set('X-CSRF-Token', csrf).send(body);
    const store = runtime.getFigshareSyncRepository(selected().owner);
    const brandId = service('BrandingService').getDefault().id;
    const calls: string[] = [];
    const server = createServer((req, res) => {
      calls.push(req.method + ' ' + req.url);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id: 1 }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    config.enabled = true;
    config.connection.token = 'synthetic-loopback';
    config.connection.baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      await fixtureCreate('Record', {
        redboxOid: oid, metaMetadata: { brandId, type: 'rdmp' }, metadata: { title: 'Settlement fixture' },
        authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] }
      });
      const startedAt = '2026-01-02T03:04:05.000Z';
      await store.importSource(oid, brandId, {
        generation: 1, pending: false, readiness: 'ready', saveToken: 'synthetic-save', requestedBy: adminName(),
        requestedAt: startedAt, intents: [{ kind: 'sync', policyId: 'fixture', condition: 'synthetic-policy' }]
      });
      await store.change(oid, row => {
        row.status = 'repair_required';
        row.work.sync.dueAt = null;
        row.binding = { namespace: config.connection.baseUrl, accountId: '1', ownerId: '103', articleId: '81005' };
        row.pendingMetadata = { articleId: '81005', attempt: 'synthetic-first', hash: 'synthetic-hash', startedAt, generation: 1 };
      });
      const panel = (await admin.get(url).expect(200)).body.data;
      const body = { snapshot: panel.snapshot, action: 'confirm-metadata-settlement', reason: 'Support case 211',
        arguments: {}, acknowledgements: { workerStopped: true, providerConfirmed: true } };
      assert.deepEqual(panel.metadata, { articleId: '81005', startedAt, generation: 1 });
      for (const acknowledgements of [{ workerStopped: true }, { providerConfirmed: true }])
        await post('previews', { ...body, acknowledgements }).expect(400);
      await post('previews', { ...body, arguments: { attempt: 'synthetic-first' } }).expect(400);
      const first = (await post('previews', body).expect(200)).body.data;
      const next = await store.change(oid, row => { row.pendingMetadata!.attempt = 'synthetic-next'; });
      const refused = await post('apply', { previewId: first.previewId }).expect(409);
      assert.equal(refused.body.errors[0].code, 'stale_snapshot');
      assert.deepEqual(await store.get(oid), next);
      const snapshot = (await admin.get(url).expect(200)).body.data.snapshot;
      const preview = (await post('previews', { ...body, snapshot }).expect(200)).body.data;
      assert.deepEqual(preview.before.metadata, panel.metadata);
      assert.equal(preview.after.metadata, null);
      assert.deepEqual(preview.work, { kind: 'sync', increment: 1 });
      const id = { previewId: preview.previewId };
      const applied = await post('apply', id).expect(200);
      assert.deepEqual(applied.body.data, { state: 'applied', correctionRef: id.previewId, effect: 'sync_queued', refresh: true });
      assert.deepEqual((await post('outcome', id).expect(200)).body.data, applied.body.data);
      assert.doesNotMatch(JSON.stringify([panel, first, preview, applied.body]), /synthetic-/);
      const saved = await store.get(oid);
      assert.equal(saved?.pendingMetadata, undefined);
      assert.equal(saved?.work.sync.requested, next.work.sync.requested + 1);
      assert.equal(saved?.corrections?.[0].confirmedAttempt, next.pendingMetadata!.attempt);
      const after = (await admin.get(url).expect(200)).body.data;
      const absent = await post('previews', { ...body, snapshot: after.snapshot }).expect(422);
      assert.equal(absent.body.errors[0].code, 'metadata_mismatch');
      assert.match(absent.body.errors[0].title, /stored metadata attempt/);
      assert.deepEqual(calls, Array(3).fill('GET /account'));
    } finally {
      config.enabled = false;
      config.connection.token = '';
      config.connection.baseUrl = '';
      await cleanAll(
        () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        () => previews.deleteMany({ oid }),
        () => fixtureRemove('FigshareSync', { oid }),
        () => fixtureRemove('Record', { redboxOid: oid })
      );
    }
  });

  it('recovers a lost resume-upload response by ID and directs a completed upload to Bind existing file', async () => {
    const oid = 'fa13-files-' + Date.now();
    const url = '/default/rdmp/api/figshare-admin/records/' + oid;
    const post = (suffix: string, body: object) => admin.post(url + '/' + suffix).set('Origin', origin()).set('X-CSRF-Token', csrf).send(body);
    const store = runtime.getFigshareSyncRepository(selected().owner);
    const brandId = service('BrandingService').getDefault().id;
    const articleId = '81008';
    const md5 = 'a'.repeat(32);
    const file = { id: 93, size: 18, status: 'created', supplied_md5: md5, computed_md5: '', upload_url: 'https://private/signed' };
    const calls: string[] = [];
    const server = createServer((req, res) => {
      const path = new URL(req.url!, 'http://localhost').pathname;
      calls.push(req.method + ' ' + path);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(path === '/account' ? { id: 1 } :
        path === '/account/articles/81008' ? { id: articleId, account_id: 103 } : file));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    config.enabled = true;
    config.connection.token = 'synthetic-loopback';
    config.connection.baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    try {
      await fixtureCreate('Record', {
        redboxOid: oid, metaMetadata: { brandId, type: 'rdmp' }, metadata: { title: 'Managed files' },
        authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] }
      });
      await store.importSource(oid, brandId, {
        generation: 1, pending: false, readiness: 'ready', saveToken: 'synthetic-save', requestedBy: adminName(),
        requestedAt: new Date().toISOString(), intents: [{ kind: 'sync', policyId: 'fixture', condition: 'synthetic-policy' }]
      });
      await store.change(oid, row => {
        row.status = 'repair_required';
        row.work.sync.dueAt = null;
        row.binding = { namespace: config.connection.baseUrl, accountId: '1', ownerId: '103', articleId };
        row.receipts = [{ key: 'synthetic-key', localId: 'synthetic-source', digest: 'synthetic-digest', md5,
          articleId, state: 'initialising', name: 'example.txt', size: file.size, kind: 'hosted', desired: true }];
      });
      const inspect = async () => (await admin.get(url).expect(200)).body.data;
      const panel = await inspect();
      const input = { snapshot: panel.snapshot, reason: 'Support case 213', action: 'resume-upload',
        arguments: { receiptRef: panel.receipts[0].receiptRef, fileId: '93' }, acknowledgements: { uploaderStopped: true } };
      assert.deepEqual(panel.receipts[0].availableActions, []);
      for (const command of [input, { ...input, action: 'bind-file', acknowledgements: {} }]) {
        assert.equal(panel.receipts[0].actionBlocks[command.action], 'file_identity_unknown');
        const missing = await post('previews', command).expect(422);
        assert.equal(missing.body.errors[0].code, 'file_identity_unknown');
        assert.match(missing.body.errors[0].title, /reconcile the file with Figshare/);
      }
      assert.deepEqual(calls, []);
      await store.change(oid, row => { row.receipts[0].fileId = '93'; });
      const identified = await inspect();
      input.snapshot = identified.snapshot;
      input.arguments.receiptRef = identified.receipts[0].receiptRef;
      assert.equal(identified.receipts[0].resumeApproved, false);
      assert.deepEqual(identified.receipts[0].availableActions, ['bind-file', 'resume-upload']);
      await post('previews', { ...input, acknowledgements: {} }).expect(400);
      const review = (await post('previews', input).expect(200)).body.data;
      assert.equal(review.before.fileId, '93');
      assert.equal(review.after.fileId, '93');
      assert.equal(review.after.resumeApproved, true);
      // Lose the body at the HTTP client after the server has sent success headers.
      const upload = { previewId: review.previewId };
      const lost = post('apply', upload).parse((response, done) => {
        response.destroy();
        done(new Error('Dropped Apply response ' + response.statusCode));
      });
      await assert.rejects(lost, /Dropped Apply response 200/);
      const recovered = await post('outcome', upload).expect(200);
      assert.deepEqual(recovered.body.data, {
        state: 'applied', correctionRef: upload.previewId, effect: 'sync_queued', refresh: true
      });
      const resumed = await store.get(oid);
      assert.equal(resumed?.work.sync.requested, 2);
      assert.equal(resumed?.corrections?.length, 1);
      assert.equal(resumed?.corrections?.[0].correctionRef, upload.previewId);
      await store.dispatchClaim(oid, 60000, true);
      const current = await inspect();
      assert.equal(current.receipts[0].resumeApproved, true);
      input.snapshot = current.snapshot;
      input.arguments.receiptRef = current.receipts[0].receiptRef;
      file.status = 'available';
      file.computed_md5 = md5;
      const refused = await post('previews', input).expect(422);
      assert.equal(refused.body.errors[0].code, 'file_completed');
      assert.match(refused.body.errors[0].title, /Bind existing file/);
      const bind = (await post('previews', { ...input, action: 'bind-file', acknowledgements: {} }).expect(200)).body.data;
      assert.equal(bind.after.state, 'available');
      assert.equal(bind.after.resumeApproved, false);
      const result = await post('apply', { previewId: bind.previewId }).expect(200);
      assert.deepEqual((await post('outcome', { previewId: bind.previewId }).expect(200)).body.data, result.body.data);
      const saved = await store.get(oid);
      assert.equal(saved?.receipts[0].state, 'available');
      assert.equal(saved?.receipts[0].fileId, '93');
      assert.equal(saved?.work.sync.requested, 3);
      const bound = await inspect();
      assert.equal(bound.receipts[0].resumeApproved, false);
      assert.deepEqual(bound.receipts[0].availableActions, []);
      assert.doesNotMatch(JSON.stringify([panel, current, review, bind, refused.body, result.body]), /synthetic-|a{32}|private\/signed/);
      assert.deepEqual(calls, Array(5).fill(['GET /account', 'GET /account/articles/81008', 'GET /account/articles/81008/files/93']).flat());
    } finally {
      config.enabled = false;
      config.connection.token = '';
      config.connection.baseUrl = '';
      await cleanAll(
        () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        () => previews.deleteMany({ oid }),
        () => fixtureRemove('FigshareSync', { oid }),
        () => fixtureRemove('Record', { redboxOid: oid })
      );
    }
  });

  it('quarantines invalid portal BSON values and retains the raw Long type for safe observations', async () => {
    const manager = await runtime.mongoDatabase(selected().owner, 'mongodb');
    const store = runtime.getFigshareSyncRepository(selected().owner);
    const collection = manager.collection('figsharesync');
    const namespace = 'https://fa12.invalid/api';
    const prefix = 'fa12-bson-' + Date.now();
    const values = [Decimal128.fromString('55'), Long.fromString('9007199254740992'), Long.fromString('9007199254740991')];
    const oids = values.map((_, index) => prefix + '-' + index);
    try {
      for (const [index, articleId] of values.entries()) {
        const oid = oids[index];
        await store.initialise(oid, 'other-brand');
        await collection.updateOne({ oid }, { $set: {
          namespace, articleId, binding: { namespace, articleId, ownerId: '103', accountId: '2' }
        } });
      }
      await runtime.ensureFigsharePersistenceIndexes(selected().owner);
      for (const [index, value] of values.entries()) {
        const oid = oids[index];
        if (index < 2) await assert.rejects(store.request(oid, 'observe'), /binding conflict/);
        else await store.request(oid, 'observe', Date.now() + 3600000);
        const row = await collection.findOne({ oid }, { promoteValues: false });
        assert.equal(row?.articleId._bsontype, value._bsontype);
        assert.equal(row?.binding.articleId._bsontype, value._bsontype);
        assert.equal(String(row?.articleId), String(value));
        assert.equal(row?.articleKey, index < 2 ? undefined : String(value));
        if (index < 2) assert.equal(row?.status, 'repair_required');
      }
    } finally {
      await collection.deleteMany({ oid: { $in: oids } });
    }
  });

  it('links and changes an article through owner reads, resisting a competing brand after review', async () => {
    const oid = 'fa12-link-' + Date.now();
    const other = oid + '-hidden';
    const url = '/default/rdmp/api/figshare-admin/records/' + oid;
    const post = (suffix: string, body: object) => admin.post(url + '/' + suffix).set('Origin', origin()).set('X-CSRF-Token', csrf).send(body);
    const store = runtime.getFigshareSyncRepository(selected().owner);
    const brandId = service('BrandingService').getDefault().id;
    const calls: string[] = [];
    let compete = false;
    const server = createServer(async (req, res) => {
      const path = new URL(req.url!, 'http://localhost');
      // The target GET follows the final exclusivity lookup. Only the unique index can reject this race.
      if (compete && path.pathname.endsWith('/81007')) {
        compete = false;
        await store.change(other, row => {
          row.articleId = '81007';
          row.namespace = config.connection.baseUrl.replace('http:', 'HTTP:');
          row.binding = { namespace: row.namespace, articleId: row.articleId, ownerId: '103', accountId: '2' };
        });
      }
      calls.push(req.method + ' ' + req.url);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(path.pathname === '/account' ? { id: 1, user_id: 77777 } :
        { id: path.pathname.split('/').pop(), account_id: path.pathname.endsWith('/81007') ? 202 : 103,
          title: 'private-provider-title', is_public: false }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    config.enabled = true;
    config.connection.token = 'synthetic-loopback';
    config.connection.baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const original = config.impersonation;
    config.impersonation = { ...original, enabled: true, operations: { ...original.operations, read: 'owner' } };
    try {
      await fixtureCreate('Record', {
        redboxOid: oid, metaMetadata: { brandId, type: 'rdmp' }, metadata: { title: 'Binding fixture' },
        authorization: { view: [adminName()], edit: [adminName()], viewRoles: [], editRoles: [] }
      });
      const initial = (await admin.get(url).expect(200)).body.data;
      assert.equal(initial.summary.ownerIdRequiredForLink, true);
      const input = { snapshot: initial.snapshot, action: 'link', arguments: { articleId: '81006', ownerId: '103' },
        reason: 'Case 212', acknowledgements: {} };
      for (const args of [{ articleId: 81006 }, { articleId: '81006', ownerId: 103 }])
        await post('previews', { ...input, arguments: args }).expect(400);
      const missing = await post('previews', { ...input, arguments: { articleId: '81006' } }).expect(422);
      assert.equal(missing.body.errors[0].code, 'owner_id_required');
      assert.match(missing.body.errors[0].title, /author user ID/);
      assert.deepEqual(calls, []);
      const link = (await post('previews', input).expect(200)).body.data;
      assert.equal(link.before.articleId, null);
      assert.equal(link.after.ownerId, '103');
      assert.equal(await store.get(oid), null);
      const id = { previewId: link.previewId };
      const applied = await post('apply', id).expect(200);
      assert.deepEqual(applied.body.data, { state: 'applied', correctionRef: id.previewId, effect: 'article_bound', refresh: true });
      assert.deepEqual((await post('outcome', id).expect(200)).body.data, applied.body.data);
      // Keep the live dispatcher from changing the revision while testing a different brand's claim.
      await store.dispatchClaim(oid, 60000, true);
      const snapshot = (await admin.get(url).expect(200)).body.data.snapshot;
      const change = { ...input, snapshot, action: 'relink', acknowledgements: { changeBinding: true } };
      assert.equal((await post('previews', change).expect(422)).body.errors[0].code, 'same_article');
      change.arguments.articleId = '81007';
      change.arguments.ownerId = '202';
      await post('previews', { ...change, acknowledgements: {} }).expect(400);
      const first = (await post('previews', change).expect(200)).body.data;
      await store.initialise(other, 'other-brand');
      compete = true;
      const conflict = await post('apply', { previewId: first.previewId }).expect(422);
      assert.equal(compete, false);
      assert.equal(conflict.body.errors[0].code, 'duplicate_binding');
      assert.deepEqual((await post('outcome', { previewId: first.previewId }).expect(200)).body.data,
        { state: 'rejected', code: 'duplicate_binding' });
      assert.doesNotMatch(conflict.text, /hidden|other-brand/);
      assert.equal((await store.get(oid))?.binding?.articleId, '81006');
      await fixtureRemove('FigshareSync', { oid: other });
      change.snapshot = (await admin.get(url).expect(200)).body.data.snapshot;
      const verified = (await post('previews', change).expect(200)).body.data;
      assert.equal(verified.before.articleId, '81006');
      assert.equal(verified.after.articleId, '81007');
      assert.equal(verified.before.ownerId, '103');
      assert.equal(verified.after.ownerId, '202');
      assert.doesNotMatch(JSON.stringify([link, verified]), /private-provider|77777|accountId|synthetic-/);
      await post('apply', { previewId: verified.previewId }).expect(200);
      const saved = await store.get(oid);
      assert.equal(saved?.binding?.articleId, '81007');
      assert.equal(saved?.binding?.ownerId, '202');
      assert.equal(saved?.work.observe.requested, 1);
      assert.equal(saved?.work.sync.requested, 0);
      assert.equal(saved?.publish, undefined);
      const firstOwner = ['GET /account', 'GET /account/articles/81006?impersonate=103'];
      const replacement = ['GET /account', 'GET /account/articles/81007?impersonate=202'];
      assert.deepEqual(calls, [...firstOwner, ...firstOwner, ...replacement, ...replacement, ...replacement, ...replacement]);
    } finally {
      config.impersonation = original;
      config.enabled = false;
      config.connection.token = '';
      config.connection.baseUrl = '';
      await cleanAll(
        () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        () => previews.deleteMany({ oid }),
        () => fixtureRemove('FigshareSync', { oid: [oid, other] }),
        () => fixtureRemove('Record', { redboxOid: oid })
      );
    }
  });

  it('handles malformed JSON without exposing parser details or disabled routes', async () => {
    for (const [suffix] of cases) {
      const post = () => admin.post(root + '/' + suffix).set('Origin', origin()).accept('json').type('json')
        .set('X-CSRF-Token', csrf).send('{"reason":"private-case",');
      config.administrationEnabled = true;
      const response = await post().expect(400);
      assert.equal(response.body.errors[0].code, 'invalid_input');
      assert.equal(response.body.errors[0].title, 'Some fields are invalid. Check the highlighted inputs and try again.');
      assert.ok(response.body.meta.correlationId);
      assert.equal(response.headers['x-correlation-id'], response.body.meta.correlationId);
      assert.match(response.headers['cache-control'], /no-store/);
      assert.doesNotMatch(response.text, /private-case|SyntaxError|stack|entity.parse.failed/);
      config.administrationEnabled = false;
      const hidden = await post().expect(404);
      assert.equal(hidden.text, '');
      assert.match(hidden.headers['cache-control'], /no-store/);
    }
  });

  it('requires a browser session and rejects missing or invalid CSRF on every POST', async () => {
    const wrongPortal = await admin.get(records.replace('/rdmp/', '/alternate/')).expect(401);
    assert.equal(wrongPortal.body.errors[0].code, 'unauthenticated');
    for (const url of [records, root]) {
      const response = await supertest(selected().server).get(url).set('Authorization', 'Bearer synthetic').expect(401);
      assert.equal(response.body.errors[0].code, 'unauthenticated');
      assert.match(response.headers['cache-control'], /no-store/);
    }
    for (const [suffix, body] of cases) {
      const anonymous = await supertest(selected().server).post(root + '/' + suffix).set('Origin', origin()).send(body).expect(401);
      assert.equal(anonymous.body.errors[0].code, 'unauthenticated');
      const noOrigin = await admin.post(root + '/' + suffix).set('X-CSRF-Token', csrf).send(body).expect(403);
      assert.equal(noOrigin.body.errors[0].code, 'csrf_invalid');
      for (const token of ['', 'invalid']) {
        const request = admin.post(root + '/' + suffix).set('Origin', origin()).set('X-ReDBox-Api-Version', '2.0');
        if (token) request.set('X-CSRF-Token', token);
        const response = await request.send(body).expect(403);
        assert.equal(response.body.errors[0].code, 'csrf_invalid');
        assert.match(response.headers['cache-control'], /no-store/);
      }
    }
  });

  it('denies a signed-in researcher even with a valid session token', async () => {
    const name = 'fa03' + Date.now();
    const user = await firstValueFrom<{ id: string }>(service('UsersService').addLocalUser(name, 'Researcher', name + '@example.test', 'Testing123!'));
    const id = String(user.id);
    try {
      await firstValueFrom(service('UsersService').updateUserRoles(id, service('RolesService').getRoleIds(service('BrandingService').getDefault().roles, ['Researcher'])));
      const researcher = await loginSession(name, 'Testing123!', 'Researcher', id);
      const token = await csrfToken(researcher);
      for (const url of [records, root]) {
        const response = await researcher.get(url).expect(403);
        assert.equal(response.body.errors[0].code, 'forbidden_role');
        assert.match(response.headers['cache-control'], /no-store/);
      }
      for (const [suffix, body] of cases) {
        const response = await researcher.post(root + '/' + suffix).set('Origin', origin()).set('X-ReDBox-Api-Version', '2.0')
          .set('X-CSRF-Token', token).send(body).expect(403);
        assert.equal(response.body.errors[0].code, 'forbidden_role');
        assert.match(response.headers['cache-control'], /no-store/);
      }
    } finally {
      await cleanAll(() => logout(name), () => fixtureRemove('User', { id }));
    }
  });

  it('routes valid session requests through current record access and rejects extra input', async () => {
    const headers = { 'X-CSRF-Token': csrf, 'X-ReDBox-Api-Version': '2.0' };
    const response = await admin.get(root).set(headers).expect(404);
    assert.equal(response.body.errors[0].code, 'record_not_found');
    assert.match(response.headers['cache-control'], /no-store/);
    await admin.get(root).query({ username: 'spoofed' }).set(headers).expect(400);
    await admin.post(root + '/apply').set('Origin', origin()).set(headers).type('form').send({ previewId: 'preview' }).expect(400);
    for (const [suffix, body] of cases) {
      const url = root + '/' + suffix;
      const valid = await admin.post(url).set('Origin', origin()).set(headers).send(body).expect(404);
      assert.equal(valid.body.errors[0].code, 'record_not_found');
      assert.match(valid.headers['cache-control'], /no-store/);
      const invalid = await admin.post(url).set('Origin', origin()).set(headers).send({ ...body, apply: true }).expect(400);
      assert.equal(invalid.body.errors[0].code, 'invalid_input');
      assert.match(invalid.headers['cache-control'], /no-store/);
    }
  });
});
