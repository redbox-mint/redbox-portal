import assert from 'node:assert/strict';
import sinon from 'sinon';
const { pdfStatus } = require('../../dist/status');

describe('Versioned PDF status authorization', () => {
  afterEach(() => { sinon.restore(); });

  it('only reads PDF jobs and attachments when the record belongs to the requested brand and is viewable', async () => {
    const record = { revision: 2, metaMetadata: { brandId: 'brand-id' } };
    const records = {
      getMeta: sinon.stub().resolves(record),
      hasViewAccess: sinon.stub().returns(false),
      getAttachments: sinon.stub().resolves([]),
    };
    const find = sinon.stub().resolves(undefined);
    const listDatastreams = sinon.stub().resolves([{ fileId: 'storage' }]);
    const previous = sinon.stub().callsFake(async function* () {});
    const status = pdfStatus({
      apiVersion: () => '2.0',
      context: () => ({ brand: { id: 'brand-id', name: 'default' }, user: {}, roles: [] }),
      records, datastreams: { listDatastreams }, renditions: { get: find, previous },
    });
    const fileId = 'pdf-test-1733000000000-12345678-1234-1234-1234-123456789abc.pdf';
    const req = {
      params: { oid: 'test', branding: 'default' },
      query: { revision: '2', prefix: 'pdf' },
    };
    const res = { setHeader: sinon.stub(), status: sinon.stub(), end: sinon.stub(), json: sinon.stub() };

    await status(req, res);
    assert.equal(res.status.lastCall.args[0], 403);
    records.hasViewAccess.returns(true);
    records.getMeta.resolves({ ...record, metaMetadata: { brandId: 'another-brand' } });
    await status(req, res);
    assert.equal(res.status.lastCall.args[0], 404);
    sinon.assert.notCalled(find);
    sinon.assert.notCalled(previous);
    sinon.assert.notCalled(records.getAttachments);

    records.getMeta.resolves(record);
    find.resolves({ revision: 2, status: 'ready', fileId });
    records.hasViewAccess.onCall(2).returns(false);
    await status(req, res);
    assert.equal(res.status.lastCall.args[0], 403);
    sinon.assert.calledOnceWithExactly(find, { oid: 'test', brandId: 'brand-id', rendition: 'pdf:pdf', revision: 2 });
    sinon.assert.calledOnceWithExactly(listDatastreams, 'test', fileId, { username: undefined });
    sinon.assert.notCalled(records.getAttachments);
    find.resolves(undefined);
    await status(req, res);
    sinon.assert.calledOnceWithExactly(previous, find.lastCall.args[0]);
    sinon.assert.calledOnce(records.getAttachments);
    sinon.assert.calledOnce(res.json);
  });
});
