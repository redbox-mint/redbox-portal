import { strict as assert } from 'node:assert';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { stub } from 'sinon';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { UserModel } from '../../src/model/storage/UserModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { recordSaveProblem, RecordSaveResponse } from '../../src/RecordSaveResponse';
import type {
  InternalRecomputableMutationOptions,
  InternalRecordSnapshotSaveOptions,
} from '../../src/RecordsService';
import { mutateMetaInternal, provideUserAccessAndRemovePendingAccess } from '../../src/records/RecordMutations';
import { Services } from '../../src/services/RecordsService';

function snapshot(revision = 1): RecordModel {
  const grants = {
    edit: ['original'], view: [], editRoles: [], viewRoles: [], editPending: [' A '], viewPending: ['A'],
  };
  return {
    redboxOid: 'doc', id: 'doc', revision, harvestId: '', dateCreated: '', lastSaveDate: '',
    metadata: { title: 'private', relatedMetadata: 'nested' },
    metaMetadata: { brandId: 'brand', createdBy: 'creator', type: 'type', searchCore: '', form: '', attachmentFields: [] },
    workflow: { stage: 'draft', stageLabel: 'Draft' },
    authorization: { ...grants, stored: structuredClone(grants) },
    savedRevisionHookIntent: { private: true },
  };
}

function conflict() {
  const response = new RecordSaveResponse();
  response.recordPrimaryNotApplied(recordSaveProblem('conflict', 'persistence', 'stale', 'record-revision-stale'));
  return response;
}

const options: InternalRecomputableMutationOptions = {
  oid: 'doc',
  actor: { kind: 'service', id: 'fixture.writer' },
  authorization: { kind: 'record-edit' },
  mutate: row => row,
  retry: { idempotent: true, recomputable: true, maxAttempts: 3 },
};

function fixture() {
  const logs: unknown[][] = [];
  const capture = (...args: unknown[]) => { logs.push(args); };
  return {
    logs,
    log: { ...nothingLogger, warn: capture, info: capture },
    getMeta: stub<[string], Promise<RecordModel>>().resolves(snapshot()),
    updateMetaInternal: stub<[InternalRecordSnapshotSaveOptions], Promise<RecordSaveResponse>>().resolves(conflict()),
    mutateMetaInternal(input: InternalRecomputableMutationOptions) {
      return mutateMetaInternal(this, input);
    },
  };
}

