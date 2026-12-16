import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { BrandingModel, RoleModel, UserModel, ensureFigshareQueueIndexes } from '@researchdatabox/redbox-core';
import { Services } from '../../src/services/MongoStorageService';

if (process.env.CI === 'true' && !process.env.MONGO_TEST_URL) {
  throw new Error('CI requires MONGO_TEST_URL for Figshare queue tests');
}
const describeMongo = process.env.MONGO_TEST_URL ? describe : describe.skip;
describeMongo('Figshare queue record batches', function () {
  this.timeout(20000);
  const database = 'figshare_queue_' + randomUUID();
  let client: MongoClient;
  let service: Services.MongoStorageService;
  before(async () => {
    client = await MongoClient.connect(process.env.MONGO_TEST_URL!);
    service = new Services.MongoStorageService();
    const db = client.db(database);
    service.recordCol = db.collection('record');
    await service.recordCol.createIndex({ 'metaMetadata.brandId': 1, redboxOid: 1 });
    await db.collection('figsharesync').createIndex({ namespace: 1, articleId: 1 }, {
      unique: true, partialFilterExpression: { articleId: { $type: 'string' }, namespace: { $type: 'string' } }
    });
    await ensureFigshareQueueIndexes(db, 'record');
    await ensureFigshareQueueIndexes(db, 'record');
  });
  after(async () => {
    await client.db(database).dropDatabase();
    await client.close();
  });

  it('indexes bound article lookups across namespaces and preserves global article uniqueness', async () => {
    const indexes = await client.db(database).collection('figsharesync').indexes();
    assert.equal(indexes.find(index => index.name === 'namespace_1_articleId_1')?.unique, true);
    assert.equal(indexes.find(index => index.name === 'oid_1')?.unique, true);
    const binding = indexes.find(index => index.key['binding.articleId'] === 1);
    assert.deepEqual(binding?.key, { brandId: 1, 'binding.articleId': 1, oid: 1 });
    assert.equal(binding?.partialFilterExpression?.['binding.articleId'].$exists, true);
    assert.equal(indexes.length, 4);
    assert.equal((await service.recordCol.indexes()).length, 2);
  });

  it('joins by immutable OID after nested and legacy edit grants, excluding view-only and foreign records', async () => {
    const role = Object.assign(new RoleModel(), { id: 'north-editor', name: 'Editor' });
    const brand = Object.assign(new BrandingModel(), { id: 'north', roles: [role] });
    const user = Object.assign(new UserModel(), { username: 'editor', roles: [role] });
    const ready = { pending: true, readiness: 'ready', generation: 1 };
    const home = { brandId: brand.id };
    const grant = { edit: ['editor'] };
    await service.recordCol.insertMany([
      { redboxOid: 'b', metaMetadata: home, figshareSyncIntent: ready, authorization_editRoles: 'Editor' },
      { redboxOid: 'Z', metaMetadata: home, figshareSyncIntent: ready, authorization: grant },
      { redboxOid: 'a', metaMetadata: home, authorization: { editRoles: ['Editor'] } },
      { redboxOid: 'c', metaMetadata: home, figshareSyncIntent: { ...ready, pending: false }, authorization: grant },
      { redboxOid: 'd', metaMetadata: home, figshareSyncIntent: { ...ready, readiness: 'initialising' }, authorization: grant },
      { redboxOid: 'e', metaMetadata: { brandId: 'south' }, figshareSyncIntent: ready, authorization: grant },
      { redboxOid: 'f', metaMetadata: home, figshareSyncIntent: ready, authorization: { view: ['editor'] }, authorization_edit: 'editor' },
      { redboxOid: 'g', metaMetadata: home, figshareSyncIntent: ready, authorization: grant }
    ]);
    await client.db(database).collection('figsharesync').insertMany([
      { oid: 'a', brandId: brand.id }, { oid: 'b', brandId: brand.id }, { oid: 'g', brandId: 'south' }
    ]);
    assert.equal(typeof service.exports().figshareQueueRecords, 'function');
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'FigshareSync');
    const manager = service.recordCol.db;
    Reflect.set(globalThis, 'FigshareSync', { getDatastore: () => ({ manager }) });
    const candidates = await service.figshareQueueRecords({ brand, user, after: '', filters: {} }).finally(() => {
      if (saved) Object.defineProperty(globalThis, 'FigshareSync', saved);
      else Reflect.deleteProperty(globalThis, 'FigshareSync');
    });
    const rows = [];
    for await (const { record, state } of candidates) {
      assert.ok(!('_id' in record));
      rows.push([record.redboxOid, state?.oid]);
    }
    assert.deepEqual(rows, [['Z', undefined], ['a', 'a'], ['b', 'b']]);
  });
});
