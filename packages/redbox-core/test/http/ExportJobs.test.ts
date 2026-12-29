import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import express from 'express';
import * as sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { exportJobHeaders, exportJobRoutes, mountExportJobs } from '../../src/http/express/exportJobs';
import { cancelExportJobRoute } from '../../src/api-routes/groups/export';
import { ownedHttpDeclarations } from '../../src/http/express/apiManifest';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpPolicies } from '../../src/http/express/policies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { httpBodyParser, httpErrorHandler } from '../../src/http/express/middleware';
import { beginHttpRequest } from '../../src/middleware/requestLifetime';
import { ExportServiceError } from '../../src/exports/BackgroundExports';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const id = 'de305d54-75b4-431b-adb2-eb6b9e546014';
const path = '/nested/context/default/portal/export/jobs';
const version = { 'X-ReDBox-Api-Version': '2.0' };
const body = { recType: 'rdmp', format: 'csv', after: '2026-01-01T00:00:00Z' };
const job = { id, status: 'queued' };
const file = { filename: 'Plan - Exported Records.csv', byteLength: 3 };
const url = '/' + id;
const cancel = url + '/cancel';
const download = url + '/download';

async function fixture() {
  const policy = httpPolicyFixture();
  const authenticate = (name: string, brandId = policy.brand.id) =>
    policy.authenticate.resolves({ ...policy.actor, roles: [{ id: 'role', name, brandId }] });
  authenticate('Librarians');
  const session = { passport: { user: policy.actor.id }, authenticationVersion: 6, langCode: 'fr' };
  const state = { session: true, authenticated: true, username: policy.actor.username };
  const service = {
    createJob: sinon.stub().resolves(job), listJobs: sinon.stub().resolves([job]), getJob: sinon.stub().resolves(job),
    deleteJob: sinon.stub().resolves(), cancelJob: sinon.stub().resolves({ id, status: 'cancelled' }),
    openDownload: sinon.stub().callsFake(async () => ({ ...file, stream: Readable.from([Buffer.from('abc')]) })),
  };
  const translate = sinon.stub().callsFake((key: string) => key === 'rdmp-title' ? 'Plan' : 'fr ' + key);
  const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: async () => true });
  const app = express();
  const router = express.Router();
  const lifetime = Promise.withResolvers<void>();
  const released = sinon.spy(() => lifetime.resolve());
  const transfers: { write: sinon.SinonSpy; end: sinon.SinonSpy }[] = [];
  const disconnected = Promise.withResolvers<void>();
  router.use(exportJobHeaders);
  router.use(httpBodyParser(undefined, true, true));
  router.use((req, res, next) => {
    beginHttpRequest(req, res, () => released());
    transfers.push({ write: sinon.spy(res, 'write'), end: sinon.spy(res, 'end') });
    res.once('close', () => disconnected.resolve());
    if (state.session) Reflect.set(req, 'session', session);
    Reflect.set(req, 'user', { id: policy.actor.id, username: state.username });
    Reflect.set(req, 'isAuthenticated', () => state.authenticated);
    if (req.get('x-test-token') === 'yes' && state.session) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  const input = { rootContext: '/nested/context', policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(), csrf, service, translate };
  mountExportJobs(router, input);
  app.use('/nested/context', router);
  app.use(httpErrorHandler(nothingLogger));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const request = (suffix = '', method = 'GET', payload?: unknown, headers = {}, signal?: AbortSignal) =>
    fetch('http://127.0.0.1:' + address.port + path + suffix, {
      method, signal, headers: { 'content-type': 'application/json', 'x-test-token': 'yes', ...headers },
      body: JSON.stringify(payload),
    });
  return { ...policy, authenticate, request, input, state, session, service, translate, released, disconnected, lifetime, transfers,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

function privateResponse(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('pragma'), 'no-cache');
  assert.equal(response.headers.get('expires'), '0');
}

describe('mounted session export jobs', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => { f = await fixture(); });
  afterEach(async () => { await f.close(); sinon.restore(); });

  it('binds every policy before mounting and shares the registered cancellation declaration', () => {
    assert.equal(exportJobRoutes.length, 6);
    for (const route of exportJobRoutes) assert.equal(ownedHttpDeclarations.filter(item => item === route).length, 1);
    assert.ok(exportJobRoutes.includes(cancelExportJobRoute));
    const router = express.Router();
    assert.throws(() => mountExportJobs(router, { ...f.input,
      policyConfiguration: { '*': false, ExportController: { cancelJob: ['missing'] } } }), /policy/);
    assert.equal(router.stack.length, 0);
  });

  it('creates a scoped localized CSV for Librarians and preserves both versions and the application prefix', async () => {
    const response = await f.request('/?id=bad&portal=wrong', 'POST', { ...body, user: 'bad', branding: 'other' }, version);
    privateResponse(response, 202);
    assert.equal(response.headers.get('location'), path + url);
    assert.deepEqual(await response.json(), { data: job, meta: {} });
    const [context, values, filename] = f.service.createJob.firstCall.args;
    assert.equal(context.brand.id, f.brand.id);
    assert.equal(context.portal, 'portal');
    assert.equal(context.user.id, f.actor.id);
    assert.deepEqual(values, body);
    assert.equal(filename, file.filename);
    assert.ok(f.translate.calledWithExactly('rdmp-title', 'default', 'fr'));
    assert.deepEqual(await (await f.request()).json(), [job]);
    assert.deepEqual(await (await f.request(url + '?apiVersion=2.0&id=bad')).json(), { data: job, meta: {} });
    assert.equal(f.service.getJob.firstCall.args[1], id);
    assert.deepEqual(await (await f.request(url + '?apiVersion=1.0', 'GET', undefined, version)).json(), job);
    const deleted = await f.request(url + '?id=bad', 'DELETE', undefined, version);
    privateResponse(deleted, 204);
    assert.equal(await deleted.text(), '');
    assert.equal(f.service.deleteJob.firstCall.args[1], id);
  });

  it('denies mixed and bearer-only credentials, stale and mismatched sessions, foreign roles and denied paths', async () => {
    for (const [suffix, method] of [['', 'POST'], ['', 'GET'], [url, 'GET'], [url, 'DELETE'], [cancel, 'POST'], [download, 'GET']]) {
      for (const session of [true, false]) {
        f.state.session = session;
        privateResponse(await f.request(suffix, method, undefined, { authorization: 'Bearer private' }), 403);
      }
    }
    f.state.session = true;
    f.session.authenticationVersion = 5;
    privateResponse(await f.request(), 403);
    f.session.authenticationVersion = 6;
    f.state.username = 'other';
    privateResponse(await f.request(), 403);
    f.state.username = f.actor.username;
    f.authenticate('Admin', 'foreign');
    privateResponse(await f.request(), 403);
    f.authenticate('Admin');
    f.getRulesFromPath.returns([{}]);
    f.canRead.returns(false);
    privateResponse(await f.request(), 403);
    for (const operation of Object.values(f.service)) assert.equal(operation.called, false);
  });

  it('enforces CSRF, Admin, UUID and empty cancellation payloads despite wildcard permissions', async () => {
    f.getRulesFromPath.returns([{}]);
    privateResponse(await f.request(cancel, 'POST', {}, version), 403);
    f.authenticate('Admin');
    for (const [suffix, method] of [['', 'POST'], [url, 'DELETE'], [cancel, 'POST']])
      privateResponse(await f.request(suffix, method, undefined, { 'x-test-token': 'no' }), 403);
    privateResponse(await f.request(cancel, 'POST', {}, { origin: 'https://foreign.example' }), 403);
    privateResponse(await f.request('/invalid/cancel?id=' + id, 'POST', {}), 400);
    privateResponse(await f.request(cancel, 'POST', { id: 'bad' }), 400);
    assert.equal(f.service.cancelJob.called, false);
    const result = await f.request(cancel + '?id=bad', 'POST', {}, version);
    privateResponse(result, 200);
    assert.deepEqual(await result.json(), { data: { id, status: 'cancelled' }, meta: {} });
    assert.equal(f.service.cancelJob.firstCall.args[1], id);
    privateResponse(await f.request(cancel, 'POST'), 200);
    f.service.cancelJob.rejects(new ExportServiceError(409, 'export-not-cancellable', 'Already complete.'));
    const race = await f.request(cancel, 'POST', {}, version);
    privateResponse(race, 409);
    assert.deepEqual(await race.json(), { errors: [{ code: 'export-not-cancellable', detail: 'fr Already complete.' }], meta: {} });
  });

  it('validates CSV input and hides unexpected failures while retaining safe v1 details', async () => {
    for (const invalid of [[], {}, { ...body, format: 'json' }, { ...body, before: [] }, { ...body, recType: 1 }])
      privateResponse(await f.request('', 'POST', invalid), 400);
    assert.equal(f.service.createJob.called, false);
    f.service.getJob.rejects(new ExportServiceError(410, 'export-expired', 'Expired.'));
    const gone = await f.request(url);
    privateResponse(gone, 410);
    assert.deepEqual(await gone.json(), { message: 'export-expired', details: 'Expired.' });
    f.service.listJobs.rejects(new Error('private-sentinel'));
    const failure = await f.request();
    privateResponse(failure, 500);
    assert.doesNotMatch(await failure.text(), /private-sentinel/);
  });

  it('streams exact bytes, including an empty CSV, and recovers before the first byte', async () => {
    const response = await f.request(download);
    privateResponse(response, 200);
    assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(response.headers.get('content-length'), '3');
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="' + file.filename + '"');
    assert.equal(await response.text(), 'abc');
    f.service.openDownload.resolves({ ...file, byteLength: 0, stream: Readable.from([]) });
    const empty = await f.request(download);
    privateResponse(empty, 200);
    assert.equal(empty.headers.get('content-length'), '0');
    assert.equal(await empty.text(), '');
    f.service.openDownload.resolves({ ...file, stream: new Readable({ read() { this.destroy(new Error('private-sentinel')); } }) });
    const failed = await f.request(download);
    privateResponse(failed, 500);
    assert.equal(failed.headers.get('content-disposition'), null);
    assert.doesNotMatch(await failed.text(), /private-sentinel/);
  });

  it('terminates an interrupted transfer without appending JSON', async () => {
    const stream = new PassThrough();
    f.service.openDownload.resolves({ ...file, stream });
    stream.write('a');
    const response = await f.request(download);
    privateResponse(response, 200);
    const consuming = response.text();
    stream.destroy(new Error('private-sentinel'));
    await assert.rejects(consuming);
  });

  for (const phase of ['opening', 'waiting', 'piping']) {
    it('retains the request and destroys the actual source on abort while ' + phase, async () => {
      const open = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const stream = new PassThrough();
      const controller = new AbortController();
      f.service.openDownload.callsFake(async () => {
        started.resolve();
        await open.promise;
        return { ...file, stream };
      });
      const closed = once(stream, 'close');
      const response = f.request(download, 'GET', undefined, {}, controller.signal).catch(() => undefined);
      await started.promise;
      if (phase !== 'opening') {
        const piping = once(stream, 'resume');
        open.resolve();
        await piping;
        if (phase === 'piping') {
          stream.write('a');
          await response;
        }
      }
      controller.abort();
      await f.disconnected.promise;
      if (phase === 'opening') {
        assert.equal(f.released.called, false);
        open.resolve();
      }
      await closed;
      await response;
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(stream.destroyed);
      assert.equal(stream.listenerCount('error'), 0);
      assert.equal(f.released.calledOnce, true);
    });
  }

  it('counts UTF-8 bytes and completes only after an exact clean EOF', async () => {
    f.service.openDownload.resolves({ ...file, stream: Readable.from(['é', 'a']) });
    const response = await f.request(download);
    privateResponse(response, 200);
    assert.equal(await response.text(), 'éa');
    await f.lifetime.promise;
    assert.equal(f.transfers[0].end.calledOnce, true);
    assert.equal(Buffer.concat(f.transfers[0].write.args.map(args => args[0])).byteLength, 3);
  });

  it('rejects invalid lengths, short empty sources and first-chunk overflow before attachment output', async () => {
    for (const [byteLength, content] of [[-1, ''], [1.5, ''], [Number.MAX_SAFE_INTEGER + 1, ''],
      [3, ''], [3, 'éé'], [0, 'x']] as const) {
      const stream = Readable.from(content ? [content] : []);
      f.service.openDownload.resolves({ ...file, byteLength, stream });
      const response = await f.request(download);
      privateResponse(response, 500);
      assert.equal(response.headers.get('content-disposition'), null);
      assert.equal((await response.json() as { message: string }).message, 'export-request-failed');
      assert.equal(f.transfers.at(-1)!.write.called, false);
      assert.ok(stream.destroyed);
    }
  });

  for (const tail of ['', 'bcd']) {
    it('terminates a committed response on ' + (tail ? 'later chunk overflow' : 'short clean EOF'), async () => {
      const stream = new PassThrough();
      f.service.openDownload.resolves({ ...file, stream });
      stream.write('a');
      const response = await f.request(download);
      privateResponse(response, 200);
      const failed = assert.rejects(response.text());
      stream.end(tail);
      await failed;
      await f.lifetime.promise;
      const { write, end } = f.transfers[0];
      assert.equal(write.callCount, 1);
      assert.deepEqual(write.firstCall.args[0], Buffer.from('a'));
      assert.equal(end.called, false);
      assert.equal(stream.listenerCount('data'), 0);
      assert.equal(f.released.calledOnce, true);
    });
  }

  it('never writes another chunk after the client has already received Content-Length', async () => {
    const stream = new PassThrough();
    f.service.openDownload.resolves({ ...file, stream });
    stream.write('abc');
    const response = await f.request(download);
    assert.equal(await response.text(), 'abc');
    stream.end('excess');
    await f.lifetime.promise;
    const { write, end } = f.transfers[0];
    assert.equal(write.callCount, 1);
    assert.deepEqual(write.firstCall.args[0], Buffer.from('abc'));
    assert.equal(end.called, false);
  });

  it('releases the mounted request once on abort even when an idle source emits no close', async () => {
    const reading = Promise.withResolvers<void>();
    const stream = new Readable({ emitClose: false, read() { reading.resolve(); } });
    const destroyed = sinon.spy(stream, 'destroy');
    const controller = new AbortController();
    f.service.openDownload.resolves({ ...file, stream });
    const pending = f.request(download, 'GET', undefined, {}, controller.signal).catch(() => undefined);
    await reading.promise;
    assert.equal(f.released.called, false);
    controller.abort();
    await f.disconnected.promise;
    await pending;
    await f.lifetime.promise;
    assert.ok(stream.destroyed);
    assert.equal(destroyed.calledOnce, true);
    for (const event of ['data', 'error', 'end', 'close', 'finish', 'readable'])
      assert.equal(stream.listenerCount(event), 0, event);
    assert.equal(f.released.calledOnce, true);
  });

  it('owns an asynchronous destroy failure even when close is disabled', async () => {
    const reading = Promise.withResolvers<void>();
    const destroying = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const stream = new Readable({
      emitClose: false,
      read() { reading.resolve(); },
      destroy(_error, done) {
        destroying.resolve();
        void release.promise.then(() => done(new Error('private-sentinel')));
      },
    });
    const controller = new AbortController();
    f.service.openDownload.resolves({ ...file, stream });
    const pending = f.request(download, 'GET', undefined, {}, controller.signal).catch(() => undefined);
    await reading.promise;
    controller.abort();
    await destroying.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.released.called, false);
    release.resolve();
    await pending;
    await f.lifetime.promise;
    assert.equal(f.released.calledOnce, true);
    assert.equal(stream.listenerCount('error'), 0);
  });
});
