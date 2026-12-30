import { withoutSideEffects } from './noSideEffects.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { formatRecordEntityTag } from '../../../src/RecordEntityTag.js';
import { mutationDeclarations } from '../../../src/http/mutationRoutes.js';
import { recordQueryReadDeclarations } from '../../../src/http/readRoutes.js';
import { referenceProductionFixture, referenceOrigin } from './referenceProductionFixture.js';
import { seedMutationState, session, settleMutationWork, wire } from './mutationDifferentialSupport.js';

describe('Admin deleted-record AJAX routes', function () {
  this.timeout(120000);
  it('authorizes and validates the whole batch, then restores and purges independently with selected tags', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: [...recordQueryReadDeclarations, ...mutationDeclarations].filter(route =>
        [
          'getDeletedRecordList',
          'listDeletedRecords',
          'getDeletedRecord',
          'bulkDeletedRecords',
          'delete',
          'restoreRecord',
        ].includes(route.action)
      ),
    });
    try {
      const auth = await session(f);
      await seedMutationState(f, auth);
      const base = f.url + '/default/rdmp';
      const read = async (path: string, status = 200) => {
        const response = await wire(base + path, 'GET', auth);
        assert.equal(response.status, status, response.text);
        return response;
      };
      const bulk = async (body: unknown, status = 200, headers: Record<string, string> = auth, version = '1.0') => {
        const run = () =>
          wire(
            base + '/admin/deletedRecords/bulk',
            'POST',
            {
              ...headers,
              Origin: referenceOrigin,
              'Content-Type': 'application/json',
              'X-ReDBox-API-Version': version,
            },
            JSON.stringify(body)
          );
        const response = status >= 400 ? await withoutSideEffects(f, run) : await run();
        assert.equal(response.status, status, response.text);
        return response.text && JSON.parse(response.text);
      };
      const oid = 'deleted-record';
      const item = { oid, entityTag: String((await read('/record/delete/' + oid)).headers.etag) };
      const body = { action: 'restore', items: [item] };
      await bulk(body, 403, { Cookie: auth.Cookie });
      await bulk(body, 403, await session(f, 'reader'));
      await bulk(body, 403, { Authorization: 'Bearer pilot-api-token' });
      await bulk({ ...body, items: [item, item] }, 400);
      await bulk({ ...body, items: [item, { oid: 'bad' }] }, 400);
      await bulk({ ...body, items: [] }, 400);
      await bulk({ ...body, items: Array.from({ length: 101 }, (_, i) => ({ ...item, oid: String(i) })) }, 400);
      await bulk({ ...body, action: 'unsupported' }, 400);
      const collection = f.client.db().collection('deletedrecord');
      const deleted = await collection.findOne({ redboxOid: oid });
      assert(deleted);
      assert.deepEqual(deleted.deletedBy, {
        brandId: f.brand.id,
        id: '000000000000000000000015',
        username: 'pilot-admin',
      });
      const { _id, ...copy } = deleted;
      await collection.insertMany([
        { ...copy, redboxOid: 'old', dateDeleted: new Date(Date.now() - 14 * 86400000).toISOString() },
        { ...copy, redboxOid: 'legacy', deletedBy: null },
        { ...copy, redboxOid: 'foreign-actor', deletedBy: { ...deleted.deletedBy, brandId: f.otherBrand.id } },
        { ...copy, redboxOid: 'foreign-brand', brandId: f.otherBrand.id },
        {
          ...copy,
          redboxOid: 'view-only',
          deletedRecordMetadata: {
            ...copy.deletedRecordMetadata,
            redboxOid: 'view-only',
            authorization: { view: ['pilot-admin'], edit: [] },
          },
        },
      ]);
      for (const list of ['/listDeletedRecords', '/api/deletedrecords/list']) {
        await read(list + '?deletedWithin=999', 400);
        const page = JSON.parse(
          (
            await read(
              list +
                '?deletedWithin=7&deletedBy=pilot-admin&rows=1&start=0&recordType=dataRecord&filterFields=title&filter=deleted'
            )
          ).text
        );
        assert.equal(page.totalItems ?? page.summary.numFound, 2);
        const rows = page.items ?? page.records;
        assert.equal(rows.length, 1);
        assert.equal(rows[0].recordType, 'dataRecord');
        assert.deepEqual(rows[0].deletedBy, { id: '000000000000000000000015', username: 'pilot-admin' });
        assert.equal(rows[0].dateDeleted, deleted.dateDeleted);
        const month = JSON.parse((await read(list + '?deletedWithin=30&deletedBy=pilot-admin&rows=1&start=1')).text);
        assert.equal(month.totalItems ?? month.summary.numFound, 3);
        const all = JSON.parse((await read(list + '?deletedWithin=any')).text);
        const items = all.items ?? all.records;
        assert.equal(items.length, 5);
        for (const id of ['legacy', 'foreign-actor'])
          assert.equal(items.find((row: { oid: string }) => row.oid === id).deletedBy, null);
        const exact = JSON.parse((await read(list + '?deletedBy=pilot')).text);
        assert.equal(exact.totalItems ?? exact.summary.numFound, 0);
      }
      const failed = (oid: string, reason: string) => ({ oid, status: 'failed', reason });
      const stale = { oid, entityTag: formatRecordEntityTag(oid, deleted.revision - 1) };
      assert.deepEqual((await bulk({ ...body, items: [stale] })).results, [failed(oid, 'record-changed')]);
      const invalid = { oid, entityTag: formatRecordEntityTag('other', deleted.revision) };
      assert.deepEqual((await bulk({ ...body, items: [invalid] })).results, [failed(oid, 'invalid-precondition')]);
      const failure = sinon.stub(f.data.records.get(), 'restoreRecord').rejects(new Error('private failure'));
      try {
        const uncertain = await bulk({ ...body, items: [item, { oid: 'absent', entityTag: 'invalid' }] });
        assert.deepEqual(uncertain.results, [
          { oid, status: 'unknown', reason: 'outcome-unknown' },
          failed('absent', 'not-found-or-forbidden'),
        ]);
      } finally {
        failure.restore();
      }
      const unavailable = ['absent', 'foreign-brand', 'view-only'];
      const result = await bulk({ ...body, items: [...unavailable.map(oid => ({ oid, entityTag: 'invalid' })), item] });
      assert.deepEqual(result.results, [
        ...unavailable.map(id => failed(id, 'not-found-or-forbidden')),
        { oid, status: 'succeeded', reason: 'completed' },
      ]);
      assert.equal(await collection.countDocuments({ redboxOid: oid }), 0);
      const active = await f.data.storage().getMeta(oid);
      assert(active);
      const remove = await wire(base + '/record/delete/' + oid, 'DELETE', {
        ...auth,
        Origin: referenceOrigin,
        'If-Match': formatRecordEntityTag(oid, active.revision!),
      });
      assert.equal(remove.status, 200, remove.text);
      const tag = String((await read('/record/delete/' + oid)).headers.etag);
      const purge = await bulk({ action: 'destroy', items: [{ oid, entityTag: tag }] }, 200, auth, '2.0');
      assert.deepEqual(purge.data.results, [{ oid, status: 'succeeded', reason: 'completed' }]);
      assert.equal(await collection.countDocuments({ redboxOid: oid }), 0);
      const single = base + '/record/delete/reference-record';
      const deletedSingle = await wire(single, 'DELETE', { ...auth, Origin: referenceOrigin });
      assert.equal(deletedSingle.status, 200, deletedSingle.text);
      const restored = await wire(single, 'PUT', {
        ...auth,
        Origin: referenceOrigin,
        'If-Match': String((await read('/record/delete/reference-record')).headers.etag),
      });
      assert.equal(restored.status, 200, restored.text);
      assert(await f.data.storage().getMeta('reference-record'));
      await settleMutationWork(f);
    } finally {
      await f.close();
    }
  });
});
