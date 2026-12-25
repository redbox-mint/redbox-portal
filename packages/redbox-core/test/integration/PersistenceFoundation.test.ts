import type { PersistenceOwner } from '../../src/persistence/owner';
import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import { initializePersistence, mongoDatabase, cleanupPersistence } from '../../src/persistence/runtime';
import {
  inspectPersistenceIndex,
  ensurePersistenceIndex,
  requirePersistenceIndex,
} from '../../src/persistence/indexes';
import { migrationLedgerIndex as descriptor } from '../../src/persistence/migration/preflight';
import { cacheEntryIndex } from '../../src/persistence/cache/preflight';
import {
  initializeCachePersistence,
  getCacheEntryRepository,
  cleanupCachePersistence,
} from '../../src/persistence/cache/runtime';

const uri = process.env.P1_MONGO_URL;
describe('isolated standalone driver foundation', function () {
  this.timeout(30000);
  let app: PersistenceOwner;
  let raw: MongoClient;
  before(async () => {
    assert.ok(uri, 'P1_MONGO_URL is required for the isolated foundation suite');
    assert.match(uri, /^mongodb:\/\/p1_fixture:p1-only@127\.0\.0\.1:(?!27017\/)[0-9]+\/wr_p1_core\?authSource=admin$/);
    app = {
      config: {
        datastores: {
          mongodb: { url: uri, maxPoolSize: 3 },
          redboxStorage: { url: uri.replace('wr_p1_core', 'wr_p1_storage'), maxPoolSize: 3 },
        },
      },
      log: { warn() {} },
    };
    raw = await new MongoClient(uri).connect();
    assert.equal((await raw.db().command({ buildInfo: 1 })).version, '9.0.4');
    await initializePersistence(app);
  });
  after(async () => {
    try {
      if (app) await cleanupCachePersistence(app);
    } finally {
      try {
        if (app) await cleanupPersistence(app);
      } finally {
        await raw?.close();
      }
    }
  });
  it('routes two DB handles on one compatible pool without models, managers or unintended collections', async () => {
    const [core, storage, again] = await Promise.all([
      mongoDatabase(app, 'mongodb'),
      mongoDatabase(app, 'redboxStorage'),
      mongoDatabase(app, 'mongodb'),
    ]);
    assert.equal(core, again);
    assert.equal(core.databaseName, 'wr_p1_core');
    assert.equal(storage.databaseName, 'wr_p1_storage');
    const clientOf = (db: unknown) => (db as { client: MongoClient }).client;
    assert.equal(clientOf(core), clientOf(storage));
    assert.equal((await storage.listCollections().toArray()).length, 0);
    assert.equal((await core.listCollections().toArray()).length, 0);
  });
  it('inspects missing/conflicting/duplicate indexes read-only and ensures only an explicit scope', async () => {
    const db = raw.db();
    const ledger = db.collection(descriptor.collection);
    // Duplicate inspection uses Prisma's registered collections. Reuse the
    // isolated migration ledger, resetting only fixture indexes between cases.
    assert.equal((await inspectPersistenceIndex(app, descriptor)).index, 'missing');
    assert.equal(await ledger.countDocuments(), 0);
    assert.deepEqual(await db.listCollections().toArray(), []);
    assert.equal((await ensurePersistenceIndex(app, descriptor)).index, 'ready');
    assert.equal((await ensurePersistenceIndex(app, descriptor)).index, 'ready');
    assert.deepEqual((await ledger.indexes()).map(index => index.name), ['_id_', descriptor.name]);
    await ledger.dropIndex(descriptor.name);

    for (const [scenario, options] of [
      ['nonunique', {}],
      ['sparse', { unique: true, sparse: true }],
      ['partial', { unique: true, partialFilterExpression: { name: { $type: 'string' } } }],
      ['ttl', { unique: true, expireAfterSeconds: 0 }],
      ['collation', { unique: true, collation: { locale: 'en' } }],
    ] as const) {
      await ledger.createIndex({ name: 1 }, { name: descriptor.name, ...options });
      const before = await ledger.indexes();
      assert.equal((await inspectPersistenceIndex(app, descriptor)).index, 'conflicting', scenario);
      await assert.rejects(ensurePersistenceIndex(app, descriptor), { code: 'index-readiness' });
      assert.deepEqual(await ledger.indexes(), before, scenario);
      await ledger.dropIndex(descriptor.name);
    }
    await ledger.insertMany([{ name: 'same' }, { name: 'same' }]);
    const report = await inspectPersistenceIndex(app, descriptor);
    assert.equal(report.duplicateKeyGroups, 1);
    assert.throws(() => requirePersistenceIndex(report), { code: 'index-readiness' });
    await assert.rejects(ensurePersistenceIndex(app, descriptor), { code: 'index-readiness' });
    assert.equal(await ledger.countDocuments(), 2);
    assert.deepEqual((await ledger.indexes()).map(index => index.name), ['_id_']);

    const appConfig = { ...descriptor, collection: 'appconfig', name: 'config_key', keys: { configKey: 1 as const }, unique: false };
    const configs = db.collection(appConfig.collection);
    await configs.insertMany([{ configKey: 'same' }, { configKey: 'same' }]);
    assert.equal((await ensurePersistenceIndex(app, appConfig)).index, 'ready');
    assert.equal(await configs.countDocuments(), 2);
    assert.deepEqual((await configs.indexes()).map(index => index.name), ['_id_', appConfig.name]);
    assert.deepEqual((await db.listCollections().toArray()).map(row => row.name).sort(), ['appconfig', 'migration']);
    assert.deepEqual(await raw.db('wr_p1_storage').listCollections().toArray(), []);
  });
  it('starts Prisma cache without model registration, refuses missing index and restarts without rewrite', async () => {
    await assert.rejects(initializeCachePersistence(app), { code: 'missing-index', message: /index is missing/ });
    assert.deepEqual(await raw.db().listCollections({ name: 'cacheentry' }).toArray(), []);
    await initializePersistence(app);
    await ensurePersistenceIndex(app, cacheEntryIndex);
    await initializeCachePersistence(app);
    const repository = getCacheEntryRepository(app);
    await repository.create({ name: 'driver', data: { nested: [false, 0, null] }, ts_added: 42 });
    const before = await raw.db().collection('cacheentry').findOne({ name: 'driver' });
    await cleanupCachePersistence(app);
    await cleanupPersistence(app);
    await assert.rejects(repository.findByName('driver'), {
      code: 'lifecycle',
      message: /Resolve the active cache repository/,
    });
    await initializeCachePersistence(app);
    const restarted = getCacheEntryRepository(app);
    assert.notEqual(restarted, repository);
    await assert.rejects(repository.findByName('driver'), {
      code: 'lifecycle',
      message: /Resolve the active cache repository/,
    });
    assert.deepEqual((await restarted.findByName('driver'))?.data, { nested: [false, 0, null] });
    assert.deepEqual(await raw.db().collection('cacheentry').findOne({ name: 'driver' }), before);
  });
});
