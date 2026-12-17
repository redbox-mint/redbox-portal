import type { AttachmentAuditInput } from './PrismaAttachments';
import type { PersistenceOwner } from '../owner';
import type { StorageRepositories } from './StorageRepositories';
import { definePersistenceGroup } from '../groupRuntime';
import { prismaDatabase } from '../runtime';
import { PersistenceError } from '../errors';
import type { CorePrismaClient } from '../prisma/client';

function storageGroup(createAttachments: (client: CorePrismaClient) => StorageRepositories['attachments']) {
  return definePersistenceGroup<StorageRepositories, PersistenceOwner>(
    'storage',
    async app => {
      const { inspectStoragePersistence } = require('./preflight') as typeof import('./preflight');
      const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
      (await inspectStoragePersistence(app)).forEach(requirePersistenceIndex);
      const { prismaCounterRepository } =
        require('./PrismaCounterRepository') as typeof import('./PrismaCounterRepository');
      const { prismaRecordRepository } =
        require('./PrismaRecordRepository') as typeof import('./PrismaRecordRepository');
      const repository: StorageRepositories = {
        attachments: createAttachments(await prismaDatabase(app, 'mongodb')),
        counters: prismaCounterRepository(await prismaDatabase(app, 'mongodb')),
        records: prismaRecordRepository(await prismaDatabase(app, 'redboxStorage')),
      };
      return repository;
    },
    (error, name) => {
      if (error instanceof PersistenceError) throw error;
      if (
        [
          'find',
          'count',
          'findByOid',
          'findUnresolvedByOid',
          'findUnresolvedByStagingFileId',
          'findOneByStorageKey',
          'hasCleanupClaim',
        ].includes(name)
      )
        throw new PersistenceError(
          'storage-read',
          'Storage read is unavailable. Review datastore connectivity and permissions.'
        );
      throw new PersistenceError(
        'storage-unknown',
        'Staged attachment operation failed with an unknown outcome. Reconcile its journal before retrying.'
      );
    }
  );
}

export function initializeOwnedStoragePersistence(owner: PersistenceOwner, audit?: AttachmentAuditInput) {
  // Only the admitted starter's factory runs. Peers share its binding until cleanup.
  return storageGroup(client => {
    const { Services }: typeof import('./PrismaAttachments') = require('./PrismaAttachments');
    return new Services.PrismaAttachmentRepository(
      client,
      audit ?? { log: { error: message => owner.log.warn(message) } }
    );
  }).initializeOwned(owner);
}

const group = storageGroup(client => {
  const { Services }: typeof import('./PrismaAttachmentRepository') = require('./PrismaAttachmentRepository');
  return new Services.PrismaAttachmentRepository(client);
});
export const initializeStoragePersistence = group.initialize;
export const getStorageRepositories = group.get;
