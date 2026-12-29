import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { current } = require('../../helpers/portalFixture.cjs');
import { ensurePersistenceIndex, inspectPersistenceIndex, mongoDatabase } from '@researchdatabox/redbox-core/extensions/storage';
import { storageIndexes } from '@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/preflight.js';

describe('Configured native indexes in the loaded portal', () => {
  it('creates TTL and hidden options through maintenance and reports existing-index drift', async () => {
    const collection = 'index_options_' + randomUUID().replaceAll('-', '');
    const configured = storageIndexes({
      config: {
        storage: {
          mongodb: {
            indices: [
              {
                key: { expires: 1 },
                name: 'institution-expiry',
                expireAfterSeconds: 60,
                hidden: true,
                sparse: true,
              },
            ],
          },
        },
      },
    } as unknown as Parameters<typeof storageIndexes>[0]).find(index => index.name === 'institution-expiry')!;
    const descriptor = { ...configured, collection };
    const database = await mongoDatabase(current().owner, 'redboxStorage');
    try {
      assert.equal((await ensurePersistenceIndex(current().owner, descriptor)).index, 'ready');
      const actual = (await database.collection(collection).listIndexes().toArray()).find(
        index => index.name === descriptor.name
      )!;
      assert.equal(actual.expireAfterSeconds, 60);
      assert.equal(actual.hidden, true);
      const changed = { ...descriptor, expireAfterSeconds: 120 };
      assert.equal((await inspectPersistenceIndex(current().owner, changed)).index, 'conflicting');
      await assert.rejects(ensurePersistenceIndex(current().owner, changed), /Required persistence index/);
    } finally {
      await database.collection(collection).drop();
    }
  });
});
