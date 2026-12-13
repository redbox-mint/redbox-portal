import { persistenceIndexPreflight } from '../indexPreflight';

const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['recordrenditionjob'] },
  indexes: [
    {
      datastore: 'mongodb', collection: 'recordrenditionjob', name: 'brandId_1_oid_1_rendition_1_revision_1',
      keys: { brandId: 1, oid: 1, rendition: 1, revision: 1 }, unique: true,
    },
    {
      datastore: 'mongodb', collection: 'recordrenditionjob', name: 'leaseUntil_1_rendition_1',
      keys: { leaseUntil: 1, rendition: 1 }, partialFilter: { leaseUntil: { $exists: true } },
    },
  ],
});
export const inspectRenditionJobPersistence = preflight.inspect;
export const ensureRenditionJobPersistenceIndexes = preflight.ensure;
