import { PersistenceError } from '../errors';
import { prismaDatabase } from '../runtime';
import { persistenceIndexPreflight } from '../indexPreflight';

const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['generationbinding', 'generationprofile', 'generationprofileversion'] },
  indexes: [
    {
      datastore: 'mongodb',
      collection: 'generationbinding',
      name: 'brandId_1_key_1',
      keys: { brandId: 1, key: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'generationbinding',
      name: 'brandId_1_sourceRecordType_1_enabled_1',
      keys: { brandId: 1, sourceRecordType: 1, enabled: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'generationbinding',
      name: 'brandId_1_targetRecordType_1_enabled_1',
      keys: { brandId: 1, targetRecordType: 1, enabled: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'generationprofile',
      name: 'brandId_1_key_1',
      keys: { brandId: 1, key: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'generationprofile',
      name: 'brandId_1_nameLower_1',
      keys: { brandId: 1, nameLower: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'generationprofile',
      name: 'brandId_1_enabled_1',
      keys: { brandId: 1, enabled: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'generationprofileversion',
      name: 'brandId_1_profileId_1_version_1',
      keys: { brandId: 1, profileId: 1, version: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'generationprofileversion',
      name: 'brandId_1_profileId_1_status_1',
      keys: { brandId: 1, profileId: 1, status: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'generationprofileversion',
      name: 'brandId_1_contentHash_1',
      keys: { brandId: 1, contentHash: 1 },
    },
  ],
  async audit(app) {
    const client = await prismaDatabase(app, 'mongodb');
    for (const name of ['generationprofile', 'generationbinding'] as const) {
      // Use JavaScript casing for Unicode names, exactly as in normalizeStableEntity.
      const plan = client.raw
        .collection(name)
        .aggregate<{ name: string; nameLower: string; key: string }>([{ $project: { name: 1, nameLower: 1, key: 1 } }])
        .build();
      for (const row of await (await client.runtime()).query(plan).toArray()) {
        if (
          typeof row.key !== 'string' ||
          !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.key) ||
          typeof row.name !== 'string' ||
          !row.name.trim() ||
          row.name !== row.name.trim() ||
          row.nameLower !== row.name.toLowerCase()
        )
          throw new PersistenceError(
            'model-mapping',
            `Review noncanonical keys and names in ${name} before preparing profile indexes.`
          );
      }
    }
  },
});
export const inspectGenerationProfilePersistence = preflight.inspect;
export const ensureGenerationProfilePersistenceIndexes = preflight.ensure;
