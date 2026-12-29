import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import express = require('express');
import * as sinon from 'sinon';
import type { ExportJobDto } from '@researchdatabox/sails-ng-common';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { exportJobHeaders, exportJobRoutes, mountExportJobs } from '../../src/http/express/exportJobs';
import { cancelExportJobRoute } from '../../src/api-routes/groups/export';
import { mountRecordReadRoutes, recordReadRoutes, type RecordReadHttpInput } from '../../src/http/express/recordReads';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpPolicies } from '../../src/http/express/policies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { httpBodyParser, httpErrorHandler } from '../../src/http/express/middleware';
import { beginHttpRequest } from '../../src/middleware/requestLifetime';
import { ExportServiceError } from '../../src/exports/BackgroundExports';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

describe('ExportController background CSV transport', function () {
  const baseUrl = '/portal-root/default/portal/export/jobs';
  const policy = httpPolicyFixture();
  const { brand, actor: user } = policy;
  let delayed: () => Readable;
  const job: ExportJobDto = {
    id: 'de305d54-75b4-431b-adb2-eb6b9e546014',
    recordType: 'rdmp',
    format: 'csv',
    modifiedBefore: null,
    modifiedAfter: null,
    status: 'queued',
    createdAt: '2026-10-30T00:00:00.000Z',
    startedAt: null,
    completedAt: null,
    expiresAt: null,
    filename: 'Plan - Exported Records.csv',
    byteLength: null,
    downloadUrl: null,
    errorCode: null,
    errorMessage: null,
  };
  let app: express.Express;
  let server: Server;
  let createJob: sinon.SinonStub;
  let listJobs: sinon.SinonStub;
  let getJob: sinon.SinonStub;
  let deleteJob: sinon.SinonStub;
  let cancelJob: sinon.SinonStub;
  let openDownload: sinon.SinonStub;
  let authenticated: boolean;
  async function listen(target: Server): Promise<void> {
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
  }

  async function request<T = ExportJobDto>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    status: number,
    body?: unknown,
    headers: Record<string, string> = {},
    target = server
  ): Promise<{ body: T; text: string; headers: IncomingHttpHeaders }> {
    const address = target.address();
    assert.ok(address && typeof address !== 'string');
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const outbound = httpRequest(
        {
          hostname: '127.0.0.1',
          port: address.port,
          method,
          path,
          headers: {
            ...headers,
            ...(payload === undefined
              ? {}
              : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          },
        },
        response => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.once('aborted', () => reject(new Error('aborted')));
          response.once('error', reject);
          response.once('end', () => {
            try {
              assert.equal(response.statusCode, status);
              const text = Buffer.concat(chunks).toString('utf8');
              resolve({
                body: response.headers['content-type']?.includes('application/json') ? JSON.parse(text) : undefined,
                text,
                headers: response.headers,
              });
            } catch (error) {
              reject(error);
            }
          });
        }
      );
      outbound.once('error', reject);
      outbound.end(payload);
    });
  }

  beforeEach(async () => {
    authenticated = true;
    delayed = () => { throw new Error('Unexpected direct export'); };
    const session = { passport: { user: user.id }, authenticationVersion: 6, langCode: 'fr' };
    policy.authenticate.callsFake(async () => authenticated
      ? { ...user, roles: [{ id: 'role', name: 'Admin', brandId: brand.id }] } : false);
    createJob = sinon.stub().resolves(job);
    listJobs = sinon.stub().resolves([job]);
    getJob = sinon.stub().resolves(job);
    deleteJob = sinon.stub().resolves();
    cancelJob = sinon.stub().resolves({ ...job, status: 'cancelled' });
    openDownload = sinon.stub();
    const csrf = createHttpCsrf({ origins: ['https://portal.example'], authenticateBearer: async () => false });
    app = express();
    const router = express.Router();
    router.use(exportJobHeaders);
    router.use(httpBodyParser(undefined, true, true));
    router.use((req, res, next) => {
      beginHttpRequest(req, res, () => {});
      Reflect.set(req, 'isAuthenticated', () => authenticated);
      if (authenticated) {
        Reflect.set(req, 'session', session);
        Reflect.set(req, 'user', user);
        req.headers['x-csrf-token'] = csrf.generateToken(req);
      }
      next();
    });
    const input = {
      policies: createHttpPolicies(policy.input), policyConfiguration: portalHttpPolicies(), csrf,
      translate: (key: string) => key === 'rdmp-title' ? 'Plan' : key,
    };
    mountExportJobs(router, { ...input, rootContext: '/portal-root', service: { createJob, listJobs, getJob, deleteJob, cancelJob, openDownload } });
    mountRecordReadRoutes(router, { ...input, maxRows: 100, log: nothingLogger,
      storage: { exportAllPlans: () => delayed() } } as unknown as RecordReadHttpInput);
    app.use('/portal-root', router);
    app.use(httpErrorHandler(nothingLogger));
    server = createServer(app);
    await listen(server);
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    sinon.restore();
  });

  it('accepts a CSV request with a localized filename and preserves the root context in Location', async function () {
    const input = { format: 'csv', recType: 'rdmp', after: '2026-10-01T00:00:00.000Z' };
    const response = await request('POST', baseUrl, 202, {
      ...input,
      branding: 'spoofed',
      portal: 'spoofed',
      status: 'ready',
    });
    assert.deepEqual(response.body, job);
    assert.equal(response.headers.location, `${baseUrl}/${job.id}`);
    assert.equal(response.headers['cache-control'], 'private, no-store');
    sinon.assert.calledOnce(createJob);
    assert.equal(createJob.firstCall.args[0].brand.id, brand.id);
    assert.equal(createJob.firstCall.args[0].portal, 'portal');
    assert.equal(createJob.firstCall.args[0].user.id, user.id);
    assert.deepEqual(createJob.firstCall.args[1], input);
    assert.equal(createJob.firstCall.args[2], 'Plan - Exported Records.csv');
  });

  it('uses the standard API v2 data envelope when requested', async function () {
    const response = await request<{ data: ExportJobDto; meta: object }>(
      'POST',
      baseUrl,
      202,
      { format: 'csv', recType: 'rdmp' },
      { 'X-ReDBox-Api-Version': '2.0' }
    );
    assert.deepEqual(response.body.data, job);
    assert.deepEqual(response.body.meta, {});
  });

  it('lists jobs and retrieves a status through the scoped service methods', async function () {
    const listed = await request<ExportJobDto[]>('GET', baseUrl, 200);
    assert.deepEqual(listed.body, [job]);
    assert.equal(listed.headers['cache-control'], 'private, no-store');
    const status = await request('GET', `${baseUrl}/${job.id}`, 200);
    assert.deepEqual(status.body, job);
    assert.equal(getJob.firstCall.args[1], job.id);
    assert.equal(listJobs.firstCall.args[0].portal, 'portal');
  });

  it('rejects unauthenticated requests before invoking the service', async function () {
    authenticated = false;
    for (const suffix of ['', '/' + job.id, '/' + job.id + '/download']) {
      await request('GET', `${baseUrl}${suffix}`, 401);
    }
    await request('POST', baseUrl, 401, { format: 'csv', recType: 'rdmp' });
    await request('DELETE', `${baseUrl}/${job.id}`, 401);
    await request('POST', `${baseUrl}/${job.id}/cancel`, 401);
    assert.equal(cancelJob.called, false);
    assert.equal(
      createJob.called || listJobs.called || getJob.called || deleteJob.called || openDownload.called,
      false
    );
  });

  it('cancels in the route scope using the v2 envelope and private headers', async function () {
    const response = await request<{ data: ExportJobDto }>(
      'POST',
      `${baseUrl}/${job.id}/cancel?portal=spoofed`,
      200,
      {},
      { 'X-ReDBox-Api-Version': '2.0' }
    );
    assert.equal(response.body.data.status, 'cancelled');
    assert.equal(response.headers['cache-control'], 'private, no-store');
    assert.equal(cancelJob.firstCall.args[0].brand.id, brand.id);
    assert.equal(cancelJob.firstCall.args[0].portal, 'portal');
    assert.equal(cancelJob.firstCall.args[1], job.id);
  });

  for (const status of [403, 404, 409]) {
    it(`maps cancellation ${status} errors without exposing internals`, async function () {
      cancelJob.rejects(new ExportServiceError(status, 'export-not-cancellable', 'Cannot cancel this export.'));
      await request('POST', `${baseUrl}/${job.id}/cancel`, status);
    });
  }

  it('deletes the scoped export with an empty private 204 response', async function () {
    const response = await request('DELETE', `${baseUrl}/${job.id}?branding=spoofed&portal=spoofed`, 204);
    assert.equal(response.text, '');
    assert.equal(response.headers['cache-control'], 'private, no-store');
    sinon.assert.calledOnce(deleteJob);
    assert.equal(deleteJob.firstCall.args[0].brand.id, brand.id);
    assert.equal(deleteJob.firstCall.args[0].portal, 'portal');
    assert.equal(deleteJob.firstCall.args[0].user.id, user.id);
    assert.equal(deleteJob.firstCall.args[1], job.id);
  });

  it('keeps API v2 delete responses empty', async function () {
    const response = await request('DELETE', `${baseUrl}/${job.id}`, 204, undefined, { 'X-ReDBox-Api-Version': '2.0' });
    assert.equal(response.text, '');
  });

  for (const status of [403, 404, 409]) {
    it(`maps deletion ${status} errors through the normal private response`, async function () {
      deleteJob.rejects(new ExportServiceError(status, 'export-delete-error', 'The export cannot be deleted.'));
      const response = await request<{ details: string }>('DELETE', `${baseUrl}/${job.id}`, status);
      assert.equal(response.headers['cache-control'], 'private, no-store');
      assert.equal(response.body.details, 'The export cannot be deleted.');
    });
  }

  it('does not expose unexpected deletion failures', async function () {
    deleteJob.rejects(new Error('SECRET storage credentials'));
    const response = await request('DELETE', `${baseUrl}/${job.id}`, 500);
    assert.equal(JSON.stringify(response.body).includes('SECRET'), false);
  });

  for (const input of [
    { format: 'json', recType: 'rdmp' },
    { format: 'csv' },
    { format: 'csv', recType: ['rdmp'] },
    { format: 'csv', recType: 'rdmp', before: {} },
  ]) {
    it(`rejects malformed request ${JSON.stringify(input)} before enqueue`, async function () {
      await request('POST', baseUrl, 400, input);
      sinon.assert.notCalled(createJob);
    });
  }

  it('streams a stored CSV with its exact length and attachment headers', async function () {
    const csv = '\uFEFF"redboxOid","metadata.title"\n"one","Ångström"';
    openDownload.resolves({
      stream: Readable.from([Buffer.from(csv)]),
      filename: job.filename,
      byteLength: Buffer.byteLength(csv),
    });
    const response = await request('GET', `${baseUrl}/${job.id}/download`, 200);
    assert.equal(response.text, csv);
    assert.equal(response.headers['content-type'], 'text/csv; charset=utf-8');
    assert.equal(Number(response.headers['content-length']), Buffer.byteLength(csv));
    assert.equal(response.headers['content-disposition'], 'attachment; filename="Plan - Exported Records.csv"');
    assert.equal(response.headers['cache-control'], 'private, no-store');
    assert.equal(openDownload.firstCall.args[1], job.id);
  });

  it('serves a zero-byte CSV successfully', async function () {
    openDownload.resolves({ stream: Readable.from([]), filename: job.filename, byteLength: 0 });
    const response = await request('GET', `${baseUrl}/${job.id}/download`, 200);
    assert.equal(response.text, '');
    assert.equal(response.headers['content-length'], '0');
  });

  for (const status of [403, 404, 409, 410, 503]) {
    it(`maps service ${status} errors before sending download headers`, async function () {
      openDownload.rejects(new ExportServiceError(status, 'export-test-error', 'Prepare another export.'));
      const response = await request<{ details: string }>('GET', `${baseUrl}/${job.id}/download`, status);
      assert.equal(response.headers['content-disposition'], undefined);
      assert.equal(response.headers['cache-control'], 'private, no-store');
      assert.equal(response.body.details, 'Prepare another export.');
    });
  }

  it('does not expose unexpected backend errors', async function () {
    createJob.rejects(new Error('SECRET storage credentials or internal object key'));
    const response = await request('POST', baseUrl, 500, { format: 'csv', recType: 'rdmp' });
    assert.equal(JSON.stringify(response.body).includes('SECRET'), false);
  });

  it('returns a normal API error when the stored CSV fails before its first byte', async function () {
    openDownload.resolves({
      stream: new Readable({
        read() {
          this.destroy(new Error('SECRET storage read failure'));
        },
      }),
      filename: job.filename,
      byteLength: 100,
    });
    const response = await request('GET', `${baseUrl}/${job.id}/download`, 500);
    assert.equal(response.headers['content-disposition'], undefined);
    assert.equal(response.headers['cache-control'], 'private, no-store');
    assert.match(response.headers['content-type'] ?? '', /application\/json/);
    assert.equal(JSON.stringify(response.body).includes('SECRET'), false);
  });

  it('closes the storage source if the client disconnects while awaiting the first byte', async function () {
    let markReading: (() => void) | undefined;
    const reading = new Promise<void>(resolve => {
      markReading = resolve;
    });
    const source = new Readable({
      read() {
        markReading?.();
      },
    });
    const closed = new Promise<void>(resolve => source.once('close', resolve));
    openDownload.resolves({ stream: source, filename: job.filename, byteLength: 100 });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const outbound = httpRequest({
      hostname: '127.0.0.1',
      port: address.port,
      path: `${baseUrl}/${job.id}/download`,
    });
    outbound.on('error', () => undefined);
    try {
      outbound.end();
      await reading;
      outbound.destroy();
      await closed;
      assert.equal(source.destroyed, true);
    } finally {
      outbound.destroy();
      source.destroy();
    }
  });

  it('terminates a failed CSV stream without appending a JSON response', async function () {
    openDownload.resolves({
      stream: Readable.from(
        (async function* () {
          yield Buffer.from('header\n');
          throw new Error('late source failure');
        })()
      ),
      filename: job.filename,
      byteLength: 100,
    });
    await assert.rejects(request('GET', `${baseUrl}/${job.id}/download`, 200), /aborted|socket hang up|ECONNRESET/);
  });

  it('registers browser routes with normal CSRF handling', () => {
    assert.ok(exportJobRoutes.includes(cancelExportJobRoute));
    assert.deepEqual(exportJobRoutes.map(r => [r.method, r.path, r.action]).sort(), [
      ['post', '', 'createJob'], ['get', '', 'listJobs'], ['get', '/:id', 'getJob'],
      ['delete', '/:id', 'deleteJob'], ['post', '/:id/cancel', 'cancelJob'], ['get', '/:id/download', 'downloadJob'],
    ].map(([method, suffix, action]) => [method, '/:branding/:portal/export/jobs' + suffix, action]).sort());
    for (const r of exportJobRoutes) if (r.method !== 'get') assert.equal(r.csrf, true);
    assert(recordReadRoutes.some(r => r.method === 'get' && r.action === 'downloadRecs' &&
      r.path === '/:branding/:portal/export/record/download/:format'));
  });
  it('survives a reverse-proxy idle timeout that aborts the old silent direct CSV request', async function () {
    this.timeout(5_000);
    const csv = Buffer.from('\uFEFF"redboxOid","metadata.lateField"\n"one","preserved"');
    const delayedCsv = () => {
      const stream = new PassThrough();
      const timer = setTimeout(() => stream.end(csv), 300);
      stream.once('close', () => clearTimeout(timer));
      return stream;
    };
    delayed = delayedCsv;
    let artifact: Buffer | undefined;
    let resolveReady: (() => void) | undefined;
    const prepared = new Promise<void>(resolve => {
      resolveReady = resolve;
    });
    let releasePreparation!: () => void;
    const preparationReleased = new Promise<void>(resolve => {
      releasePreparation = resolve;
    });
    createJob.callsFake(async () => {
      void preparationReleased.then(() => {
        artifact = csv;
        resolveReady?.();
      });
      return job;
    });
    getJob.callsFake(async () => ({ ...job, status: artifact ? 'ready' : 'running' }));
    openDownload.callsFake(async () => {
      if (!artifact) throw new ExportServiceError(409, 'export-not-ready', 'The export is still being prepared.');
      return { stream: Readable.from([artifact]), filename: job.filename, byteLength: artifact.length };
    });

    const upstreamServer = createServer(app);
    await listen(upstreamServer);
    const address = upstreamServer.address();
    assert.ok(address && typeof address !== 'string');
    const proxy = createServer((req, res) => {
      const upstream = httpRequest(
        { hostname: '127.0.0.1', port: address.port, path: req.url, method: req.method, headers: req.headers },
        response => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
        }
      );
      const timeout = () => {
        if (!res.headersSent) res.writeHead(504);
        res.end('Gateway Timeout');
        upstream.destroy();
      };
      upstream.setTimeout(100, timeout);
      upstream.on('error', () => {
        if (!res.writableEnded) timeout();
      });
      res.once('close', () => upstream.destroy());
      req.pipe(upstream);
    });
    try {
      await listen(proxy);
      await request(
        'GET',
        '/portal-root/default/portal/export/record/download/csv?recType=rdmp',
        504,
        undefined,
        {},
        proxy
      );
      const accepted = await request('POST', baseUrl, 202, { format: 'csv', recType: 'rdmp' }, {}, proxy);
      assert.equal(accepted.body.status, 'queued');
      const preparing = await request('GET', `${baseUrl}/${job.id}`, 200, undefined, {}, proxy);
      assert.equal(preparing.body.status, 'running');
      releasePreparation();
      await prepared;
      const ready = await request('GET', `${baseUrl}/${job.id}`, 200, undefined, {}, proxy);
      assert.equal(ready.body.status, 'ready');
      const downloaded = await request('GET', `${baseUrl}/${job.id}/download`, 200, undefined, {}, proxy);
      assert.equal(downloaded.text, csv.toString('utf8'));
    } finally {
      releasePreparation();
      proxy.closeAllConnections();
      if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve()));
      upstreamServer.closeAllConnections();
      await new Promise<void>(resolve => upstreamServer.close(() => resolve()));
    }
  });
});
