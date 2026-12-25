import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRouteFixture } from '../../helpers/httpRouteFixture';
import { mountQueryReadRoutes } from '../../../src/http/express/queryReads';
import { BrandingModel } from '../../../src/model/storage/BrandingModel';

const base = '/default/portal/api/harvest-runs';
describe('Harvest history Express contracts', () => {
  let f: Awaited<ReturnType<typeof httpRouteFixture>>;
  let expectedBrand: BrandingModel;
  let harvest: Record<string, sinon.SinonStub>;
  beforeEach(async () => {
    harvest = {
      getStatistics: sinon.stub().resolves({ runsLast7Days: 8 }),
      listRunChunks: sinon.stub().resolves({ rows: [{ id: 'chunk-1' }], total: 1332 }),
      listRuns: sinon.stub().resolves({ rows: [{ id: 'run-1', sourceRunId: 'run-a', status: 'running' }], total: 1 }),
      getRun: sinon.stub().resolves(null),
      runExists: sinon.stub().resolves(true),
      listRunEvents: sinon.stub().resolves({ rows: [{ id: 'event-1', harvestId: 'harvest-1' }], total: 1 }),
    };
    f = await httpRouteFixture((router, input) => mountQueryReadRoutes(router, { ...input, harvest } as any));
    expectedBrand = Object.assign(new BrandingModel(), { id: f.brand.id, name: f.brand.name });
  });
  afterEach(async () => {
    await f?.close();
  });
  it('returns paginated runs', async () => {
    const result = await f.request(base + '?page=2&pageSize=5');
    assert.equal(result.status, 200);
    assert(harvest.listRuns.calledOnce);
    assert.equal(harvest.listRuns.firstCall.args[0].id, f.brand.id);
    assert.equal(harvest.listRuns.firstCall.args[1].page, 2);
    assert.equal(harvest.listRuns.firstCall.args[1].pageSize, 5);
    assert.equal(result.body.summary.numFound, 1);
  });
  it('caps run page size to the domain limit', async () => {
    const result = await f.request(base + '?page=2&pageSize=500');
    assert.equal(result.status, 200);
    assert(harvest.listRuns.calledOnce);
    assert.equal(harvest.listRuns.firstCall.args[1].page, 2);
    assert.equal(harvest.listRuns.firstCall.args[1].pageSize, 100);
    assert.equal(result.body.summary.start, 100);
  });
  it('returns 404 for a missing run', async () => assert.equal((await f.request(base + '/run-1')).status, 404));
  it('returns paginated run events after verifying the run', async () => {
    const result = await f.request(base + '/run-1/events?page=1&pageSize=10&chunkId=chunk-1&outcome=failed');
    assert.equal(result.status, 200);
    assert(harvest.runExists.calledOnce);
    assert(harvest.listRunEvents.calledOnce);
    assert.equal(harvest.listRunEvents.firstCall.args[1], 'run-1');
    assert.equal(harvest.listRunEvents.firstCall.args[2].chunkId, 'chunk-1');
    assert.equal(harvest.listRunEvents.firstCall.args[2].outcome, 'failed');
    assert.deepEqual(result.body.records, [{ id: 'event-1', harvestId: 'harvest-1' }]);
  });
  it('caps event page size to the domain limit', async () => {
    const result = await f.request(base + '/run-1/events?page=3&pageSize=500');
    assert.equal(result.status, 200);
    assert(harvest.runExists.calledOnce);
    assert.equal(harvest.listRunEvents.firstCall.args[2].page, 3);
    assert.equal(harvest.listRunEvents.firstCall.args[2].pageSize, 100);
    assert.equal(result.body.summary.start, 200);
  });
  it('returns 404 for events of a missing run without reading events', async () => {
    harvest.runExists.resolves(false);
    assert.equal((await f.request(base + '/run-1/events?page=1&pageSize=10')).status, 404);
    assert(!harvest.listRunEvents.called);
  });
  it('returns global statistics using only the authenticated brand, ignoring list filters', async () => {
    const result = await f.request(base + '/summary?brandId=other&status=running&page=99');
    assert.equal(result.status, 200);
    assert(harvest.getStatistics.calledOnceWithExactly(expectedBrand));
    assert.equal(result.body.runsLast7Days, 8);
    assert.equal(result.headers.get('cache-control'), 'no-cache, private');
  });
  it('does not expose database errors in the statistics response', async () => {
    harvest.getStatistics.rejects(new Error('private database details'));
    const result = await f.request(base + '/summary');
    assert.equal(result.status, 500);
    assert.doesNotMatch(JSON.stringify(result.body), /private database details/);
  });
  it('returns bounded chunk pages for the authenticated brand', async () => {
    const result = await f.request(base + '/run-1/chunks?page=3&pageSize=500');
    assert.equal(result.status, 200);
    assert(harvest.runExists.calledOnceWithExactly(expectedBrand, 'run-1'));
    assert(harvest.listRunChunks.calledOnceWithExactly(expectedBrand, 'run-1', { page: 3, pageSize: 100 }));
    assert.equal(result.body.summary.numFound, 1332);
    assert.equal(result.body.summary.start, 200);
    assert.deepEqual(result.body.records, [{ id: 'chunk-1' }]);
  });
  it('rejects chunk requests for a missing or foreign-brand run before querying chunks', async () => {
    harvest.runExists.resolves(false);
    assert.equal((await f.request(base + '/foreign-run/chunks')).status, 404);
    assert(harvest.runExists.calledOnceWithExactly(expectedBrand, 'foreign-run'));
    assert(!harvest.listRunChunks.called);
  });
  it('returns a client error for an invalid chunk page', async () => {
    assert.equal((await f.request(base + '/run-1/chunks?page=-1')).status, 400);
    assert(!harvest.runExists.called);
    assert(!harvest.listRunChunks.called);
  });
});
