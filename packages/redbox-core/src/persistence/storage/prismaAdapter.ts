import { createRequire } from 'node:module';
import { coreModuleUrl } from '../../utilities/modulePaths.mjs';
import type { MongoFilterExpr } from '@prisma/orm-mongo/query-ast';
import type { FieldOperation } from '@prisma/orm-mongo/orm';
import type { StoragePrismaClient } from '../prisma/client.js';
import type { PersistenceOwner } from '../owner.js';

const loadStorageModule = createRequire(new URL('persistence/storage/prismaAdapter.js', coreModuleUrl));

export { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';

export async function executeRecordCollection(
  app: PersistenceOwner,
  request: import('../../record-graphql/grid-types.js').GridStorageRequest
) {
  return (await import('./recordCollection.js')).executeRecordCollection(app, request);
}

/** First-party storage hook shares the application-owned PostgreSQL client. @internal */
export async function postgresqlRecords(app: PersistenceOwner) {
  return (await import('./postgresqlRecords.js')).postgresqlRecords(app);
}

export async function inspectPostgresqlRecords(app: PersistenceOwner) {
  return (await import('./postgresqlRecords.js')).inspectPostgresqlRecords(app);
}

export async function postgresqlRecordMetadata(app: PersistenceOwner) {
  return (await import('./postgresqlRecordMetadata.js')).postgresqlRecordMetadata(app);
}

export async function inspectPostgresqlRecordMetadata(app: PersistenceOwner) {
  return (await import('./postgresqlRecordMetadata.js')).inspectPostgresqlRecordMetadata(app);
}

export async function postgresqlRecordRevisionBatches(app: PersistenceOwner, url: string) {
  return (await import('./postgresqlRecords.js')).postgresqlRecordRevisionBatches(app, url);
}

/** Lazy first-party adapter seam; importing core never loads the Prisma engine. @internal */
export function prismaModelFilter(
  ...args: Parameters<typeof import('../prisma/modelFilter.js').prismaModelFilter>
): MongoFilterExpr {
  const model: typeof import('../prisma/modelFilter.js') = loadStorageModule('../prisma/modelFilter');
  return model.prismaModelFilter(...args);
}
/** Catalog inspection is acquired only after persistence initialization. @internal */
export function persistenceCollections(
  ...args: Parameters<typeof import('../prisma/catalog.js').persistenceCollections>
): ReturnType<typeof import('../prisma/catalog.js').persistenceCollections> {
  const catalog: typeof import('../prisma/catalog.js') = loadStorageModule('../prisma/catalog');
  return catalog.persistenceCollections(...args);
}
/** Scoped index inspection for concrete hook adapters. @internal */
export function persistenceCollectionIndexes(
  ...args: Parameters<typeof import('../prisma/catalog.js').persistenceCollectionIndexes>
) {
  const catalog: typeof import('../prisma/catalog.js') = loadStorageModule('../prisma/catalog');
  return catalog.persistenceCollectionIndexes(...args);
}
/** Wrapper-only maintenance factory; does not acquire clients on import. @internal */
export function prismaRecordRevisionBatches(client: StoragePrismaClient) {
  const revisions: typeof import('./PrismaRecordRevisionMaintenance.js') = loadStorageModule(
    './PrismaRecordRevisionMaintenance'
  );
  return revisions.prismaRecordRevisionBatches(client);
}

/** Model field operations for the first-party record protocol; no native pipeline support. @internal */
export function prismaRecordFieldOperations(
  ...args: Parameters<typeof import('../prisma/recordOperations.js').prismaRecordFieldOperations>
): FieldOperation[] {
  const records: typeof import('../prisma/recordOperations.js') = loadStorageModule('../prisma/recordOperations');
  return records.prismaRecordFieldOperations(...args);
}

/** Preserve native serialization for supplied record values. @internal */
export function prismaRecordValues(
  ...args: Parameters<typeof import('../prisma/recordOperations.js').prismaRecordValues>
) {
  const records: typeof import('../prisma/recordOperations.js') = loadStorageModule('../prisma/recordOperations');
  return records.prismaRecordValues(...args);
}

/** Presence-preserving lifecycle read/removal through public typed Prisma plans. @internal */
export function prismaRecordSnapshot(
  ...args: Parameters<typeof import('../prisma/recordOperations.js').prismaRecordSnapshot>
) {
  const records: typeof import('../prisma/recordOperations.js') = loadStorageModule('../prisma/recordOperations');
  return records.prismaRecordSnapshot(...args);
}
