import type { ApplicationModule } from '@researchdatabox/redbox-core/application';
import type { RedboxExtensionV2 } from '@researchdatabox/redbox-core/extensions';
import type { PersistenceOwner } from '@researchdatabox/redbox-core/extensions/storage';
import { PrismaStorage } from './persistence/StorageProtocol.js';
import { guardPrismaStorage } from './persistence/guardPrismaStorage.js';
import type { StorageCollaborators } from './collaborators.js';
import { storage } from './config/storage.js';
import { record } from './config/record.js';
import { recordRevisionMaintenance } from './persistence/RecordRevisionMaintenance.js';
import { RECORD_REVISION_BACKFILL_MIGRATION_NAME } from './persistence/recordRevisionBackfill.js';

export interface MongoStorageInputs {
  readonly owner: PersistenceOwner;
  readonly collaborators: StorageCollaborators;
}
export interface MongoStorageModule extends ApplicationModule {
  readonly storage: PrismaStorage;
}
export function createMongoStorageModule(input: MongoStorageInputs): MongoStorageModule {
  const repository = new PrismaStorage(input.owner, input.collaborators);
  return {
    storage: guardPrismaStorage(input.owner, repository),
    initialize: () => repository.init(),
    // GridFS and Prisma are owned by the existing native/persistence resource registry.
    close: async () => {},
  };
}
export function registerRedboxExtension(): RedboxExtensionV2 {
  return {
    apiVersion: 2,
    // Prisma index descriptors belong to explicit preflight; the legacy Mongo
    // config DSL remains with the comparison entrypoint.
    config: { storage: { serviceName: storage.serviceName }, record },
    modules: [{ name: 'storage', create: createMongoStorageModule }],
    migrations: [
      {
        name: RECORD_REVISION_BACKFILL_MIGRATION_NAME,
        requires: ['storage'],
        run: async (input: { owner: PersistenceOwner & { log: Pick<Console, 'warn' | 'info' | 'error'> } }) => {
          await recordRevisionMaintenance(input.owner).backfill();
        },
      },
    ],
  };
}

export { inspectPrismaStagedStorage, ensurePrismaStagedStorageIndexes } from './persistence/preflight.js';

export { recordRevisionMaintenance, type RecordRevisionMaintenance } from './persistence/RecordRevisionMaintenance.js';
