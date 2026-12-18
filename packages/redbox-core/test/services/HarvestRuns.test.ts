import { createMockSails } from './testHelper';
import { createHash } from 'node:crypto';
import { serializeRedboxCanonicalJsonV1 } from '../../src/record-contract/canonical-json';
import { strict as assert } from 'node:assert';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { Services } from '../../src/records/HarvestRuns';
import { createRecordSaveContext, isRecordSaveContext } from '../../src/RecordSaveResponse';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel';
import type { UserModel } from '../../src/model/storage/UserModel';

const brand = { id: 'one', roles: [{ id: 'r', name: 'Editor' }] } as BrandingModel;
const type = Object.assign(new RecordTypeModel(), { name: 'sample' });
const user = { id: 'u', username: 'actor', roles: [{ id: 'r' }] } as UserModel;
const data = { title: 'incoming' };
const legacy = { records: [{ harvest_id: 'h', metadata: { data } }] };
const compatibility = { records: [{ harvestId: 'h', recordRequest: { metadata: data, workflowStage: 'review' } }] };
const api = createRecordSaveContext({
  routeFamily: 'api',
  operation: 'create',
  validationOperation: 'edit',
  validationRequestParameters: { key: ['value'] },
  recordSchemaIfMatch: 'v1',
});

function fixture(enabled = false) {
  const snapshot = {
    redboxOid: 'oid',
    metadata: { title: 'saved' },
    metaMetadata: { brandId: 'one' },
    harvestSource: { old: true },
  };
  const saved = { wasPersisted: () => true, oid: 'new', outcome: 'saved' };
  const records = {
    create: sinon.stub().resolves(saved),
    updateMetaInternal: sinon.stub().resolves(saved),
    getMeta: sinon.stub().resolves(snapshot),
    hasEditAccess: sinon.stub().returns(true),
    setWorkflowStepRelatedMetadata: sinon.stub(),
  };
  const storage = { findHarvestRecords: sinon.stub().resolves([snapshot]) };
  const workflows = { get: sinon.stub().returns(of({ name: 'review' })) };
  const runs = { findRun: sinon.stub().resolves({ id: 'run' }) };
  const log = { ...nothingLogger, warn: sinon.stub(), error: sinon.stub() };
  const service = new Services.HarvestRunService({
    records,
    storage,
    workflows,
    repository: { runs, chunks: {}, events: {} },
    config: { recordSchema: { enabled } },
    log,
  } as unknown as ConstructorParameters<typeof Services.HarvestRunService>[0]);
  return { service, records, storage, workflows, runs, log, snapshot };
}

