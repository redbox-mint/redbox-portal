import assert from 'node:assert/strict';
import { type ILogger, nothingLogger } from '@researchdatabox/sails-ng-common';
import * as sinon from 'sinon';
import { httpRecordReadsFixture } from '../helpers/httpRecordReadsFixture';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordLists } from '../../src/records/RecordLists';
import StorageServiceResponse from '../../src/StorageServiceResponse';

const brand = { id: 'local' } as BrandingModel;
const filters = { deletedBy: 'reader', deletedWithin: 'week' };
const args = ['draft', 'a, b', 5, 2, { username: 'reader' }, [] as Record<string, unknown>[], brand, false, 'x,y', 'asc', 'title', 'query'] as const;
const snapshot = { metadata: { title: 'Earlier' }, metaMetadata: { type: 'plan' }, dateCreated: 'original' };

for (const browser of [false, true]) {
  describe('Record lists via helper' + (browser ? ' browser' : ' API'), () => {
    async function read(deleted: boolean, actor?: unknown, success = true) {
      const result = new StorageServiceResponse();
      result.success = success;
      result.totalItems = 9;
      result.items = [{
        redboxOid: 'one', revision: 4, metadata: { title: 'Now' }, authorization_view: ['hidden'],
        dateCreated: 'current', deletedBy: actor, deletedRecordMetadata: snapshot,
        lifecycleOperation: { kind: 'restore', username: 'private', errorMessage: 'private' },
      }];
      const calls: unknown[][] = [];
      const logs: unknown[] = [];
      const log = { verbose: (message: string) => logs.push(message), debug: () => assert.fail('raw list log') } as unknown as ILogger;
      const records = {
        async getRecords(...values: unknown[]) {
          assert.equal(this, records);
          calls.push(['normal', ...values]);
          return result;
        },
        async getRecordsForDisplay(...values: unknown[]) {
          assert.equal(this, records);
          calls.push(['display', ...values]);
          return result;
        },
        async getDeletedRecords(...values: unknown[]) {
          assert.equal(this, records);
          calls.push(['deleted', ...values]);
          return result;
        },
        hasEditAccess() { return false; },
      };
      const translator = {
        t(key: string) {
          assert.equal(this, translator);
          assert.equal(key, 'plan-title');
          return 'Plans';
        },
      };
      const inputs = [...args, ...(browser ? ['exact'] : []), ...(deleted ? [filters] : browser ? ['recent'] : [])];
      const lists = new RecordLists({ records, log, translate: key => translator.t(key) });
      const method = browser ? (deleted ? 'browserDeleted' : 'browser') : (deleted ? 'apiDeleted' : 'api');
      const page = await Reflect.apply(lists[method], lists, inputs);
      return { page, row: browser ? page?.items[0] : page.records[0], calls, logs };
    }

    it('preserves active dispatch, paging and metadata visibility', async () => {
      const { page, row, calls, logs } = await read(false);
      assert.deepEqual(calls, [[browser ? 'display' : 'normal', 'draft', ['a', ' b'], 5, 2, 'reader', [], brand,
        false, ['x', 'y'], 'asc', 'title', 'query', ...(browser ? ['exact', 'recent'] : [])]]);
      assert.equal(browser ? page.currentPage : page.summary.page, browser ? 3.5 : 3);
      assert.equal(row.hasEditAccess, false);
      assert.equal(row.metadata.authorization_view, undefined);
      assert.equal(browser ? row.metadata.metadata.title : row.metadata.title, 'Now');
      assert.deepEqual(logs, []);
    });

    it('reads each actor field once and projects safe summary and lifecycle fields', async () => {
      const reads = { brandId: 0, id: 0, username: 0 };
      const { row, calls, logs } = await read(true, {
        get brandId() { reads.brandId++; return brand.id; },
        get id() { reads.id++; return 'actor'; },
        get username() { reads.username++; return ['invalid']; },
        private: 'hidden',
      });
      assert.deepEqual(reads, { brandId: 1, id: 1, username: 1 });
      assert.deepEqual(row.deletedBy, { id: 'actor' });
      assert.equal(row.recordTypeLabel, 'Plans');
      assert.equal(row.dateCreated, browser ? 'original' : 'current');
      assert.equal(row.deletedRecord, browser ? undefined : snapshot);
      assert.equal(row.revision, 4);
      assert.equal(row.lifecycle.kind, 'restore');
      assert.equal(row.lifecycle.username, undefined);
      assert.equal(row.lifecycle.errorMessage, undefined);
      assert.deepEqual(calls[0].slice(13), [browser ? 'exact' : undefined, filters]);
      assert.deepEqual(logs, []);
    });

    it('rejects foreign and coercible brands before reading actor details', async () => {
      for (const brandId of ['foreign', ['local'], ' local ', { toString: () => 'local' }, undefined]) {
        const { row } = await read(true, { brandId, get username() { return assert.fail('actor disclosed'); } });
        assert.equal(row.deletedBy, null);
      }
    });

    if (browser) it('returns null and logs only fixed failure messages', async () => {
      for (const deleted of [false, true]) {
        const { page, logs } = await read(deleted, undefined, false);
        assert.equal(page, null);
        assert.deepEqual(logs, [deleted ? 'Failed to retrieve deleted records!' : 'Failed to retrieve records!']);
      }
    });
  });
}

