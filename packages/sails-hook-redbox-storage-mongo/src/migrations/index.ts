import { recordRevisionBackfillMigration, type StorageMigration } from './recordRevisionBackfill';

export * from './recordRevisionBackfill';

export const MigrationExports: StorageMigration[] = [recordRevisionBackfillMigration];

/** Synchronous registry consumed by the generated ReDBox migration shim. */
export function registerRedboxMigrations(): StorageMigration[] {
  return MigrationExports;
}
