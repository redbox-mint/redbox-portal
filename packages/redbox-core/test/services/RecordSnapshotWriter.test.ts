import { strict as assert } from 'node:assert';
import { stub } from 'sinon';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { RecordModel } from '../../src/model/storage/RecordModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { createRecordSaveContext, recordSaveProblem, RecordSaveResponse } from '../../src/RecordSaveResponse';
import type { InternalRecordSnapshotSaveOptions } from '../../src/RecordsService';
import { updateMetaInternal } from '../../src/records/RecordSnapshotWriter';
import { isInternalRecordSchemaAuthorizationCapability } from '../../src/services/internal-record-schema-authorization';
import { Services } from '../../src/services/RecordsService';

type Owner = Parameters<typeof updateMetaInternal>[0];

function fixture() {
  const brand = Object.assign(new BrandingModel(), { id: 'site', variables: { colour: 'blue' } });
  const user = Object.assign(new UserModel(), { username: 'editor', lastLogin: new Date(42) });
  const record = { redboxOid: 'doc', revision: 3, metadata: { title: 'draft' }, metaMetadata: { brandId: 'site' } };
  const grants = { view: [], edit: [], viewRoles: [], editRoles: [], viewPending: [], editPending: [] };
  const current: RecordModel = {
    ...record, revision: 7, id: 'doc', harvestId: '', dateCreated: '', lastSaveDate: '',
    metadata: { title: 'latest' },
    metaMetadata: { brandId: 'site', createdBy: 'creator', type: 'type', searchCore: '', form: '', attachmentFields: [] },
    workflow: { stage: 'draft', stageLabel: 'Draft' },
    authorization: { ...grants, stored: structuredClone(grants) },
  };
  const answer = new RecordSaveResponse();
  const owner = {
    getMeta: stub<[string], Promise<RecordModel>>().resolves(current),
    branding: { getBrandById: stub().returns(brand), getBrand: stub() },
    hasEditAccess: stub<Parameters<Owner['hasEditAccess']>, boolean>().returns(true),
    updateMeta: stub<Parameters<Owner['updateMeta']>, Promise<RecordSaveResponse>>().resolves(answer),
  };
  const actor = { kind: 'service' as const, id: 'job.writer' };
  const input: InternalRecordSnapshotSaveOptions = {
    actor, oid: 'doc', record, brand, user, authorization: { kind: 'service' }, mutationClass: 'full-record',
  };
  return { owner, input, answer, actor, record, current, brand, user };
}

