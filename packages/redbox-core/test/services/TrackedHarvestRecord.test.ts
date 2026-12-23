import { strict as assert } from 'node:assert';
import * as sinon from 'sinon';
import type { HarvestTrackedRecordRequest } from '../../src/HarvestRunService';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel';
import type { UserModel } from '../../src/model/storage/UserModel';
import { createRecordSaveContext, isRecordSaveContext } from '../../src/RecordSaveResponse';
import { TrackedHarvestRecord, type ProcessingContext } from '../../src/records/TrackedHarvestRecord';
import { consumeTrackedCreateRollback } from '../../src/services/tracked-harvest-rollback';

const brand = { id: 'brand' } as BrandingModel;
const user = { id: 'user', roles: [{ id: 'editor' }] } as UserModel;
const run = { id: 'run', sourceRunId: 'feed', brandId: 'brand', recordType: 'sample' };
const type = new RecordTypeModel();

function fixture(enabled = false, failedSnapshotMaxBytes = 0) {
  const row = {
    redboxOid: 'old',
    revision: 4,
    metadata: { title: 'old' },
    metaMetadata: { brandId: brand.id },
    harvestSource: { signature: 'original' },
  };
  const saved = {
    oid: 'new',
    outcome: 'saved',
    wasPersisted: () => true,
    concurrency: { savedRevision: 0, revision: 12 },
  };
  const records = {
    create: sinon.stub().resolves(saved),
    updateMetaInternal: sinon.stub().resolves(saved),
    getMeta: sinon.stub().resolves(row),
    delete: sinon.stub().resolves({ isSuccessful: () => true }),
    restoreRecord: sinon.stub().resolves({ isSuccessful: () => true }),
    hasEditAccess: sinon.stub().returns(true),
  };
  const config = { recordSchema: { enabled }, harvestRuns: { failedSnapshotMaxBytes } };
  const input = { records, config };
  const processor = new TrackedHarvestRecord(input);
  const context: ProcessingContext = {
    existingByHarvestId: new Map([['id', [row]]]),
    duplicateHarvestIds: new Set(),
    events: [],
  };
  const metadata = { title: 'changed', optional: undefined };
  function process(
    request: Partial<HarvestTrackedRecordRequest> = {},
    routeFamily: 'api' | 'browser' | 'internal' = 'internal'
  ) {
    return processor.processTrackedRecord(
      brand,
      type,
      run,
      { id: 'chunk' },
      { harvestId: 'id', recordRequest: { metadata }, ...request },
      user,
      createRecordSaveContext({ routeFamily, operation: 'create', recordSchemaIfMatch: 'tag' }),
      context
    );
  }
  return { process, input, row, metadata, records, context, saved };
}

