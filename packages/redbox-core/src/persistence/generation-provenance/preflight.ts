import { persistenceIndexPreflight } from '../indexPreflight';
import { persistenceCollectionIndexes } from '../prisma/catalog';
import type { PersistenceIndex } from '../indexes';

const indexes: PersistenceIndex[] = [
  {
    datastore: 'mongodb',
    collection: 'generationfieldprovenance',
    name: 'generation_provenance_run_field',
    keys: { brandId: 1, runId: 1, profileFieldId: 1 },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'generationfieldprovenance',
    name: 'generation_provenance_target',
    keys: { brandId: 1, targetRecordOid: 1 },
  },
  {
    datastore: 'mongodb',
    collection: 'generationfieldprovenance',
    name: 'generation_provenance_target_pointer',
    keys: { brandId: 1, targetRecordOid: 1, metadataPointer: 1 },
  },
];
const collections = ['generationfieldprovenance'];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: collections },
  indexes,
  async audit(app, reports) {
    for (const collection of collections) {
      if (!reports.some(r => r.collection === collection && r.index === 'ready')) continue;
      const existing = await persistenceCollectionIndexes(app, 'mongodb', collection);
      reports.forEach((report, i) => {
        if (
          report.collection === collection &&
          existing.some(item => item.hidden && JSON.stringify(item.key) === JSON.stringify(indexes[i].keys))
        )
          report.index = 'conflicting';
      });
    }
  },
});
export const inspectGenerationProvenancePersistence = preflight.inspect;
export const ensureGenerationProvenancePersistenceIndexes = preflight.ensure;
