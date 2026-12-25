import { storagePorts, storageOwner, storageDoubles } from './storagePorts';
import {
  initializePersistence,
  ensureFigsharePersistenceIndexes,
  cleanupPersistence,
} from '@researchdatabox/redbox-core';
import { createPrismaStorage } from '../../src/persistence/PrismaStorage';
import { ensurePrismaStagedStorageIndexes } from '../../src/persistence/preflight';

export async function figshareApp(database: string, sync = database) {
  const datastore = (name: string) => ({
    url: new URL('/' + name, process.env.MONGO_TEST_URL).toString(),
    monitorCommands: true,
  });
  const app = storageOwner({ redboxStorage: datastore(database), mongodb: datastore(sync) });
  try {
    await initializePersistence(app);
    return app;
  } catch (error) {
    await cleanupPersistence(app);
    throw error;
  }
}

export async function figshareStorage(database: string, sync = database, doubles = storageDoubles()) {
  const app = await figshareApp(database, sync);
  try {
    await ensurePrismaStagedStorageIndexes(app);
    await ensureFigsharePersistenceIndexes(app);
    const service = await createPrismaStorage(app, storagePorts(app, doubles));
    return { service, app, close: () => cleanupPersistence(app) };
  } catch (error) {
    await cleanupPersistence(app);
    throw error;
  }
}
