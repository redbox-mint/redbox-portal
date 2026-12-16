import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { of } from 'rxjs';
import { stub } from 'sinon';
import { record } from '../../src/config/record.config';
import { jsonld } from '../../src/config/jsonld.config';
import { Services, type RecordPipelineInput, type RecordPipelineConfig } from '../../src/records/Records';
import { Services as Host } from '../../src/services/RecordsService';
import type { RecordsService } from '../../src/RecordsService';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { createRecordSaveContext } from '../../src/RecordSaveResponse';
import { RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION } from '../../src/RecordStorageConcurrency';
import { routeFormAllowed } from '../../src/RecordRouteForm';

const brand = { id: 'brand', name: 'default' } as BrandingModel;
const actor = { username: 'researcher' };

function fixture() {
  const config: RecordPipelineConfig = { record: structuredClone(record), jsonld };
  const grants = { edit: [actor.username], view: [], viewRoles: [], editRoles: [], editPending: [], viewPending: [] };
  const row: RecordModel = {
    id: 'row', harvestId: '', dateCreated: '2026-01-01', lastSaveDate: '2026-01-02',
    redboxOid: 'record', revision: 4, metadata: { title: 'Stored' },
    metaMetadata: { type: 'plan', form: 'edit', brandId: brand.id, createdBy: actor.username, searchCore: 'plan', attachmentFields: [] },
    workflow: { stage: 'draft', stageLabel: 'Draft' }, authorization: { ...grants, stored: structuredClone(grants) },
  };
  const type = { name: 'plan', searchable: false };
  const draft = { name: 'draft', starting: true, config: { form: 'edit', authorization: { editRoles: [], viewRoles: [] } } };
  const hidden = { name: 'review', hidden: true, config: { form: 'alternate' } };
  const create = stub().resolves({ success: true, oid: 'record', isSuccessful: () => true });
  const updateMeta = stub().resolves({ success: true, oid: 'record', isSuccessful: () => true });
  const createRecordAudit = stub().resolves({ success: true, isSuccessful: () => true });
  const resolve = stub().resolves({ status: 'unresolved', shouldBlock: false, mode: 'shadow', diagnostics: [] });
  const resolveHook = stub();
  const emitSecurityEvent = stub().resolves();
  const getRole = stub().returns({ id: 'local-role' });
  const get = stub().returns(of(type));
  const getFormByName = stub().callsFake((name: string) => of({
    name, branding: brand.id, configuration: { name, componentDefinitions: [] }, attachmentFields: [],
  }));
  const input: RecordPipelineInput = {
    config, log: nothingLogger,
    storageService: {
      getMeta: stub().callsFake(async () => structuredClone(row)), create, updateMeta, createRecordAudit,
      getCapabilities: stub().returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION }),
      createBatch: stub(), provideUserAccessAndRemovePendingAccess: stub(), getRelatedRecords: stub(),
      delete: stub(), updateNotificationLog: stub(), restoreRecord: stub(), destroyDeletedRecord: stub(),
      getDeletedRecordMeta: stub(), getRecords: stub(), getDeletedRecords: stub(), exportAllPlans: stub(),
      exists: stub(), getRecordAudit: stub(), getIntegrationAudit: stub(),
    },
    searchService: { index: stub().resolves(true), searchFuzzy: stub(), remove: stub(), searchAdvanced: stub() },
    queueService: { now: stub().resolves(), every: stub(), schedule: stub(), scheduleUnique: stub() },
    datastreamService: {
      listDatastreams: stub().resolves([]), addDatastreams: stub(), updateDatastream: stub(),
      removeDatastream: stub(), addDatastream: stub(), addAndRemoveDatastreams: stub(), getDatastream: stub(),
    },
    repository: { records: { find: stub(), count: stub() } },
    branding: { getDefault: () => brand, getBrandById: () => brand, getBrand: () => brand },
    recordTypes: { get },
    workflows: {
      getFirst: stub().returns(of(draft)), get: stub().returns(of(draft)),
      getAllForRecordType: stub().returns(of([draft])),
      getAllForRecordTypeIncludingHidden: stub().returns(of([draft, hidden])),
    },
    forms: { getFormByName, getForm: stub().resolves({ name: 'edit' }), buildClientFormConfig: stub() },
    consistency: { projectMetadataClientFormConfig: stub() }, evaluateContextVariables: () => ({}),
    validation: { resolve }, roles: { getRole }, users: { getUserWithUsername: stub() },
    stagingDisk: stub(), translation: { t: key => key }, prepareSourceIntent: stub(),
    wakeFigshareRecord: stub().resolves(), resolveHook, emitSecurityEvent,
  };
  const service = new Services.Records(input);
  return { input, service, row, type, hidden, get, create, updateMeta, resolve, createRecordAudit, emitSecurityEvent, getRole, resolveHook };
}

