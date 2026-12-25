import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { portalHarvestRetention, portalMaintenanceJobs } from '../../src/application/portal/maintenanceJobs';
import { createAgendaJobs } from '../../src/config/agendaQueueJobs';
import { Services as Harvest } from '../../src/records/HarvestRuns';
import { Services as Records, type RecordPipelineInput } from '../../src/records/Records';
import { PermanentAuditWriteError } from '../../src/services/record-audit/writer';
import type { AgendaJobHandler } from '../../src/queues/AgendaQueue';

type Delivery = Parameters<AgendaJobHandler>[0];
const delivery = () => ({
  attrs: { name: 'RecordsService-RecoverRecordAudit', data: {} },
  touch: sinon.stub().resolves(), disable: sinon.stub().returnsThis(), save: sinon.stub().resolves(),
});
function domains() {
  const harvest = { pruneHistoryJob: sinon.stub() };
  const records = {
    recoverRecordAudit: sinon.stub(), dispatchSavedRevisionHooks: sinon.stub(),
    storageService: { pendingSavedRevisionHooks: sinon.stub(), acknowledgeSavedRevisionHooks: sinon.stub() },
  };
  const vocabulary = { scheduledSyncJob: sinon.stub() };
  const logos = { reconcileAssets: sinon.stub() };
  const providers = {
    harvest: sinon.stub().returns(harvest), records: sinon.stub().returns(records),
    vocabulary: sinon.stub().returns(vocabulary), logos: sinon.stub().returns(logos),
  };
  return { harvest, records, vocabulary, logos, providers };
}

function retentionFixture() {
  const owner = { config: {}, log: nothingLogger };
  const retention = { enabled: true, successfulDays: 7, failedDays: 30, batchSize: 25 };
  const cursor = {
    sort: sinon.stub().returnsThis(), batchSize: sinon.stub().returnsThis(), close: sinon.stub().resolves(),
    async *[Symbol.asyncIterator]() { yield { _id: 'run', brandId: 'brand', completedAt: '2020-01-01' }; },
  };
  const runs = { find: sinon.stub().returns(cursor), updateOne: sinon.stub().resolves({ matchedCount: 1 }) };
  const events = { findOne: sinon.stub().resolves({ _id: 'event' }), countDocuments: sinon.stub().resolves(3) };
  const chunks = { findOne: sinon.stub().resolves(null), countDocuments: sinon.stub().resolves(2) };
  const database = sinon.stub().resolves({
    collection: (name: string) => name === 'harvestrun' ? runs : name === 'harvestrecordevent' ? events : chunks,
  });
  const service = new Harvest.HarvestRunService({
    log: nothingLogger, config: { harvestRuns: { retention } },
    pruneHistory: portalHarvestRetention(owner, database),
  } as ConstructorParameters<typeof Harvest.HarvestRunService>[0]);
  const jobs = portalMaintenanceJobs({ ...domains().providers, harvest: () => service });
  return { service, owner, retention, database, cursor, runs, events, chunks, jobs };
}