describe('Short record list constructor', () => {
  it('falls back to ordinary records and leaves untranslated labels absent', async () => {
    const result = new StorageServiceResponse();
    result.success = true;
    result.items = [{ deletedRecordMetadata: snapshot }];
    const records = { getRecords: async () => result, getDeletedRecords: async () => result, hasEditAccess: () => true };
    const lists = new RecordLists({ records, log: nothingLogger });
    const page = await lists.browser('draft', 'a', 0, 10, {}, [], brand);
    assert.equal(page?.items[0].hasEditAccess, true);
    const deleted = await lists.apiDeleted('draft', 'a', null, null, {}, [], brand);
    assert.equal('recordTypeLabel' in (deleted.records[0] as object), false);
  });
});

describe('Active record list service dispatch', () => {
  for (const browser of [true, false]) {
    for (const phase of ['after the query', 'between rows']) {
      it(`${browser ? 'Browser' : 'API'} uses the replacement service ${phase}`, async () => {
        const result = new StorageServiceResponse();
        result.success = true;
        result.items = [{ redboxOid: 'first' }, { redboxOid: 'second' }];
        const unexpected = async (): Promise<StorageServiceResponse> => assert.fail('unexpected list method');
        const replacement = {
          getRecords: unexpected, getRecordsForDisplay: unexpected, getDeletedRecords: unexpected,
          hasEditAccess() {
            assert.equal(this, replacement);
            return false;
          },
        };
        async function query(this: unknown): Promise<StorageServiceResponse> {
          assert.equal(this, original);
          if (phase === 'after the query') active = replacement;
          return result;
        }
        const original = {
          getRecords: browser ? unexpected : query,
          getRecordsForDisplay: browser ? query : unexpected,
          getDeletedRecords: unexpected,
          hasEditAccess() {
            assert.equal(this, original);
            active = replacement;
            return true;
          },
        };
        let active = original;
        const owner = new RecordLists({ get records() { return active; }, log: nothingLogger });
        const rows = browser ? (await owner.browser(...args))?.items : (await owner.api(...args)).records;
        assert.ok(rows);
        assert.deepEqual(rows.map(row => (row as { hasEditAccess: boolean }).hasEditAccess), [phase === 'between rows', false]);
      });
    }
  }

  it('rejects a missing browser display hook before reading raw records', async () => {
    const records = { getRecords: sinon.stub(), getRecordsForDisplay: sinon.stub(), getDeletedRecords: sinon.stub() };
    const f = await httpRecordReadsFixture(records);
    try {
      Reflect.deleteProperty(records, 'getRecordsForDisplay');
      const response = await f.request('/default/portal/listRecords');
      assert.equal(response.status, 500);
      sinon.assert.calledOnceWithExactly(f.log.error, 'Record read failed');
      sinon.assert.notCalled(records.getRecords);
      sinon.assert.notCalled(records.getDeletedRecords);
    } finally {
      await f.close();
    }
  });
});

