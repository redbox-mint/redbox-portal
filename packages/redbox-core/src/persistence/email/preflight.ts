import type { PersistenceIndex } from '../indexes';
import { persistenceIndexPreflight } from '../indexPreflight';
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
  collections: { mongodb: [...emailIndexes.map(index => index.collection), 'emailtemplatedraftrevision'] },
  indexes: emailIndexes,
});
export const inspectEmailPersistence = preflight.inspect;
export const ensureEmailPersistenceIndexes = preflight.ensure;
