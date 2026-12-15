import assert from 'node:assert/strict';
import type { StorageService } from '../../src/StorageService';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { DeletedRecordModel } from '../../src/model/storage/DeletedRecordModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { DeletedRecordReader } from '../../src/records/DeletedRecordReader';
import { Services } from '../../src/services/RecordsService';

const brand = Object.assign(new BrandingModel(), { id: 'local' });
const oid = 'record';
const safe = { kind: 'delete', attempts: 2, startedAt: 'then', updatedAt: 'now', errorCode: 'retry' } as const;
const operation = {
  ...safe, operationId: 'private', requestId: 'private', resolutionOfRequestId: 'private', sourceRevision: 2, targetRevision: 3,
};

function snapshot(): RecordModel {
  const grants = { view: ['reader'], edit: [], viewRoles: [], editRoles: [], viewPending: [], editPending: [] };
  return {
    redboxOid: oid, revision: 2, id: oid, harvestId: oid, dateCreated: 'then', lastSaveDate: 'now',
    workflow: { stage: 'draft', stageLabel: 'Draft' },
    metaMetadata: { brandId: brand.id, createdBy: 'reader', type: 'plan', searchCore: '', form: '', attachmentFields: [] },
    metadata: { created: new Date(123) }, authorization: { ...grants, stored: grants },
    lifecycle: operation, lifecycleOperation: operation, lifecycleOperationId: 'private',
  };
}

function wrapper(record = snapshot()): DeletedRecordModel {
  return {
    redboxOid: oid, revision: 3, lifecycleState: 'deleted', dateDeleted: 'now',
    deletedRecordMetadata: record, lifecycleOperation: operation,
  };
}

for (const host of [true, false]) {
  describe('Deleted metadata via ' + (host ? 'Records' : 'DeletedRecordReader'), () => {
    function reader(storageService: Pick<StorageService, 'getTombstone' | 'getDeletedRecordMeta'>): Pick<DeletedRecordReader, 'getDeletedRecordMeta'> {
      return host ? Object.assign(Object.create(Services.Records.prototype), { storageService }) : new DeletedRecordReader(storageService);
    }

    it('rejects invalid scope and blank identifiers before dispatch', async () => {
      const unexpected = async () => assert.fail('unexpected query');
      const service = reader({ getTombstone: unexpected, getDeletedRecordMeta: unexpected });
      assert.equal(await service.getDeletedRecordMeta('  ', brand), null);
      assert.equal(await service.getDeletedRecordMeta(oid, { ...brand, id: ' local' }), null);
    });

    it('uses the historical embedded identity and authoritative wrapper fields', async () => {
      const row = wrapper();
      const storage = {
        async getTombstone(scope: unknown, id: unknown): Promise<DeletedRecordModel> {
          assert.equal(this, storage);
          assert.equal(scope, brand);
          assert.equal(id, oid);
          return row;
        },
        async getDeletedRecordMeta() { return assert.fail('unexpected fallback'); },
      };
      const service = reader(storage);
      const result = await service.getDeletedRecordMeta(oid, brand);
      assert.equal(result?.revision, 3);
      assert.equal(result.lifecycleState, 'deleted');
      assert.deepEqual(result.lifecycle, safe);
      assert(!JSON.stringify(result).includes('private'));
      delete row.lifecycleOperation;
      assert.equal((await service.getDeletedRecordMeta(oid, brand))?.lifecycle, undefined);
      row.brandId = 'foreign';
      assert.equal(await service.getDeletedRecordMeta(oid, brand), null);
      row.brandId = brand.id;
      row.deletedRecordMetadata.metaMetadata.brandId = 'foreign';
      assert.equal(await service.getDeletedRecordMeta(oid, brand), null);
      row.deletedRecordMetadata = snapshot();
      row.redboxOid = 'other';
      assert.equal(await service.getDeletedRecordMeta(oid, brand), null);
    });

    it('never downgrades a tombstone miss or provider error', async () => {
      const error = new Error('provider');
      const storage = {
        async getTombstone() { return null; },
        async getDeletedRecordMeta() { return assert.fail('unexpected fallback'); },
      };
      const service = reader(storage);
      assert.equal(await service.getDeletedRecordMeta(oid), null);
      storage.getTombstone = async () => { throw error; };
      await assert.rejects(service.getDeletedRecordMeta(oid), value => value === error);
    });

    for (const legacy of [false, true]) {
      const path = legacy ? 'fallback' : 'tombstone';
      function load(record: RecordModel) {
        return reader({
          ...(!legacy && { async getTombstone() { return wrapper(record); } }),
          async getDeletedRecordMeta() { assert(legacy); return record; },
        });
      }

      it('isolates grants, dates and lifecycle on the ' + path, async () => {
        const record = snapshot();
        const service = load(record);
        const result = await service.getDeletedRecordMeta(oid, brand);
        assert(result);
        result.authorization.view.push('other');
        (result.metadata.created as Date).setTime(456);
        assert.deepEqual(record.authorization.view, ['reader']);
        assert.deepEqual(record.metadata.created, new Date(123));
        assert.deepEqual(result.lifecycle, safe);
        assert(!JSON.stringify(result).includes('private'));
        assert.equal((await service.getDeletedRecordMeta(oid))?.redboxOid, oid);
        record.redboxOid = 'other';
        assert.equal(await service.getDeletedRecordMeta(oid), null);
      });

      it('checks the returned ' + path + ' snapshot even with computed fields', async () => {
        const record = snapshot();
        let reads = 0;
        Object.defineProperty(record.metaMetadata, 'brandId', { enumerable: true, get: () => ++reads === 1 ? brand.id : 'foreign' });
        const result = await load(record).getDeletedRecordMeta(oid, brand);
        assert.equal(result?.metaMetadata.brandId, brand.id);
        assert.equal(reads, 1);
        assert.equal(await load(record).getDeletedRecordMeta(oid, brand), null);
      });
    }
  });
}
