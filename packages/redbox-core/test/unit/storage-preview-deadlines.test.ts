import assert from 'node:assert/strict';
import { AggregationCursor, Collection, MongoClient, ObjectId } from 'mongodb';
import * as sinon from 'sinon';
import { stubModule } from '../support/native-module-stubs.js';
import { cleanupPersistence, initializePersistence } from '../../src/persistence/runtime.js';
import { executeNamedQuery, type NamedQueryRequest } from '../../src/persistence/reference/NamedQueryExecution.js';
import * as storage from '../../src/persistence/storage/runtime.js';

describe('MongoDB record preview deadlines', () => {
  const app = {
    config: { datastores: { redboxStorage: { url: 'mongodb://fixture/preview' } } },
    log: { warn() {} },
  };
  const request: NamedQueryRequest = {
    tenant: 'tenant',
    target: 'record',
    expression: { 'metaMetadata.brandId': 'other' },
    start: 1,
    rows: 1,
    sort: [{ redboxOid: 'ASC' }],
    select: ['metadata.title'],
  };

  beforeEach(async () => {
    sinon.stub(MongoClient.prototype, 'connect').resolvesThis();
    await initializePersistence(app);
    stubModule(storage, 'getStorageRepositories');
  });
  afterEach(async () => {
    await cleanupPersistence(app);
    sinon.restore();
  });

  it('keeps Prisma count, scope, projection and pagination and refreshes the transport deadline', async () => {
    const aggregate = sinon.spy(Collection.prototype, 'aggregate');
    const id = new ObjectId();
    const next = sinon.stub(AggregationCursor.prototype, 'next').resolves(null);
    next.onFirstCall().resolves({ total: 2 });
    next.onThirdCall().resolves({ _id: id, record: { metadata: { title: 'Second' } } });
    const remaining = () => (aggregate.called ? 2300 : 4000);
    const page = await executeNamedQuery(app, { ...request, previewBudget: { remaining } });
    assert.deepEqual(page, { total: 2, records: [{ _id: id.toHexString(), metadata: { title: 'Second' } }] });
    assert.deepEqual(
      aggregate.args.map(([, options]) => options?.maxTimeMS),
      [4000, 2300]
    );
    for (const [pipeline, options] of aggregate.args) {
      assert(options?.signal instanceof AbortSignal);
      assert.match(JSON.stringify(pipeline?.[0]), /tenant/);
      assert.doesNotMatch(JSON.stringify(pipeline?.[0]), /other/);
    }
    assert.deepEqual(aggregate.firstCall.args[0]?.at(-1), { $count: 'total' });
    assert.deepEqual(aggregate.secondCall.args[0]?.slice(1, 5), [
      { $sort: { redboxOid: 1 } },
      { $skip: 1 },
      { $limit: 1 },
      { $project: { 'metadata.title': 1 } },
    ]);
  });

  it('never sends a page after expiry or retries a timed-out aggregation without bounds', async () => {
    const aggregate = sinon.spy(Collection.prototype, 'aggregate');
    const next = sinon.stub(AggregationCursor.prototype, 'next').resolves(null);
    next.onFirstCall().resolves({ total: 2 });
    const remaining = () => (aggregate.called ? 0 : 4000);
    const timeout = { code: 'PREVIEW_TIMEOUT', status: 408 };
    await assert.rejects(executeNamedQuery(app, { ...request, previewBudget: { remaining } }), timeout);
    assert.equal(aggregate.callCount, 1);
    next.rejects(Object.assign(new Error('maxTimeMS expired'), { code: 50 }));
    await assert.rejects(executeNamedQuery(app, { ...request, previewBudget: { remaining: () => 500 } }), timeout);
    assert.equal(aggregate.callCount, 2);
  });

  it('refuses unbounded previews, unsupported targets and invalid timers before dispatch', async () => {
    const aggregate = sinon.spy(Collection.prototype, 'aggregate');
    const preview = { ...request, previewBudget: { remaining: () => 500 } };
    for (const rows of [undefined, 101])
      await assert.rejects(executeNamedQuery(app, { ...preview, rows }), { code: 'PREVIEW_DEADLINE_UNSUPPORTED' });
    await assert.rejects(executeNamedQuery(app, { ...preview, target: 'counter' }), {
      code: 'named-query-compatibility',
    });
    for (const value of [0, -1, NaN, Infinity, 0.5, 2147483648])
      await assert.rejects(executeNamedQuery(app, { ...request, previewBudget: { remaining: () => value } }), {
        code: 'PREVIEW_TIMEOUT',
      });
    assert.equal(aggregate.callCount, 0);
  });

  it('short-circuits empty counts and leaves regular queries on the stock Prisma transport', async () => {
    const aggregate = sinon.spy(Collection.prototype, 'aggregate');
    sinon.stub(AggregationCursor.prototype, 'next').resolves(null);
    const empty = { total: 0, records: [] };
    assert.deepEqual(await executeNamedQuery(app, { ...request, previewBudget: { remaining: () => 400 } }), empty);
    assert.deepEqual(await executeNamedQuery(app, request), empty);
    assert.equal(aggregate.callCount, 2);
    assert.equal(aggregate.firstCall.args[1]?.maxTimeMS, 400);
    assert.equal(aggregate.secondCall.args[1], undefined);
  });
});
