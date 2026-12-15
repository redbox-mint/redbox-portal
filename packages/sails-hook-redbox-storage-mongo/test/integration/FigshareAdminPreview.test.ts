import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { GridFSBucket, MongoClient } from 'mongodb';
import { Services } from '../../src/services/MongoStorageService';

if (process.env.CI === 'true' && !process.env.MONGO_TEST_URL) {
  throw new Error('CI requires MONGO_TEST_URL for Figshare preview tests');
}
const describeMongo = process.env.MONGO_TEST_URL ? describe : describe.skip;
describeMongo('Figshare administration preview storage', function () {
  this.timeout(20000);
  let client: MongoClient;
  let service: Services.MongoStorageService;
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
  const store = () => service.getFigshareAdminPreviewStore();
  const rows = () => service.db.collection<{ _id: string; retainUntil?: Date; claimedAt?: Date }>('figshareadminpreview');
  before(async () => {
    client = await MongoClient.connect(process.env.MONGO_TEST_URL!);
    service = new Services.MongoStorageService();
    service.db = client.db('figshare_previews_' + randomUUID());
    await store().ensureIndexes();
  });
  after(async () => {
    await service.db.dropDatabase();
    await client.close();
  });

  it('initializes all TTL indexes on repeated startup with existing previews before any insert', async () => {
    const db = client.db('figshare_startup_' + randomUUID());
    const datastore = { manager: db, driver: { mongodb: { GridFSBucket } } };
    const globals = {
      Record: { tableName: 'record', getDatastore: () => datastore },
      DeletedRecord: { tableName: 'deletedrecord' },
      RecordAudit: { tableName: 'recordaudit' },
      RecordSchemaArtifact: { tableName: 'recordschemaartifact' },
      RecordSchemaReference: { tableName: 'recordschemareference' },
    };
    const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      Object.assign(globalThis, globals);
      await db.createCollection('record');
      const existing = db.collection('figshareadminpreview');
      await existing.insertOne({ state: 'applying', expiresAt: new Date(0) });
      assert.equal((await existing.indexes()).length, 1);
      for (let startup = 0; startup < 2; startup++) {
        await new Services.MongoStorageService().init();
        const indexes = await existing.indexes();
        assert.equal(indexes.length, 4);
        assert.equal(indexes.find(index => index.key.claimedAt)?.expireAfterSeconds, 86400);
        assert.equal(indexes.find(index => index.key.expiresAt)?.expireAfterSeconds, 0);
        assert.equal(indexes.find(index => index.key.retainUntil)?.expireAfterSeconds, 0);
        assert.equal(await existing.countDocuments({ state: 'applying' }), 1);
      }
    } finally {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      await db.dropDatabase();
    }
  });

  it('exports the storage method and isolates review expiry from outcome retention and applying entries', async () => {
    assert.equal(typeof service.exports().getFigshareAdminPreviewStore, 'function');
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
    assert.deepEqual((await service.db.listCollections().toArray()).map(col => col.name), ['figshareadminpreview']);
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
    const others = [{ ...scope, userId: 'other' }, { ...scope, brandId: 'other' }, { ...scope, oid: 'other' }];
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
});
