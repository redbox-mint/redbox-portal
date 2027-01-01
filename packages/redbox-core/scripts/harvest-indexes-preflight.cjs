#!/usr/bin/env node
const { default: ConnectionString } = require('mongodb-connection-string-url');

async function main() {
  const { HARVEST_MONGO_URL: uri, HARVEST_MONGO_DATABASE: database } = process.env;
  if (!uri || !database) {
    console.error('Set HARVEST_MONGO_URL and HARVEST_MONGO_DATABASE to the portal datastore.');
    process.exitCode = 1;
    return;
  }
  const { initializePersistence, cleanupPersistence, inspectHarvestPersistence } =
    await import('../dist/persistence/runtime.js');
  const connection = new ConnectionString(uri);
  connection.pathname = '/' + encodeURIComponent(database);
  const app = { config: { datastores: { mongodb: { url: connection.toString() } } }, log: { warn() {} } };
  try {
    await initializePersistence(app);
    const reports = await inspectHarvestPersistence(app);
    for (const report of reports) {
      if (report.index === 'conflicting' || report.duplicateKeyGroups) {
        console.error(
          `${report.collection}: ${report.name} (${report.index}, ${report.duplicateKeyGroups ?? 0} duplicate groups)`
        );
        process.exitCode = 1;
      }
    }
    if (!process.exitCode)
      console.log('Harvest index preflight passed. No duplicate keys or conflicting index options found.');
  } finally {
    await cleanupPersistence(app);
  }
}

main().catch(() => {
  console.error('Harvest index preflight failed. Check the build, connectivity, database and permissions.');
  process.exitCode = 1;
});
