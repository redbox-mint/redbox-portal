import { renditionJobOperations } from '../../src/persistence/rendition-job/PrismaRenditionJobRepository';
import * as runtime from '../../src/persistence/rendition-job/runtime';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { claimRecordRenditionJob, getRecordRenditionJob, listPreviousRecordRenditions, recordRenditionJobKey, registerRecordRenditionJob } from '../../src/record-rendition-job';

describe('Record rendition jobs', () => {
  const owner = { config: {}, log: { warn() {} } };
  const oid = '00112233445566778899aabbccddeeff';
  const record = { revision: 0, metaMetadata: { brandId: 'brand' } };

  afterEach(() => sinon.restore());

  function install() {
    const insertOne = sinon.stub().resolves();
    const findOneAndUpdate = sinon.stub();
    const updateOne = sinon.stub().resolves({ matchedCount: 1 });
    const read = sinon.stub().resolves([]);
    const jobs = { insertOne, findOneAndUpdate, updateOne } as unknown as Parameters<typeof renditionJobOperations>[0];
    const repository = renditionJobOperations(jobs, read);
    sinon.stub(runtime, 'getRenditionJobRepository').callsFake(selected => {
      assert.equal(selected, owner);
      return repository;
    });
    return { insertOne, findOneAndUpdate, updateOne, read };
  }

  it('rejects reads without a persistence owner', async () => {
    const key = recordRenditionJobKey('pdf:plan', oid, record);
    await assert.rejects(Reflect.apply(getRecordRenditionJob, undefined, [key]), { code: 'not-initialized' });
  });

  it('distinguishes duplicate submissions from other constraint and storage failures', async () => {
    const key = recordRenditionJobKey('pdf:plan', oid, record);
    const { insertOne } = install();
    const duplicate = (keyPattern: object) => Object.assign(new Error('duplicate'), { code: 11000, keyPattern });
    insertOne.onFirstCall().rejects(duplicate({ brandId: 1, oid: 1, rendition: 1, revision: 1 }));
    insertOne.onSecondCall().rejects(duplicate({ fileId: 1 }));
    insertOne.onThirdCall().rejects(new Error('E_DB'));
    assert.equal(await registerRecordRenditionJob(key, {}, owner), false);
    await assert.rejects(registerRecordRenditionJob(key, {}, owner), /duplicate/);
    await assert.rejects(registerRecordRenditionJob(key, {}, owner), /E_DB/);
  });

  it('persists attempt, artifact and retry eligibility and scopes previous reads to the same rendition', async () => {
    const key = recordRenditionJobKey('pdf:plan', oid, { ...record, revision: 2 });
    const prior = { ...key, revision: 1, status: 'ready', fileId: 'earlier.pdf' };
    const current = { ...key, attempts: 2, artifactId: '', status: 'retrying' };
    const { findOneAndUpdate, updateOne, read } = install();
    findOneAndUpdate.onFirstCall().resolves(null).onSecondCall().resolves(current);
    read.onFirstCall().resolves([current]).onSecondCall().resolves([prior]);
    await assert.rejects(claimRecordRenditionJob('pdf:invalid', owner), /Invalid rendition/);
    assert.equal(await claimRecordRenditionJob('pdf', owner), undefined);
    const lease = await claimRecordRenditionJob('pdf', owner);
    assert.ok(lease);
    assert.equal(lease.attempts, 2);
    assert.equal(lease.artifactId, undefined);
    assert.equal(await lease.startAttempt(), true);
    assert.equal(await lease.reserveArtifact('same.pdf'), true);
    assert.equal(lease.artifactId, 'same.pdf');
    assert.equal(await lease.reserveArtifact('new-attempt.pdf'), true);
    assert.deepEqual(lease.retiredArtifactIds, ['same.pdf']);
    assert.deepEqual(updateOne.thirdCall.args[1][0].$set.artifactId, { $literal: 'new-attempt.pdf' });
    assert.equal(await lease.renew(), true);
    const eligibleAt = Date.now() + 1000;
    await lease.retryAt(eligibleAt);
    assert.deepEqual(updateOne.firstCall.args[1], { $inc: { attempts: 1 } });
    assert.deepEqual(updateOne.lastCall.args[1], { $set: { status: 'retrying', leaseUntil: eligibleAt }, $unset: { leaseId: '' } });

    assert.equal(await getRecordRenditionJob(key, owner), current);
    const previousJobs = [];
    for await (const job of listPreviousRecordRenditions(key, owner)) previousJobs.push(job);
    assert.deepEqual(previousJobs, [prior]);
    sinon.assert.calledWithExactly(read, { brandId: 'brand', oid, rendition: 'pdf:plan', revision: { $lt: 2 }, status: 'ready' }, true);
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
    const { insertOne, findOneAndUpdate, updateOne } = install();
    findOneAndUpdate.resolves({ ...xml, renderOptions: {} });
    updateOne.onFirstCall().resolves({ matchedCount: 0 });
    await registerRecordRenditionJob(xml, {}, owner);
    await registerRecordRenditionJob(docx, {}, owner);
    sinon.assert.calledWithExactly(insertOne, { ...xml, status: 'queued', renderOptions: {}, leaseUntil: 0 });
    sinon.assert.calledWithExactly(insertOne, { ...docx, status: 'queued', renderOptions: {}, leaseUntil: 0 });

    const beforeRestart = await claimRecordRenditionJob('xml', owner);
    const resumed = await claimRecordRenditionJob('xml', owner);
    assert.equal(await beforeRestart?.update('ready', 'expired.xml'), false);
    await assert.rejects(resumed!.update('ready'), /reserved artifact/);
    assert.equal(await resumed?.update('ready', 'plan.xml'), true);
    const claimCriteria = findOneAndUpdate.firstCall.args[0];
    assert.deepEqual(claimCriteria.rendition, /^xml:/);
    assert.ok(claimCriteria.leaseUntil.$lte <= Date.now());
    assert.notEqual(updateOne.firstCall.args[0].leaseId, updateOne.secondCall.args[0].leaseId);
    assert.equal(updateOne.secondCall.args[0].artifactId, 'plan.xml');
    assert.deepEqual(updateOne.secondCall.args[1].$set, { status: 'ready', fileId: 'plan.xml' });
  });
});
