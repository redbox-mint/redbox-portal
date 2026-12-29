import type { StorageService } from '../../src/StorageService';
import type { PersistenceOwner } from '../../src/persistence/owner';
import type { RecordTypes } from '../../src/recordTypes';
import type { Forms } from '../../src/forms/Forms';
import { Services as Disks } from '../../src/storage/StorageManager';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
interface StorageAdapter {

  createPrismaStorage(owner: PersistenceOwner, collaborators: {
      log: typeof nothingLogger;
      recordTypes: Pick<RecordTypes, 'get'>;
      forms: Pick<Forms, 'getFormByName'>;
      disks: Pick<Disks.StorageManager, 'disk' | 'stagingDisk'>;
      translate(key: string): string;
      readonly exportMaxRecords: number;
    }): Promise<StorageService>;
  ensurePrismaStagedStorageIndexes(owner: PersistenceOwner): Promise<unknown>;
}
const { createPrismaStorage }: Pick<StorageAdapter, 'createPrismaStorage'> =
  require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/PrismaStorage');
const { ensurePrismaStagedStorageIndexes }: Pick<StorageAdapter, 'ensurePrismaStagedStorageIndexes'> =
  require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/preflight');
export { createPrismaStorage, ensurePrismaStagedStorageIndexes };
