import { storagePorts } from '../helpers/storagePorts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type Db, MongoClient } from 'mongodb';
import { BrandingModel, UserModel, cleanupPersistence, initializePersistence } from '@researchdatabox/redbox-core';
import { figshareApp, figshareStorage } from '../helpers/figshareStorage';
import { createPrismaStorage } from '../../src/persistence/PrismaStorage';
import { ensurePrismaStagedStorageIndexes } from '../../src/persistence/preflight';
import { Services } from '../../src/services/MongoStorageService';

if (process.env.CI === 'true' && !process.env.MONGO_TEST_URL) {
  throw new Error('CI requires MONGO_TEST_URL for Figshare preview tests');
}
const describeMongo = process.env.MONGO_TEST_URL ? describe : describe.skip;
describeMongo('Figshare administration preview storage', function () {
  this.timeout(20000);
  let client: MongoClient;
  let db: Db;
  let fixture: Awaited<ReturnType<typeof figshareStorage>>;
  const scope = { userId: 'admin', brandId: 'brand', oid: 'record' };
  const review = {
    input: {
      action: 'confirm-metadata-settlement' as const,
      snapshot: 's'.repeat(86),
      arguments: {},
      acknowledgements: { workerStopped: true as const, providerConfirmed: true as const },
      reason: 'Synthetic case',
    },
    syncRevision: 12,
  };
  const rejected = { state: 'rejected', code: 'stale_snapshot' } as const;
  const applied = { state: 'applied', correctionRef: 'ref-12', effect: 'sync_queued' } as const;
  const store = () => fixture.service.getFigshareAdminPreviewStore();
  const rows = () => db.collection<{ _id: string; retainUntil?: Date; claimedAt?: Date }>('figshareadminpreview');
  before(async () => {
    client = await MongoClient.connect(process.env.MONGO_TEST_URL!);
    db = client.db('figshare_previews_' + randomUUID());
    fixture = await figshareStorage(db.databaseName);
  });
  after(async () => {
    await fixture?.close();
    await db.dropDatabase();
    await client.close();
  });

  it('initializes all TTL indexes on repeated startup with existing previews before any insert', async () => {
    const db = client.db('figshare_startup_' + randomUUID());
    const app = await figshareApp(db.databaseName);
    try {
      await db.createCollection('record');
      const existing = db.collection('figshareadminpreview');
      await existing.insertOne({ state: 'applying', expiresAt: new Date(0) });
      const original = await existing.findOne();
      await assert.rejects(createPrismaStorage(app, storagePorts(app)), { code: 'index-readiness' });
      assert.equal((await existing.indexes()).length, 1);
      await ensurePrismaStagedStorageIndexes(app);
      await ensurePrismaStagedStorageIndexes(app);
      for (let startup = 0; startup < 2; startup++) {
        const owner = await createPrismaStorage(app, storagePorts(app));
        assert.equal(typeof owner.getFigshareAdminPreviewStore().lookup, 'function');
        assert.deepEqual(await existing.findOne(), original);
        const indexes = await existing.indexes();
        assert.equal(indexes.length, 4);
        assert.equal(indexes.find(index => index.key.claimedAt)?.expireAfterSeconds, 86400);
        assert.equal(indexes.find(index => index.key.expiresAt)?.expireAfterSeconds, 0);
        assert.equal(indexes.find(index => index.key.retainUntil)?.expireAfterSeconds, 0);
        assert.equal(await existing.countDocuments({ state: 'applying' }), 1);
        await cleanupPersistence(app);
        await initializePersistence(app);
      }
      await existing.dropIndex('claimedAt_1');
      await assert.rejects(createPrismaStorage(app, storagePorts(app)), { code: 'index-readiness' });
      assert.equal((await existing.indexes()).length, 3);
      await existing.createIndex({ claimedAt: 1 }, { expireAfterSeconds: 60 });
      const incompatible = await existing.indexes();
      await assert.rejects(createPrismaStorage(app, storagePorts(app)), { code: 'index-readiness' });
      await assert.rejects(ensurePrismaStagedStorageIndexes(app));
      assert.deepEqual(await existing.indexes(), incompatible);
      assert.deepEqual(await existing.findOne(), original);
    } finally {
      await cleanupPersistence(app);
      await db.dropDatabase();
    }
  });

  it('exports the storage method and isolates review expiry from outcome retention and applying entries', async () => {
    assert.equal(typeof new Services.MongoStorageService(fixture.service).exports().getFigshareAdminPreviewStore, 'function');
    const collections = await db.listCollections().toArray();
    const { previewId } = await store().insert(scope, review);
    const indexes = await rows().indexes();
    const expiry = indexes.find(index => index.key.expiresAt);
    const retention = indexes.find(index => index.key.retainUntil);
    assert.equal(expiry?.expireAfterSeconds, 0);
    assert.deepEqual(expiry.partialFilterExpression, { state: 'ready' });
    assert.equal(retention?.expireAfterSeconds, 0);
    assert.deepEqual(retention.partialFilterExpression, {
      state: { $in: ['applied', 'rejected', 'cancelled', 'expired'] },
    });
    assert.deepEqual(await db.listCollections().toArray(), collections);
    assert.ok(await store().claim(scope, previewId, review));
    const claiming = await rows().findOne({ _id: previewId });
    assert.equal(claiming.retainUntil, undefined);
    assert.ok(claiming.claimedAt instanceof Date && !('review' in claiming) && !('nonce' in claiming));
    await rows().updateOne({ _id: previewId }, { $set: { expiresAt: new Date(0) } });
    assert.equal((await store().lookup(scope, previewId))?.state, 'applying');
    const start = Date.now();
    const correction = { ...applied, reason: review.input.reason, review };
    assert.ok(await store().finish(scope, previewId, correction));
    const outcome = await rows().findOne({ _id: previewId });
    assert.ok(outcome.retainUntil.getTime() >= start + 86400000 - 1000);
    assert.ok(outcome.retainUntil.getTime() <= Date.now() + 86400000 + 1000);
    assert.deepEqual(await store().lookup(scope, previewId), applied);
    assert.ok(!('review' in outcome) && !('nonce' in outcome));
    await rows().updateOne({ _id: previewId }, { $set: { retainUntil: new Date(0) } });
    assert.equal(await store().lookup(scope, previewId), null);
  });

  it('scopes every transition and permits only one terminal result, removing all reviewed inputs', async () => {
    const { previewId } = await store().insert(scope, review);
    const others = [
      { ...scope, userId: 'other' },
      { ...scope, brandId: 'other' },
      { ...scope, oid: 'other' },
    ];
    for (const other of others) {
      assert.equal(await store().lookup(other, previewId), null);
      assert.equal(await store().cancel(other, previewId), false);
      assert.equal(await store().claim(other, previewId, review), false);
    }
    assert.equal(await store().finish(scope, previewId, applied), false);
    assert.ok(await store().claim(scope, previewId, review));
    for (const other of others) assert.equal(await store().finish(other, previewId, rejected), false);
    assert.ok(await store().finish(scope, previewId, rejected));
    assert.equal(await store().finish(scope, previewId, applied), false);
    assert.equal(await store().claim(scope, previewId, review), false);
    assert.equal(await store().cancel(scope, previewId), false);
    assert.deepEqual(await store().lookup(scope, previewId), rejected);
    const row = await rows().findOne({ _id: previewId });
    assert.ok(!('review' in row) && !('nonce' in row));
  });

  it('cancels only a ready review and never revives it', async () => {
    const { previewId } = await store().insert(scope, review);
    assert.ok(await store().cancel(scope, previewId));
    assert.equal(await store().cancel(scope, previewId), false);
    assert.equal(await store().claim(scope, previewId, review), false);
    assert.equal(await store().finish(scope, previewId, applied), false);
    assert.deepEqual(await store().lookup(scope, previewId), { state: 'cancelled' });
    const row = await rows().findOne({ _id: previewId });
    assert.ok(row.retainUntil instanceof Date && !('review' in row) && !('nonce' in row));
  });

  it('resolves a race between cancellation and claim with one winner', async () => {
    const { previewId } = await store().insert(scope, review);
    const [claimed, cancelled] = await Promise.all([
      store().claim(scope, previewId, review),
      store().cancel(scope, previewId),
    ]);
    assert.notEqual(claimed, cancelled);
    assert.equal((await store().lookup(scope, previewId))?.state, claimed ? 'applying' : 'cancelled');
  });

  it('permanently retires preview, queue and article access when the same application restarts', async () => {
    const database = client.db('figshare_restart_' + randomUUID());
    const { app, service: old, close } = await figshareStorage(database.databaseName);
    const previews = database.collection('figshareadminpreview');
    const brand = Object.assign(new BrandingModel(), { id: scope.brandId, roles: [] });
    const user = Object.assign(new UserModel(), { username: scope.userId, roles: [] });
    const request = { brand, user, after: '', filters: {} };
    const path = 'metadata.figshare_article_id';
    const scopes = [{ path, brandId: brand.id }];
    const retired = { name: 'PersistenceError', code: 'lifecycle' };
    try {
      await database.collection('record').insertOne({
        redboxOid: scope.oid,
        metaMetadata: { brandId: brand.id },
        metadata: { figshare_article_id: '72' },
        authorization: { edit: [user.username] },
        figshareSyncIntent: { pending: true, readiness: 'ready', generation: 1 },
      });
      const retained = old.getFigshareAdminPreviewStore();
      const { previewId } = await retained.insert(scope, review);
      const before = await previews.findOne();
      const queue = old.figshareQueueRecords;
      const unused = await queue(request);
      await close();
      await assert.rejects(retained.lookup(scope, previewId), retired);
      await assert.rejects(queue(request), retired);
      await initializePersistence(app);
      const fresh = await createPrismaStorage(app, storagePorts(app));
      await assert.rejects(retained.lookup(scope, previewId), retired);
      await assert.rejects(retained.insert(scope, review), retired);
      await assert.rejects(old.getFigshareAdminPreviewStore().insert(scope, review), retired);
      await assert.rejects(retained.cancel(scope, previewId), retired);
      await assert.rejects(queue(request), retired);
      await assert.rejects(unused[Symbol.asyncIterator]().next(), retired);
      await assert.rejects(old.hasFigshareArticleReference('72', 'other', scopes), retired);
      await assert.rejects(old.findFigshareArticleRecords(path, '72'), retired);
      await assert.rejects(old.scanFigshareRecords('', 1), retired);
      await assert.rejects(old.init(), retired);
      assert.deepEqual(await previews.find().toArray(), [before]);

      const current = fresh.getFigshareAdminPreviewStore();
      assert.equal((await current.lookup(scope, previewId))?.state, 'ready');
      const inserted = await current.insert(scope, review);
      assert.equal((await current.lookup(scope, inserted.previewId))?.state, 'ready');
      assert.equal(await previews.countDocuments(), 2);
      assert.equal(await fresh.hasFigshareArticleReference('72', 'other', scopes), true);
      assert.deepEqual(
        (await fresh.findFigshareArticleRecords(path, '72')).map(row => row.redboxOid),
        [scope.oid]
      );
      const ids = [];
      for await (const row of await fresh.figshareQueueRecords(request)) ids.push(row.record.redboxOid);
      assert.deepEqual(ids, [scope.oid]);
    } finally {
      await close();
      await database.dropDatabase();
    }
  });

  it('drains admitted preview writes and refuses retained stores after closure', async () => {
    const retained = store();
    await assert.rejects(retained.lookup(scope, ''), { code: 'storage-read' });
    const pending = retained.insert(scope, review);
    const closing = fixture.close();
    await assert.rejects(retained.insert(scope, review), { code: 'lifecycle' });
    const { previewId } = await pending;
    await closing;
    assert.equal((await rows().findOne({ _id: previewId }))?.['state'], 'ready');
    await assert.rejects(retained.lookup(scope, previewId), { code: 'lifecycle' });
  });
});
