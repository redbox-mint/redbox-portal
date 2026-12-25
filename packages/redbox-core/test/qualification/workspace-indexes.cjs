// The storage hook still imports the legacy host. Exit before the standalone worker starts.
const assert = require('node:assert/strict');
const { nothingLogger: log } = require('@researchdatabox/sails-ng-common');
const { cleanupPersistence, persistenceStatus } = require('../../dist/persistence/runtime');
const { prepareSelectedPersistenceIndexes } = require('../../dist/persistence/maintenance');

async function prepare() {
  assert.equal(process.version, 'v26.14.0');
  const url = process.env.SR_WORKSPACE_MONGO_URL;
  assert(url);
  assert.equal(new URL(url).pathname, '/sr_p7_workspace');
  assert(['127.0.0.1', '[::1]', 'localhost'].includes(new URL(url).hostname));
  const storage = require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/preflight');
  const owner = { config: { datastores: { mongodb: { url }, redboxStorage: { url } } }, log };
  try {
    assert.equal((await prepareSelectedPersistenceIndexes(owner, 'ensure', { storage })).ready, true);
    assert.equal(owner.config.beforeShutdown, undefined);
  } finally {
    await cleanupPersistence(owner);
  }
  assert.equal(persistenceStatus(owner).pools, 0);
}
prepare().catch(() => {
  console.error('Workspace index preparation failed');
  process.exitCode = 1;
});
