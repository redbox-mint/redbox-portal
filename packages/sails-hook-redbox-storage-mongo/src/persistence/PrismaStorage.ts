import { queueReader } from './FigshareStorage';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PersistenceError, persistenceOperation, RBValidationError, ReportingError, RecordWriteConflict, isGridQueryError } from '@researchdatabox/redbox-core';
import { RecordSchemaPersistenceError } from './recordSchemaCodec';
import { storageOperations } from './StoragePersistence';
import { PrismaStorage, StorageQueryValidationError } from './StorageProtocol';
export { PrismaStorage } from './StorageProtocol';

export async function createPrismaStorage(app: Sails.Application): Promise<PrismaStorage> {
  const repository = new PrismaStorage(app);
  await repository.init();
  return guardPrismaStorage(app, repository);
}

/** Apply the deployed lifecycle and safe-error boundary to the concrete owner. @internal */
export function guardPrismaStorage(app: Sails.Application, repository: PrismaStorage): PrismaStorage {
  const guarded = Object.create(repository) as PrismaStorage;
  const readQueue = queueReader(app);
  guarded.figshareQueueRecords = request => readQueue(() => repository.figshareQueueRecords(request));
  const reads = new Set([
    'findFigshareArticleRecords',
    'hasFigshareArticleReference',
    'scanFigshareRecords',
    'getRecordSchemaArtifact',
    'listRecordSchemaArtifacts',
    'listRecordSchemaReferences',
    'getRecordAudit',
    'getIntegrationAudit',
    'countIntegrationAudit',
    'getMeta',
    'getDeletedRecordMeta',
    'exists',
    'findHarvestRecords',
    'executeRecordCollection',
    'executeReporting',
    'findRecordsByRelation',
    'pendingSavedRevisionHooks',
    'getRecords',
    'getDeletedRecords',
  ]);
  for (const name of storageOperations.filter(name => name !== 'init')) {
    // Queue pulls and preview methods own admission beyond the initial call.
    if (name === 'figshareQueueRecords' || name === 'getFigshareAdminPreviewStore') continue;
    const method = Reflect.get(repository, name);
    if (name === 'exportAllPlans') {
      // Keep the synchronous Readable contract and own paged IO until the export
      // ends or is destroyed. Returning the admission promise breaks pipeline().
      Reflect.set(guarded, name, (...args: unknown[]) => {
        const output = new PassThrough();
        void persistenceOperation(app, async () => {
          await pipeline(Reflect.apply(method, repository, args), output);
        }).catch(error =>
          output.destroy(
            error instanceof PersistenceError
              ? error
              : new PersistenceError(
                  'storage-read',
                  'Storage export is unavailable. Review datastore connectivity and permissions.'
                )
          )
        );
        return output;
      });
      continue;
    }
    // updateDatastream remains a synchronous Observable factory; its subscribed
    // form reads and individual byte operations already have their own owners.
    if (name !== 'getCapabilities' && name !== 'updateDatastream')
      Reflect.set(guarded, name, (...args: unknown[]) =>
        persistenceOperation(app, () => Reflect.apply(method, repository, args)).catch((error: unknown) => {
          if (
            error instanceof PersistenceError ||
            error instanceof RecordSchemaPersistenceError ||
            error instanceof RecordWriteConflict ||
            error instanceof StorageQueryValidationError ||
            error instanceof ReportingError ||
            (name === 'executeRecordCollection' && isGridQueryError(error)) ||
            error instanceof RBValidationError
          )
            throw error;
          if (reads.has(name))
            throw new PersistenceError(
              'storage-read',
              'Storage read is unavailable. Review datastore connectivity and permissions.'
            );
          throw new PersistenceError(
            'storage-unknown',
            'Storage operation failed. A dispatched write may have applied; reconcile before retrying.'
          );
        })
      );
  }
  return guarded;
}
