import { PersistenceError } from '../errors';
import { prismaDatabase } from '../runtime';
import { persistenceIndexPreflight } from '../indexPreflight';

const preflight = persistenceIndexPreflight({
  collections: {
    mongodb: ['knowledgechunk', 'knowledgecollection', 'knowledgecollectionversion', 'knowledgedocument'],
  },
  indexes: [
    {
      datastore: 'mongodb',
      collection: 'knowledgechunk',
      name: 'brandId_1_collectionVersionId_1_chunkKey_1',
      keys: { brandId: 1, collectionVersionId: 1, chunkKey: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'knowledgechunk',
      name: 'brandId_1_collectionVersionId_1_tags_1',
      keys: { brandId: 1, collectionVersionId: 1, tags: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'knowledgechunk',
      name: 'brandId_1_collectionVersionId_1_documentId_1_ordinal_1',
      keys: { brandId: 1, collectionVersionId: 1, documentId: 1, ordinal: 1 },
    },
    {
      datastore: 'mongodb',
      collection: 'knowledgecollection',
      name: 'brandId_1_key_1',
      keys: { brandId: 1, key: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'knowledgecollectionversion',
      name: 'brandId_1_collectionId_1_version_1',
      keys: { brandId: 1, collectionId: 1, version: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'knowledgecollectionversion',
      name: 'brandId_1_collectionId_1_contentHash_1',
      keys: { brandId: 1, collectionId: 1, contentHash: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'knowledgedocument',
      name: 'brandId_1_collectionVersionId_1_documentKey_1',
      keys: { brandId: 1, collectionVersionId: 1, documentKey: 1 },
      unique: true,
    },
    {
      datastore: 'mongodb',
      collection: 'knowledgedocument',
      name: 'brandId_1_collectionVersionId_1_ordinal_1',
      keys: { brandId: 1, collectionVersionId: 1, ordinal: 1 },
    },
  ],
  async audit(app) {
    // A binary unique index cannot detect aliases that normalize to the same slug.
    const client = await prismaDatabase(app, 'mongodb');
    const plan = client.raw
      .collection('knowledgecollection')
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
        `Review noncanonical keys in knowledgecollection before preparing knowledge indexes.`
      );
  },
});
export const inspectKnowledgePersistence = preflight.inspect;
export const ensureKnowledgePersistenceIndexes = preflight.ensure;
