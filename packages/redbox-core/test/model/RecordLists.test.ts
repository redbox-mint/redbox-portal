import assert from 'node:assert/strict';
import { type ILogger, nothingLogger } from '@researchdatabox/sails-ng-common';
import { Controllers as Browser } from '../../src/controllers/RecordController';
import { Controllers as Api } from '../../src/controllers/webservice/RecordController';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordLists } from '../../src/records/RecordLists';
import StorageServiceResponse from '../../src/StorageServiceResponse';

const brand = { id: 'local' } as BrandingModel;
const filters = { deletedBy: 'reader', deletedWithin: 'week' };
const args = ['draft', 'a, b', 5, 2, { username: 'reader' }, [], brand, false, 'x,y', 'asc', 'title', 'query'] as const;
const snapshot = { metadata: { title: 'Earlier' }, metaMetadata: { type: 'plan' }, dateCreated: 'original' };

async function withControllerGlobals<T>(call: () => T, log: ILogger = nothingLogger, translator?: { t(key: string): string }) {
  const previous = ['sails', 'TranslationService'].map(key => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }));
  try {
    Object.defineProperty(globalThis, 'sails', { value: { log }, configurable: true });
    if (translator) Object.defineProperty(globalThis, 'TranslationService', { value: translator, configurable: true });
    return await call();
  } finally {
    for (const { key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

for (const adapter of [false, true]) {
  for (const browser of [false, true]) {
    describe('Record lists via ' + (adapter ? 'controller' : 'helper') + (browser ? ' browser' : ' API'), () => {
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
        const controller = Object.create((browser ? Browser : Api).Record.prototype);
        Object.defineProperty(controller, browser ? 'recordsService' : 'RecordsService', { value: records });
        const method = browser ? (deleted ? 'browserDeleted' : 'browser') : (deleted ? 'apiDeleted' : 'api');
        const page = adapter
          ? await withControllerGlobals(() => controller[deleted ? 'getDeletedRecords' : 'getRecords'](...inputs), log, translator)
          : await Reflect.apply(lists[method], lists, inputs);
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
    const provider = browser ? 'recordsService' : 'RecordsService';
    const query = browser ? 'getRecordsForDisplay' : 'getRecords';

    for (const phase of ['after the query', 'between rows']) {
      it(`${browser ? 'Browser' : 'API'} uses the replacement service ${phase}`, async () => {
        const controller = Object.create((browser ? Browser : Api).Record.prototype);
        const result = new StorageServiceResponse();
        result.success = true;
        result.items = [{ redboxOid: 'first' }, { redboxOid: 'second' }];
        const replacement = {
          hasEditAccess() {
            assert.equal(this, replacement);
            return false;
          },
        };
        const original = {
          async [query](): Promise<StorageServiceResponse> {
            assert.equal(this, original);
            if (phase === 'after the query') controller[provider] = replacement;
            return result;
          },
          hasEditAccess() {
            assert.equal(this, original);
            controller[provider] = replacement;
            return true;
          },
        };
        controller[provider] = original;
        const page = await withControllerGlobals(() => controller.getRecords(...args));
        const rows = browser ? page.items : page.records;
        assert.deepEqual(rows.map((row: { hasEditAccess: boolean }) => row.hasEditAccess), [phase === 'between rows', false]);
      });
    }
  }

  it('rejects a missing browser display hook before reading raw records', async () => {
    const controller = Object.create(Browser.Record.prototype);
    let reads = 0;
    controller.recordsService = {
      async getRecords() {
        reads++;
        return new StorageServiceResponse();
      },
    };
    await assert.rejects(withControllerGlobals(() => controller.getRecords(...args)), TypeError);
    assert.equal(reads, 0);
  });
});
