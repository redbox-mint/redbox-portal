import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sinon from 'sinon';
import {
  initializePersistence, cleanupPersistence, mongoDatabase, initializeRenditionJobPersistence,
  getRenditionJobRepository, inspectRenditionJobPersistence, ensureRenditionJobPersistenceIndexes,
} from '../../src/persistence/runtime';
import {
  claimRecordRenditionJob as claim, getRecordRenditionJob as get, listPreviousRecordRenditions as previous,
  registerRecordRenditionJob as register,
} from '../../src/record-rendition-job';

const key = { brandId: 'brand', oid: 'record', rendition: 'pdf:plan', revision: 0 };
const options = { labels: ['test', null, 1], nested: { 'x.y': true, style: '$text' } };
const queued = { ...key, status: 'queued', leaseUntil: 0, renderOptions: options };
const unique = { brandId: 1, oid: 1, rendition: 1, revision: 1 } as const;
const schedule = { leaseUntil: 1, rendition: 1 } as const;

(process.env.MONGO_TEST_URL ? describe : describe.skip)('managed rendition jobs', function () {
  this.timeout(30000);
  let app: Sails.Application;
  let original: PropertyDescriptor | undefined;
  beforeEach(async () => {
    const url = new URL(process.env.MONGO_TEST_URL!);
    url.pathname = '/rendition_test_' + randomUUID().replaceAll('-', '');
    app = { config: { datastores: { mongodb: { url: url.href } } } } as unknown as Sails.Application;
    original = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    Object.assign(globalThis, { sails: app });
    await initializePersistence(app);
  });
  afterEach(async () => {
    sinon.restore();
    if (original) Object.defineProperty(globalThis, 'sails', original);
    else Reflect.deleteProperty(globalThis, 'sails');
    await initializePersistence(app);
    try {
      await (await mongoDatabase(app, 'mongodb')).dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });
  async function rows() {
    return (await mongoDatabase(app, 'mongodb')).collection('recordrenditionjob');
  }
  async function start() {
    await ensureRenditionJobPersistenceIndexes(app);
    await initializeRenditionJobPersistence(app);
    return getRenditionJobRepository(app);
  }

  it('retries failed initialization, rejects duplicate data and conflicting schedules, and adopts existing DDL', async () => {
    await assert.rejects(initializeRenditionJobPersistence(app), /not ready/);
    await initializePersistence(app);
    const jobs = await rows();
    await jobs.insertMany([{ ...queued }, { ...queued }]);
    assert.equal((await inspectRenditionJobPersistence(app))[0].duplicateKeyGroups, 1);
    await assert.rejects(ensureRenditionJobPersistenceIndexes(app), /not ready/);
    assert.equal((await jobs.indexes()).length, 1);
    await jobs.deleteOne(key);
    await jobs.createIndex(unique, { unique: true });
    const conflict = await jobs.createIndex(schedule);
    assert.equal((await inspectRenditionJobPersistence(app))[1].index, 'conflicting');
    await assert.rejects(ensureRenditionJobPersistenceIndexes(app), /not ready/);
    await jobs.dropIndex(conflict);
    await jobs.createIndex(schedule, { partialFilterExpression: { leaseUntil: { $exists: true } } });
    const indexes = await jobs.indexes();
    await start();
    assert.deepEqual(await jobs.indexes(), indexes);
    assert.deepEqual(await get(key), queued);
  });

  it('claims the earliest eligible version once and fences retries, renewals and terminal publication', async () => {
    await start();
    const jobs = await rows();
    const clock = sinon.stub(Date, 'now').returns(1793318400123);
    const many = <T>(work: () => Promise<T>) => Promise.all(Array.from({ length: 8 }, work));
    assert.equal((await many(() => register(key, options))).filter(Boolean).length, 1);
    assert.deepEqual(await get(key), queued);
    await jobs.insertMany([
      { ...queued, rendition: 'pdfx:plan', leaseUntil: -2 },
      { ...queued, revision: 1, leaseUntil: -1 },
    ]);
    const earliest = await claim('pdf');
    assert.equal(earliest?.key.revision, 1);
    assert.ok(await earliest?.update('superseded'));
    const claims = (await many(() => claim('pdf'))).filter(Boolean);
    assert.equal(claims.length, 1);
    const first = claims[0]!;
    assert.deepEqual(first.key, key);
    assert.deepEqual(first.renderOptions, options);
    assert.equal(first.attempts, 0);
    assert.ok(await first.startAttempt());
    assert.ok(await first.reserveArtifact('first'));
    clock.returns(Date.now() + 90000);
    assert.ok(await first.renew());
    assert.equal((await get(key))?.leaseUntil, Date.now() + 120000);
    clock.returns(Date.now() + 119999);
    assert.equal(await claim('pdf'), undefined);
    clock.returns(Date.now() + 1);
    assert.equal(await first.renew(), false);
    const second = await claim('pdf');
    assert.ok(second);
    assert.equal(second.attempts, 1);
    assert.equal(await first.startAttempt(), false);
    assert.equal(await first.update('ready', 'first'), false);
    await first.retryAt(Date.now() + 999999);
    assert.ok(await second.reserveArtifact('second'));
    assert.ok(await second.startAttempt());
    await second.retryAt(Date.now() + 123);
    assert.equal(await second.renew(), false);
    clock.returns(Date.now() + 122);
    assert.equal(await claim('pdf'), undefined);
    clock.returns(Date.now() + 1);
    const third = await claim('pdf');
    assert.ok(third);
    assert.equal(third.attempts, 2);
    assert.deepEqual(third.retiredArtifactIds, ['first']);
    assert.equal(await third.update('ready', 'first'), false);
    assert.ok(await third.update('ready', 'second'));
    assert.deepEqual(await get(key), { ...key, status: 'ready', fileId: 'second', attempts: 2 });
  });

  for (const legacy of [{ retiredArtifactIds: null }, {}]) {
    it('retires a reclaimed artifact with ' + ('retiredArtifactIds' in legacy ? 'null' : 'missing') + ' history', async () => {
      const jobs = await rows();
      const row = { ...queued, ...legacy, fileId: '', artifactId: '', attempts: 0, leaseId: '' };
      await jobs.insertOne({ ...row });
      await start();
      assert.deepEqual(await get(key), row);
      const first = await claim('pdf');
      assert.ok(first && await first.reserveArtifact('$first'));
      await jobs.updateOne(key, { $set: { leaseUntil: 0 } });
      const second = await claim('pdf');
      assert.ok(second);
      assert.equal(second.artifactId, '$first');
      assert.equal(await first.reserveArtifact('stale'), false);
      assert.ok(await second.reserveArtifact('second'));
      assert.deepEqual(second.retiredArtifactIds, ['$first']);
      assert.deepEqual((await get(key))?.retiredArtifactIds, ['$first']);
      assert.equal(await first.update('ready', '$first'), false);
      assert.ok(await second.update('ready', 'second'));
    });
  }

  it('pages lazily by revision, drains admitted reads and rejects old handles after restart', async () => {
    const repo = await start();
    const top = 2 ** 32 + 15;
    const history = Array.from({ length: 14 }, (_, i) => ({
      ...key, revision: top - i, status: i === 4 ? 'superseded' : 'ready', fileId: 'file-' + i,
    }));
    await (await rows()).insertMany([
      ...history, ...['brandId', 'oid', 'rendition'].map(field => ({ ...history[1], [field]: 'foreign' })),
    ]);
    const pages = sinon.spy(repo, 'previous');
    const scope = { ...key, revision: top };
    const lazy = previous(scope);
    sinon.assert.notCalled(pages);
    for await (const row of lazy) {
      assert.equal(row.revision, top - 1);
      break;
    }
    sinon.assert.calledOnce(pages);
    assert.equal((await pages.firstCall.returnValue).length, 5);
    const revisions = [];
    for await (const row of previous(scope)) revisions.push(row.revision);
    assert.deepEqual(revisions, history.slice(1).filter(row => row.status === 'ready').map(row => row.revision));
    const paused = previous(scope)[Symbol.asyncIterator]();
    for (let i = 0; i < 5; i++) await paused.next();
    const pending = repo.get(scope);
    await cleanupPersistence(app);
    assert.equal((await pending)?.revision, top);
    await assert.rejects(get(scope), /not been initialized/);
    await initializeRenditionJobPersistence(app);
    await assert.rejects(paused.next(), /active rendition-job repository/);
    await assert.rejects(repo.get(scope), /active rendition-job repository/);
    assert.equal((await get(scope))?.revision, top);
  });
});
