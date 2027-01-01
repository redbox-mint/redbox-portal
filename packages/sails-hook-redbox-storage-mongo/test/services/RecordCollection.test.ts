import assert from 'node:assert/strict';
import {
  cleanupPersistence,
  initializePersistence,
  type GridStorageRequest,
} from '@researchdatabox/redbox-core/extensions/storage';
import { createMongoStorageModule } from '../../src/extension.js';
import { storageFixture } from '../helpers/storageFixture.js';

describe('Prisma storage record collection hook', () => {
  it('preserves grid failures and refuses reads after shutdown', async function () {
    // Initializing the provider loads its modules on first use. The grid deadline stays at zero.
    this.timeout(15000);
    const owner = { config: {}, log: { warn() {} } };
    const { storage } = createMongoStorageModule({ owner, collaborators: storageFixture() });
    const request: GridStorageRequest = {
      caller: {
        brand: { id: 'brand', name: 'default', css: '', roles: [] },
        user: { username: 'viewer' },
        portal: 'rdmp',
        roles: [],
      },
      contracts: [],
      query: { recordType: 'test' },
      deadline: 0,
    };
    await initializePersistence(owner);
    try {
      await assert.rejects(storage.executeRecordCollection(request), { extensions: { code: 'QUERY_TIMEOUT' } });
    } finally {
      await cleanupPersistence(owner);
    }
    await assert.rejects(storage.executeRecordCollection(request), { code: 'lifecycle' });
  });
});
