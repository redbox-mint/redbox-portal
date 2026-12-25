import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { Services as Storage } from '../../src/storage/StandardDatastream';
import { setImmediate as tick } from 'node:timers/promises';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { of } from 'rxjs';
import { stub } from 'sinon';
import { Settings } from 'luxon';
import { record } from '../../src/config/record.config';
import { jsonld } from '../../src/config/jsonld.config';
import { Services, type RecordPipelineInput, type RecordPipelineConfig } from '../../src/records/Records';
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

// Historical titles identify predecessor cases. All receivers below are explicitly owned.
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

  it('persists the updated metadata with a UTC save time and the authenticated editor', async () => {
    const f = fixture();
    const prior = Settings.now;
    const zone = Settings.defaultZone;
    const instant = '2026-09-24T04:30:00.000Z';
    const createdOn = '2026-09-01T00:00:00Z';
    const metadata = { title: 'Updated title' };
    Object.assign(f.row.metaMetadata, { createdOn });
    try {
      Settings.defaultZone = 'Australia/Brisbane';
      Settings.now = () => Date.parse(instant);
      const updated = await f.service.updateMeta(brand, 'record', f.row, actor, false, false, {},
        { mode: 'replace', metadata });
      assert.ok(updated.wasPersisted());
      assert.equal(f.updateMeta.callCount, 1);
      const [savedBrand, oid, candidate, editor] = f.updateMeta.firstCall.args;
      assert.equal(savedBrand.id, brand.id);
      assert.equal(oid, 'record');
      assert.equal(editor.username, actor.username);
      assert.deepEqual(candidate.metadata, metadata);
      assert.equal(candidate.metaMetadata.createdOn, createdOn);
      assert.equal(candidate.metaMetadata.lastSavedBy, actor.username);
      assert.equal(candidate.metaMetadata.lastSaveDate, instant);
    } finally {
      Settings.now = prior;
      Settings.defaultZone = zone;
      await f.service.drain();
    }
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
    for (const namespace of ['record', 'institution']) {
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
    class Extension extends Services.Records {
      override async getMeta(oid: string) { return { ...a.row, redboxOid: oid, owner: this }; }
    }
    const extension = new Extension(a.input);
    const bound = extension.getMeta.bind(extension);
    assert.equal((await bound('legacy')).owner, extension);
    assert.deepEqual(await a.service.getMeta('record'), b.row);
    assert.equal(a.service.storageService, b.input.storageService);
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
    f.service.getMeta = getMeta;
    f.service.updateMetaInternal = updateMetaInternal;
    const mutate = f.service.mutateMetaInternal.bind(f.service);
    const result = await mutate({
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
    const f = fixture();
    const hasViewAccess = f.service.hasViewAccess.bind(f.service);
    const hasEditAccess = f.service.hasEditAccess.bind(f.service);
    const hasTransitionRoleAuthorization = f.service.hasTransitionRoleAuthorization.bind(f.service);
    const roles = [{ id: 'reviewer' }];
    const user = { ...actor, roles };
    const row = { authorization: { editRoles: ['Reviewer'] } };
    const step = { config: { authorization: { transitionRoles: ['Reviewer'] } } };
    for (const id of ['reviewer', 'other']) {
      f.getRole.returns({ id });
      assert.equal(hasViewAccess(brand, user, roles, row), id === 'reviewer');
      assert.equal(hasEditAccess(brand, user, roles, row), id === 'reviewer');
      assert.equal(hasTransitionRoleAuthorization(step, user, brand), id === 'reviewer');
      assert.ok(f.getRole.called);
      for (const call of f.getRole.getCalls()) {
        assert.equal(call.thisValue, f.input.roles);
        assert.equal(call.args[0], brand);
        assert.equal(call.args[1], 'Reviewer');
      }
      f.getRole.resetHistory();
    }
  });

  it('uses late Sails branding when a plain writer borrows the snapshot method', async () => {
    const f = fixture();
    const updateMeta = stub().resolves({ outcome: 'saved' });
    f.service.updateMeta = updateMeta;
    const options = {
      oid: f.row.redboxOid, record: f.row, mutationClass: 'full-record',
      actor: { kind: 'service', id: 'fixture' }, authorization: { kind: 'service' },
    } as const;
    const absent = fixture();
    Object.defineProperty(absent.service, 'updateMeta', { value: undefined });
    await assert.rejects(absent.service.updateMetaInternal(options), TypeError);
    assert.equal(absent.updateMeta.callCount, 0);
    const detached = f.service.updateMetaInternal;
    await assert.rejects(detached(options), TypeError);
    const missing = await f.service.updateMetaInternal({ ...options, actor: { kind: 'service', id: '' } });
    assert.equal(missing.problems[0].issues[0].code, 'internal-record-mutation-contract-invalid');
    const denied = await f.service.updateMetaInternal({
      ...options, authorization: { kind: 'record-edit' }, user: { username: 'outsider', roles: [] },
    });
    assert.equal(denied.problems[0].issues[0].code, 'internal-record-mutation-unauthorized');
    const wrongBrand = await f.service.updateMetaInternal({ ...options, brand: { id: 'other' } });
    assert.equal(wrongBrand.problems[0].issues[0].code, 'internal-record-brand-unauthorized');
    assert.equal(updateMeta.callCount, 0);

    const task = f.service.updateMetaInternal(options);
    const lookup = stub().returns(brand);
    f.input.branding.getBrandById = lookup;
    assert.equal((await task).outcome, 'saved');
    assert.equal(lookup.firstCall.thisValue, f.input.branding);
    assert.deepEqual(lookup.firstCall.args, [brand.id]);
    assert.equal(updateMeta.callCount, 1);
    assert.equal(updateMeta.firstCall.thisValue, f.service);
    assert.equal(updateMeta.firstCall.args[0], brand);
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

describe('Application-owned attachment staging', () => {
  const owner = { actorId: 'actor', brandId: brand.id };
  const context = { ...owner, username: actor.username };
  const file = { attachmentId: 'attachment', fileId: 'file', stagingActorId: 'submitted', stagingBrandId: 'other' };
  const claim = {
    ...owner, oid: 'record', attachmentId: file.attachmentId, fileId: file.fileId,
    generation: 'generation', token: 'token', phase: 'checking',
  };

  function attachments(withJournal = true) {
    const f = fixture();
    f.create.resolves({ success: true, oid: 'record', applicationState: 'applied', committedRevision: 0 });
    f.updateMeta.resolves({ success: true, oid: 'record', applicationState: 'applied', committedRevision: 5 });
    const journal = {
      prepareMutations: stub().resolves(), markMutation: stub().resolves(true), findUnresolvedByOid: stub().resolves([]),
      findUnresolvedByStagingFileId: stub().resolves([]), claimExpiredStagingCleanup: stub().resolves([{ ...claim }]),
      beginStagingCleanup: stub().resolves(true), authorizeStagingCleanup: stub().resolves(true),
      releaseStagingCleanup: stub().resolves(true), completeStagingCleanup: stub().resolves(true),
      recoverStagingCleanup: stub().resolves('completed'), upsert: stub(), findByOid: stub(), findOneByStorageKey: stub(),
      hasCleanupClaim: stub(), rebindOid: stub(), markDeleted: stub(), deleteByStorageKey: stub(), recordAccess: stub(),
    };
    const form = { name: 'edit', configuration: { attachmentFields: ['attachments'], componentDefinitions: [] } };
    const add = stub().resolves();
    const remove = stub().resolves();
    const exists = stub().resolves(false);
    const input: RecordPipelineInput = {
      ...f.input, attachments: withJournal ? journal : undefined,
      forms: { ...f.input.forms, getFormByName: stub().returns(of(form)), getForm: stub().resolves(form) },
      datastreamService: {
        ...f.input.datastreamService, addDatastream: add, removeStagedDatastream: remove, stagingDatastreamExists: exists,
      },
    };
    const service = new Services.Records(input);
    const save = (id: unknown, tenant: unknown = brand) =>
      service.updateMeta(tenant, 'record', f.row, { ...actor, id }, false, false, {}, {
        mode: 'replace', metadata: { attachments: [{ ...file }] },
      });
    return { ...f, input, service, journal, add, remove, exists, save };
  }

  it('captures create ownership at entry and isolates each add and finalize from collaborator mutations', async () => {
    const f = attachments();
    const user = { ...actor, id: owner.actorId };
    const tenant = { ...brand };
    f.journal.prepareMutations.callsFake(async () => { user.username = 'changed'; });
    const receivedContexts: unknown[] = [];
    f.add.callsFake(async (_oid, _item, _disk, received) => {
      receivedContexts.push({ ...received });
      Object.assign(received, { actorId: 'changed', brandId: 'changed', username: 'changed' });
    });
    const saving = f.service.create(tenant, {
      redboxOid: 'record', metadata: { attachments: [
        { ...file }, { attachmentId: 'second', fileId: 'next', pending: true },
      ] },
    }, f.type, user, false, false);
    user.id = 'changed';
    tenant.id = 'changed';
    const result = await saving;
    assert.ok(result.wasPersisted(), JSON.stringify(result));
    const rows = f.journal.prepareMutations.firstCall.args[0];
    assert.equal(rows.length, 2);
    assert.equal(f.add.callCount, 2);
    for (const [index, operation] of ['add', 'finalize'].entries()) {
      const row = rows[index];
      assert.equal(row.operation, operation);
      assert.equal(row.oid, 'record');
      assert.equal(row.stagingActorId, owner.actorId);
      assert.equal(row.stagingBrandId, owner.brandId);
      assert.equal(row.generation, rows[0].generation);
      const [oid, item, disk] = f.add.getCall(index).args;
      assert.deepEqual([oid, item.fileId, disk], ['record', index ? 'next' : 'file', undefined]);
    }
    assert.deepEqual(receivedContexts, [context, context]);
    assert.notEqual(f.add.firstCall.args[3], f.add.secondCall.args[3]);
    await f.service.drain();
  });

  it('supersedes an incomplete finalize with the current actor and stored internal brand', async () => {
    const f = attachments();
    f.journal.findUnresolvedByOid.resolves([{
      ...file, operation: 'finalize', attachmentField: 'attachments', mutationState: 'incomplete',
      generation: 'prior', stagingActorId: 'previous', stagingBrandId: 'previous',
    }]);
    const user = { ...actor, id: owner.actorId };
    const saving = f.service.updateMeta(null, 'record', f.row, user, false, false, {}, {
      mode: 'replace', metadata: { attachments: [{ ...file, pending: true }] },
    });
    user.id = 'later';
    user.username = 'later';
    const result = await saving;
    assert.ok(result.wasPersisted(), JSON.stringify(result));
    const [row] = f.journal.prepareMutations.firstCall.args[0];
    assert.equal(row.operation, 'finalize');
    assert.notEqual(row.generation, 'prior');
    assert.deepEqual([row.stagingActorId, row.stagingBrandId], [owner.actorId, owner.brandId]);
    assert.deepEqual(f.journal.markMutation.firstCall.args, [
      'record', 'attachment', 'prior', 'cancelled', 'attachment-journal-superseded', 'file',
    ]);
    assert.equal(f.add.callCount, 1);
    assert.deepEqual(f.add.firstCall.args.slice(2), [undefined, context]);
    await f.service.drain();
  });

  it('never normalizes invalid actor IDs into journal or storage ownership', async () => {
    const f = attachments();
    for (const id of [undefined, 42, ' ', ' actor', 'actor ', 'a/b', 'a'.repeat(129)]) {
      const result = await f.save(id);
      assert.ok(result.wasPersisted(), JSON.stringify(result));
      assert.equal(f.journal.prepareMutations.lastCall.args[0][0].stagingActorId, undefined);
      assert.deepEqual(f.add.lastCall.args.slice(2), [undefined, { ...context, actorId: undefined }]);
    }
    assert.equal(f.add.callCount, 7);
    await f.service.drain();
  });

  it('does not replace a blank caller ID with a stored brand for adoption', async () => {
    const f = attachments();
    const result = await f.save('actor', { id: ' ' });
    assert.ok(result.wasPersisted(), JSON.stringify(result));
    assert.equal(f.journal.prepareMutations.firstCall.args[0][0].stagingBrandId, undefined);
    assert.deepEqual(f.add.firstCall.args.slice(2), [undefined, { ...context, brandId: undefined }]);
    await f.service.drain();
  });

  it('passes distinct operation identities without a journal', async () => {
    const f = attachments(false);
    await Promise.all(['one', 'two'].map(id => f.save(id)));
    assert.deepEqual(f.add.args.map(args => args[3].actorId).sort(), ['one', 'two']);
    assert.equal(f.journal.prepareMutations.callCount, 0);
    await f.service.drain();
  });

  it('requires matching TUS ownership for adoption but allows durable repair without an actor', async () => {
    const f = attachments(false);
    const disk = () => ({
      exists: stub().resolves(true), get: stub(), getStream: stub().callsFake(async () => Readable.from(['data'])),
      getMetaData: stub().resolves({ contentLength: 4 }), put: stub(), putStream: stub().resolves(),
      delete: stub().resolves(), deleteAll: stub(), listAll: stub(), copy: stub(), copyFromFs: stub(),
      getBytes: stub(), move: stub(), moveFromFs: stub(),
    });
    const primary = disk();
    const staging = disk();
    primary.exists.resolves(false);
    primary.getMetaData.rejects(Object.assign(new Error('absent'), { code: 'ENOENT' }));
    staging.get.resolves(JSON.stringify({
      id: 'file', size: 4, offset: 4,
      metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'record' },
    }));
    f.service.datastreamService = new Storage.StandardDatastream({
      disks: { primaryDisk: () => primary, stagingDisk: () => staging, getMergedStorageConfig: stub().returns({ keyPrefix: 'attachments/' }) },
      forms: f.input.forms, log: nothingLogger,
    });
    for (const id of [undefined, 'other', ' actor ']) {
      const denied = await f.save(id);
      assert.ok(denied.wasPersisted());
      assert.equal(denied.completion.attachments.status, 'unknown');
      assert.equal(primary.putStream.callCount, 0);
      assert.equal(staging.delete.callCount, 0);
    }
    const adopted = await f.save('actor');
    assert.equal(adopted.completion.attachments.status, 'completed');
    assert.equal(primary.putStream.callCount, 1);
    assert.deepEqual(staging.delete.firstCall.args, ['file']);
    primary.exists.resolves(true);
    staging.get.resetHistory();
    const repaired = await f.save(undefined);
    assert.equal(repaired.completion.attachments.status, 'completed');
    assert.equal(staging.get.callCount, 0);
    assert.equal(primary.putStream.callCount, 1);
    assert.equal(staging.delete.callCount, 1);
    await f.service.drain();
  });

  it('uses the claimed owner and OID despite mutation of the batch and authorization inputs', async () => {
    const f = attachments();
    const original = { ...file, ...claim };
    f.journal.claimExpiredStagingCleanup.resolves([original]);
    f.journal.beginStagingCleanup.callsFake(async received => {
      Object.assign(original, { oid: 'other', actorId: 'other' });
      Object.assign(received, { brandId: 'other' });
      return true;
    });
    f.journal.authorizeStagingCleanup.callsFake(async received => {
      Object.assign(received, { oid: 'other', actorId: 'other' });
      return true;
    });
    assert.deepEqual(await f.service.cleanupAbandonedAttachmentStaging(), { claimed: 1, retained: 0, failed: 0, removed: 1 });
    assert.deepEqual(f.remove.args, [['file', { ...owner, oid: 'record' }]]);
    assert.deepEqual(f.journal.completeStagingCleanup.args, [[claim]]);
  });

  it('retains invalid owners and live references before authorization', async () => {
    const f = attachments();
    const invalid = [undefined, ' ', ' actor', 'a.b', 4, 'x'.repeat(129)];
    f.journal.claimExpiredStagingCleanup.resolves(invalid.map(actorId => ({ ...claim, actorId })));
    assert.deepEqual(await f.service.cleanupAbandonedAttachmentStaging(), { claimed: 6, retained: 6, failed: 0, removed: 0 });
    assert.deepEqual(f.journal.releaseStagingCleanup.args.map(args => args[1]), invalid.map(() => 'attachment-cleanup-ownership-unknown'));
    f.journal.claimExpiredStagingCleanup.resolves([{ ...claim }]);
    f.row.metadata = { nested: [{ ...file }] };
    assert.equal((await f.service.cleanupAbandonedAttachmentStaging()).retained, 1);
    assert.equal(f.journal.releaseStagingCleanup.lastCall.args[1], 'attachment-cleanup-reference-active');
    assert.equal(f.journal.authorizeStagingCleanup.callCount, 0);
    assert.equal(f.remove.callCount, 0);
  });

  it('keeps uncertain removals closed across provider failure and removing recovery', async () => {
    const f = attachments();
    f.remove.rejects(new Error('private-provider-detail'));
    assert.deepEqual(await f.service.cleanupAbandonedAttachmentStaging(), { claimed: 1, retained: 0, failed: 1, removed: 0 });
    const removing = { ...claim, phase: 'removing', actorId: undefined };
    f.journal.claimExpiredStagingCleanup.resolves([removing]);
    f.exists.onFirstCall().rejects(new Error('unknown'));
    assert.equal((await f.service.cleanupAbandonedAttachmentStaging()).failed, 1);
    assert.equal((await f.service.cleanupAbandonedAttachmentStaging()).removed, 1);
    assert.deepEqual(f.journal.recoverStagingCleanup.args, [[removing, false]]);
    assert.equal(f.remove.callCount, 1);
    assert.equal(f.journal.releaseStagingCleanup.callCount, 0);
    assert.equal(f.journal.completeStagingCleanup.callCount, 0);
  });

  for (const operation of ['create', 'update']) {
    it(`keeps model identity consistent through primary and pending-clear writes on ${operation}`, async () => {
      const f = attachments();
      const reads = { actor: 0, username: 0, brand: 0 };
      const values = { ...context };
      class Principal {
        [field: string]: unknown;
        #displayName = 'Researcher';
        get id() { reads.actor++; return values.actorId; }
        get displayName() { return this.#displayName; }
        get unrelated(): never { throw new Error('unrelated getter'); }
      }
      const principal = Object.defineProperty(new Principal(), 'username', {
        get() { assert.equal(this, principal); reads.username++; return values.username; },
      });
      const tenant = Object.defineProperty({ name: 'default' }, 'id', {
        enumerable: true,
        get() { assert.equal(this, tenant); reads.brand++; return values.brandId; },
      });
      const writes: unknown[] = [];
      function observe(
        kind: string,
        b: BrandingModel,
        candidate: RecordModel & { metaMetadata: { lastSavedBy?: string } },
        u: Principal & { username: string }
      ) {
        const meta = candidate.metaMetadata;
        writes.push([kind, b.id, u.id, u.username, meta.brandId,
          operation === 'create' ? meta.createdBy : meta.lastSavedBy, u instanceof Principal, u.displayName]);
        return { success: true, oid: 'record', applicationState: 'applied', committedRevision: writes.length + 4 };
      }
      f.create.callsFake(async (b, candidate, _type, u) => observe('create', b, candidate, u));
      f.updateMeta.callsFake(async (b, _oid, candidate, u) => observe('update', b, candidate, u));
      const metadata = { attachments: [{ ...file, pending: true }] };
      const saving = operation === 'create'
        ? f.service.create(tenant, { redboxOid: 'record', metadata }, f.type, principal, false, false)
        : f.service.updateMeta(tenant, 'record', f.row, principal, false, false, {}, { mode: 'replace', metadata });
      Object.assign(values, { actorId: 'new', brandId: 'new', username: 'new' });
      const result = await saving;
      await f.service.drain();
      assert.equal(result.completion.attachments.status, 'completed', JSON.stringify(result));
      const identity = ['brand', 'actor', 'researcher', 'brand', 'researcher', true, 'Researcher'];
      assert.deepEqual(writes, [[operation, ...identity], ['update', ...identity]]);
      assert.deepEqual(reads, { actor: 1, username: 1, brand: 1 });
      const [row] = f.journal.prepareMutations.firstCall.args[0];
      assert.deepEqual([row.stagingActorId, row.stagingBrandId], [owner.actorId, owner.brandId]);
      assert.deepEqual(f.add.firstCall.args.slice(2), [undefined, context]);
    });
  }

  for (const adapter of ['host', 'owned']) {
    it(`recovers hidden removing claims and isolates unreadable rows on ${adapter}`, async () => {
      const f = attachments();
      // The historical host label now exercises explicit collaborator overrides.
      const service = adapter === 'owned' ? f.service : new Services.Records({
        ...f.input, storageService: fixture().input.storageService, datastreamService: fixture().input.datastreamService,
      });
      if (adapter === 'host') {
        service.storageService = f.input.storageService;
        service.datastreamService = f.input.datastreamService;
      }
      const bad = { ...claim, get phase(): never { throw new Error('private-lease'); } };
      const removing = { ...claim, phase: 'removing' };
      const reads: string[] = [];
      const model = Object.create({});
      for (const [key, value] of Object.entries(removing)) {
        Object.defineProperty(Object.getPrototypeOf(model), key, {
          get() { assert.equal(this, model); reads.push(key); return value; },
        });
      }
      const next = { ...claim, fileId: 'next', token: 'next', get unrelated(): never { throw new Error('ignored'); } };
      Object.defineProperty(next, 'actorId', { enumerable: false });
      f.journal.claimExpiredStagingCleanup.resolves([bad, model, next]);
      f.journal.beginStagingCleanup.callsFake(async () => { next.actorId = 'later'; return true; });
      const result = await service.cleanupAbandonedAttachmentStaging();
      assert.deepEqual(result, { claimed: 3, removed: 2, retained: 0, failed: 1 });
      assert.deepEqual(reads.sort(), Object.keys(removing).sort());
      assert.deepEqual(f.journal.recoverStagingCleanup.args, [[removing, false]]);
      assert.deepEqual(f.exists.args, [['file']]);
      assert.deepEqual(f.remove.args, [['next', { oid: 'record', ...owner }]]);
      assert.equal(f.journal.authorizeStagingCleanup.callCount, 1);
      assert.equal(f.journal.beginStagingCleanup.callCount, 2);
      assert.equal(f.journal.releaseStagingCleanup.callCount, 0);
    });
  }
});