describe('Tracked harvest record processing', () => {
  it('buffers one independent JSON snapshot per refusal in precedence order', async () => {
    const { process, metadata, context, records } = fixture();
    context.duplicateHarvestIds.add('id');
    context.writePolicyError = 'unsupported';
    await process({ operation: 'invalid', harvestId: ' ' });
    await process({ operation: 'invalid' });
    await process();
    delete context.writePolicyError;
    await process();
    metadata.title = 'later';
    assert.deepEqual(
      context.events.map(e => e.errorCode),
      ['missing-harvest-id', 'invalid-operation', 'form-write-policy-unsupported', 'duplicate-harvest-id-in-chunk']
    );
    assert.deepEqual(context.events[2].recordSnapshot, {
      harvestId: 'id',
      operation: 'upsert',
      updateStrategy: 'replace',
      recordRequest: { metadata: { title: 'changed' } },
    });
    assert(records.getMeta.notCalled);
  });

  it('uses UTF-8 bytes and accepts a snapshot exactly at the quota', async () => {
    const f = fixture();
    const request = { operation: 'invalid', reason: 'é' };
    await f.process(request);
    const json = JSON.stringify(f.context.events[0].recordSnapshot);
    const bytes = Buffer.byteLength(json);
    for (const limit of [bytes, bytes - 1]) {
      const other = fixture(false, limit);
      await other.process(request);
      assert.deepEqual(
        other.context.events[0].recordSnapshot,
        limit === bytes ? JSON.parse(json) : { truncated: true, sizeBytes: bytes, preview: json.slice(0, -1) }
      );
    }
  });

  for (const symbol of ['é', '漢', '🌱']) {
    it(`keeps the longest complete prefix at every byte boundary inside ${symbol}`, async () => {
      const request = { operation: 'bad', reason: 'é' + symbol + '!' };
      const f = fixture();
      await f.process(request);
      const json = JSON.stringify(f.context.events[0].recordSnapshot);
      const prefix = json.slice(0, json.indexOf(request.reason) + 1);
      const width = Buffer.byteLength(symbol);
      for (let offset = 0; offset <= width; offset++) {
        const limit = Buffer.byteLength(prefix) + offset;
        const other = fixture(false, limit);
        await other.process(request);
        const preview = offset === width ? prefix + symbol : prefix;
        const snapshot = other.context.events[0].recordSnapshot;
        assert.deepEqual(snapshot, { truncated: true, sizeBytes: Buffer.byteLength(json), preview });
        assert(Buffer.byteLength(String(snapshot?.preview)) <= limit);
      }
    });
  }

  for (const operation of ['create', 'upsert']) {
    it(`binds ${operation} compensation before a later save reuses the provider response`, async () => {
      const { process, records, saved } = fixture();
      const result = await process({ operation, harvestId: 'fresh' });
      saved.oid = 'later';
      saved.concurrency.savedRevision = 1;
      saved.wasPersisted = () => false;
      await result.rollback!();
      const [oid, , payload, , , context] = records.delete.firstCall.args;
      assert.equal(oid, 'new');
      assert.equal(payload, records.create.firstCall.args[1]);
      assert.equal(context.concurrency.expectedRevision, 0);
      assert.deepEqual(consumeTrackedCreateRollback(context), { oid: 'new', brandId: 'brand', harvestId: 'fresh' });
      assert.equal(consumeTrackedCreateRollback(context), undefined);
    });

    it(`never upgrades missing ${operation} compensation facts after persistence`, async () => {
      const { process, records, saved } = fixture();
      const response = { ...saved, concurrency: { revision: 3, savedRevision: undefined as number | undefined } };
      records.create.resolves(response);
      const result = await process({ operation, harvestId: 'fresh' });
      assert.equal(result.response.outcome, 'created');
      response.concurrency.savedRevision = 3;
      await assert.rejects(result.rollback!(), /committed identity and revision/);
      assert(records.delete.notCalled);
    });
  }

  for (const operation of ['update', 'upsert', 'delete']) {
    it(`pins the provider through ${operation} access, write and rollback only for that record`, async () => {
      const { process, records, input } = fixture();
      const next = fixture().records;
      records.hasEditAccess.callsFake(() => {
        input.records = next;
        return true;
      });
      for (const provider of [records, next]) {
        const result = await process({ operation }, 'browser');
        await result.rollback!();
        assert(provider.hasEditAccess.calledOnce);
        if (operation === 'delete') {
          assert(provider.delete.calledOnce);
          assert(provider.restoreRecord.calledOnce);
        } else {
          assert(provider.getMeta.calledOnce);
          assert(provider.updateMetaInternal.calledTwice);
        }
      }
    });
  }

  it('does not resolve a provider for an internal unchanged record or foreign brand', async () => {
    const { process, input, row } = fixture();
    Object.defineProperty(input, 'records', {
      get() {
        throw new Error('unexpected provider');
      },
    });
    assert.equal((await process({ recordRequest: { metadata: row.metadata } })).response.outcome, 'unchanged');
    row.metaMetadata.brandId = 'foreign';
    assert.equal((await process({}, 'api')).response.message, 'Access Denied');
  });

  for (const route of ['api', 'browser'] as const) {
    it(`checks ${route} ownership before revealing an existing or ignored record`, async () => {
      const { process, row, records, context } = fixture();
      row.metaMetadata.brandId = 'other';
      assert.equal((await process({ operation: 'create' }, route)).response.oid, '');
      assert(records.hasEditAccess.notCalled);
      row.metaMetadata.brandId = brand.id;
      records.hasEditAccess.returns(false);
      await process({ updateStrategy: 'ignoreIfExists' }, route);
      assert.deepEqual(
        context.events.map(e => e.errorCode),
        ['access-denied', 'access-denied']
      );
      assert.notEqual(records.hasEditAccess.firstCall.args[2][0], user.roles[0]);
      assert(records.getMeta.notCalled);
    });

    it(`preserves ${route} validation input and enforces edit and workflow checks`, async () => {
      const { process, records, metadata, row, context } = fixture(true);
      await process({ operation: 'update', updateStrategy: 'ignoreIfExists' }, route);
      const [write] = records.updateMetaInternal.firstCall.args;
      assert.equal(write.authorization.kind, 'record-edit');
      assert.equal(write.enforceWorkflowGuards, true);
      assert.equal(write.metadata, metadata);
      assert.equal(write.metadataMode, 'replace');
      assert.equal(write.record.harvestSource, null);
      assert.equal(row.harvestSource.signature, 'original');
      assert(isRecordSaveContext(write.context));
      assert.equal(write.context.ifMatch, 'tag');
      assert.equal(context.events[0].recordSnapshot, undefined);
    });
  }

  for (const enabled of [false, true]) {
    it(`compensates revision zero from a detached prewrite snapshot with schema enabled = ${enabled}`, async () => {
      const { process, records, row, input } = fixture(enabled);
      const result = await process({ updateStrategy: 'merge' });
      input.records = fixture().records;
      row.metadata.title = 'subsequent';
      await result.rollback!();
      const [write] = records.updateMetaInternal.secondCall.args;
      assert.equal(write.record.revision, 0);
      assert.equal(write.record.metadata.title, 'old');
      assert.equal(write.record.harvestSource.signature, 'original');
      assert.equal(write.triggerPreSaveTriggers, false);
      assert.equal(write.triggerPostSaveTriggers, false);
      assert.equal(write.context.validationBypass?.reason, enabled ? 'trusted-data-migration' : undefined);
      assert(input.records.updateMetaInternal.notCalled);
    });
  }

  it('never substitutes the response reload revision for an absent saved revision', async () => {
    const { process, records } = fixture();
    records.updateMetaInternal.resolves({ wasPersisted: () => true, concurrency: { revision: 9 } });
    assert.equal((await process()).rollback, undefined);
  });

  it('propagates a structured stale conflict ahead of the generic update failure', async () => {
    const { process, records, context } = fixture();
    records.updateMetaInternal.resolves({
      wasPersisted: () => false,
      problems: [{ kind: 'conflict', issues: [{ code: 'record-revision-stale' }] }],
    });
    const result = await process();
    assert.equal(result.response.message, 'Failed to update meta');
    assert.equal(result.response.errorCode, 'record-revision-stale');
    assert.equal(context.events[0].errorCode, result.response.errorCode);
    assert.equal(result.rollback, undefined);
  });

  it('keeps the original create payload, provider and single-use delete authority', async () => {
    const { process, input, records } = fixture();
    const result = await process({ harvestId: 'new-id' }, 'api');
    input.records = fixture().records;
    await result.rollback!();
    const args = records.delete.firstCall.args;
    assert.equal(args[2], records.create.firstCall.args[1]);
    assert.equal(records.create.firstCall.args[7].operation, 'create');
    assert.equal(args[5].concurrency.expectedRevision, 0);
    assert.deepEqual(consumeTrackedCreateRollback(args[5]), { oid: 'new', brandId: 'brand', harvestId: 'new-id' });
    assert.equal(consumeTrackedCreateRollback(args[5]), undefined);
  });

  it('restores through the deleting provider and surfaces a failed restore', async () => {
    const { process, input, records } = fixture();
    const result = await process({ operation: 'delete' }, 'browser');
    input.records = fixture().records;
    const ctx = records.delete.firstCall.args[5];
    assert(isRecordSaveContext(ctx));
    assert.equal(ctx.operation, 'delete');
    assert.equal(ctx.routeFamily, 'browser');
    records.restoreRecord.resolves({ isSuccessful: () => false });
    await assert.rejects(result.rollback!(), /Failed to rollback deleted record old/);
    assert(records.restoreRecord.calledOnceWithExactly('old', user));
  });

  for (const operation of ['create', 'update', 'delete']) {
    it(`buffers non-Error ${operation} failures without compensation`, async () => {
      const { process, records, context } = fixture();
      const writer =
        operation === 'update' ? records.updateMetaInternal : records[operation === 'delete' ? 'delete' : 'create'];
      writer.callsFake(() => {
        throw 'offline';
      });
      const result = await process({ operation, harvestId: operation === 'create' ? 'absent' : 'id' });
      assert.equal(result.response.message, 'offline');
      assert.equal(result.rollback, undefined);
      assert.deepEqual(
        context.events.map(e => e.errorCode),
        [operation + '-failed']
      );
    });
  }
});
