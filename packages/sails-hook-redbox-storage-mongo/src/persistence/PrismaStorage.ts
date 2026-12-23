import type { StorageOwner, StoragePorts } from './StorageProtocol';
import { PassThrough, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PersistenceError, RBValidationError, ReportingError, RecordWriteConflict, isGridQueryError } from '@researchdatabox/redbox-core';
import { RecordSchemaPersistenceError } from './recordSchemaCodec';
import { storageOperations } from './StoragePersistence';
import { PrismaStorage, StorageQueryValidationError } from './StorageProtocol';
export { PrismaStorage } from './StorageProtocol';

export async function createPrismaStorage(app: StorageOwner, ports?: StoragePorts): Promise<PrismaStorage> {
  const repository = new PrismaStorage(app, ports);
  await repository.init();
  return guardPrismaStorage(app, repository);
}

/** Apply the deployed lifecycle and safe-error boundary to the concrete owner. @internal */
export function guardPrismaStorage(app: StorageOwner, repository: PrismaStorage): PrismaStorage {
  const guarded = Object.create(repository) as PrismaStorage;
  const { admit, readQueue } = repository.storageLifetime(app);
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
    'getTombstone',
    'getLifecycleTombstones',
    'exists',
    'findHarvestRecords',
    'executeRecordCollection',
    'executeReporting',
    'findRecordsByRelation',
    'pendingSavedRevisionHooks',
    'getRecords',
    'getDeletedRecords',
  ]);
  for (const name of storageOperations) {
    // Queue pulls and preview methods own admission beyond the initial call.
    if (name === 'figshareQueueRecords' || name === 'getFigshareAdminPreviewStore') continue;
    const method = Reflect.get(repository, name);
    if (name === 'exportAllPlans') {
      // Keep the synchronous Readable contract and own paged IO until the export
      // ends or is destroyed. Returning the admission promise breaks pipeline().
      Reflect.set(guarded, name, (...args: unknown[]) => {
        const output = new PassThrough();
        const safeError = (error: unknown) =>
          error instanceof PersistenceError
            ? error
            : new PersistenceError(
                'storage-read',
                'Storage export is unavailable. Review datastore connectivity and permissions.'
              );
        void admit(async () => {
          const source: Readable & { exportSettled?: Promise<void> } =
            Reflect.apply(method, repository, args);
          const cancel = () => source.destroy();
          output.once('close', cancel);
          try {
            if (output.destroyed) return;
            // Map failures before pipeline can destroy the client stream with a backend error.
            await pipeline(async function* () {
              try {
                yield* source;
              } catch (error) {
                throw safeError(error);
              }
            }, output);
          } finally {
            output.off('close', cancel);
            source.destroy();
            await source.exportSettled;
          }
        }).catch(error => output.destroy(safeError(error)));
        return output;
      });
      continue;
    }
    // updateDatastream remains a synchronous Observable factory; its subscribed
    // form reads and individual byte operations already have their own owners.
    if (name !== 'getCapabilities' && name !== 'updateDatastream')
      Reflect.set(guarded, name, (...args: unknown[]) =>
        admit(() => Reflect.apply(method, repository, args)).catch((error: unknown) => {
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
