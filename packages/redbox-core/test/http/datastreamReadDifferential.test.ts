import { ERRORS as TUS_ERRORS } from '@tus/server';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { Readable } from 'node:stream';
const { parse: parseDisposition } = require('content-disposition');
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountDatastreamReadRoutes } from '../../src/http/express/datastreamReads';

describe('Datastream read compatibility', () => {
  let f: Awaited<ReturnType<typeof httpRouteFixture>>;
  let records: { getMeta: sinon.SinonStub; hasViewAccess: sinon.SinonStub; getAttachments: sinon.SinonStub };
  let datastream: { getDatastream: sinon.SinonStub };
  beforeEach(async () => {
    records = {
      getMeta: sinon.stub().resolves({ metaMetadata: { brandId: 'brand-1' } }),
      hasViewAccess: sinon.stub().returns(true),
      getAttachments: sinon.stub().resolves([]),
    };
    datastream = { getDatastream: sinon.stub().resolves({ body: Buffer.from('bytes') }) };
    f = await httpRouteFixture((router, input) => mountDatastreamReadRoutes(router, { ...input, records, datastream }));
  });
  afterEach(async () => {
    await f.close();
    sinon.restore();
  });
  it('refuses generic datastream bytes without stored record membership', async () => {
    const response = await f.request('/default/portal/record/record-1/datastream?datastreamId=export.csv');
    assert.equal(response.status, 404);
    assert.equal(datastream.getDatastream.callCount, 0);
  });
  it('uses the datastream ID as the generic download filename', async () => {
    records.getAttachments.resolves([{ fileId: 'file-1', name: 'metadata-name.txt' }]);
    const response = await f.request('/default/portal/record/record-1/datastream?datastreamId=file-1');
    assert.equal(response.status, 200);
    assert.equal(parseDisposition(response.headers.get('content-disposition')).type, 'attachment');
    assert.equal(parseDisposition(response.headers.get('content-disposition')).parameters.filename, 'file-1');
  });
  for (const fileName of ['?fileName=', '?fileName=renamed.csv']) {
    it(`retains API download length and filename ${fileName}`, async () => {
      records.getAttachments.resolves([{ fileId: 'file-1', name: 'metadata-name.txt', size: '5' }]);
      datastream.getDatastream.callsFake(async () => ({ readstream: Readable.from(['bytes']) }));
      const response = await f.request('/default/portal/api/records/datastreams/record-1/file-1' + fileName);
      assert.equal(response.status, 200);
      assert.equal(response.text, 'bytes');
      assert.equal(response.headers.get('content-length'), '5');
      assert.equal(
        parseDisposition(response.headers.get('content-disposition')).parameters.filename,
        fileName === '?fileName=' ? 'metadata-name.txt' : 'renamed.csv'
      );
    });
  }
  it('keeps the API attachment metadata gate', async () => {
    assert.equal((await f.request('/default/portal/api/records/datastreams/record-1/file-1')).status, 404);
    assert.equal(datastream.getDatastream.callCount, 0);
  });
  for (const denied of ['brand', 'acl']) {
    it(`denies generic datastream access for ${denied}`, async () => {
      if (denied === 'brand') records.getMeta.resolves({ metaMetadata: { brandId: 'other' } });
      else records.hasViewAccess.returns(false);
      assert.equal(
        (await f.request('/default/portal/record/record-1/datastream?datastreamId=export.csv')).status,
        denied === 'brand' ? 404 : 403
      );
      assert.equal(datastream.getDatastream.callCount, 0);
    });
  }

  const oid = 'fixture-001';
  const fileId = '0123456789abcdef0123456789abcdef';
  const apiPath = `/default/portal/api/records/datastreams/${oid}/${fileId}`;
  const attachmentPath = (prefix: string) => `/default/portal/${prefix}/${oid}/attach/${fileId}`;

  function rejectRegisteredFile(reason: unknown) {
    records.getAttachments.resolves([{ fileId, name: 'sample.bin', mimeType: 'application/octet-stream', size: 12 }]);
    datastream.getDatastream.callsFake(async () => {
      throw reason;
    });
  }

  async function checkFailure(path: string, version: string, status: 404 | 500, call: number) {
    const response = await f.request(path, {
      headers: { Accept: 'application/json', 'X-Redbox-API-Version': version }
    });
    const detail = status === 404 ? 'Attachment not found' : 'Failed to load attachments';
    assert.equal(response.status, status);
    assert.deepEqual(response.body, version === '2.0' ? { errors: [{ detail }], meta: {} } : { message: detail, details: '' });
    assert.equal(response.headers.get('content-disposition'), null);
    assert.equal(response.headers.get('cache-control'), 'no-cache, private');
    assert.ok(!response.text.includes('status_code'));
    assert.ok(!response.text.includes(TUS_ERRORS.FILE_NOT_FOUND.body));
    assert.ok(!response.text.includes('synthetic provider failure'));
    assert.equal(records.getMeta.callCount, call);
    assert.deepEqual(records.getMeta.lastCall.args, [oid]);
    assert.equal(records.hasViewAccess.callCount, call);
    const [brand, user, , record] = records.hasViewAccess.lastCall.args;
    assert.equal(brand.id, f.brand.id);
    assert.equal(user.id, f.actor.id);
    assert.equal(record.metaMetadata.brandId, f.brand.id);
    assert.equal(records.getAttachments.callCount, call);
    assert.deepEqual(records.getAttachments.lastCall.args, [oid, undefined, { username: f.actor.username }]);
    assert.equal(datastream.getDatastream.callCount, call);
    assert.deepEqual(datastream.getDatastream.lastCall.args, [
      oid, fileId, { username: f.actor.username, actorId: f.actor.id, brandId: f.brand.id }
    ]);
  }

  it('returns API 404 for the TUS missing file sentinel', async () => {
    rejectRegisteredFile(TUS_ERRORS.FILE_NOT_FOUND);
    await checkFailure(apiPath, '1.0', 404, 1);
    await checkFailure(apiPath, '2.0', 404, 2);
  });

  it('returns attachment 404 for the TUS missing file sentinel', async () => {
    rejectRegisteredFile(TUS_ERRORS.FILE_NOT_FOUND);
    await checkFailure(attachmentPath('record'), '1.0', 404, 1);
    await checkFailure(attachmentPath('companion/record'), '2.0', 404, 2);
  });

  it('keeps a copied TUS error on the server failure path', async () => {
    rejectRegisteredFile({ ...TUS_ERRORS.FILE_NOT_FOUND });
    await checkFailure(apiPath, '2.0', 500, 1);
  });

  it('retains ENOENT as an attachment miss', async () => {
    rejectRegisteredFile(Object.assign(new Error('synthetic provider failure'), { code: 'ENOENT' }));
    await checkFailure(attachmentPath('record'), '1.0', 404, 1);
  });
});
