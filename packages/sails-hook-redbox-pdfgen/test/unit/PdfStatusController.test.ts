import assert from 'node:assert/strict';
import sinon from 'sinon';
import { PdfStatusController } from '../../src/api/controllers/PdfStatusController';

describe('Versioned PDF status authorization', () => {
  const globals = globalThis as any;

  afterEach(() => {
    sinon.restore();
    delete globals.sails;
    delete globals.BrandingService;
  });

  it('only reads PDF jobs and attachments when the record belongs to the requested brand and is viewable', async () => {
    const record = { revision: 2, metaMetadata: { brandId: 'brand-id' } };
    const records = {
      getMeta: sinon.stub().resolves(record),
      hasViewAccess: sinon.stub().returns(false),
      getAttachments: sinon.stub().resolves([]),
    };
    const find = sinon.stub().resolves(undefined);
    const listDatastreams = sinon.stub().resolves([{ fileId: 'storage' }]);
    globals.sails = {
      config: { record: { datastreamService: 'datastream' } },
      services: { recordsservice: records, datastream: { listDatastreams } },
    };
    globals.BrandingService = { getBrand: sinon.stub().returns({ id: 'brand-id', name: 'default' }) };
    sinon.stub(require('@researchdatabox/redbox-core/dist/persistence/rendition-job/runtime'), 'getRenditionJobRepository')
      .returns({ get: find });
    const fileId = 'pdf-test-1733000000000-12345678-1234-1234-1234-123456789abc.pdf';
    const req = {
      param: (key: string) => ({ oid: 'test', branding: 'default' } as Record<string, string>)[key],
      query: { revision: '2', prefix: 'pdf' },
      user: { roles: [] },
    } as unknown as Sails.Req;
    const res = { setHeader: sinon.stub() } as unknown as Sails.Res;
    const controller = new PdfStatusController();
    const sendResp = sinon.stub(controller as any, 'sendResp');

    await controller.status(req, res);
    assert.equal(sendResp.lastCall.args[2].status, 403);
    records.hasViewAccess.returns(true);
    records.getMeta.resolves({ ...record, metaMetadata: { brandId: 'another-brand' } });
    await controller.status(req, res);
    assert.equal(sendResp.lastCall.args[2].status, 404);
    sinon.assert.notCalled(find);
    sinon.assert.notCalled(records.getAttachments);

    records.getMeta.resolves(record);
    find.resolves({ revision: 2, status: 'ready', fileId });
    records.hasViewAccess.onCall(2).returns(false);
    await controller.status(req, res);
    assert.equal(sendResp.lastCall.args[2].status, 403);
    sinon.assert.calledOnceWithExactly(find, { oid: 'test', brandId: 'brand-id', rendition: 'pdf:pdf', revision: 2 });
    sinon.assert.calledOnceWithExactly(listDatastreams, 'test', fileId, { username: undefined });
    sinon.assert.notCalled(records.getAttachments);
  });
});
