import assert from 'node:assert/strict';
import sinon from 'sinon';
import { claimRecordRenditionJob, recordRenditionJobKey, registerRecordRenditionJob } from '../../src/record-rendition-job';

describe('Record rendition jobs', () => {
  const oid = '00112233445566778899aabbccddeeff';
  const record = { revision: 0, metaMetadata: { brandId: 'brand' } };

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
      assert.equal(await resumed?.update('ready', 'plan.xml'), true);
      const claimCriteria = findOneAndUpdate.firstCall.args[0];
      assert.deepEqual(claimCriteria.rendition, /^xml:/);
      assert.ok(claimCriteria.leaseUntil.$lte <= Date.now());
      assert.notEqual(updateOne.firstCall.args[0].leaseId, updateOne.secondCall.args[0].leaseId);
      assert.deepEqual(updateOne.secondCall.args[1].$set, { status: 'ready', fileId: 'plan.xml' });
    } finally {
      if (previous) Object.defineProperty(globalThis, 'RecordRenditionJob', previous);
      else Reflect.deleteProperty(globalThis, 'RecordRenditionJob');
    }
  });
});
