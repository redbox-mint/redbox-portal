'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { indexFixture } = require('./hook/seed');

test('demo indexing replaces queued documents by public OID without changing the persisted ID', async () => {
  const oid = 'reporting-demo-2024-01-001';
  const stored = Object.freeze({
    id: '0123456789abcdef01234567',
    redboxOid: oid,
    metaMetadata: { brandId: 'demo' },
    authorization: { view: ['reporting-researcher'] },
  });
  const records = {
    async getMeta(key) {
      assert.equal(key, oid);
      return stored;
    },
  };
  // Ordinary index(oid, record) already wrote a document under this key.
  const docs = new Map([[oid, { ...stored, id: oid, authorization: { view: ['former-reader'] } }]]);
  const writes = [];
  const search = {
    async solrAddOrUpdate({ attrs: { data } }) {
      writes.push(data.id);
      docs.set(data.id, data);
    },
  };
  await indexFixture(oid, records, search);
  await indexFixture(oid, records, search);
  assert.deepEqual(writes, [oid, oid]);
  assert.deepEqual([...docs.keys()], [oid]);
  assert.deepEqual(docs.get(oid), { ...stored, id: oid });
  assert.equal(stored.id, '0123456789abcdef01234567');

  docs.set(oid, { ...stored, id: oid, authorization: { view: [] } });
  assert.ok([...docs.values()].every(doc => doc.authorization.view.length === 0));
  docs.delete(oid);
  assert.equal(docs.size, 0);
});

test('missing or mismatched demo records cannot overwrite a search document', async () => {
  for (const row of [undefined, { id: 'physical' }, { redboxOid: 'other' }]) {
    await assert.rejects(
      indexFixture('expected', { getMeta: async () => row }, { solrAddOrUpdate: assert.fail }),
      /missing or mismatched/
    );
  }
});
