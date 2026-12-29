import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { ExportJobModel as Job } from '../../src/model/storage/ExportJobModel';
import {
  initializePersistence,
  cleanupPersistence,
  mongoDatabase,
  initializeExportJobPersistence,
  getExportJobRepository,
  inspectExportJobPersistence,
  ensureExportJobPersistenceIndexes,
} from '../../src/persistence/runtime';

const scope = { brandId: 'one', portal: 'rdmp', requestedByUserId: 'owner' };
const now = 1793318400123;
function queued(jobId: string): Job {
  return {
    ...scope,
    jobId,
    recordType: 'plan',
    format: 'csv',
    modifiedBefore: null,
    modifiedAfter: null,
    status: 'queued',
    createdAt: now,
    enqueuedAt: null,
    startedAt: null,
    completedAt: null,
    expiresAt: null,
    attemptId: null,
    heartbeatAt: null,
    deadlineAt: null,
    cleanupAfter: null,
    diskName: 'historical',
    objectKey: null,
    byteLength: null,
    filename: 'plan.csv',
    authorizationContext: null,
    errorCode: null,
    errorMessage: null,
    cleanedAt: null,
  };
}

(process.env.MONGO_TEST_URL ? describe : describe.skip)('export jobs on managed Mongo', function () {
  this.timeout(30000);
  let app: import('../../src/persistence/owner').PersistenceOwner;
  beforeEach(async () => {
    const url = new URL(process.env.MONGO_TEST_URL!);
    url.pathname = '/export_test_' + randomUUID().replaceAll('-', '');
    app = { config: { datastores: { mongodb: { url: url.href } } }, log: { warn() {} } };
    await initializePersistence(app);
  });
  afterEach(async () => {
    await initializePersistence(app);
    try {
      await (await mongoDatabase(app, 'mongodb')).dropDatabase();
    } finally {
      await cleanupPersistence(app);
    }
  });
  async function start() {
    await ensureExportJobPersistenceIndexes(app);
    await initializeExportJobPersistence(app);
    return getExportJobRepository(app);
  }

  it('refuses missing indexes at startup without performing DDL', async () => {
    await assert.rejects(initializeExportJobPersistence(app), /not ready/);
    await initializePersistence(app);
    assert.equal((await inspectExportJobPersistence(app)).filter(r => r.index === 'missing').length, 7);
  });

  it('audits duplicates before DDL and adopts existing indexes idempotently', async () => {
    const rows = (await mongoDatabase(app, 'mongodb')).collection('exportjob');
    await rows.insertMany([queued('same'), queued('same')]);
    assert.equal((await inspectExportJobPersistence(app))[0].duplicateKeyGroups, 1);
    await assert.rejects(ensureExportJobPersistenceIndexes(app), /not ready/);
    assert.equal((await rows.indexes()).length, 1);
    await rows.deleteOne({ jobId: 'same' });
    await rows.createIndex({ jobId: 1 }, { unique: true });
    await rows.createIndex({ status: 1, heartbeatAt: 1 });
    for (let i = 0; i < 2; i++) {
      const reports = await ensureExportJobPersistenceIndexes(app);
      assert.equal(reports.length, 7);
      assert.ok(reports.every(r => r.index === 'ready'));
    }
    const indexes = await rows.indexes();
    assert.deepEqual(
      indexes.map(i => i.name).sort(),
      [
        '_id_',
        'jobId_1',
        'brandId_1_portal_1_requestedByUserId_1_createdAt_-1',
        'status_1_heartbeatAt_1',
        'status_1_expiresAt_1',
        'status_1_createdAt_1_enqueuedAt_1',
        'status_1_enqueuedAt_1',
        'diskName_1_objectKey_1',
      ].sort()
    );
    assert.deepEqual(
      indexes.filter(i => i.unique).map(i => i.name),
      ['jobId_1']
    );
    assert.ok(indexes.every(i => i.expireAfterSeconds === undefined));
    await rows.dropIndex('status_1_expiresAt_1');
    await rows.createIndex({ status: 1, expiresAt: 1 }, { sparse: true });
    await assert.rejects(ensureExportJobPersistenceIndexes(app), /not ready/);
  });

  it('round trips nulls and milliseconds, scopes reads and mutations and orders tied jobs', async () => {
    const repo = await start();
    const row = queued('00');
    await repo.create(row);
    assert.deepEqual(await repo.owned(scope, row.jobId), row);
    await assert.rejects(repo.create(row));
    await repo.acknowledge('00', now + 1);
    assert.equal((await repo.owned(scope, '00'))?.enqueuedAt, now + 1);
    const ids = Array.from({ length: 22 }, (_, i) => String(i + 1).padStart(2, '0'));
    for (const id of ids) await repo.create(queued(id));
    assert.deepEqual(
      (await repo.recent(scope)).map(j => j.jobId),
      ids.reverse().slice(0, 20)
    );
    for (const key of Object.keys(scope)) {
      const other = { ...scope, [key]: 'other' };
      assert.deepEqual(await repo.recent(other), []);
      assert.equal(await repo.owned(other, '00', true), null);
      assert.equal(await repo.cancel(other, '00', now, now), null);
    }
    await repo.cancel(scope, '00', now, now);
    assert.equal(await repo.tombstone({ ...scope, portal: 'other' }, '00', now, now), null);
    const deleted = await Promise.all([1, 2].map(() => repo.tombstone(scope, '00', now, now)));
    assert.equal(deleted.filter(Boolean).length, 1);
    assert.equal(await repo.owned(scope, '00'), null);
    assert.equal((await repo.owned(scope, '00', true))?.status, 'deleted');
  });

  it('serializes competing claims, cancellation and publication and fences stale or late workers', async () => {
    const repo = await start();
    for (const id of ['race', 'deadline', 'stale', 'ready']) {
      await repo.create(queued(id));
      const wins = await Promise.all(['a', 'b'].map(a => repo.claim(id, a, now, now + 50, id + a)));
      const winner = wins.find(Boolean);
      assert.ok(winner?.attemptId);
      assert.equal(wins.filter(Boolean).length, 1);
      const attempt = winner.attemptId;
      const publish = (time: number) => repo.publish(id, attempt, time, 20, now + 100, 4294967297, 'auth');
      assert.equal(await repo.publish(id, 'other', now, 20, now + 100, 1, 'auth'), false);
      await repo.fail(id, { status: 'running', attemptId: 'other' }, now, now, now, 'failed', 'failed');
      assert.equal(await repo.renew(id, attempt, now + 10, 20), true);
      if (id === 'race') {
        const [cancelled, published] = await Promise.all([repo.cancel(scope, id, now, now + 20), publish(now + 11)]);
        assert.notEqual(Boolean(cancelled), published);
      } else if (id === 'ready') {
        assert.equal(await publish(now + 11), true);
        assert.equal((await repo.owned(scope, id))?.byteLength, 4294967297);
        assert.equal(await repo.references('historical', id + attempt), true);
        assert.equal(await repo.references('new', id + attempt), false);
        await repo.expire(now + 100, 20, 200, 100);
        assert.equal((await repo.owned(scope, id))?.status, 'expired');
      } else {
        if (id === 'deadline') {
          for (const delta of [25, 40]) assert.equal(await repo.renew(id, attempt, now + delta, 20), true);
        } else assert.equal(await repo.renew(id, attempt, now + 30, 20), false);
        const end = now + (id === 'deadline' ? 50 : 30);
        assert.equal(await publish(end), false);
        await repo.expire(end, 20, 200, 100);
        assert.equal((await repo.owned(scope, id))?.cleanupAfter, end + 20);
      }
    }
  });

  it('recovers missing and null acknowledgements, visits multiple batches, retries and prunes only cleaned jobs', async () => {
    const rows = (await mongoDatabase(app, 'mongodb')).collection('exportjob');
    const { enqueuedAt, cleanedAt, ...legacy } = queued('old');
    await rows.insertMany([
      { ...legacy },
      { ...queued('accepted'), enqueuedAt: now + 1 },
      ...Array.from({ length: 105 }, (_, i) => queued(String(i))),
    ]);
    const repo = await start();
    assert.deepEqual(await repo.owned(scope, 'old'), legacy);
    await repo.expire(now + 20, 20, 100, 40);
    assert.equal((await repo.owned(scope, 'accepted'))?.status, 'queued');
    assert.equal((await repo.owned(scope, 'old'))?.errorCode, 'export-enqueue-failed');
    const seen = new Set<string>();
    await repo.visitCleanup(now + 20, async row => {
      seen.add(row.jobId);
      if (row.jobId !== 'old') await repo.markCleaned(row.jobId, row.attemptId, now + 20);
    });
    assert.equal(seen.size, 106);
    await repo.prune(now + 60);
    assert.equal(await rows.countDocuments(), 2);
    await repo.expire(now + 101, 20, 100, 40);
    assert.equal((await repo.owned(scope, 'accepted'))?.errorCode, 'export-queue-timed-out');
    assert.equal(await repo.claim('accepted', 'late', now + 102, now + 200, 'late'), null);
    const retry: string[] = [];
    await repo.visitCleanup(now + 101, async row => {
      retry.push(row.jobId);
    });
    assert.deepEqual(retry.sort(), ['accepted', 'old']);
    assert.deepEqual(await repo.disks(), ['historical']);
  });

  it('drains the active cleanup cursor and rejects stale handles', async () => {
    const repo = await start();
    await repo.create(queued('drain'));
    await repo.cancel(scope, 'drain', now, now);
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const work = repo.visitCleanup(now, async () => {
      entered();
      await gate;
    });
    await started;
    let drained = false;
    const closing = cleanupPersistence(app).then(() => {
      drained = true;
    });
    try {
      await assert.rejects(repo.disks());
      assert.equal(drained, false);
    } finally {
      release();
      await work;
      await closing;
    }
    await assert.rejects(repo.disks(), /active export-job repository/);
  });
});
