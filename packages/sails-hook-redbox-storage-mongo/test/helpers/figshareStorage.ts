import {
  initializePersistence,
  ensureFigsharePersistenceIndexes,
  cleanupPersistence,
} from '@researchdatabox/redbox-core';
import { createPrismaStorage } from '../../src/persistence/PrismaStorage';
import { ensurePrismaStagedStorageIndexes } from '../../src/persistence/preflight';

export async function figshareApp(database: string, sync = database) {
  const datastore = (name: string) => ({
    adapter: 'sails-mongo',
    url: new URL('/' + name, process.env.MONGO_TEST_URL).toString(),
    monitorCommands: true,
  });
  const app = {
    ...sails,
    config: { ...sails.config, datastores: { redboxStorage: datastore(database), mongodb: datastore(sync) } },
  } as Sails.Application;
  await initializePersistence(app);
  return app;
}

export async function figshareStorage(database: string, sync = database) {
  const app = await figshareApp(database, sync);
  try {
    await ensurePrismaStagedStorageIndexes(app);
    await ensureFigsharePersistenceIndexes(app);
    const service = await createPrismaStorage(app);
    return { service, app, close: () => cleanupPersistence(app) };
  } catch (error) {
    await cleanupPersistence(app);
    throw error;
  }
}
