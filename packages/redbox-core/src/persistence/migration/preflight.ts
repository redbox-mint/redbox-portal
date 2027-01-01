import type { PersistenceOwner } from '../owner.js';
import { persistenceIndexPreflight } from '../indexPreflight.js';
import type { PersistenceIndex } from '../indexes.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';

export const migrationLedgerIndex: PersistenceIndex = {
  datastore: 'mongodb',
  collection: 'migration',
  name: 'migration_name_unique',
  keys: { name: 1 },
  unique: true,
};
const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['migration'] },
  indexes: [migrationLedgerIndex],
});
async function migrationIndex(app: PersistenceOwner, ensure: boolean) {
  const url = postgresqlRepositoryUrl(app, 'migration');
  if (!url) return (await (ensure ? preflight.ensure(app) : preflight.inspect(app)))[0];
  const { inspectPostgresqlNameIndex } = await import('../prisma/postgresqlIndexes.js');
  return inspectPostgresqlNameIndex(app, url, 'migration', ensure);
}

export const inspectMigrationPersistence = (app: PersistenceOwner) => migrationIndex(app, false);
export const ensureMigrationPersistenceIndex = (app: PersistenceOwner) => migrationIndex(app, true);
