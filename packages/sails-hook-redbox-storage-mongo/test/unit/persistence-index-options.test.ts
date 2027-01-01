import { isDeepStrictEqual } from 'node:util';
import type { PersistenceOwner } from '@researchdatabox/redbox-core/extensions/storage';
import assert from 'node:assert/strict';
import { storage } from '../../src/config/storage.js';
import { storageIndexes } from '../../src/persistence/preflight.js';

describe('configured storage index descriptors', () => {
  it('retains ordered brand indexes for reports, previews and deleted records', () => {
    const app = { config: { storage } } as unknown as PersistenceOwner;
    const indexes = storageIndexes(app);
    const reporting = indexes.find(index => index.name === 'reporting_brand_type_created');
    assert.equal(reporting?.collection, 'record');
    assert.deepEqual(Object.entries(reporting.keys), [
      ['metaMetadata.brandId', 1],
      ['metaMetadata.type', 1],
      ['metaMetadata.createdOn', 1],
    ]);
    const orderedKeys = (collection: string) =>
      indexes.filter(index => index.collection === collection).map(index => Object.entries(index.keys));
    assert(
      orderedKeys('record').some(keys =>
        isDeepStrictEqual(keys, [
          ['metaMetadata.brandId', 1],
          ['redboxOid', 1],
        ])
      )
    );
    assert(
      orderedKeys('deletedrecord').some(keys =>
        isDeepStrictEqual(keys, [
          ['deletedRecordMetadata.metaMetadata.brandId', 1],
          ['deletedBy.brandId', 1],
          ['deletedBy.username', 1],
          ['dateDeleted', -1],
        ])
      )
    );
  });

  for (const field of ['indices', 'deletedRecordIndices', 'recordIdentityIndices']) {
    for (const ttl of [0, 60]) {
      it(`preserves native options in ${field} with TTL ${ttl}`, () => {
        const native = {
          key: { expires: 1 as const },
          name: 'institution-expiry',
          expireAfterSeconds: ttl,
          hidden: true,
          sparse: true,
          unique: true,
          collation: { locale: 'en', strength: 2, numericOrdering: true },
        };
        const app = { config: { storage: { mongodb: { [field]: [native] } } } } as unknown as PersistenceOwner;
        const descriptor = storageIndexes(app).find(index => index.name === native.name);
        assert.deepEqual(descriptor, {
          datastore: 'redboxStorage',
          collection: {
            indices: 'record',
            deletedRecordIndices: 'deletedrecord',
            recordIdentityIndices: 'recordidentity',
          }[field],
          name: native.name,
          keys: native.key,
          expireAfterSeconds: ttl,
          hidden: true,
          sparse: true,
          unique: true,
          collation: native.collation,
        });
      });
    }
  }
  it('retains partial filters and explicit false options', () => {
    const native = {
      key: { expires: 1 as const },
      name: 'filtered-expiry',
      hidden: false,
      unique: false,
      sparse: false,
      partialFilterExpression: { active: true },
    };
    const app = { config: { storage: { mongodb: { indices: [native] } } } } as unknown as PersistenceOwner;
    assert.deepEqual(
      storageIndexes(app).find(index => index.name === native.name),
      {
        datastore: 'redboxStorage',
        collection: 'record',
        name: native.name,
        keys: native.key,
        hidden: false,
        unique: false,
        sparse: false,
        partialFilter: native.partialFilterExpression,
      }
    );
  });
});
