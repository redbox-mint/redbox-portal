import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { getCacheEntryRepository, initializeCachePersistence } from '../../src/persistence/cache/runtime';
import { prepareSelectedPersistenceIndexes } from '../../src/persistence/maintenance';
import { cleanupPersistence, initializePersistence, mongoDatabase } from '../../src/persistence/runtime';
import { createMockSails } from '../services/testHelper';

const mongoUrl = process.env.MONGO_TEST_URL;

(mongoUrl ? describe : describe.skip)('Cache claim upgrade against MongoDB', function () {
  this.timeout(30000);

  it('blocks duplicate names, retains live tickets and fences concurrent consumers and owners', async () => {
    const suffix = randomUUID();
    const app = createMockSails({
      config: {
        datastores: {
          mongodb: { url: `${mongoUrl}/claims-${suffix}` },
          redboxStorage: { url: `${mongoUrl}/storage-${suffix}` },
        },
      },
    });
    await initializePersistence(app);
    try {
      const db = await mongoDatabase(app, 'mongodb');
      const storage = await mongoDatabase(app, 'redboxStorage');
      try {
        const entries = db.collection('cacheentry');
        await entries.createIndex({ name: 1 }, {
          name: 'lookup_claim_name_unique',
          unique: true,
          partialFilterExpression: {
            $or: [
              { name: { $gte: 'figshare-vocabulary-sync:', $lt: 'figshare-vocabulary-sync;' } },
              { name: { $gte: 'party-import:', $lt: 'party-import;' } },
            ],
          },
        });
        await entries.insertMany([
          { name: 'duplicate', ts_added: 1 },
          { name: 'duplicate', ts_added: 2 },
          { name: 'party-import:ticket', data: { hash: 'token' }, ts_added: 1 },
        ]);
        const blocked = await prepareSelectedPersistenceIndexes(app, 'ensure');
        assert.equal(blocked.ready, false);
        assert.equal(blocked.groups.find(group => group.group === 'cache')?.duplicateKeyGroups, 1);
        assert.equal(await entries.countDocuments(), 3);
        await entries.deleteOne({ name: 'duplicate', ts_added: 1 });
        assert.equal((await prepareSelectedPersistenceIndexes(app, 'ensure')).ready, true);
        await initializeCachePersistence(app);
        const cache = getCacheEntryRepository(app);
        assert.equal(await cache.consumePartyTicket('ticket', 'wrong'), false);
        const attempts = await Promise.all(Array.from({ length: 12 }, () => cache.consumePartyTicket('ticket', 'token')));
        assert.equal(attempts.filter(Boolean).length, 1);

        const name = 'figshare-vocabulary-sync:b:public:100';
        const claims = await Promise.allSettled(Array.from({ length: 10 }, () =>
          cache.create({ name, ts_added: Date.now(), data: { owner: 'worker', brandId: 'b' } })
        ));
        assert.equal(claims.filter(result => result.status === 'fulfilled').length, 1);
        for (const result of claims) {
          if (result.status === 'rejected') assert.equal(result.reason.code, 'duplicate-cache-entry');
        }
        await cache.releaseSourceClaim(name, 'other', 'b');
        await assert.rejects(cache.releaseSourceClaim(name, 'worker', 'other'), /Invalid claim name/);
        assert.ok(await cache.findByName(name));
        await cache.releaseSourceClaim(name, 'worker', 'b');
        assert.equal(await cache.findByName(name), null);
      } finally {
        await Promise.all([db.dropDatabase(), storage.dropDatabase()]);
      }
    } finally {
      await cleanupPersistence(app);
    }
  });
});
