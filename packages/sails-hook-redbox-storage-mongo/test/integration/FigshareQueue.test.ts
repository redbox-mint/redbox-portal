import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import {
  BrandingModel,
  RoleModel,
  UserModel,
  initializePersistence,
  initializeFigsharePersistence,
  ensureFigsharePersistenceIndexes,
} from '@researchdatabox/redbox-core';
import { figshareStorage } from '../helpers/figshareStorage';
import { ensurePrismaStagedStorageIndexes } from '../../src/persistence/preflight';
import { Services } from '../../src/services/MongoStorageService';

if (process.env.CI === 'true' && !process.env.MONGO_TEST_URL) {
  throw new Error('CI requires MONGO_TEST_URL for Figshare queue tests');
}
const describeMongo = process.env.MONGO_TEST_URL ? describe : describe.skip;
describeMongo('Figshare queue record batches', function () {
  this.timeout(20000);
  const database = 'figshare_queue_' + randomUUID();
  let client: MongoClient;
  let fixture: Awaited<ReturnType<typeof figshareStorage>>;
  const records = () => client.db(database).collection('record');
  before(async () => {
    client = await MongoClient.connect(process.env.MONGO_TEST_URL!);
    fixture = await figshareStorage(database);
    await ensurePrismaStagedStorageIndexes(fixture.app);
    await ensureFigsharePersistenceIndexes(fixture.app);
  });
  after(async () => {
    await fixture?.close();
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
    assert.equal(indexes.length, 7);
    const recordIndexes = await records().indexes();
    assert.equal(recordIndexes.length, 4);
    assert.deepEqual(recordIndexes.find(index => index.key['metaMetadata.brandId'])?.key, {
      'metaMetadata.brandId': 1,
      redboxOid: 1,
    });
  });

  it('joins by immutable OID after nested and legacy edit grants, excluding view-only and foreign records', async () => {
    const role = Object.assign(new RoleModel(), { id: 'north-editor', name: 'Editor' });
    const brand = Object.assign(new BrandingModel(), { id: 'north', roles: [role] });
    const user = Object.assign(new UserModel(), { username: 'editor', roles: [role] });
    const ready = { pending: true, readiness: 'ready', generation: 1 };
    const home = { brandId: brand.id };
    const grant = { edit: ['editor'] };
    await records().insertMany([
      { redboxOid: 'b', metaMetadata: home, figshareSyncIntent: ready, authorization_editRoles: 'Editor' },
      { redboxOid: 'Z', metaMetadata: home, figshareSyncIntent: ready, authorization: grant },
      { redboxOid: 'a', metaMetadata: home, authorization: { editRoles: ['Editor'] } },
      { redboxOid: 'c', metaMetadata: home, figshareSyncIntent: { ...ready, pending: false }, authorization: grant },
      {
        redboxOid: 'd',
        metaMetadata: home,
        figshareSyncIntent: { ...ready, readiness: 'initialising' },
        authorization: grant,
      },
      { redboxOid: 'e', metaMetadata: { brandId: 'south' }, figshareSyncIntent: ready, authorization: grant },
      {
        redboxOid: 'f',
        metaMetadata: home,
        figshareSyncIntent: ready,
        authorization: { view: ['editor'] },
        authorization_edit: 'editor',
      },
      { redboxOid: 'g', metaMetadata: home, figshareSyncIntent: ready, authorization: grant },
    ]);
    await client
      .db(database)
      .collection('figsharesync')
      .insertMany([
        { oid: 'a', brandId: brand.id },
        { oid: 'b', brandId: brand.id },
        { oid: 'g', brandId: 'south' },
      ]);
    assert.equal(typeof new Services.MongoStorageService().exports().figshareQueueRecords, 'function');
    const candidates = await fixture.service.figshareQueueRecords({ brand, user, after: '', filters: {} });
    const rows = [];
    for await (const { record, state } of candidates) {
      assert.ok(!('_id' in record));
      rows.push([record.redboxOid, state?.oid]);
    }
    assert.deepEqual(rows, [
      ['Z', undefined],
      ['a', 'a'],
      ['b', 'b'],
    ]);
  });

  it('reads only the configured sync database for a split queue and stops on early return', async () => {
    const sync = 'sync_' + randomUUID();
    const split = await figshareStorage(database, sync);
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'RecordsService');
    try {
      const brand = Object.assign(new BrandingModel(), { id: 'split', roles: [] });
      const user = Object.assign(new UserModel(), { username: 'editor', roles: [] });
      Reflect.set(globalThis, 'RecordsService', { hasViewAccess: () => true, hasEditAccess: () => true });
      await records().insertOne({
        redboxOid: 'split',
        metaMetadata: { brandId: brand.id },
        authorization: { edit: ['editor'] },
      });
      await client.db(sync).collection('figsharesync').insertOne({ oid: 'split', brandId: brand.id });
      const request = { brand, user, after: '', filters: {} };
      const rows = await split.service.figshareQueueRecords(request);
      const iterator = rows[Symbol.asyncIterator]();
      assert.equal((await iterator.next()).value.state.oid, 'split');
      assert.equal((await iterator.return!()).done, true);
      assert.equal((await iterator.next()).done, true);
      assert.deepEqual(
        (await client.db(sync).listCollections().toArray()).map(row => row.name),
        ['figsharesync']
      );
      const unused = await split.service.figshareQueueRecords(request);
      await split.close();
      await assert.rejects(unused[Symbol.asyncIterator]().next(), { code: 'lifecycle' });
      await assert.rejects(split.service.figshareQueueRecords(request), { code: 'lifecycle' });
    } finally {
      if (saved) Object.defineProperty(globalThis, 'RecordsService', saved);
      else Reflect.deleteProperty(globalThis, 'RecordsService');
      await split.close();
      await client.db(sync).dropDatabase();
    }
  });

  it('refuses missing sync indexes until explicit maintenance while preserving existing state', async () => {
    const sync = 'sync_' + randomUUID();
    const split = await figshareStorage(database, sync);
    try {
      await client.db(sync).collection('figsharesync').insertOne({ oid: 'split', brandId: 'north' });
      const states = client.db(sync).collection('figsharesync');
      await states.dropIndex('brandId_1_binding.articleId_1_oid_1');
      await assert.rejects(initializeFigsharePersistence(split.app), { code: 'index-readiness' });
      assert.equal((await states.indexes()).length, 6);
      assert.equal(await states.countDocuments({ oid: 'split' }), 1);
      await initializePersistence(split.app);
      await ensureFigsharePersistenceIndexes(split.app);
      await initializeFigsharePersistence(split.app);
      assert.equal((await states.indexes()).length, 7);
      assert.equal(await states.countDocuments({ oid: 'split' }), 1);
    } finally {
      await split.close();
      await client.db(sync).dropDatabase();
    }
  });
});
