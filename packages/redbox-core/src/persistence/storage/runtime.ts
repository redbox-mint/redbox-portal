import type { AttachmentAuditInput } from './PrismaAttachments.js';
import type { PersistenceOwner } from '../owner.js';
import type { StorageRepositories } from './StorageRepositories.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';
import { PersistenceError } from '../errors.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';

const audits = new WeakMap<PersistenceOwner, AttachmentAuditInput>();
const group = definePersistenceGroup<StorageRepositories>(
  'storage',
  async app => {
    const { inspectStoragePersistence } = await import('./preflight.js');
    const { requirePersistenceIndex } = await import('../indexes.js');
    (await inspectStoragePersistence(app)).forEach(requirePersistenceIndex);
    const { Services: Native } = await import('./PrismaAttachments.js');
    const { prismaCounterRepository } = await import('./PrismaCounterRepository.js');
    const { prismaRecordRepository } = await import('./PrismaRecordRepository.js');
    const records = postgresqlRepositoryUrl(app, 'record')
      ? await (await import('./postgresqlRecords.js')).postgresqlRecords(app)
      : undefined;
    const counterUrl = postgresqlRepositoryUrl(app, 'counter');
    const counters = counterUrl
      ? (await import('./PostgresqlCounterRepository.js')).postgresqlCounterRepository(
          await (await import('../postgresqlRuntime.js')).postgresqlPrismaDatabase(app, counterUrl)
        )
      : prismaCounterRepository(await prismaDatabase(app, 'mongodb'));
    const attachmentUrl = postgresqlRepositoryUrl(app, 'attachment');
    const attachmentClient = attachmentUrl
      ? (await import('./PostgresqlAttachmentDocuments.js')).postgresqlAttachmentDocuments(
          await (await import('../postgresqlRuntime.js')).postgresqlPrismaDatabase(app, attachmentUrl)
        ).documents
      : await prismaDatabase(app, 'mongodb');
    const { recordRenditions } = await import('./RecordRenditions.js');
    const repository: StorageRepositories = {
      renditions: await recordRenditions(app),
      attachments: new Native.PrismaAttachmentRepository(
        attachmentClient,
        audits.get(app) ?? { log: { error: message => app.log.warn(message) } }
      ),
      counters,
      records: records
        ? {
            async find(where, options) {
              return (await records.active.list(where, options)).map(
                ({ _id, savedRevisionHookIntent: _intent, ...row }) => ({ ...row, id: _id })
              );
            },
            count: records.active.count,
          }
        : prismaRecordRepository(await prismaDatabase(app, 'redboxStorage')),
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

export async function initializeStoragePersistence(app: PersistenceOwner, audit?: AttachmentAuditInput): Promise<void> {
  if (audit) audits.set(app, audit);
  await group.initialize(app);
}
export const getStorageRepositories = group.get;
