import { persistenceIndexPreflight } from '../indexPreflight';
import { persistenceCollectionIndexes } from '../prisma/catalog';
import type { PersistenceIndex } from '../indexes';

const indexes: PersistenceIndex[] = [
  {
    datastore: 'mongodb',
    collection: 'generationrun',
    name: 'generation_run_status_created',
    keys: { brandId: 1, status: 1, createdAt: 1 },
  },
  {
    datastore: 'mongodb',
    collection: 'generationrun',
    name: 'generation_run_actor_created',
    keys: { brandId: 1, initiatedByUserId: 1, createdAt: -1 },
  },
  {
    datastore: 'mongodb',
    collection: 'generationrun',
    name: 'generation_run_binding_created',
    keys: { brandId: 1, bindingId: 1, createdAt: -1 },
  },
  {
    datastore: 'mongodb',
    collection: 'generationrun',
    name: 'generation_run_target',
    keys: { brandId: 1, 'targetDescriptor.targetOid': 1 },
  },
  {
    datastore: 'mongodb',
    collection: 'generationrun',
    name: 'generation_run_profile',
    keys: { brandId: 1, profileVersionId: 1 },
  },
  { datastore: 'mongodb', collection: 'generationrun', name: 'generation_run_expiry', keys: { artifactExpiresAt: 1 } },
  {
    datastore: 'mongodb',
    collection: 'generationrunartifact',
    name: 'generation_artifact_brand_run',
    keys: { brandId: 1, runId: 1 },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'generationrunartifact',
    name: 'generation_artifact_expiry_date_ttl',
    keys: { expiresAtDate: 1 },
    expireAfterSeconds: 0,
  },
];
const collections = ['generationrun', 'generationrunartifact'];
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
export const inspectGenerationRunPersistence = preflight.inspect;
export const ensureGenerationRunPersistenceIndexes = preflight.ensure;
