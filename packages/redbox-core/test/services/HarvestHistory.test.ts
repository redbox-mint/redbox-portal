import { strict as assert } from 'node:assert';
import * as sinon from 'sinon';
import { HarvestRunServiceError } from '../../src/HarvestRunService';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { HarvestRecordEventModel, HarvestRunChunkModel, HarvestRunModel } from '../../src/model/storage/HarvestRunModel';
import { HarvestHistory } from '../../src/queries/HarvestHistory';
import { toChunkModel } from '../../src/queries/harvestModels';
import { Services } from '../../src/services/HarvestRunService';

const retention = { complete: true, prunedAt: '2026-12-01', successfulDays: 7, failedDays: 30 };
const chunk = {
  id: 'chunk', runId: 'run', brandId: 'one', recordType: 'type', sourceRunId: 'source', contentHash: 'hash',
  status: 'processed', submittedAt: '2026-10-01', duplicate: true, chunkIndex: 0, totalExpected: 0,
};

function unused(): never {
  throw new Error('Unexpected harvest dependency');
}

function repository(brandId: string) {
  const run = {
    id: 'run', brandId, sourceRunId: 'source', recordType: 'type', sourceName: 'feed',
    status: 'completed_with_errors', startedAt: '2026-10-01', completedAt: '2026-10-02',
    totalProcessed: 7, failed: 2, duplicateChunks: 1, historyRetention: retention, activeSubmissions: 3,
  };
  const event = {
    id: 'event', runId: 'run', brandId, chunkId: 'chunk', recordType: 'type', sourceRunId: 'source',
    harvestId: 'record', operation: 'update', outcome: 'failed', status: false, recordSnapshot: { title: 'sample' },
    createdAt: '2026-10-01',
  };
  return {
    runs: {
      guardSubmission: unused,
      createRun: unused,
      completeChunkCounters: unused,
      incrementDuplicateChunks: unused,
      removeRun: unused,
      findRun: sinon.stub().resolves(run),
      countRuns: sinon.stub().resolves(45),
      listRuns: sinon.stub().resolves([run]),
      latestSuccess: sinon.stub().resolves({ ...run, status: 'completed' }),
    },
    chunks: {
      findAttempts: unused,
      createAttempt: unused,
      reviseAttempt: unused,
      removeForRun: unused,
      countForRun: sinon.stub().resolves(53),
      listForRun: sinon.stub().resolves([{ ...chunk, brandId }]),
    },
    events: {
      appendEvents: unused,
      listCheckpointed: unused,
      removeForRun: unused,
      countEvents: sinon.stub().resolves(76),
      listEvents: sinon.stub().resolves([event]),
    },
  };
}

function hostService(provider: () => ReturnType<typeof repository>): Services.HarvestRunService {
  return new Services.HarvestRunService({
    get repository() { return provider(); },
    get records(): never { return unused(); },
    get storage(): never { return unused(); },
    get workflows(): never { return unused(); },
    get log(): never { return unused(); },
    config: {},
  });
}