for (const browser of [false, true]) {
  describe('Mounted record lists for ' + (browser ? 'browser' : 'API'), () => {
    const active = browser ? '/listRecords' : '/api/records/list';
    const deleted = browser ? '/listDeletedRecords' : '/api/deletedrecords/list';
    let f: Awaited<ReturnType<typeof httpRecordReadsFixture>>;
    const services = () => ({
      getRecords: sinon.stub(), getRecordsForDisplay: sinon.stub(), getDeletedRecords: sinon.stub(),
    });
    let records: ReturnType<typeof services>;
    let result: StorageServiceResponse;
    const request = (path: string, query = '') => f.request('/default/portal' + path + '?start=5&rows=2' + query, {
      headers: { 'X-ReDBox-Api-Version': '2.0' },
    });
    beforeEach(async () => {
      result = new StorageServiceResponse();
      result.success = true;
      result.totalItems = 9;
      records = services();
      for (const method of Object.values(records)) method.resolves(result);
      f = await httpRecordReadsFixture(records, key => key === 'plan-title' ? 'Plans' : key);
    });
    afterEach(async () => { await f?.close(); });

    it('dispatches to the correct service with paging and protected metadata', async () => {
      result.items = [{ redboxOid: 'one', revision: 4, metadata: { title: 'Now' }, authorization_view: ['hidden'] }];
      const response = await request(active, '&state=draft&recordType=a,b&packageType=x,y&filterFields=title&filter=query');
      assert.equal(response.status, 200);
      const method = browser ? records.getRecordsForDisplay : records.getRecords;
      sinon.assert.calledOnce(method);
      sinon.assert.calledOn(method, records);
      sinon.assert.notCalled(browser ? records.getRecords : records.getRecordsForDisplay);
      const args = method.firstCall.args;
      assert.deepEqual(args.slice(0, 5), ['draft', ['a', 'b'], 5, 2, f.actor.username]);
      assert.equal(args[6].id, f.brand.id);
      assert.deepEqual(args.slice(7, 12), [false, ['x', 'y'], undefined, ['title'], 'query']);
      const page = response.body.data;
      const row = browser ? page.items[0] : page.records[0];
      assert.equal(browser ? page.currentPage : page.summary.page, browser ? 3.5 : 3);
      assert.equal(row.hasEditAccess, false);
      assert.equal(browser ? row.metadata.metadata.title : row.metadata.title, 'Now');
      assert.ok(!response.text.includes('hidden'));
    });

    it('reads local actor fields once and exposes only safe lifecycle and summary fields', async () => {
      const reads = { brandId: 0, id: 0, username: 0 };
      result.items = [{
        redboxOid: 'one', revision: 4, dateCreated: 'current', deletedRecordMetadata: snapshot,
        deletedBy: {
          get brandId() { reads.brandId++; return f.brand.id; },
          get id() { reads.id++; return 'actor'; },
          get username() { reads.username++; return ['invalid']; },
          private: 'hidden',
        },
        lifecycleOperation: { kind: 'restore', username: 'private', errorMessage: 'private' },
      }];
      const response = await request(deleted, '&deletedBy=reader&deletedWithin=7');
      assert.equal(response.status, 200);
      assert.deepEqual(reads, { brandId: 1, id: 1, username: 1 });
      sinon.assert.calledOnce(records.getDeletedRecords);
      sinon.assert.calledOn(records.getDeletedRecords, records);
      assert.deepEqual(records.getDeletedRecords.firstCall.args[13], { deletedBy: 'reader', deletedWithin: '7' });
      const row = browser ? response.body.data.items[0] : response.body.data.records[0];
      assert.deepEqual(row.deletedBy, { id: 'actor' });
      assert.equal(row.recordTypeLabel, 'Plans');
      assert.equal(row.dateCreated, browser ? 'original' : 'current');
      assert.deepEqual(row.deletedRecord, browser ? undefined : snapshot);
      assert.equal(row.revision, 4);
      assert.deepEqual(row.lifecycle, { kind: 'restore' });
      assert.doesNotMatch(response.text, /private|hidden|invalid/);
    });

    it('rejects foreign and coercible brands before reading actor details', async () => {
      result.items = ['foreign', [f.brand.id], ' ' + f.brand.id, { toString: () => f.brand.id }, undefined].map(brandId => ({
        deletedRecordMetadata: snapshot,
        deletedBy: { brandId, get username() { return assert.fail('actor disclosed'); } },
      }));
      const response = await request(deleted);
      assert.equal(response.status, 200);
      const rows = browser ? response.body.data.items : response.body.data.records;
      assert.equal(rows.length, 5);
      for (const row of rows) assert.equal(row.deletedBy, null);
    });

    if (browser) it('reports failed lists without logging result data', async () => {
      result.success = false;
      result.items = [{ metadata: { title: 'private' } }];
      for (const path of [active, deleted]) {
        const response = await request(path);
        assert.equal(response.status, 500);
        assert.equal(response.body.data, null);
        assert.ok(!response.text.includes('private'));
      }
      assert.deepEqual(f.log.verbose.args, [['Failed to retrieve records!'], ['Failed to retrieve deleted records!']]);
    });
  });
}
