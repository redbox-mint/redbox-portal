import type { PersistenceOwner } from '../owner.js';
import { requirePersistenceIndex } from '../indexes.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { persistenceIndexPreflight } from '../indexPreflight.js';
import type { PersistenceIndex } from '../indexes.js';

const collections = [
  'emailtemplate',
  'emailtemplatedraft',
  'emailtemplatedraftrevision',
  'emailtemplatehistory',
  'emailtemplatelifecyclehead',
  'emailtemplatereconciliation',
];
export const emailIndexes: readonly PersistenceIndex[] = [
  {
    datastore: 'mongodb',
    collection: 'emailtemplate',
    name: 'brandId_1_templateId_1',
    keys: { brandId: 1, templateId: 1 },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'emailtemplatedraft',
    name: 'brandId_1_templateId_1',
    keys: { brandId: 1, templateId: 1 },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'emailtemplatehistory',
    name: 'brandId_1_templateId_1_version_1',
    keys: { brandId: 1, templateId: 1, version: 1 },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'emailtemplatelifecyclehead',
    name: 'brandId_1_templateId_1',
    keys: { brandId: 1, templateId: 1 },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'emailtemplatereconciliation',
    name: 'brandId_1_templateId_1_version_1',
    keys: { brandId: 1, templateId: 1, version: 1 },
    unique: true,
  },
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: collections },
  indexes: emailIndexes,
});
async function inspect(app: PersistenceOwner, mode: 'inspect' | 'ensure') {
  const url = postgresqlRepositoryUrl(app, 'emailTemplates');
  if (!url) return preflight[mode](app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const reports = await inspectPostgresqlModelIndexes(
    app,
    url,
    collections.map(collection => ({ collection })),
    emailIndexes.filter(index => index.unique)
  );
  if (mode === 'ensure') reports.forEach(requirePersistenceIndex);
  return reports;
}
export const inspectEmailPersistence = (app: PersistenceOwner) => inspect(app, 'inspect');
export const ensureEmailPersistenceIndexes = (app: PersistenceOwner) => inspect(app, 'ensure');