describe('Application-owned Records', () => {
  it('runs create and update through validation and delivers redacted audits', async () => {
    const f = fixture();
    const service: RecordsService = f.service;
    const created = await service.create(brand, { metadata: { title: 'New' } }, f.type, { ...actor }, false, false);
    assert.ok(created.wasPersisted(), JSON.stringify(created));
    const updated = await service.updateMeta(brand, 'record', f.row, { ...actor, password: 'private-marker', token: 'private-marker' }, false, false);
    assert.ok(updated.wasPersisted(), JSON.stringify(updated));
    await f.service.drain();
    assert.equal(f.create.callCount, 1);
    assert.equal(f.updateMeta.callCount, 1);
    assert.ok(f.resolve.called);
    assert.equal(f.createRecordAudit.callCount, 2);
    assert.equal(f.emitSecurityEvent.callCount, 2);
    assert.notEqual(f.emitSecurityEvent.firstCall.args[0], f.createRecordAudit.firstCall.args[0]);
    assert.doesNotMatch(JSON.stringify(f.createRecordAudit.args), /private-marker/);
  });

  it('rejects a blocking validation result before persistence', async () => {
    const f = fixture();
    f.resolve.resolves({ status: 'unresolved', shouldBlock: true, mode: 'enforce', diagnostics: [] });
    const result = await f.service.create(brand, { metadata: { title: 'Blocked' } }, f.type, actor, false, false);
    assert.equal(result.wasPersisted(), false);
    assert.ok(f.resolve.called);
    assert.equal(f.create.callCount, 0);
    assert.equal(f.createRecordAudit.callCount, 0);
  });

  it('does not write a stale browser submission against a newer stored revision', async () => {
    const f = fixture();
    f.get.returns(of({ ...f.type, concurrentModification: { mode: 'strict' } }));
    const formFingerprint = await f.service.getRecordFormFingerprint(f.row, f.type);
    const context = createRecordSaveContext({
      routeFamily: 'browser', operation: 'update',
      concurrency: { expectedRevision: 3, entityTagSupplied: false, formFingerprint },
    });
    const response = await f.service.updateMeta(brand, 'record', f.row, actor, false, false, {}, undefined, context);
    assert.equal(response.problems[0].issues[0].code, 'record-revision-stale');
    assert.equal(response.concurrency?.currentRevision, 4);
    assert.equal(f.updateMeta.callCount, 0);
  });

  it('uses the hidden form source for alternate routes and configuration drift', async () => {
    const f = fixture();
    const fingerprint = () => f.service.getRecordFormFingerprint(f.row, f.type);
    const first = await fingerprint();
    assert.ok(first);
    const allowed = () => routeFormAllowed(f.row, 'alternate', () => true, undefined, f.input);
    assert.equal(await allowed(), true);
    f.hidden.config.form = 'new-form';
    assert.notEqual(await fingerprint(), first);
    assert.equal(await allowed(), false);
  });

  it('resolves roles on the active brand and projects only named creator grants', async () => {
    const f = fixture();
    const step = { config: { authorization: { transitionRoles: ['Reviewer'] } } };
    const reviewer = { roles: [{ id: 'local-role' }] };
    assert.ok(f.service.hasTransitionRoleAuthorization(step, reviewer, brand));
    assert.deepEqual(f.getRole.firstCall.args, [brand, 'Reviewer']);
    f.getRole.returns({ id: 'different-role' });
    assert.equal(f.service.hasTransitionRoleAuthorization(step, reviewer, brand), false);
    for (const namespace of ['record', 'sails.services.rdmpservice']) {
      const pre = [{ function: namespace + '.assignPermissions', options: { recordCreatorPermissions: 'edit' } }];
      f.get.returns(of({ ...f.type, hooks: { onCreate: { pre } } }));
      assert.equal(await f.service.hasCreateAccess(brand, actor, [], 'plan', 'draft'), namespace === 'record');
    }
  });

  it('keeps instance overrides isolated and binds the Sails extension receiver', async () => {
    const a = fixture(), b = fixture();
    a.service.storageService = b.input.storageService;
    assert.notEqual(a.service.storageService, a.input.storageService);
    assert.equal(b.service.storageService, b.input.storageService);
    class Extension extends Host.Records {
      override async getMeta(oid: string) { return { ...a.row, redboxOid: oid, owner: this }; }
    }
    const host = new Extension();
    const bound = host.exports().getMeta as Extension['getMeta'];
    assert.equal((await bound('legacy')).owner, host);
    const uninitialized: Host.Records = Object.create(Host.Records.prototype);
    uninitialized.storageService = a.input.storageService;
    assert.deepEqual(await uninitialized.getMeta('record'), a.row);
  });

  it('recomputes a conflict when a structural writer borrows the host method', async () => {
    const f = fixture();
    const updateMetaInternal = stub();
    updateMetaInternal.onFirstCall().resolves({
      outcome: 'not-saved', problems: [{ issues: [{ code: 'record-revision-stale' }] }],
    });
    updateMetaInternal.onSecondCall().resolves({ outcome: 'saved' });
    const getMeta = stub();
    getMeta.onFirstCall().resolves(f.row);
    getMeta.onSecondCall().resolves({ ...f.row, revision: 5 });
    const owner = { log: nothingLogger, getMeta, updateMetaInternal };
    const result = await Host.Records.prototype.mutateMetaInternal.call(owner, {
      oid: 'record', actor: { kind: 'service', id: 'fixture' }, authorization: { kind: 'service' },
      mutate: snapshot => snapshot, retry: { idempotent: true, recomputable: true, maxAttempts: 2 },
    });
    assert.equal(result.outcome, 'saved');
    assert.deepEqual(updateMetaInternal.args.map(([options]) => options.record.revision), [4, 5]);
  });

  it('keeps a submitted audit in drain and preserves the committed save when admission fails', async () => {
    const f = fixture();
    const gate = Promise.withResolvers<void>();
    f.createRecordAudit.callsFake(async () => { await gate.promise; return { success: true }; });
    const save = () => f.service.updateMeta(brand, 'record', f.row, actor, false, false);
    let reads = 0;
    Object.defineProperty(f.input, 'runAcceptedWork', { get() {
      reads++;
      return async function<T>(this: RecordPipelineInput, work: () => Promise<T>) {
        assert.equal(this, f.input);
        if (reads > 1) throw new Error('Admission closed');
        return work();
      };
    } });
    assert.ok((await save()).wasPersisted());
    let drained = false;
    const pending = f.service.drain().then(() => { drained = true; });
    await tick();
    assert.equal(drained, false);
    gate.resolve();
    await pending;
    assert.ok((await save()).wasPersisted());
    await f.service.close();
    assert.equal(reads, 2);
    assert.equal(f.createRecordAudit.callCount, 1);
  });

  it('dispatches only the matching saved revision and acknowledges superseded work', async () => {
    const f = fixture();
    const notify = stub().resolves();
    f.resolveHook.withArgs('versioned').returns(notify);
    const post = [{ function: 'versioned', options: { includeSavedRevision: true } }, { function: 'ordinary' }];
    f.get.returns(of({ hooks: { onUpdate: { post } } }));
    const items = [3, 4].map(revision => ({
      oid: 'record', brandId: brand.id, revision, intent: { modes: ['onUpdate'], actor, token: 'saved' },
    }));
    const acknowledge = stub().resolves();
    f.input.storageService.pendingSavedRevisionHooks = stub().resolves(items);
    f.input.storageService.acknowledgeSavedRevisionHooks = acknowledge;
    await f.service.dispatchSavedRevisionHooks();
    await f.service.close();
    assert.deepEqual(acknowledge.args, items.map(item => [item]));
    assert.equal(notify.callCount, 1);
    assert.deepEqual(notify.firstCall.args, ['record', f.row, { includeSavedRevision: true }, actor, 4]);
  });

  it('waits for detached named hooks and keeps their resolution local to each owner', async () => {
    const a = fixture(), b = fixture();
    const gate = Promise.withResolvers<void>();
    const hooks = { onUpdate: { post: [{ function: 'notify' }] } };
    const first = stub().returns(gate.promise), second = stub().resolves();
    a.resolveHook.returns(first);
    b.resolveHook.returns(second);
    for (const f of [a, b]) f.service.triggerPostSaveTriggers('record', f.row, { hooks });
    let closed = false;
    const closing = a.service.close().then(() => { closed = true; });
    await b.service.close();
    await tick();
    assert.equal(closed, false);
    assert.equal(second.callCount, 1);
    gate.resolve();
    await closing;
    assert.equal(first.callCount, 1);
  });
});

