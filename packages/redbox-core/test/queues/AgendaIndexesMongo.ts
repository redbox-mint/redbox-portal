import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { cleanupPersistence, initializeOwnedPersistence, persistenceStatus } from '../../src/persistence/runtime';
import {
  agendaDatabase,
  inspectAgendaIndexes,
  prepareAgendaIndexes,
  requireAgendaIndexes,
} from '../../src/queues/indexes';

describe('Agenda maintenance on disposable MongoDB', function () {
  this.timeout(30000);
  let client: MongoClient;
  let owner: PersistenceOwner;
  let app: Db;
  let queue: Db;
  let address: string;
  before(async () => {
    const url = new URL(process.env.APPLICATION_TEST_MONGO_URL!);
    assert.equal(url.pathname, '/sr_p1_application');
    client = await new MongoClient(url.toString()).connect();
    app = client.db('agenda_app_' + randomUUID());
    queue = client.db('agenda_jobs_' + randomUUID());
    url.pathname = '/' + queue.databaseName;
    address = url.toString();
  });
  beforeEach(() => {
    const url = new URL(address);
    url.pathname = '/' + app.databaseName;
    owner = { config: { datastores: { mongodb: { url: url.toString() } } }, log: { warn() {} } };
    initializeOwnedPersistence(owner);
  });
  afterEach(async () => {
    await cleanupPersistence(owner);
    assert.equal(persistenceStatus(owner).pools, 0);
  });
  after(async () => {
    if (!client) return;
    try {
      await Promise.all([app.dropDatabase(), queue.dropDatabase()]);
    } finally {
      await client.close();
    }
  });

  const active = { name: 'run', nextRunAt: new Date(), data: { deliveryKey: 'key' } };
  const registered = { name: 'daily', type: 'single', redboxRegistered: true };
  it('inspects without writes and ensures all five constraints only in the selected database', async () => {
    const options = { db: address, collection: 'custom' };
    const jobs = queue.collection(options.collection);
    const before = await prepareAgendaIndexes(owner, options, 'inspect');
    assert.equal(before.length, 5);
    assert(before.every(row => row.index === 'missing'));
    assert.equal(await queue.listCollections({ name: options.collection }).hasNext(), false);
    await assert.rejects(requireAgendaIndexes(queue, options.collection));
    const ready = await prepareAgendaIndexes(owner, options, 'ensure');
    assert.deepEqual(await prepareAgendaIndexes(owner, options, 'ensure'), ready);
    assert.equal(await app.listCollections({ name: options.collection }).hasNext(), false);
    const indexes = await jobs.listIndexes().toArray();
    assert.equal(indexes.length, 6);
    assert.deepEqual(Object.keys(indexes.find(i => i.name === 'findAndLockNextJobIndex')!.key), [
      'name',
      'nextRunAt',
      'priority',
      'lockedAt',
      'disabled',
    ]);
    for (const row of [active, registered]) {
      await jobs.insertOne({ ...row });
      await assert.rejects(jobs.insertOne({ ...row }), { code: 11000 });
    }
    await jobs.insertOne({ ...active, nextRunAt: null });
    await jobs.insertOne({ ...registered, redboxRegistered: false });
  });

  it('binds handles to the requested database and limits while reusing identical requests', async () => {
    const collection = 'second_queue';
    await prepareAgendaIndexes(owner, { collection: 'first_queue' }, 'inspect');
    const options = { db: address, collection };
    await prepareAgendaIndexes(owner, options, 'ensure');
    assert.equal(await app.listCollections({ name: collection }).hasNext(), false);
    await requireAgendaIndexes(queue, collection);
    const initial = await agendaDatabase(owner, options);
    assert.equal(await agendaDatabase(owner, { ...options, collection: 'another' }), initial);
    assert.equal(persistenceStatus(owner).pools, 1);
    for (const limits of [
      { connectionTimeoutMs: 12000 },
      { mongoOptions: { socketTimeoutMS: 15000 } },
      { mongoOptions: { waitQueueTimeoutMS: 16000 } },
    ]) {
      const changed = await agendaDatabase(owner, { ...options, ...limits });
      assert.notEqual(changed, initial);
      assert.equal(await agendaDatabase(owner, { ...options, ...limits }), changed);
    }
    assert.equal(persistenceStatus(owner).pools, 4);
  });

  for (const name of ['findAndLockNextJobIndex', 'site_lock']) {
    it('rejects staged uniqueness on ' + name + ' before any DDL', async () => {
      const collection = 'staged_' + name;
      const jobs = queue.collection(collection);
      await jobs.createIndex({ name: 1, nextRunAt: 1, priority: -1, lockedAt: 1, disabled: 1 }, { name });
      await queue.command({ collMod: collection, index: { name, prepareUnique: true } });
      const before = await jobs.listIndexes().toArray();
      const report = await inspectAgendaIndexes(queue, collection);
      const lock = report.find(row => row.name === 'findAndLockNextJobIndex');
      assert.equal(lock?.index, 'conflicting');
      assert.equal(lock?.physicalName, undefined);
      await assert.rejects(requireAgendaIndexes(queue, collection), /not ready/);
      await assert.rejects(prepareAgendaIndexes(owner, { db: address, collection }, 'ensure'), /Conflicting/);
      assert.deepEqual(await jobs.listIndexes().toArray(), before);
    });
  }

  it('upgrades the fallback collection without touching legacy singles, locks or verified aliases', async () => {
    const jobs = app.collection('agendaJobs');
    await jobs.createIndex(
      { name: 1, 'data.deliveryKey': 1 },
      {
        name: 'site_pending',
        unique: true,
        partialFilterExpression: { nextRunAt: { $type: 'date' }, 'data.deliveryKey': { $type: 'string' } },
      }
    );
    const legacy = { name: 'old', type: 'single' };
    await jobs.insertMany([{ ...legacy }, { ...legacy, lockedAt: new Date(), lastModifiedBy: 'owner' }]);
    const rows = await jobs.find().toArray();
    await prepareAgendaIndexes(owner, {}, 'ensure');
    const ready = await requireAgendaIndexes(app);
    assert.equal(ready.find(i => i.name === 'agenda_pending_delivery')?.physicalName, 'site_pending');
    assert.deepEqual(await jobs.find().toArray(), rows);
  });

  for (const [collection, row] of Object.entries({
    active,
    registered,
    multikey: { ...active, data: { deliveryKey: ['key'] } },
  })) {
    it('rejects incompatible ' + collection + ' rows before any DDL', async () => {
      const jobs = queue.collection(collection);
      await jobs.insertMany([{ ...row }, { ...row }]);
      const rows = await jobs.find().toArray();
      const indexes = await jobs.listIndexes().toArray();
      await assert.rejects(prepareAgendaIndexes(owner, { db: address, collection }, 'ensure'), /require review/);
      assert.deepEqual(await jobs.listIndexes().toArray(), indexes);
      assert.deepEqual(await jobs.find().toArray(), rows);
    });
  }

  it('refuses non-simple collection collation without creating queue indexes', async () => {
    const jobs = await queue.createCollection('localized', { collation: { locale: 'en' } });
    const before = await jobs.listIndexes().toArray();
    await assert.rejects(prepareAgendaIndexes(owner, { db: address, collection: 'localized' }, 'ensure'), /collation/);
    assert.deepEqual(await jobs.listIndexes().toArray(), before);
  });

  it('rejects a conflicting partial alias before creating any missing indexes', async () => {
    const jobs = queue.collection('conflict');
    await jobs.createIndex(
      { name: 1, type: 1 },
      { name: 'site', unique: true, partialFilterExpression: { type: 'single' } }
    );
    const before = await jobs.listIndexes().toArray();
    await assert.rejects(prepareAgendaIndexes(owner, { db: address, collection: 'conflict' }, 'ensure'), /Conflicting/);
    assert.deepEqual(await jobs.listIndexes().toArray(), before);
  });
});
