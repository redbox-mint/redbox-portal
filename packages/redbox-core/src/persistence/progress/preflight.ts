import { persistenceIndexPreflight } from '../indexPreflight.js';
import type { PersistenceIndex } from '../indexes.js';
import { progressFields } from './physical.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { requirePersistenceIndex } from '../indexes.js';

export const progressIndexes: readonly PersistenceIndex[] = [];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: Object.keys(progressFields) },
  indexes: progressIndexes,
});
export async function inspectProgressPersistence(app: PersistenceOwner) {
  const url = postgresqlRepositoryUrl(app, 'progress');
  if (!url) return preflight.inspect(app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  return inspectPostgresqlModelIndexes(
    app,
    url,
    Object.keys(progressFields).map(collection => ({ collection }))
  );
}
export async function ensureProgressPersistenceIndexes(app: PersistenceOwner) {
  if (!postgresqlRepositoryUrl(app, 'progress')) return preflight.ensure(app);
  const reports = await inspectProgressPersistence(app);
  reports.forEach(requirePersistenceIndex);
  return reports;
}