describe('HarvestHistory', () => {
  const brand = Object.assign(new BrandingModel(), { id: ' one ' });
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  for (const mode of ['host', 'owned']) {
    describe(mode, () => {
      let repo: ReturnType<typeof repository>;
      let history: HarvestHistory | Services.HarvestRunService;

      beforeEach(() => {
        repo = repository('one');
        if (mode === 'host') {
          history = hostService(() => repo);
        } else {
          history = new HarvestHistory(repo);
        }
      });

      it('scopes inclusive run filters and preserves the warning state and retention marker', async () => {
        const date = new Date('2026-10-01');
        const result = await history.listRuns(brand, {
          brandId: 'other', dateFrom: date, dateTo: date, status: 'completed_with_errors', page: 3, pageSize: 101,
        });
        const filter = {
          brandId: 'one', status: 'completed_with_errors', startedAt: { '>=': date.toISOString(), '<=': date.toISOString() },
        };
        sinon.assert.calledOnceWithExactly(repo.runs.countRuns, filter);
        sinon.assert.calledOnceWithExactly(repo.runs.listRuns, filter, 200, 100);
        assert.equal(result.total, 45);
        assert.ok(result.rows[0] instanceof HarvestRunModel);
        assert.equal(result.rows[0].status, 'completed_with_errors');
        assert.deepEqual(result.rows[0].historyRetention, retention);
        assert.ok(!('activeSubmissions' in result.rows[0]));
      });

      it('loads separate first pages with database totals and typed projections', async () => {
        const detail = await history.getRun(brand, 'run');
        assert.ok(detail);
        sinon.assert.calledOnceWithExactly(repo.runs.findRun, { id: 'run', brandId: 'one' });
        sinon.assert.calledOnceWithExactly(repo.chunks.countForRun, 'run', 'one');
        sinon.assert.calledOnceWithExactly(repo.chunks.listForRun, 'run', 'one', 20, 0);
        const filter = { runId: 'run', brandId: 'one' };
        sinon.assert.calledOnceWithExactly(repo.events.countEvents, filter);
        sinon.assert.calledOnceWithExactly(repo.events.listEvents, filter, 0, 20);
        assert.equal(detail.chunksTotal, 53);
        assert.equal(detail.eventsTotal, 76);
        assert.equal(detail.aggregateCounts.duplicateChunks, 1);
        assert.equal(detail.aggregateCounts.failed, 2);
        assert.ok(detail.chunks[0] instanceof HarvestRunChunkModel);
        assert.equal(detail.chunks[0].chunkIndex, 0);
        assert.ok(detail.events[0] instanceof HarvestRecordEventModel);
        assert.deepEqual(detail.events[0].recordSnapshot, { title: 'sample' });
      });

      it('skips detail queries for a missing run', async () => {
        repo.runs.findRun.resolves(null);
        assert.equal(await history.runExists(brand, 'run'), false);
        assert.equal(await history.getRun(brand, 'run'), null);
        sinon.assert.notCalled(repo.chunks.countForRun);
        sinon.assert.notCalled(repo.events.countEvents);
        sinon.assert.notCalled(repo.chunks.listForRun);
        sinon.assert.notCalled(repo.events.listEvents);
      });

      it('uses explicit run and brand filters for chunk and event pagination', async () => {
        await history.listRunChunks(brand, 'run', { page: 3, pageSize: 500 });
        sinon.assert.calledOnceWithExactly(repo.chunks.listForRun, 'run', 'one', 100, 200);
        await history.listRunEvents(brand, 'run', {
          runId: 'ignored', brandId: 'ignored', chunkId: 'chunk', outcome: 'failed', page: 0, pageSize: -1,
        });
        const filter = { runId: 'run', brandId: 'one', chunkId: 'chunk', outcome: 'failed' };
        sinon.assert.calledOnceWithExactly(repo.events.countEvents, filter);
        sinon.assert.calledOnceWithExactly(repo.events.listEvents, filter, 0, 20);
      });

      it('counts failures in a seven-day window and all currently running summaries', async () => {
        await assert.rejects(history.getStatistics(new BrandingModel()), /Brand is required/);
        sinon.assert.notCalled(repo.runs.countRuns);
        const stats = await history.getStatistics(brand);
        const { startedAt } = repo.runs.countRuns.firstCall.args[0];
        assert.equal(Date.parse(startedAt['<=']) - Date.parse(startedAt['>=']), 7 * 86400000);
        assert.deepEqual(repo.runs.countRuns.args, [
          [{ brandId: 'one', startedAt }], [{ brandId: 'one', startedAt, status: 'failed' }],
          [{ brandId: 'one', status: 'running' }],
        ]);
        sinon.assert.calledOnceWithExactly(repo.runs.latestSuccess, 'one', startedAt['<=']);
        assert.deepEqual(stats.lastSuccessfulRun, { sourceName: 'feed', completedAt: '2026-10-02' });
      });

      it('rejects with the repository error before fetching a page', async () => {
        const error = new Error('count unavailable');
        repo.events.countEvents.rejects(error);
        await assert.rejects(history.listRunEvents(brand, 'run', {}), reason => reason === error);
        sinon.assert.notCalled(repo.events.listEvents);
      });
    });
  }

  it('dispatches to the current host page overrides after the lookup', async () => {
    const repo = repository('one');
    const service = hostService(() => repo);
    const pending = service.getRun(brand, 'run');
    const chunks = sandbox.stub(service, 'listRunChunks').resolves({ rows: [], total: 81 });
    const events = sandbox.stub(service, 'listRunEvents').resolves({ rows: [], total: 92 });
    const detail = await pending;
    for (const read of [chunks, events]) {
      sinon.assert.calledOn(read, service);
      sinon.assert.calledOnceWithExactly(read, brand, 'run', { page: 1, pageSize: 20 });
    }
    assert.equal(detail?.chunksTotal, 81);
    assert.equal(detail?.eventsTotal, 92);
  });

  it('resolves the host provider on each read and rejects synchronous provider errors', async () => {
    const provider = sandbox.stub();
    provider.onFirstCall().returns(repository('one'));
    provider.onSecondCall().returns(repository('two'));
    provider.onThirdCall().throws(new Error('provider unavailable'));
    const service = hostService(provider);
    assert.equal((await service.listRuns(brand, {})).rows[0].brandId, 'one');
    assert.equal((await service.listRuns(Object.assign(new BrandingModel(), { id: 'two' }), {})).rows[0].brandId, 'two');
    await assert.rejects(service.runExists(brand, 'run'), /provider unavailable/);
  });

  it('keeps overlapping host reads on their original repository and brand', async () => {
    const one = repository('one');
    const two = repository('two');
    const provider = sandbox.stub();
    provider.onFirstCall().returns(one);
    provider.onSecondCall().returns(two);
    const service = hostService(provider);
    const moving = Object.assign(new BrandingModel(), { id: ' one ' });
    const first = service.getRun(moving, 'run');
    moving.id = 'two';
    const second = service.getRun(moving, 'run');
    const results = await Promise.all([first, second]);
    sinon.assert.calledTwice(provider);
    for (const [index, repo] of [one, two].entries()) {
      const id = index === 0 ? 'one' : 'two';
      sinon.assert.calledOnceWithExactly(repo.chunks.listForRun, 'run', id, 20, 0);
      sinon.assert.calledOnceWithExactly(repo.events.listEvents, { runId: 'run', brandId: id }, 0, 20);
      assert.equal(results[index]?.chunks[0].brandId, id);
      assert.equal(results[index]?.events[0].brandId, id);
    }
  });

  for (const method of ['listRunChunks', 'listRunEvents'] as const) {
    it(`keeps the default sibling scoped when ${method} is overridden during lookup`, async () => {
      const one = repository('one');
      const provider = sandbox.stub().returns(one);
      const service = hostService(provider);
      const pending = service.getRun(brand, 'run');
      provider.returns(repository('two'));
      const override = sandbox.stub(service, method).resolves({ rows: [], total: 37 });
      const detail = await pending;
      sinon.assert.calledOnceWithExactly(override, brand, 'run', { page: 1, pageSize: 20 });
      sinon.assert.calledOn(override, service);
      assert.equal(method === 'listRunChunks' ? detail?.chunksTotal : detail?.eventsTotal, 37);
      assert.equal(method === 'listRunChunks' ? detail?.events[0].brandId : detail?.chunks[0].brandId, 'one');
      override.restore();
      const next = await service.getRun(Object.assign(new BrandingModel(), { id: 'two' }), 'run');
      assert.equal(next?.chunks[0].brandId, 'two');
      assert.equal(next?.events[0].brandId, 'two');
    });
  }

  it('validates statistics before accessing storage and reads the brand only once', async () => {
    const error = new Error('repository unavailable');
    const provider = sandbox.stub().throws(error);
    const service = hostService(provider);
    await assert.rejects(service.getStatistics(new BrandingModel()), HarvestRunServiceError);
    sinon.assert.notCalled(provider);
    await assert.rejects(service.getStatistics(brand), reason => reason === error);
    const repo = repository('one');
    provider.resetBehavior();
    provider.returns(repo);
    const read = sinon.stub().onFirstCall().returns(' one ').onSecondCall().returns('other');
    const changing = Object.defineProperty(new BrandingModel(), 'id', { get: read });
    await service.getStatistics(changing);
    sinon.assert.calledOnce(read);
    sinon.assert.calledOnceWithExactly(repo.runs.latestSuccess, 'one', sinon.match.string);
  });

  it('keeps concurrent owners and their original brand scopes separate', async () => {
    const one = repository('one');
    const two = repository('two');
    const moving = Object.assign(new BrandingModel(), { id: 'one' });
    const first = new HarvestHistory(one).getRun(moving, 'run');
    moving.id = 'two';
    const second = new HarvestHistory(two).getRun(moving, 'run');
    const results = await Promise.all([first, second]);
    assert.deepEqual(results.map(result => result?.run.brandId), ['one', 'two']);
    for (const [index, repo] of [one, two].entries()) {
      const id = index === 0 ? 'one' : 'two';
      sinon.assert.calledOnceWithExactly(repo.chunks.countForRun, 'run', id);
      sinon.assert.calledOnceWithExactly(repo.events.countEvents, { runId: 'run', brandId: id });
    }
  });

  it('distinguishes a false duplicate override from an omitted override', () => {
    assert.equal(toChunkModel(chunk).duplicate, true);
    assert.equal(toChunkModel(chunk, false).duplicate, false);
    assert.equal(toChunkModel(chunk, true).duplicate, true);
  });
});
