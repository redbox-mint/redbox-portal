import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';
import { Services as Records } from '../../src/records/Records';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountRecordReadRoutes, type RecordReadHttpInput } from '../../src/http/express/recordReads';

describe('Record list and search limit configuration', () => {
  // Baseline API lists read api.max_requests; browser lists and search accept
  // larger pages and retain the standalone host's record.search bound.
  for (const [path, rows, status, operation] of [
    ['/api/records/list', 20, 200, 'list'],
    ['/api/records/list', 21, 400, undefined],
    ['/listRecords', 20, 200, 'list'],
    ['/listRecords', 21, 200, 'list'],
    ['/listRecords', 50, 200, 'list'],
    ['/listRecords', 100, 200, 'list'],
    ['/listRecords', 101, 400, undefined],
    ['/api/deletedrecords/list', 20, 200, 'list'],
    ['/api/deletedrecords/list', 21, 400, undefined],
    ['/listDeletedRecords', 50, 200, 'list'],
    ['/listDeletedRecords', 100, 200, 'list'],
    ['/listDeletedRecords', 101, 400, undefined],
    ['/record/search/dataRecord', 50, 200, 'search'],
    ['/record/search/dataRecord', 100, 200, 'search'],
    ['/record/search/dataRecord', 101, 400, undefined],
  ] as const) {
    it(`applies the selected limit to ${path}?rows=${rows}`, async () => {
      const getRecords = sinon.stub().resolves({ isSuccessful: () => true, totalItems: 0, items: [] });
      const searchFuzzy = sinon.stub().resolves({ records: [], total: 0 });
      const fixture = await httpRouteFixture((router, input) =>
        mountRecordReadRoutes(router, {
          ...input,
          storage: { getRecords, getDeletedRecords: getRecords },
          records: { getRecords, getRecordsForDisplay: getRecords, getDeletedRecords: getRecords },
          recordTypes: { get: () => of({ searchCore: 'default' }) },
          search: { searchFuzzy },
          maxRows: 20,
          maxSearchRows: 100,
          returnFields: [],
        } as unknown as RecordReadHttpInput)
      );
      try {
        const response = await fixture.request('/default/portal' + path + '?rows=' + rows);
        assert.equal(response.status, status, response.text);
        assert.equal(getRecords.callCount, operation === 'list' ? 1 : 0);
        assert.equal(searchFuzzy.callCount, operation === 'search' ? 1 : 0);
        if (operation === 'list') assert.equal(getRecords.firstCall.args[3], rows);
        if (operation === 'search') assert.equal(searchFuzzy.firstCall.args[11], rows);
      } finally {
        await fixture.close();
      }
    });
  }
});

describe('record list service boundary', () => {
  for (const [path, browser] of [['/default/portal/api/deletedrecords/list', false], ['/default/portal/listDeletedRecords', true]] as const) {
    it('validates deletion filters and preserves storage argument order at ' + path, async () => {
      const getDeletedRecords = sinon.stub().resolves({
        isSuccessful: () => true,
        totalItems: 1,
        items: [{ redboxOid: 'archived', revision: 8, deletedRecordMetadata: { metaMetadata: { type: 'plan' } } }],
      });
      const translate = sinon.stub().returns('Translated');
      const records = Object.create(Records.RecordOperations.prototype, {
        storageService: { value: { getDeletedRecords } },
      });
      const service = sinon.spy(records, 'getDeletedRecords');
      const f = await httpRecordReadsFixture(records, translate);
      try {
        const filters = { deletedWithin: '', deletedBy: 'reviewer' };
        const query = new URLSearchParams({ ...filters, filterMode: 'regex', rows: '1' });
        const response = await f.request(path + '?' + query);
        assert.equal(response.status, 200);
        assert.equal(service.callCount, 1);
        const [row] = browser ? response.body.items : response.body.records;
        assert.equal(row.revision, 8);
        assert.equal(row.recordTypeLabel, 'Translated');
        assert.equal(translate.firstCall.args[1], f.brand.name);
        assert.equal(service.firstCall.thisValue, records);
        assert.deepEqual(service.firstCall.args[13], filters);
        assert.equal(getDeletedRecords.callCount, 1);
        assert.equal(getDeletedRecords.firstCall.args[12], browser ? 'regex' : undefined);
        assert.equal(getDeletedRecords.firstCall.args[13], undefined);
        assert.deepEqual(getDeletedRecords.firstCall.args[14], filters);
        for (const invalid of [{ deletedWithin: 'invalid' }, { deletedBy: 'x'.repeat(4096) }]) {
          const bad = await f.request(path + '?' + new URLSearchParams({ ...filters, ...invalid }));
          assert.equal(bad.status, 400);
        }
        assert.equal(service.callCount, 1);
        assert.equal(getDeletedRecords.callCount, 1);
      } finally {
        await f.close();
      }
    });
  }

  it('keeps the display receiver, secondary sort and raw API metadata separate', async () => {
    const doc = { redboxOid: 'row', revision: 3, metadata: { title: 'example' }, authorization: {} };
    const page = { isSuccessful: () => true, totalItems: 1, items: [doc] };
    const records = {
      getRecords: sinon.stub().resolves(page),
      getRecordsForDisplay: sinon.stub().resolves(page),
      getDeletedRecords: sinon.stub(),
    };
    const f = await httpRecordReadsFixture(records);
    try {
      const browser = await f.request('/default/portal/listRecords?sort=title&secondarySort=dateCreated&filterMode=regex');
      assert.equal(browser.status, 200);
      assert.equal(records.getRecordsForDisplay.firstCall.thisValue, records);
      assert.deepEqual(records.getRecordsForDisplay.firstCall.args.slice(12), ['regex', 'dateCreated']);
      assert.equal(records.getRecordsForDisplay.firstCall.args[9], 'title');
      assert.equal(browser.body.items[0].revision, 3);
      assert.deepEqual(browser.body.items[0].metadata.metadata, doc.metadata);
      assert.equal(records.getRecords.callCount, 0);
      const api = await f.request('/default/portal/api/records/list');
      assert.equal(api.status, 200);
      assert.equal(records.getRecords.firstCall.thisValue, records);
      assert.deepEqual(api.body.records[0].metadata, doc.metadata);
      assert.equal(api.body.records[0].revision, 3);
      assert.equal(records.getRecordsForDisplay.callCount, 1);
    } finally {
      await f.close();
    }
  });
});
