import assert from 'node:assert/strict';
import sinon from 'sinon';
import { listRecordRenditionJobs, recordRenditionJobKey, registerRecordRenditionJob, updateRecordRenditionJob } from '../../src/record-rendition-job';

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

  it('registers and updates each rendition independently for the same revision', async () => {
    const createIndex = sinon.stub().resolves();
    const findOrCreate = sinon.stub().returns({ exec: (done: (err: null, row: null, created: boolean) => void) => done(null, null, true) });
    const find = sinon.stub().resolves([]);
    const set = sinon.stub().resolves();
    const update = sinon.stub().returns({ set });
    const manager = { collection: () => ({ createIndex }) };
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'RecordRenditionJob');
    Object.assign(globalThis, {
      RecordRenditionJob: {
        tableName: 'recordrenditionjob',
        getDatastore: () => ({ manager }),
        findOrCreate, find, update,
      },
    });

    try {
      const xml = recordRenditionJobKey('xml', oid, record);
      const docx = recordRenditionJobKey('docx', oid, record);
      await registerRecordRenditionJob(xml);
      await registerRecordRenditionJob(docx);
      sinon.assert.calledOnceWithExactly(createIndex, { brandId: 1, oid: 1, revision: 1, rendition: 1 }, { unique: true });
      sinon.assert.calledWithExactly(findOrCreate, xml, { ...xml, status: 'queued' });
      sinon.assert.calledWithExactly(findOrCreate, docx, { ...docx, status: 'queued' });
      await updateRecordRenditionJob(xml, 'ready', 'plan.xml');
      sinon.assert.calledOnceWithExactly(update, { ...xml, status: ['queued', 'running', 'retrying'] });
      sinon.assert.calledOnceWithExactly(set, { status: 'ready', fileId: 'plan.xml' });
      await listRecordRenditionJobs({ oid, brandId: 'brand', rendition: 'docx' });
      sinon.assert.calledOnceWithExactly(find, { oid, brandId: 'brand', rendition: 'docx' });
    } finally {
      if (previous) Object.defineProperty(globalThis, 'RecordRenditionJob', previous);
      else Reflect.deleteProperty(globalThis, 'RecordRenditionJob');
    }
  });
});
