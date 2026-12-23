import { strict as assert } from 'node:assert';
import * as sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { createRecordSaveContext } from '../../src/RecordSaveResponse';
import { Services as Owned } from '../../src/records/HarvestRuns';
import { Services as Host } from '../../src/services/HarvestRunService';

const brand = { id: 'brand' } as BrandingModel;
const actor = Object.assign(new UserModel(), { username: 'importer' });
const type = Object.assign(new RecordTypeModel(), { name: 'sample' });
const row = { redboxOid: 'old', harvestId: 'a', metadata: { title: 'old' }, metaMetadata: { brandId: 'brand' } };
function request(...ids: string[]) {
  return {
    sourceName: 'source',
    sourceRunId: 'feed',
    chunk: { index: 0 },
    finalChunk: true,
    records: ids.map(harvestId => ({
      harvestId,
      reason: 'original',
      recordRequest: { metadata: { title: 'Cafe\u0301', value: -0, when: new Date(0), optional: undefined } },
    })),
  };
}

function repository(id: string) {
  const run = { id, recordType: 'sample', brandId: 'brand', sourceRunId: 'feed' };
  const runs = {
    findRun: sinon.stub().resolves(run),
    createRun: sinon.stub().rejects(new Error('concurrent creation')),
    guardSubmission: sinon.stub().resolves(true),
    completeChunkCounters: sinon.stub().resolves(run),
    incrementDuplicateChunks: sinon.stub().resolves(run),
  };
  const chunks = {
    findAttempts: sinon.stub().resolves([]),
    createAttempt: sinon.stub().callsFake(async values => ({ ...values, id: 'part-' + id })),
    reviseAttempt: sinon.stub().resolves(null),
  };
  const events = { appendEvents: sinon.stub().resolves(), listCheckpointed: sinon.stub().resolves([]) };
  return { runs, chunks, events, run };
}

function pause() {
  let resume!: () => void;
  let start!: () => void;
  const entered = new Promise<void>(resolve => {
    start = resolve;
  });
  const blocked = new Promise<void>(resolve => {
    resume = resolve;
  });
  return {
    entered,
    resume,
    wait: () => {
      start();
      return blocked;
    },
  };
}

