import { PersistenceError } from '../errors';
import { prismaDatabase } from '../runtime';
import { persistenceIndexPreflight } from '../indexPreflight';

const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['generationmodelconnection', 'generationmodeldeployment'] },
  indexes: [
    {
      datastore: 'mongodb',
      collection: 'generationmodelconnection',
      name: 'brandId_1_key_1',
      keys: { brandId: 1, key: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'generationmodelconnection',
      name: 'brandId_1_adapterId_1_enabled_1',
      keys: { brandId: 1, adapterId: 1, enabled: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'generationmodeldeployment',
      name: 'brandId_1_key_1_version_1',
      keys: { brandId: 1, key: 1, version: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'generationmodeldeployment',
      name: 'brandId_1_key_1_status_1',
      keys: { brandId: 1, key: 1, status: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'generationmodeldeployment',
      name: 'brandId_1_connectionId_1',
      keys: { brandId: 1, connectionId: 1 },
    },
  ],
  async audit(app) {
    // A binary unique index cannot detect aliases that normalize to the same slug.
    const client = await prismaDatabase(app, 'mongodb');
    for (const name of ['generationmodelconnection', 'generationmodeldeployment'] as const) {
      const plan = client.raw
        .collection(name)
        .aggregate<{ invalid: number }>([
          {
            $match: {
              $or: [{ key: { $not: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ } }, { $expr: { $ne: [{ $type: '$key' }, 'string'] } }],
            },
          },
          { $limit: 1 },
          { $count: 'invalid' },
        ])
        .build();
      if ((await (await client.runtime()).query(plan).toArray()).length)
        throw new PersistenceError(
          'model-mapping',
          `Review noncanonical keys in ${name} before preparing generation model indexes.`
        );
    }
  },
});
export const inspectGenerationModelPersistence = preflight.inspect;
export const ensureGenerationModelPersistenceIndexes = preflight.ensure;
