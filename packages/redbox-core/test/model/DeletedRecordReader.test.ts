import assert from 'node:assert/strict';
import type { StorageService } from '../../src/StorageService';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { DeletedRecordModel } from '../../src/model/storage/DeletedRecordModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { DeletedRecordReader } from '../../src/records/DeletedRecordReader';
import { recordPipelineFixture } from '../helpers/recordPipelineFixture';
import { Services } from '../../src/records/Records';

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
      if (!host) return new DeletedRecordReader(storageService);
      const ports = recordPipelineFixture();
      // Keep the original receiver and subsequent method replacements.
      const { getDeletedRecordMeta: _unused, ...defaults } = ports.storageService;
      return new Services.Records({ ...ports, storageService: Object.assign(storageService, defaults) });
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
      function load(record: RecordModel, row = wrapper(record)) {
        return reader({
          ...(!legacy && { async getTombstone() { return row; } }),
          async getDeletedRecordMeta() { assert(legacy); return record; },
        });
      }

      it('preserves hidden identity and rejects hidden conflicts on the ' + path, async () => {
        const record = snapshot();
        const row = wrapper(record);
        row.brandId = brand.id;
        Object.defineProperty(record, 'metaMetadata', { enumerable: false });
        Object.defineProperty(record.metaMetadata, 'brandId', { enumerable: false });
        const service = load(record, row);
        const result = await service.getDeletedRecordMeta(oid, brand);
        assert.equal(result?.metaMetadata.brandId, brand.id);
        assert.equal(result.metaMetadata.type, 'plan');
        record.metaMetadata.brandId = 'foreign';
        assert.equal(await service.getDeletedRecordMeta(oid, brand), null);
      });

      it('materializes inherited identity once without inheriting lifecycle on the ' + path, async () => {
        const record = snapshot();
        const reads = { oid: 0, meta: 0, brand: 0 };
        const meta = Object.create({
          get brandId() { return ++reads.brand === 1 ? brand.id : 'foreign'; },
        });
        Object.setPrototypeOf(record, {
          get redboxOid() { return ++reads.oid === 1 ? oid : 'other'; },
          get metaMetadata() { reads.meta++; return meta; },
          get lifecycle() { return operation; },
          unrelated: 'private',
        });
        for (const key of ['redboxOid', 'metaMetadata', 'lifecycle']) Reflect.deleteProperty(record, key);
        const row = wrapper(record);
        delete row.lifecycleOperation;
        const result = await load(record, row).getDeletedRecordMeta(oid, brand);
        assert(result);
        for (let i = 0; i < 2; i++) {
          assert.equal(result.redboxOid, oid);
          assert.equal(result.metaMetadata.brandId, brand.id);
        }
        assert.deepEqual(reads, { oid: 1, meta: 1, brand: 1 });
        assert.equal(result.lifecycle, undefined);
        assert.equal(result.unrelated, undefined);
        assert.deepEqual(result.metadata.created, new Date(123));
      });

      it('keeps state strings and drops object-valued state on the ' + path, async () => {
        const record = snapshot();
        record.lifecycleState = 'restore-pending';
        const row = wrapper(record);
        const service = load(record, row);
        assert.equal((await service.getDeletedRecordMeta(oid, brand))?.lifecycleState, legacy ? 'restore-pending' : 'deleted');
        Object.defineProperty(legacy ? record : row, 'lifecycleState', { value: operation, enumerable: true });
        assert.equal((await service.getDeletedRecordMeta(oid, brand))?.lifecycleState, undefined);
      });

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
