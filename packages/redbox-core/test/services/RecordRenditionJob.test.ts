import assert from 'node:assert/strict';
import sinon from 'sinon';
import { claimRecordRenditionJob, getRecordRenditionJob, listPreviousRecordRenditions, recordRenditionJobKey, registerRecordRenditionJob } from '../../src/record-rendition-job';

describe('Record rendition jobs', () => {
  const oid = '00112233445566778899aabbccddeeff';
  const record = { revision: 0, metaMetadata: { brandId: 'brand' } };

  it('retries interrupted index setup and distinguishes duplicate inserts from storage failures', async () => {
    const key = recordRenditionJobKey('pdf:plan', oid, record);
    const createIndex = sinon.stub().resolves();
    createIndex.onFirstCall().rejects(new Error('index unavailable'));
    const findOrCreate = sinon.stub();
    for (const [i, code] of ['E_UNIQUE', 'E_DB'].entries()) {
      findOrCreate.onCall(i).returns({ exec: (done: (error: Error, row: null, created: boolean) => void) =>
        done(Object.assign(new Error(code), { code }), null, false) });
    }
    const manager = { collection: () => ({ createIndex }) };
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'RecordRenditionJob');
    Object.assign(globalThis, { RecordRenditionJob: { tableName: 'jobs', getDatastore: () => ({ manager }), findOrCreate } });
    try {
      await assert.rejects(registerRecordRenditionJob(key, {}), /index unavailable/);
      assert.equal(await registerRecordRenditionJob(key, {}), false);
      await assert.rejects(registerRecordRenditionJob(key, {}), /E_DB/);
      assert.equal(createIndex.callCount, 4);
    } finally {
      if (previous) Object.defineProperty(globalThis, 'RecordRenditionJob', previous);
      else Reflect.deleteProperty(globalThis, 'RecordRenditionJob');
    }
  });

  it('persists attempt, artifact and retry eligibility and scopes previous reads to the same rendition', async () => {
    const key = recordRenditionJobKey('pdf:plan', oid, { ...record, revision: 2 });
    const prior = { ...key, revision: 1, status: 'ready', fileId: 'earlier.pdf' };
    const current = { ...key, attempts: 2, artifactId: '', status: 'retrying' };
    const findOneAndUpdate = sinon.stub().onFirstCall().resolves(null).onSecondCall().resolves(current);
    const updateOne = sinon.stub().resolves({ matchedCount: 1 });
    const cursor = { sort: sinon.stub().returnsThis(), batchSize: sinon.stub().returns([prior]) };
    const find = sinon.stub().returns(cursor);
    const findJob = sinon.stub().resolves([current]);
    const manager = { collection: () => ({ findOneAndUpdate, updateOne, find }) };
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'RecordRenditionJob');
    Object.assign(globalThis, { RecordRenditionJob: { tableName: 'jobs', getDatastore: () => ({ manager }), find: findJob } });
    try {
      await assert.rejects(claimRecordRenditionJob('pdf:invalid'), /Invalid rendition/);
      assert.equal(await claimRecordRenditionJob('pdf'), undefined);
      const lease = await claimRecordRenditionJob('pdf');
      assert.ok(lease);
      assert.equal(lease.attempts, 2);
      assert.equal(lease.artifactId, undefined);
      assert.equal(await lease.startAttempt(), true);
      assert.equal(await lease.reserveArtifact('same.pdf'), true);
      assert.equal(lease.artifactId, 'same.pdf');
      assert.equal(await lease.reserveArtifact('new-attempt.pdf'), true);
      assert.deepEqual(lease.retiredArtifactIds, ['same.pdf']);
      assert.deepEqual(updateOne.thirdCall.args[1], {
        $set: { artifactId: 'new-attempt.pdf' }, $addToSet: { retiredArtifactIds: 'same.pdf' },
      });
      assert.equal(await lease.renew(), true);
      const eligibleAt = Date.now() + 1000;
      await lease.retryAt(eligibleAt);
      assert.deepEqual(updateOne.firstCall.args[1], { $inc: { attempts: 1 } });
      assert.deepEqual(updateOne.lastCall.args[1], { $set: { status: 'retrying', leaseUntil: eligibleAt }, $unset: { leaseId: '' } });

      assert.equal(await getRecordRenditionJob(key), current);
      const previousJobs = [];
      for await (const job of listPreviousRecordRenditions(key)) previousJobs.push(job);
      assert.deepEqual(previousJobs, [prior]);
      sinon.assert.calledOnceWithExactly(find, { brandId: 'brand', oid, rendition: 'pdf:plan', revision: { $lt: 2 }, status: 'ready' });
      sinon.assert.calledOnceWithExactly(cursor.sort, { revision: -1 });
    } finally {
      if (previous) Object.defineProperty(globalThis, 'RecordRenditionJob', previous);
      else Reflect.deleteProperty(globalThis, 'RecordRenditionJob');
    }
  });

  it('requires an explicit committed revision and rendition', () => {
    assert.deepEqual(recordRenditionJobKey('xml', oid, record), {
      rendition: 'xml', oid, brandId: 'brand', revision: 0,
    });
    assert.throws(() => recordRenditionJobKey('xml', oid, { metaMetadata: record.metaMetadata }));
    assert.throws(() => recordRenditionJobKey('', oid, record));
  });

  it('registers each rendition independently and prevents an expired worker from publishing', async () => {
    const xml = recordRenditionJobKey('xml:default', oid, record);
    const docx = recordRenditionJobKey('docx:default', oid, record);
    const createIndex = sinon.stub().resolves();
    const findOrCreate = sinon.stub().returns({ exec: (done: (err: null, row: null, created: boolean) => void) => done(null, null, true) });
    const findOneAndUpdate = sinon.stub().resolves({ ...xml, renderOptions: {} });
    const updateOne = sinon.stub().onFirstCall().resolves({ matchedCount: 0 }).onSecondCall().resolves({ matchedCount: 1 });
    const manager = { collection: () => ({ createIndex, findOneAndUpdate, updateOne }) };
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'RecordRenditionJob');
    Object.assign(globalThis, {
      RecordRenditionJob: {
        tableName: 'recordrenditionjob',
        getDatastore: () => ({ manager }),
        findOrCreate,
      },
    });
    try {
      await registerRecordRenditionJob(xml, {});
      await registerRecordRenditionJob(docx, {});
      sinon.assert.calledWithExactly(createIndex, { brandId: 1, oid: 1, rendition: 1, revision: 1 }, { unique: true });
      sinon.assert.calledWithExactly(findOrCreate, xml, { ...xml, status: 'queued', renderOptions: {}, leaseUntil: 0 });
      sinon.assert.calledWithExactly(findOrCreate, docx, { ...docx, status: 'queued', renderOptions: {}, leaseUntil: 0 });

      const beforeRestart = await claimRecordRenditionJob('xml');
      const resumed = await claimRecordRenditionJob('xml');
      assert.equal(await beforeRestart?.update('ready', 'expired.xml'), false);
      await assert.rejects(resumed!.update('ready'), /reserved artifact/);
      assert.equal(await resumed?.update('ready', 'plan.xml'), true);
      const claimCriteria = findOneAndUpdate.firstCall.args[0];
      assert.deepEqual(claimCriteria.rendition, /^xml:/);
      assert.ok(claimCriteria.leaseUntil.$lte <= Date.now());
      assert.notEqual(updateOne.firstCall.args[0].leaseId, updateOne.secondCall.args[0].leaseId);
      assert.equal(updateOne.secondCall.args[0].artifactId, 'plan.xml');
      assert.deepEqual(updateOne.secondCall.args[1].$set, { status: 'ready', fileId: 'plan.xml' });
    } finally {
      if (previous) Object.defineProperty(globalThis, 'RecordRenditionJob', previous);
      else Reflect.deleteProperty(globalThis, 'RecordRenditionJob');
    }
  });
});