describe('Owned harvest submissions', () => {
  it('keeps history and admission local while failed accepted work drains', async () => {
    const first = fixture(),
      second = fixture();
    let fail!: (e: Error) => void;
    first.storage.findHarvestRecords.returns(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    const work = first.service.submitLegacyRecords(brand, type, legacy, false, user);
    first.service.quiesce();
    let done = false;
    const drained = first.service.drain().then(() => {
      done = true;
    });
    await assert.rejects(first.service.submitCompatibilityRecords(brand, type, compatibility, 'ignore', user), {
      statusCode: 503,
    });
    assert.equal(await first.service.runExists(brand, 'run'), true);
    assert.deepEqual(first.runs.findRun.firstCall.args, [{ id: 'run', brandId: 'one' }]);
    assert(second.runs.findRun.notCalled);
    await second.service.submitLegacyRecords(brand, type, legacy, true, user);
    assert(second.records.updateMetaInternal.calledOnce);
    assert.equal(done, false);
    fail(new Error('storage offline'));
    await assert.rejects(work, /storage offline/);
    await drained;
    assert(done);
  });
  for (const mode of ['ignore', 'create', 'update']) {
    it('checks browser edit access before ' + mode + ' on an identical match', async () => {
      const { service, records, snapshot } = fixture();
      snapshot.metadata = data;
      records.hasEditAccess.returns(false);
      const ctx = createRecordSaveContext({ routeFamily: 'browser', operation: 'update' });
      const [result] = await service.submitCompatibilityRecords(brand, type, compatibility, mode, user, ctx);
      assert.equal(result.message, 'Access Denied');
      assert.equal(result.oid, '');
      assert.notEqual(records.hasEditAccess.firstCall.args[2][0], user.roles![0]);
      assert(records.create.notCalled && records.getMeta.notCalled);
    });
  }
  it('refuses a cross-brand legacy match without consulting permissions', async () => {
    const { service, records, snapshot } = fixture();
    snapshot.metaMetadata.brandId = 'other';
    const [result] = await service.submitLegacyRecords(brand, type, legacy, false, user, api);
    assert.equal(result.status, false);
    assert(records.hasEditAccess.notCalled && records.getMeta.notCalled);
  });
  it('preserves trusted validation fields and invalidates legacy signatures on compatibility saves', async () => {
    const { service, records, snapshot } = fixture();
    await service.submitCompatibilityRecords(brand, type, compatibility, 'merge', user, api);
    const [write] = records.updateMetaInternal.firstCall.args;
    assert.equal(write.record.harvestSource, null);
    assert.deepEqual(snapshot.harvestSource, { old: true });
    assert.equal(write.authorization.kind, 'record-edit');
    assert.equal(write.metadataMode, 'merge');
    assert.equal(write.enforceWorkflowGuards, true);
    assert(isRecordSaveContext(write.context));
    assert.equal(write.context.operation, 'update');
    assert.equal(write.context.ifMatch, 'v1');
    assert.deepEqual(write.context.validationRequestParameters, api.validationRequestParameters);
    assert.equal(write.context.validationOperation, 'edit');
  });
  it('rejects a copied context before storage when schemas are enabled', async () => {
    const { service, storage } = fixture(true);
    await assert.rejects(
      service.submitLegacyRecords(brand, type, legacy, false, user, { ...api }),
      /createRecordSaveContext/
    );
    assert(storage.findHarvestRecords.notCalled);
  });
  it('reports missing IDs before policy refusal in input order without storage', async () => {
    const { service, storage } = fixture();
    const restricted = { ...type, definitionSettings: { enforceFormWritePolicy: true } } as RecordTypeModel;
    const results = await service.submitLegacyRecords(
      brand,
      restricted,
      { records: [{}, ...legacy.records] },
      false,
      user
    );
    assert.match(results[0].message, /HarvestId/);
    assert.match(results[1].message, /form write policy/);
    assert(storage.findHarvestRecords.notCalled);
  });
  it('continues after create errors and warns on workflow failure without losing a persisted result', async () => {
    const { service, records, workflows, log } = fixture();
    records.create.onFirstCall().rejects(new Error('cannot create'));
    workflows.get.throws(new Error('missing stage'));
    const body = { records: [{ harvestId: 'first' }, ...compatibility.records] };
    const results = await service.submitCompatibilityRecords(brand, type, body, 'create', user);
    assert.deepEqual(
      results.map(r => [r.harvestId, r.status]),
      [
        ['first', false],
        ['h', true],
      ]
    );
    assert.match(results[0].message, /cannot create/);
    assert(!('harvestId' in records.create.secondCall.args[1]));
    assert(log.error.calledOnce && log.warn.calledOnce);
  });
  it('passes the created request to the workflow setter after persistence', async () => {
    const { service, records, storage, workflows } = fixture();
    storage.findHarvestRecords.resolves([]);
    await service.submitCompatibilityRecords(brand, type, compatibility, 'update', user);
    sinon.assert.callOrder(records.create, workflows.get, records.setWorkflowStepRelatedMetadata);
    assert.equal(records.setWorkflowStepRelatedMetadata.firstCall.args[0], records.create.firstCall.args[1]);
  });
  it('preserves the cached snapshot on a stale full-record write', async () => {
    const { service, records, snapshot } = fixture();
    records.updateMetaInternal.resolves({
      wasPersisted: () => false,
      outcome: 'rejected',
      problems: [{ kind: 'conflict', issues: [{ code: 'record-revision-stale' }] }],
    });
    const body = { records: [{ harvest_id: 'h', metadata: { data: { sourceMetadata: 'source' } } }] };
    const [result] = await service.submitLegacyRecords(brand, type, body, true, user);
    assert.equal(result.errorCode, 'record-revision-stale');
    assert.equal(records.updateMetaInternal.firstCall.args[0].record.metaMetadata.sourceMetadata, 'source');
    assert.deepEqual(snapshot.metaMetadata, { brandId: 'one' });
    assert.deepEqual(snapshot.harvestSource, { old: true });
  });
  it('returns a compact response for a non-Error update failure', async () => {
    const { service, records, log } = fixture();
    records.getMeta.callsFake(async () => {
      throw 'unavailable';
    });
    const [result] = await service.submitLegacyRecords(brand, type, legacy, false, user);
    assert.equal(result.message, 'Failed to update meta');
    assert(log.error.calledOnce);
  });
  it('skips normalized and raw replays but saves a changed actor or merge mode', async () => {
    const { service, records, storage, snapshot } = fixture();
    storage.findHarvestRecords.resolves([]);
    await service.submitLegacyRecords(brand, type, legacy, false, user);
    const source = records.create.firstCall.args[1].harvestSource;
    assert.equal(source.algorithm, 'redbox-legacy-harvest-source-v2');
    storage.findHarvestRecords.resolves([{ ...snapshot, harvestSource: source }]);
    await service.submitLegacyRecords(brand, type, legacy, false, user);
    await service.submitLegacyRecords(
      brand,
      type,
      { records: [{ harvest_id: 'h', metadata: { data: snapshot.metadata } }] },
      true,
      user
    );
    assert(records.updateMetaInternal.notCalled);
    await service.submitLegacyRecords(brand, type, legacy, true, user);
    await service.submitLegacyRecords(brand, type, legacy, false, { ...user, id: 'other' } as UserModel);
    assert(records.updateMetaInternal.calledTwice);
  });
  it('falls back to strict comparison for non-JSON input and clears the prior signature', async () => {
    const { service, records } = fixture();
    await service.submitLegacyRecords(
      brand,
      type,
      { records: [{ harvest_id: 'h', metadata: { data: { date: new Date(0) } } }] },
      false,
      user
    );
    assert.equal(records.updateMetaInternal.firstCall.args[0].record.harvestSource, null);
  });
});

for (const adapter of ['host', 'owned']) {
  describe(`Legacy source integrity (${adapter})`, () => {
    let providers: ReturnType<typeof fixture>;
    let service: Pick<Services.HarvestRunService, 'submitLegacyRecords' | 'submitCompatibilityRecords'>;
    const restore: Array<() => void> = [];

    function install(target: object, key: string, value: unknown) {
      const previous = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { configurable: true, writable: true, value });
      restore.push(() => {
        if (previous) Object.defineProperty(target, key, previous);
        else Reflect.deleteProperty(target, key);
      });
    }

    beforeEach(() => {
      providers = fixture();
      service = providers.service;
      if (adapter === 'host') {
        install(globalThis, 'sails', createMockSails());
        install(globalThis, '_', require('lodash'));
        const host: typeof import('../../src/services/HarvestRunService') = require('../../src/services/HarvestRunService');
        install(globalThis, 'RecordsService', providers.records);
        install(globalThis, 'WorkflowStepsService', providers.workflows);
        install(sails.services, sails.config.storage?.serviceName ?? 'RedboxJavaStorageService', providers.storage);
        service = new host.Services.HarvestRunService();
      }
    });

    afterEach(() => {
      for (const undo of restore.splice(0).reverse()) undo();
    });

    function submit(input: object, merge = false) {
      const body = { records: [{ harvest_id: 'h', metadata: { data: input } }] };
      return service.submitLegacyRecords(brand, type, body, merge, user);
    }

    function hash(input: object) {
      return createHash('sha256').update(serializeRedboxCanonicalJsonV1(input)).digest('hex');
    }

    for (const merge of [false, true]) {
      it(`creates and replays the complete payload with a metadata field, merge=${merge}`, async () => {
        const { storage, records, workflows, snapshot } = providers;
        storage.findHarvestRecords.resolves([]);
        const input = { title: 'Activity', metadata: { nested: 1 }, owner: 'one', workflowStage: 'review' };
        await submit(input, merge);
        const request = records.create.firstCall.args[1];
        assert.equal(request.metadata, input);
        assert.equal(request.harvestSource.metadataHash, hash(input));
        assert.equal(request.harvestSource.mode, merge ? 'merge' : 'replace');
        assert.deepEqual(workflows.get.firstCall.args, [type, 'review']);
        storage.findHarvestRecords.resolves([{ ...snapshot, harvestSource: request.harvestSource }]);
        const [retry] = await submit(input, merge);
        assert.match(retry.message, /skip update/);
        assert(records.updateMetaInternal.notCalled);
      });
    }

    it('keeps sibling fields on unsigned legacy creates and unwraps compatibility requests once', async () => {
      const { storage, records } = providers;
      storage.findHarvestRecords.resolves([]);
      const input = { metadata: 'field', when: new Date(0), title: 'Activity' };
      await submit(input);
      const body = { records: [{ harvestId: 'h', recordRequest: { metadata: input } }] };
      await service.submitCompatibilityRecords(brand, type, body, 'create', user);
      for (const call of records.create.getCalls()) {
        assert.equal(call.args[1].metadata, input);
        assert.equal(call.args[1].harvestSource, undefined);
      }
      assert.equal(records.create.firstCall.args[1].harvestId, 'h');
      assert.equal(records.create.secondCall.args[1].harvestId, undefined);
    });

    it('compares the latest nested value after lookup and signs the raw delta after loading', async () => {
      const { storage, records, snapshot } = providers;
      const input = { people: [{ name: 'initial' }] };
      storage.findHarvestRecords.resolves([]);
      await submit(structuredClone(input));
      const previous = records.create.firstCall.args[1].harvestSource;
      storage.findHarvestRecords.callsFake(async () => {
        input.people[0].name = 'after lookup';
        return [{ ...snapshot, harvestSource: previous }];
      });
      records.getMeta.callsFake(async () => {
        input.people[0].name = 'after load';
        return snapshot;
      });
      await submit(input);
      const [write] = records.updateMetaInternal.firstCall.args;
      assert.equal(write.metadata, input);
      assert.equal(write.record.harvestSource.metadataHash, hash(input));
      assert.notEqual(write.record.harvestSource.metadataHash, previous.metadataHash);
    });

    it('clears a previously valid signature if loading introduces non-JSON data', async () => {
      const { records, snapshot } = providers;
      const input: { values: unknown[] } = { values: ['before'] };
      records.getMeta.callsFake(async () => {
        input.values.push(new Date(0));
        return snapshot;
      });
      await submit(input);
      const [write] = records.updateMetaInternal.firstCall.args;
      assert.equal(write.metadata, input);
      assert.equal(write.record.harvestSource, null);
      assert.deepEqual(snapshot.harvestSource, { old: true });
    });
  });
}