describe('Portal maintenance delivery', () => {
  afterEach(() => { sinon.restore(); });

  it('resolves selected owners lazily, preserves receivers and waits for each operation', async () => {
    const f = domains();
    const handlers: Record<string, AgendaJobHandler> = portalMaintenanceJobs(f.providers);
    for (const get of Object.values(f.providers)) sinon.assert.notCalled(get);
    const configured = new Set(Object.values(createAgendaJobs()).map(job => job.fnName));
    for (const [key, receiver, method, takesJob] of [
      ['harvestrunservice.pruneHistoryJob', f.harvest, f.harvest.pruneHistoryJob, true],
      ['recordsservice.recoverRecordAudit', f.records, f.records.recoverRecordAudit, true],
      ['recordsservice.dispatchSavedRevisionHooks', f.records, f.records.dispatchSavedRevisionHooks, false],
      ['figsharevocabularyservice.scheduledSyncJob', f.vocabulary, f.vocabulary.scheduledSyncJob, false],
      ['brandinglogoservice.reconcileAssets', f.logos, f.logos.reconcileAssets, false],
    ] as const) {
      assert(configured.has(key));
      const job = delivery() as unknown as Delivery;
      const gate = Promise.withResolvers<void>();
      method.returns(gate.promise);
      let complete = false;
      const pending = handlers[key](job).then(() => { complete = true; });
      await Promise.resolve();
      assert.equal(complete, false);
      assert.equal(method.firstCall.thisValue, receiver);
      assert.equal(method.firstCall.args.length, takesJob ? 1 : 0);
      if (takesJob) assert.equal(method.firstCall.args[0], job);
      gate.resolve();
      await pending;
      assert.equal(complete, true);
      const failure = new Error('delivery failed');
      method.rejects(failure);
      await assert.rejects(handlers[key](job), error => error === failure);
      assert.equal(method.callCount, 2);
    }
  });

  it('passes the original Mongo job through permanent quarantine and propagates a failed save', async () => {
    const records = new Records.Records({
      log: nothingLogger, config: { record: { auditing: {} }, agendaQueue: { options: { backend: 'mongodb' } } },
    } as unknown as RecordPipelineInput);
    const jobs = portalMaintenanceJobs({ ...domains().providers, records: () => records });
    const job = delivery();
    const run = () => jobs['recordsservice.recoverRecordAudit'](job as unknown as Delivery);
    await assert.rejects(run(), PermanentAuditWriteError);
    sinon.assert.callOrder(job.disable, job.save);
    assert.equal(job.disable.firstCall.thisValue, job);
    assert.equal(job.save.firstCall.thisValue, job);
    const failed = new Error('cannot persist pause');
    job.save.rejects(failed);
    await assert.rejects(run(), error => error === failed);
    assert.equal(job.save.callCount, 2);
  });

  it('leaves non-Mongo permanent failures to the backend and requires real revision storage', async () => {
    const records = new Records.Records({
      log: nothingLogger, config: { record: { auditing: {} }, agendaQueue: { options: { backend: 'sqs' } } },
      storageService: {},
    } as unknown as RecordPipelineInput);
    const jobs = portalMaintenanceJobs({ ...domains().providers, records: () => records });
    const job = delivery();
    await assert.rejects(jobs['recordsservice.recoverRecordAudit'](job as unknown as Delivery), PermanentAuditWriteError);
    sinon.assert.notCalled(job.disable);
    sinon.assert.notCalled(job.save);
    await assert.rejects(jobs['recordsservice.dispatchSavedRevisionHooks'](), /acknowledgement/);
    const pending = sinon.stub().resolves([]);
    Object.assign(records.storageService, { pendingSavedRevisionHooks: pending, acknowledgeSavedRevisionHooks: sinon.stub() });
    await jobs['recordsservice.dispatchSavedRevisionHooks']();
    sinon.assert.calledOnceWithExactly(pending, 50, '');
  });

  it('uses the owned database with the submitted retention settings and dry-run options', async () => {
    const f = retentionFixture();
    const options = { dryRun: true };
    const pending = f.service.pruneHistory(options);
    options.dryRun = false;
    f.retention.enabled = false;
    const result = await pending;
    sinon.assert.calledOnceWithExactly(f.database, f.owner, 'mongodb');
    assert.equal(result.enabled, true);
    assert.equal(result.dryRun, true);
    assert.deepEqual([result.runs, result.events, result.chunks], [1, 3, 2]);
    assert.equal(Date.parse(result.successfulCutoff) - Date.parse(result.failedCutoff), 23 * 86400000);
    sinon.assert.notCalled(f.runs.updateOne);
    sinon.assert.calledOnce(f.cursor.close);
    assert.equal(f.events.countDocuments.firstCall.args[0].brandId, 'brand');
    assert.equal(f.chunks.countDocuments.firstCall.args[0].runId, 'run');
  });

  it('retains the job touch receiver and drains accepted retention work even on a lost lock', async () => {
    const f = retentionFixture();
    const job = delivery();
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    job.touch.callsFake(() => { entered.resolve(); return gate.promise; });
    const run = () => f.jobs['harvestrunservice.pruneHistoryJob'](job as unknown as Delivery);
    const pending = run();
    await entered.promise;
    assert.equal(job.touch.firstCall.thisValue, job);
    f.service.quiesce();
    let drained = false;
    const drain = f.service.drain().then(() => { drained = true; });
    await assert.rejects(run(), /draining/);
    assert.equal(drained, false);
    const failure = new Error('lost lock');
    gate.reject(failure);
    await assert.rejects(pending, error => error === failure);
    await drain;
    assert.equal(drained, true);
    sinon.assert.calledOnce(f.cursor.close);
    sinon.assert.calledOnce(f.database);
    sinon.assert.notCalled(f.runs.updateOne);
  });
});