for (const mode of ['host', 'owned'])
  describe('Tracked harvest chunks - ' + mode, () => {
    const sandbox = sinon.createSandbox();
    const restore: Array<() => void> = [];
    function replace(key: string, value: unknown) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
      restore.push(() => {
        if (original) Object.defineProperty(globalThis, key, original);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    afterEach(() => {
      sandbox.restore();
      for (const reset of restore.splice(0)) reset();
    });
    function fixture(enabled = false) {
      const repo = repository('one');
      const saved = { oid: 'new', wasPersisted: () => true, concurrency: { savedRevision: 0 } };
      const records = {
        create: sinon.stub().resolves(saved),
        getMeta: sinon.stub().resolves(row),
        updateMetaInternal: sinon.stub().resolves(saved),
        hasEditAccess: sinon.stub().returns(true),
        delete: sinon.stub().resolves({ isSuccessful: () => true }),
        restoreRecord: sinon.stub(),
      };
      const storage = { findHarvestRecords: sinon.stub().resolves([]) };
      const config = { recordSchema: { enabled }, storage: { serviceName: 'customStorage' } };
      const input = { repository: repo, records, storage, config, workflows: {}, log: nothingLogger };
      if (mode === 'host') {
        replace('sails', { config, services: { customStorage: storage }, log: nothingLogger });
        replace('RecordsService', records);
        sandbox
          .stub(require('../../src/persistence/harvest/runtime'), 'getHarvestRepositories')
          .callsFake(() => input.repository);
      }
      const service =
        mode === 'host'
          ? new Host.HarvestRunService()
          : new Owned.HarvestRunService(input as unknown as ConstructorParameters<typeof Owned.HarvestRunService>[0]);
      const submit = (
        body = request('a'),
        recordType: RecordTypeModel = type,
        context?: ReturnType<typeof createRecordSaveContext>
      ) => service.submitChunk(brand, recordType, body, actor, context);
      return { ...repo, service, submit, input, records, storage };
    }

    function models() {
      const role = Object.assign(new RoleModel(), { id: 'editor' });
      const tenant = Object.assign(new BrandingModel(), { id: 'brand', roles: [role] });
      role.branding = tenant;
      const dataset = Object.assign(new RecordTypeModel(), {
        name: 'sample',
        definitionSettings: { enforceFormWritePolicy: false, mapping: { field: 'title' } },
      });
      const user = Object.assign(new UserModel(), { username: 'first', roles: [role] });
      return { tenant, dataset, user, role };
    }

    it('uses the admitted model graph for run creation and sees later changes on the next call', async () => {
      const f = fixture();
      const { tenant, dataset, user, role } = models();
      f.runs.findRun.resolves(null);
      f.runs.createRun.callsFake(async values => ({ ...values, id: 'one' }));
      const first = f.service.submitChunk(tenant, dataset, request('a'), user);
      tenant.id = 'next';
      dataset.name = 'restricted';
      dataset.definitionSettings.enforceFormWritePolicy = true;
      dataset.definitionSettings.mapping.field = 'other';
      user.username = 'second';
      role.id = 'viewer';
      await first;
      await f.service.submitChunk(tenant, dataset, request('a'), user);
      assert.deepEqual(
        f.runs.createRun.args.map(([run]) => [run.brandId, run.recordType, run.startedBy]),
        [
          ['brand', 'sample', 'first'],
          ['next', 'restricted', 'second'],
        ]
      );
      assert(f.records.create.calledOnce);
      const [savedBrand, , savedType, savedUser] = f.records.create.firstCall.args;
      assert(
        savedBrand instanceof BrandingModel && savedUser instanceof UserModel && savedType instanceof RecordTypeModel
      );
      assert(savedUser.roles[0] instanceof RoleModel);
      assert.equal(savedBrand.roles[0], savedUser.roles[0]);
      assert.equal(savedUser.roles[0].branding, savedBrand);
      assert.equal(savedUser.roles[0].id, 'editor');
      assert.deepEqual(savedType.definitionSettings, { enforceFormWritePolicy: false, mapping: { field: 'title' } });
      assert.equal(f.events.appendEvents.secondCall.args[0][0].errorCode, 'form-write-policy-unsupported');
    });

    it('retains nested settings and actor roles for compensation after an event append fails', async () => {
      const f = fixture();
      const { tenant, dataset, user, role } = models();
      f.events.appendEvents.callsFake(async () => {
        tenant.id = 'later';
        role.id = 'viewer';
        user.username = 'other';
        dataset.definitionSettings.mapping.field = 'changed';
        throw new Error('append refused');
      });
      await assert.rejects(f.service.submitChunk(tenant, dataset, request('a'), user), /append refused/);
      const [, , , originalType, originalUser] = f.records.delete.firstCall.args;
      assert.equal(originalType.definitionSettings.mapping.field, 'title');
      assert.equal(originalUser.username, 'first');
      assert.equal(originalUser.roles[0].id, 'editor');
      assert.equal(originalUser.roles[0].branding.id, 'brand');
      assert.equal(user.roles[0].branding.id, 'later');
    });

    it('keeps overlapping submissions and competing-create recovery in their admitted repositories', async () => {
      const f = fixture(),
        next = repository('two'),
        gate = pause();
      f.runs.findRun.onFirstCall().callsFake(async () => {
        await gate.wait();
        return null;
      });
      const first = f.submit();
      f.input.repository = next;
      await gate.entered;
      const second = await f.submit();
      gate.resume();
      assert.equal((await first).run.id, 'one');
      assert.equal(second.run.id, 'two');
      assert(f.runs.createRun.calledOnce && next.runs.createRun.notCalled);
      for (const { runs, events, run } of [f, next]) {
        assert.deepEqual(
          runs.guardSubmission.args.map(args => args[1]),
          [1, -1]
        );
        assert.equal(events.appendEvents.firstCall.args[0][0].runId, run.id);
        assert(runs.completeChunkCounters.calledOnceWith(run));
      }
    });

    it('holds shutdown open through a rejected guard release and closes admission first', async () => {
      const f = fixture(),
        gate = pause();
      f.runs.guardSubmission.onSecondCall().callsFake(async () => {
        await gate.wait();
        return false;
      });
      const work = f.submit();
      await gate.entered;
      let done = false;
      const drain = f.service.drain().then(() => {
        done = true;
      });
      await assert.rejects(f.submit(request()), { statusCode: 503 });
      assert(!done);
      gate.resume();
      await assert.rejects(work, /release harvest submission guard/);
      await drain;
      assert(done && f.runs.findRun.calledOnce);
    });

    it('preserves raw values and the submitted order when the caller immediately reuses the body', async () => {
      const f = fixture(),
        body = request('a', 'b');
      const work = f.submit(body);
      body.records[0].recordRequest.metadata.value = 0;
      body.records[1].recordRequest.metadata.when.setTime(300);
      body.records.reverse();
      body.finalChunk = false;
      await work;
      assert.deepEqual(f.storage.findHarvestRecords.firstCall.args, [['a', 'b'], 'sample', 'brand']);
      assert.deepEqual(
        f.records.create.args.map(args => args[1].metadata),
        request('a', 'b').records.map(r => r.recordRequest.metadata)
      );
      assert.equal(f.runs.completeChunkCounters.firstCall.args[2], true);
      assert.equal(body.records[0].recordRequest.metadata.when.getTime(), 300);
    });

    it('keeps the validation reference, trusted context and workflow guards for an unchanged delta', async () => {
      const f = fixture(true),
        body = request('a'),
        ctx = createRecordSaveContext({ routeFamily: 'api', operation: 'update' });
      f.storage.findHarvestRecords.resolves([row]);
      await f.submit(body, type, ctx);
      const save = f.records.updateMetaInternal.firstCall.args[0];
      assert.equal(save.metadata, body.records[0].recordRequest.metadata);
      assert.equal(save.enforceWorkflowGuards, true);
      assert.equal(save.context.requestId, ctx.requestId);
      assert.equal(save.authorization.kind, mode === 'host' ? 'service' : 'record-edit');
    });

    it('records the attempted delta and reason when the caller edits during getMeta and the writer refuses', async () => {
      const f = fixture(),
        body = request('a');
      f.storage.findHarvestRecords.resolves([row]);
      f.records.getMeta.callsFake(async () => {
        body.records[0].reason = 'later';
        body.records[0].recordRequest.metadata.title = 'later';
        return row;
      });
      f.records.updateMetaInternal.resolves({ wasPersisted: () => false, message: 'invalid' });
      const result = await f.submit(body);
      assert.equal(result.chunk.failed, 1);
      assert.deepEqual(
        f.records.updateMetaInternal.firstCall.args[0].metadata,
        request('a').records[0].recordRequest.metadata
      );
      const snapshot = f.events.appendEvents.firstCall.args[0][0].recordSnapshot;
      assert.equal(snapshot.reason, 'original');
      assert.equal(snapshot.recordRequest.metadata.title, 'Cafe\u0301');
    });

    it('separates blocked retries without enriching a policy refusal', async () => {
      const f = fixture();
      const blocked = Object.assign(new RecordTypeModel(), {
        name: 'sample',
        definitionSettings: { enforceFormWritePolicy: true },
      });
      await f.submit(request('a'), blocked);
      assert(f.storage.findHarvestRecords.notCalled && f.records.create.notCalled);
      assert.equal(f.events.appendEvents.firstCall.args[0][0].errorCode, 'form-write-policy-unsupported');
      await f.submit();
      assert.notEqual(f.chunks.findAttempts.firstCall.args[1], f.chunks.findAttempts.secondCall.args[1]);
    });

    it('counts the durable prefix and still detects duplicates spanning the retry boundary', async () => {
      const f = fixture();
      f.chunks.findAttempts.resolves([{ id: 'prior', status: 'failed', attempt: 4 }]);
      f.events.listCheckpointed.resolves([{ outcome: 'failed' }]);
      const result = await f.submit(request('a', 'a', 'b'));
      assert.equal(result.chunk.attempt, 5);
      assert.deepEqual(result.chunk.responseSummary, {
        totalProcessed: 3,
        failed: 2,
        created: 1,
        updated: 0,
        deleted: 0,
        unchanged: 0,
      });
      assert.equal(f.events.appendEvents.firstCall.args[0][0].errorCode, 'duplicate-harvest-id-in-chunk');
      assert.equal(f.records.create.firstCall.args[1].harvestId, 'b');
      sinon.assert.callOrder(
        f.events.listCheckpointed,
        f.chunks.createAttempt,
        f.events.appendEvents,
        f.chunks.reviseAttempt,
        f.records.create
      );
    });

    it('compensates only the unlogged write and preserves both errors on rollback failure', async () => {
      const f = fixture();
      f.events.appendEvents.onSecondCall().rejects(new Error('event offline'));
      f.records.delete.rejects(new Error('rollback offline'));
      await assert.rejects(f.submit(request('a', 'b')), /event offline.*rollback offline/);
      assert(f.records.delete.calledOnce);
      assert.equal(f.records.delete.firstCall.args[2].harvestId, 'b');
      assert.equal(f.chunks.reviseAttempt.lastCall.args[1].created, 1);
      assert.equal(f.chunks.reviseAttempt.lastCall.args[1].status, 'failed');
    });

    it('leaves a durable event and record intact on checkpoint failure', async () => {
      const f = fixture();
      f.chunks.reviseAttempt.onFirstCall().rejects(new Error('checkpoint offline'));
      await assert.rejects(f.submit(), /checkpoint offline/);
      sinon.assert.callOrder(f.records.create, f.events.appendEvents, f.chunks.reviseAttempt);
      assert(f.records.delete.notCalled && f.runs.completeChunkCounters.notCalled);
      assert.equal(f.chunks.reviseAttempt.lastCall.args[1].created, 1);
    });
  });
