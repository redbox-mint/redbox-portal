import { persistenceIndexPreflight } from '../indexPreflight.js';
import type { PersistenceIndex } from '../indexes.js';
import { referenceFields, keyedReferences } from './physical.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { requirePersistenceIndex, type PersistenceIndexInspection } from '../indexes.js';

export const referenceIndexes: readonly PersistenceIndex[] = keyedReferences.map(collection => ({
  datastore: 'mongodb',
  collection,
  name: `${collection}_key_unique`,
  keys: { key: 1 },
  unique: true,
}));
const preflight = persistenceIndexPreflight({
  collections: { mongodb: Object.keys(referenceFields) },
  indexes: referenceIndexes,
});

export async function inspectReferencePersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const url = postgresqlRepositoryUrl(app, 'reference');
  if (!url) return preflight.inspect(app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  return inspectPostgresqlModelIndexes(
    app,
    url,
    Object.keys(referenceFields).map(collection => ({
      collection,
      ...(keyedReferences.some(name => name === collection) ? { key: 'key' } : {}),
    }))
  );
}

export async function ensureReferencePersistenceIndexes(app: PersistenceOwner) {
  if (!postgresqlRepositoryUrl(app, 'reference')) return preflight.ensure(app);
  const reports = await inspectReferencePersistence(app);
  reports.forEach(requirePersistenceIndex);
  return reports;
}