describe('RecordMutations', () => {
  it('recomputes exact grants against the concurrent edit and links the next request', async () => {
    const owner = fixture();
    const first = snapshot();
    const next = snapshot(2);
    next.authorization.editPending = ['A'];
    next.authorization.viewPending = [' A '];
    next.authorization.edit.push('concurrent');
    const stale = conflict();
    const terminal = new RecordSaveResponse();
    owner.getMeta.onFirstCall().resolves(first).onSecondCall().resolves(next);
    owner.updateMetaInternal.onFirstCall().resolves(stale).onSecondCall().resolves(terminal);
    assert.equal(await provideUserAccessAndRemovePendingAccess(owner, 'doc', 'named', ' A '), terminal);
    const [[a], [b]] = owner.updateMetaInternal.args;
    assert.equal(owner.updateMetaInternal.callCount, 2);
    assert.deepEqual(a.record.authorization, { ...first.authorization, edit: ['original', 'named'], editPending: [] });
    assert.deepEqual(b.record.authorization, { ...next.authorization, view: ['named'], viewPending: [] });
    assert.equal(b.causedByRequestId, stale.requestId);
    assert.equal(b.record.revision, 2);
    assert.deepEqual(first, snapshot());
    assert.deepEqual(next.authorization.view, []);
    assert.deepEqual([b.triggerPreSaveTriggers, b.triggerPostSaveTriggers], [false, false]);
    assert(owner.getMeta.alwaysCalledOn(owner) && owner.updateMetaInternal.alwaysCalledOn(owner));
  });

  it('bounds retries, preserves server revisions and logs only bounded conflict events', async () => {
    const owner = fixture();
    const rows = [snapshot(1), snapshot(2), snapshot(3)];
    rows.forEach((row, i) => owner.getMeta.onCall(i).resolves(row));
    const result = await owner.mutateMetaInternal({
      ...options,
      mutate(row) {
        row.revision = 99;
        row.metadata.title = 'changed';
        return row;
      },
    });
    assert.equal(result.wasPersisted(), false);
    assert.deepEqual(owner.updateMetaInternal.args.map(([w]) => w.record.revision), [1, 2, 3]);
    for (const [write] of owner.updateMetaInternal.args) {
      assert(!('savedRevisionHookIntent' in write.record));
      assert.deepEqual(write.record.metadata, { title: 'changed', relatedMetadata: 'nested' });
    }
    assert.deepEqual(rows, [snapshot(1), snapshot(2), snapshot(3)]);
    assert.deepEqual(owner.logs.map(([name, event]) => {
      assert.equal(name, 'record_concurrency_event');
      assert(event && typeof event === 'object' && 'outcome' in event);
      return event.outcome;
    }), ['attempted', 'attempted', 'exhausted']);
    assert.doesNotMatch(JSON.stringify(owner.logs), /private|changed|fixture/);
  });

  it('reads a changing attempt limit once and honours the first value', async () => {
    const owner = fixture();
    let reads = 0;
    await owner.mutateMetaInternal({
      ...options,
      retry: { idempotent: true, recomputable: true, get maxAttempts() { return ++reads === 1 ? 1 : 3; } },
    });
    assert.equal(reads, 1);
    assert.equal(owner.updateMetaInternal.callCount, 1);
  });

  it('rejects null retry settings and non-data identities before reading storage', async () => {
    const owner = fixture();
    for (const invalid of [
      { retry: null },
      { actor: Object.create(options.actor) },
      { authorization: { get kind() { throw Error('must not read'); } } },
    ]) {
      const result = await owner.mutateMetaInternal(Object.assign({}, options, invalid));
      assert.equal(result.problems[0].issues[0].code, 'internal-record-mutation-contract-invalid');
      assert.equal(result.wasPersisted(), false);
    }
    assert(owner.getMeta.notCalled && owner.updateMetaInternal.notCalled);
  });

  it('captures the callback, writer identity, models and flags before a delayed read', async () => {
    const owner = fixture();
    const brand = new Date();
    const user = { username: 'user' };
    const input = {
      ...options, actor: { ...options.actor }, authorization: { ...options.authorization },
      brand, user, triggerPreSaveTriggers: false, triggerPostSaveTriggers: true,
      mutate(row: RecordModel) {
        assert.equal(this, input);
        row.metadata.title = 'original';
        return row;
      },
    };
    const gate = Promise.withResolvers<RecordModel>();
    owner.getMeta.onFirstCall().returns(gate.promise);
    const task = owner.mutateMetaInternal(input);
    Object.assign(input, {
      brand: {}, user: {}, mutate: () => snapshot(), triggerPreSaveTriggers: true, triggerPostSaveTriggers: false,
    });
    input.actor.id = 'other';
    input.authorization.kind = 'service';
    gate.resolve(snapshot());
    await task;
    assert.equal(owner.updateMetaInternal.callCount, 3);
    for (const [write] of owner.updateMetaInternal.args) {
      assert(write.brand instanceof Date);
      assert.deepEqual(write.brand, brand);
      assert.notEqual(write.brand, brand);
      assert.deepEqual(write.user, user);
      assert.equal(Object.getPrototypeOf(write.user), Object.prototype);
      assert.notEqual(write.user, user);
      assert.deepEqual(write.actor, options.actor);
      assert.deepEqual(write.authorization, options.authorization);
      assert.deepEqual([write.triggerPreSaveTriggers, write.triggerPostSaveTriggers], [false, true]);
      assert.deepEqual(write.record.metadata, { title: 'original', relatedMetadata: 'nested' });
    }
  });

  it('isolates model data from the caller and each stale writer while refreshing the record', async () => {
    const owner = fixture();
    const brand = new BrandingModel();
    brand.variables = { label: 'initial' };
    const user = new UserModel();
    user.username = 'first';
    user.lastLogin = new Date(100);
    user.roles = [Object.assign(new RoleModel(), { id: 'editor', branding: brand })];
    user.additionalAttributes = { theme: 'light' };
    owner.getMeta.onSecondCall().resolves(snapshot(2));
    owner.updateMetaInternal.onFirstCall().callsFake(async write => {
      assert(write.brand instanceof BrandingModel);
      assert(write.user instanceof UserModel);
      assert(write.user.lastLogin instanceof Date);
      assert(write.brand.variables);
      write.brand.variables.label = 'writer';
      write.user.roles[0].id = 'writer';
      write.user.lastLogin.setTime(300);
      write.user.additionalAttributes.theme = 'writer';
      return conflict();
    });
    const input = { ...options, brand, user };
    const task = owner.mutateMetaInternal(input);
    user.username = 'later';
    user.lastLogin.setTime(200);
    brand.variables.label = 'caller';
    await task;

    const [[first], [second]] = owner.updateMetaInternal.args;
    assert.equal(first.user?.username, 'first');
    assert.equal(second.record.revision, 2);
    assert(second.brand instanceof BrandingModel);
    assert(second.user instanceof UserModel);
    assert(second.user.roles[0] instanceof RoleModel);
    assert(second.user.lastLogin instanceof Date);
    assert.equal(second.user.lastLogin.getTime(), 100);
    assert.equal(second.user.username, 'first');
    assert.equal(second.user.roles[0].id, 'editor');
    assert.equal(second.user.roles[0].branding, second.brand);
    assert.deepEqual(second.brand.variables, { label: 'initial' });
    assert.deepEqual(second.user.additionalAttributes, { theme: 'light' });
    assert.equal(user.roles[0].id, 'editor');
    assert.equal(user.lastLogin.getTime(), 200);
    assert.equal(user.additionalAttributes.theme, 'light');
    assert.equal(brand.variables.label, 'caller');

    await owner.mutateMetaInternal(input);
    const [next] = owner.updateMetaInternal.lastCall.args;
    assert.deepEqual(next.user, user);
    assert.deepEqual(next.brand, brand);
  });

  it('rejects asynchronous computation before it settles and observes a later rejection', async () => {
    const owner = fixture();
    const gate = Promise.withResolvers<void>();
    const result = await owner.mutateMetaInternal({
      ...options,
      // @ts-expect-error An untyped caller can return a promise despite the synchronous contract.
      async mutate() {
        await gate.promise;
        throw Error('private failure');
      },
    });
    gate.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(result.outcome, 'not-saved');
    assert.equal(result.problems[0].kind, 'processing');
    assert.equal(result.problems[0].issues[0].code, 'internal-record-mutation-compute-failed');
    assert(owner.getMeta.calledOnce && owner.updateMetaInternal.notCalled);
    assert.deepEqual(owner.logs, []);
    assert.doesNotMatch(JSON.stringify(result), /private failure/);
  });

  it('returns a separate pre-save failure when the refresh fails without a second write', async () => {
    const owner = fixture();
    const stale = conflict();
    owner.updateMetaInternal.resolves(stale);
    owner.getMeta.onSecondCall().rejects(Error('private'));
    const result = await owner.mutateMetaInternal(options);
    assert.notEqual(result.requestId, stale.requestId);
    assert.equal(result.problems[0].phase, 'pre-save');
    assert.equal(result.wasPersisted(), false);
    assert.equal(result.problems[0].issues[0].code, 'internal-record-snapshot-unavailable');
    assert.equal(owner.updateMetaInternal.callCount, 1);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  });

  it('distinguishes incomplete computations from changed record identities', async () => {
    const owner = fixture();
    const incomplete = await owner.mutateMetaInternal({ ...options, mutate: () => ({}) });
    assert.equal(incomplete.problems[0].issues[0].code, 'internal-record-mutation-compute-failed');
    const changed = await owner.mutateMetaInternal({ ...options, mutate: row => ({ ...row, redboxOid: 'other' }) });
    assert.equal(changed.problems[0].issues[0].code, 'internal-record-mutation-contract-invalid');
    assert(owner.updateMetaInternal.notCalled);
  });

  it('propagates a writer rejection unchanged without retrying', async () => {
    const owner = fixture();
    const error = Error('writer');
    owner.updateMetaInternal.rejects(error);
    await assert.rejects(owner.mutateMetaInternal(options), reason => reason === error);
    assert.equal(owner.updateMetaInternal.callCount, 1);
  });

  it('resolves the current Sails writer after the read and preserves its receiver', async () => {
    const owner = fixture();
    const original = owner.updateMetaInternal;
    const task = Services.Records.prototype.mutateMetaInternal.call(owner, options);
    const terminal = new RecordSaveResponse();
    owner.updateMetaInternal = stub<[InternalRecordSnapshotSaveOptions], Promise<RecordSaveResponse>>().resolves(terminal);
    assert.equal(await task, terminal);
    assert(original.notCalled && owner.updateMetaInternal.calledOn(owner));
  });

  it('dispatches through the current Sails mutation override with its receiver', async () => {
    const owner = fixture();
    const stop = new RecordSaveResponse();
    const override = stub<[InternalRecomputableMutationOptions], Promise<RecordSaveResponse>>().resolves(stop);
    owner.mutateMetaInternal = override;
    const grant = Services.Records.prototype.provideUserAccessAndRemovePendingAccess;
    assert.equal(await grant.call(owner, 'doc', 'user', 'key'), stop);
    assert(override.calledOnce && override.calledOn(owner));
    assert(owner.getMeta.notCalled);
  });
});