describe('Records provider receivers', () => {
  it('uses live host roles for detached prototype callbacks', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'RolesService');
    const { hasViewAccess, hasEditAccess, hasTransitionRoleAuthorization } = Host.Records.prototype;
    const roles = [{ id: 'reviewer' }];
    const user = { ...actor, roles };
    const row = { authorization: { editRoles: ['Reviewer'] } };
    const step = { config: { authorization: { transitionRoles: ['Reviewer'] } } };
    try {
      for (const id of ['reviewer', 'other']) {
        const provider = {
          getRole(activeBrand: BrandingModel, name: string) {
            assert.equal(this, provider);
            assert.equal(activeBrand, brand);
            assert.equal(name, 'Reviewer');
            return { id };
          },
        };
        Object.defineProperty(globalThis, 'RolesService', { configurable: true, value: provider });
        assert.equal(hasViewAccess(brand, user, roles, row), id === 'reviewer');
        assert.equal(hasEditAccess(brand, user, roles, row), id === 'reviewer');
        assert.equal(hasTransitionRoleAuthorization(step, user, brand), id === 'reviewer');
      }
    } finally {
      if (previous) Object.defineProperty(globalThis, 'RolesService', previous);
      else Reflect.deleteProperty(globalThis, 'RolesService');
    }
  });

  it('uses late Sails branding when a plain writer borrows the snapshot method', async () => {
    const f = fixture();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'BrandingService');
    const updateMeta = stub().resolves({ outcome: 'saved' });
    const writer = {
      getMeta: async () => f.row, hasEditAccess: stub(), updateMeta,
      get branding(): never { throw new Error('unrelated property'); },
      get input(): never { throw new Error('unrelated property'); },
    };
    try {
      const task = Host.Records.prototype.updateMetaInternal.call(writer, {
        oid: f.row.redboxOid, record: f.row, mutationClass: 'full-record',
        actor: { kind: 'service', id: 'fixture' }, authorization: { kind: 'service' },
      });
      Object.defineProperty(globalThis, 'BrandingService', {
        configurable: true, value: { getBrandById: () => brand },
      });
      assert.equal((await task).outcome, 'saved');
      assert.equal(updateMeta.firstCall.thisValue, writer);
      assert.equal(updateMeta.firstCall.args[0], brand);
    } finally {
      if (previous) Object.defineProperty(globalThis, 'BrandingService', previous);
      else Reflect.deleteProperty(globalThis, 'BrandingService');
    }
  });

  it('leaves owned conditional notifications untouched without an evaluator, even with forceRun', async () => {
    const { service } = fixture();
    const local = {};
    const options = { flagName: 'state', flagVal: 'changed', forceRun: true };
    await service.updateNotificationLog('record', local, { ...options, triggerCondition: '<%= true %>' });
    assert.deepEqual(local, {});
    await service.updateNotificationLog('record', local, options);
    assert.deepEqual(local, { state: 'changed' });
  });

  it('selects and evaluates the notification condition once per local change', async () => {
    const { input, service } = fixture();
    const options = { triggerCondition: 'isDraft', flagName: 'state', flagVal: 'sent' };
    let reads = 0;
    const evaluate = stub().returns('true');
    Object.defineProperty(input, 'evaluateTriggerCondition', {
      get: () => ++reads === 1 ? evaluate : undefined,
    });

    const first = {};
    const second = {};
    await service.updateNotificationLog('first', first, options);
    await service.updateNotificationLog('second', second, options);

    assert.deepEqual(first, { state: 'sent' });
    assert.deepEqual(second, {});
    assert.equal(reads, 2);
    assert.ok(evaluate.calledOnceWithExactly('first', first, options, undefined));
    assert.equal(evaluate.firstCall.thisValue, input);
  });

  it('reevaluates the owned notification on each fresh snapshot during a real mutation retry', async () => {
    const f = fixture();
    const seen: number[] = [];
    const options = { saveRecord: true, triggerCondition: 'isDraft', flagName: 'metadata.state', flagVal: 'sent' };
    f.input.evaluateTriggerCondition = function (oid, snapshot, received) {
      assert.equal(this, f.input);
      assert.equal(oid, 'record');
      assert.equal(received, options);
      seen.push(Number(snapshot.revision));
      return String(snapshot.revision === 4);
    };
    const latest = { ...f.row, revision: 5, metadata: { title: 'Concurrent change' } };
    const read = stub().resolves(latest);
    read.onFirstCall().resolves(f.row);
    f.input.storageService.getMeta = read;
    const write = stub();
    write.onFirstCall().resolves({
      outcome: 'not-saved', problems: [{ issues: [{ code: 'record-revision-stale' }] }],
    });
    write.onSecondCall().resolves({ outcome: 'saved', wasPersisted: () => true });
    f.service.updateMetaInternal = write;
    const local = { metadata: { title: 'Local' } };
    assert.equal(await f.service.updateNotificationLog('record', local, options), latest);
    assert.deepEqual(seen, [4, 5]);
    assert.equal(write.firstCall.args[0].record.metadata.state, 'sent');
    assert.deepEqual(write.secondCall.args[0].record.metadata, latest.metadata);
    assert.deepEqual(local, { metadata: { title: 'Local' } });
  });
});
