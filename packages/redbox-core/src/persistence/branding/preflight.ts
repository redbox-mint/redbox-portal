import { persistenceIndexPreflight } from '../indexPreflight.js';
import { brandingIndexes } from './indexDescriptors.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { requirePersistenceIndex } from '../indexes.js';
export { brandingIndexes } from './indexDescriptors.js';

const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['brandingconfig'], redboxStorage: ['brandingconfighistory'] },
  indexes: brandingIndexes,
  alternative: index => ({ ...index, unique: true, sparse: false }),
});
export async function inspectBrandingPersistence(app: PersistenceOwner) {
  const url = postgresqlRepositoryUrl(app, 'branding');
  if (!url) return preflight.inspect(app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  return inspectPostgresqlModelIndexes(app, url, [
    { collection: 'brandingconfig' },
    { collection: 'brandingconfighistory' },
  ]);
}
export async function ensureBrandingPersistenceIndexes(app: PersistenceOwner) {
  if (!postgresqlRepositoryUrl(app, 'branding')) return preflight.ensure(app);
  const reports = await inspectBrandingPersistence(app);
  reports.forEach(requirePersistenceIndex);
  return reports;
}