describe('RecordSnapshotWriter', () => {
  it('retains the resolved brand instance when an ID lookup needs the name fallback', async () => {
    const { owner, input, brand } = fixture();
    owner.branding.getBrandById.returns(undefined);
    owner.branding.getBrand.returns(brand);
    await updateMetaInternal(owner, { ...input, brand: undefined });
    assert(owner.branding.getBrandById.calledOnceWithExactly('site'));
    assert(owner.branding.getBrand.calledOnceWithExactly('site'));
    assert.equal(owner.updateMeta.firstCall.args[0], brand);
  });

  for (const entry of ['shared', 'Sails']) {
    const save = (owner: Owner, input: InternalRecordSnapshotSaveOptions) =>
      entry === 'shared'
        ? updateMetaInternal(owner, input)
        : Services.Records.prototype.updateMetaInternal.call(owner, input);

    it(`${entry} retains a hidden revision on the detached model and in the precondition`, async () => {
      const { owner, input, record } = fixture();
      class Candidate {
        [key: string]: unknown;
      }
      const model = Object.assign(new Candidate(), record);
      Object.defineProperty(model, 'revision', { value: 7, enumerable: false });
      const pending = save(owner, { ...input, record: model });
      model.revision = 9;
      await pending;
      const args = owner.updateMeta.firstCall.args;
      assert(args[2] instanceof Candidate);
      assert.equal(args[2].revision, 7);
      assert.equal(args[8].concurrency?.expectedRevision, 7);
      assert.equal(model.revision, 9);
      assert.equal(Object.prototype.propertyIsEnumerable.call(model, 'revision'), false);
    });

    for (const enumerable of [true, false]) {
      it(`${entry} captures a ${enumerable ? 'visible' : 'hidden'} revision getter exactly once`, async () => {
        const { owner, input, record } = fixture();
        let reads = 0;
        Object.defineProperty(record, 'revision', { enumerable, get: () => ++reads === 1 ? 7 : 9 });
        await save(owner, input);
        const args = owner.updateMeta.firstCall.args;
        assert.equal(args[2].revision, 7);
        assert.equal(args[8].concurrency?.expectedRevision, 7);
        assert.equal(reads, 1);
      });
    }

    it(`${entry} refuses invalid hidden revisions before reading or writing`, async () => {
      const { owner, input, record } = fixture();
      for (const value of [-1, 2.5]) {
        Object.defineProperty(record, 'revision', { value, enumerable: false });
        const result = await save(owner, input);
        assert.equal(result.problems[0].issues[0].code, 'internal-record-mutation-contract-invalid');
      }
      assert(owner.getMeta.notCalled && owner.updateMeta.notCalled);
    });

    it(`${entry} uses revision zero for absent and hidden undefined revisions`, async () => {
      const { owner, input, record } = fixture();
      const legacy = { redboxOid: record.redboxOid, metadata: record.metadata, metaMetadata: record.metaMetadata };
      await save(owner, { ...input, record: legacy });
      Object.defineProperty(legacy, 'revision', { value: undefined });
      await save(owner, { ...input, record: legacy });
      assert.deepEqual(owner.updateMeta.args.map(args => args[8].concurrency?.expectedRevision), [0, 0]);
    });

    it(`${entry} keeps transition inputs stable across the read and isolates writer changes`, async () => {
      const { owner, input, actor, record, user, brand } = fixture();
      const targetStep = { name: 'review' };
      const metadata = { titles: ['draft'] };
      const context = createRecordSaveContext({ portal: 'portal', recordSchemaIfMatch: 'tag' });
      const pending = save(owner, {
        ...input, targetStep, metadata, metadataMode: 'pre-applied', context,
        operation: 'transition', mutationClass: 'transition', causedByRequestId: context.requestId,
        triggerPreSaveTriggers: false, triggerPostSaveTriggers: false,
        maintenance: true, enforceWorkflowGuards: true, transferResponsibilityRole: 'lead',
      });
      actor.id = 'other';
      record.revision = 7;
      user.username = 'other';
      brand.variables.colour = 'red';
      targetStep.name = 'other';
      metadata.titles.push('other');
      await pending;
      const [site, , candidate, editor, pre, post, step, submission, ctx, capability, maintenance, guards, role] =
        owner.updateMeta.firstCall.args;
      assert(site instanceof BrandingModel && editor instanceof UserModel);
      assert.equal(site.variables?.colour, 'blue');
      assert.equal(editor.username, 'editor');
      assert.equal(editor.serviceIdentity, 'job.writer');
      assert.equal(candidate.revision, 3);
      assert.equal(ctx.concurrency?.expectedRevision, 3);
      assert.equal(ctx.concurrency?.resolutionOfRequestId, context.requestId);
      assert.notEqual(ctx.requestId, context.requestId);
      assert.deepEqual([ctx.portal, ctx.ifMatch, ctx.targetStep], ['portal', 'tag', 'review']);
      assert.deepEqual([pre, post, maintenance, guards, role], [false, false, true, true, 'lead']);
      assert(isInternalRecordSchemaAuthorizationCapability(capability));
      assert.deepEqual(step, { name: 'review' });
      assert.deepEqual(submission, { metadata: { titles: ['draft'] }, mode: 'pre-applied' });
      site.variables!.colour = 'green';
      (editor.lastLogin as Date).setTime(99);
      (candidate.metadata as typeof record.metadata).title = 'saved';
      (step as typeof targetStep).name = 'saved';
      (submission!.metadata as typeof metadata).titles.length = 0;
      assert.equal(brand.variables.colour, 'red');
      assert.equal(user.lastLogin.getTime(), 42);
      assert.equal(record.metadata.title, 'draft');
      assert.equal(targetStep.name, 'other');
      assert.deepEqual(metadata.titles, ['draft', 'other']);
    });

    it(`${entry} checks current edit access and withholds service privileges and untrusted context`, async () => {
      const { owner, input, current } = fixture();
      const pending = save(owner, {
        ...input, authorization: { kind: 'record-edit' }, transferResponsibilityRole: 'lead',
        context: { ...createRecordSaveContext({ portal: 'untrusted' }) },
      });
      owner.hasEditAccess = stub<Parameters<Owner['hasEditAccess']>, boolean>().returns(true);
      await pending;
      assert(owner.hasEditAccess.calledOnce && owner.hasEditAccess.calledOn(owner));
      assert.equal(owner.hasEditAccess.firstCall.args[3], current);
      const args = owner.updateMeta.firstCall.args;
      assert.deepEqual([args[8].portal, args[9], args[12]], [undefined, undefined, undefined]);
    });

    it(`${entry} reads each option once and uses the admitted service identity for legacy records`, async () => {
      const { owner, input, record, actor } = fixture();
      const seen = new Set<PropertyKey>();
      const options = new Proxy({ ...input, user: undefined, record: { ...record, revision: undefined } }, {
        get(target, key, receiver) {
          assert(!seen.has(key), String(key));
          seen.add(key);
          return Reflect.get(target, key, receiver);
        },
      });
      const pending = save(owner, options);
      actor.id = 'other';
      await pending;
      const [, , , user, , , , , context] = owner.updateMeta.firstCall.args;
      assert.equal(user.username, 'service:job.writer');
      assert.equal(user.serviceIdentity, 'job.writer');
      assert.equal(context.concurrency?.expectedRevision, 0);
    });

    it(`${entry} returns stale results once and propagates a replacement writer rejection`, async () => {
      const { owner, input, answer } = fixture();
      answer.recordPrimaryNotApplied(recordSaveProblem('conflict', 'persistence', 'stale', 'record-revision-stale'));
      assert.equal(await save(owner, input), answer);
      assert(owner.updateMeta.calledOnce && owner.updateMeta.calledOn(owner));
      assert(owner.getMeta.calledOnce && owner.getMeta.calledOn(owner));
      const failure = new Error('write');
      const pending = save(owner, input);
      owner.updateMeta = stub<Parameters<Owner['updateMeta']>, Promise<RecordSaveResponse>>().rejects(failure);
      await assert.rejects(pending, error => error === failure);
      assert(owner.updateMeta.calledOnce && owner.updateMeta.calledOn(owner) && owner.getMeta.calledTwice);
    });

    it(`${entry} rejects accessor credentials and fails closed on unreadable snapshots and missing editors`, async () => {
      const { owner, input } = fixture();
      const actor = Object.defineProperty({ ...input.actor }, 'id', { get: () => assert.fail('read actor') });
      const invalid = await save(owner, { ...input, actor });
      assert.equal(invalid.outcome, 'not-saved');
      assert(owner.getMeta.notCalled);
      owner.getMeta.onFirstCall().rejects(new Error('private'));
      const missing = await save(owner, input);
      assert.equal(missing.problems[0].issues[0].code, 'internal-record-snapshot-unavailable');
      assert(!JSON.stringify(missing).includes('private'));
      const denied = await save(owner, { ...input, authorization: { kind: 'record-edit' }, user: undefined });
      assert.equal(denied.problems[0].kind, 'authorization');
      assert(owner.hasEditAccess.notCalled && owner.updateMeta.notCalled);
    });
  }
});
