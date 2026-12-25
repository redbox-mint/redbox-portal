import assert from 'node:assert/strict';
import { httpAction, recordHttpFailure } from '../../src/http/express/middleware';
import { sendApiData, sendApiErrors } from '../../src/http/express/responses';
import { RequestChronicleHelper } from '../../src/utilities/RequestChronicle';
import express from 'express';
import sinon from 'sinon';
import { once } from 'node:events';
import { createSinonStubLogger } from '../logger.test';

describe('Express API responses', function () {
  const app = express();
  const f = { log: createSinonStubLogger(sinon) };
  app.get('/responses/:status', httpAction(async (req, res) => {
    const status = Number(req.params.status);
    res.set({ 'Cache-Control': 'public, max-age=3600', Pragma: 'public', Expires: 'future' });
    if (status < 400) sendApiData(req, res, { id: 1 }, status);
    else sendApiErrors(req, res, status, [{ detail: 'Safe response' }]);
  }));
  let server: ReturnType<typeof app.listen>;
  let origin: string;
  before(async () => {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    origin = `http://127.0.0.1:${address.port}`;
  });
  after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const request = async (status: number, query = '', headers: Record<string, string> = {}) => {
    const response = await fetch(`${origin}/responses/${status}${query}`, { headers });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: JSON.parse(text), text };
  };
  for (const status of [200, 201]) {
    it(`returns JSON data and explicit ${status} status`, async () => {
      const response = await request(status);
      assert.equal(response.status, status);
      assert.deepEqual(response.body, { id: 1 });
    });
  }
  for (const status of [400, 403, 404, 500]) {
    for (const version of ['1.0', '2.0']) {
      it(`retains ${status} JSON envelope for API version ${version}`, async () => {
        const response = await request(status, '', { 'X-ReDBox-Api-Version': version });
        assert.equal(response.status, status);
        assert.deepEqual(
          response.body,
          version === '1.0'
            ? { message: 'Safe response', details: '' }
            : { errors: [{ detail: 'Safe response' }], meta: {} }
        );
      });
    }
  }
  it('replaces upstream cache directives before the error status is set', () => {
    const res = { set: sinon.stub().returnsThis(), status: sinon.stub().returnsThis(), json: sinon.stub() };
    sendApiErrors({ headers: {} } as express.Request, res as unknown as express.Response, 404, [{ detail: 'missing' }]);
    assert(res.set.calledOnceWithExactly({ 'Cache-Control': 'no-cache, private', Pragma: 'no-cache', Expires: '0' }));
    assert(res.status.calledOnceWithExactly(404));
    sinon.assert.callOrder(res.set, res.status, res.json);
  });
  for (const status of [200, 404, 500]) {
    it(`overwrites cache headers on the wire for ${status}`, async () => {
      const response = await request(status);
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'no-cache, private');
      assert.equal(response.headers.get('pragma'), 'no-cache');
      assert.equal(response.headers.get('expires'), '0');
    });
  }
  it('sets no-cache headers on a successful API response', async () => {
    assert.match((await request(200)).headers.get('cache-control')!, /no-cache/);
  });
  it('sets no-cache headers on a failed API response', async () => {
    assert.match((await request(500)).headers.get('cache-control')!, /no-cache/);
  });
  it('logs a safe operation failure immediately without a request chronicle', () => {
    f.log.error.resetHistory();
    recordHttpFailure({} as never, f.log, 'Safe operation failed');
    assert.equal(f.log.error.calledOnceWithExactly('Safe operation failed'), true);
  });
  it('records a safe operation failure in the request chronicle without a separate log', () => {
    f.log.error.resetHistory();
    const req = {} as never;
    const chronicle = RequestChronicleHelper.fromReq(f.log, req, { generateRequestId: () => 'response-test' });
    chronicle.start();
    recordHttpFailure(req, f.log, 'Safe operation failed', { responseHandler: 'owned-http' });
    assert.equal(f.log.error.called, false);
    assert.equal(chronicle.data.responseHandler, 'owned-http');
    assert.equal(chronicle.data.errors?.[0]?.message, 'Safe operation failed');
  });
});
