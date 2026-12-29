import { TusStorageManagerDataStore } from '../../src/storage/TusStorageManagerDataStore';
import * as sinon from 'sinon';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { ResumableUploads, mountResumableUploadRoutes } from '../../src/http/express/resumableUploads';
import { mountDatastreamReadRoutes } from '../../src/http/express/datastreamReads';
let expect: Chai.ExpectStatic;
before(async () => {
  expect = (await import('chai')).expect;
});
describe('Owned resumable attachment contracts', function () {
  class TestResumableUploads extends ResumableUploads {
    public override checkDiskSpace(root: string): Promise<{ free: number }> {
      return super.checkDiskSpace(root);
    }
  }

  let directory: string, f: Awaited<ReturnType<typeof httpRouteFixture>>, uploads: TestResumableUploads;
  let checkSpace: sinon.SinonStub,
    records: Record<string, sinon.SinonStub>,
    datastream: Record<string, sinon.SinonStub>;
  let filesystem: boolean;
  const base = '/default/portal/record/oid-1/attach';
  async function start(
    limits: { maxSize?: number; maxChunkBytes?: number; maxChunkSize?: number } = {},
    audit: (event: string) => Promise<void> = async () => {}
  ) {
    const { Disk } = await import('flydrive'),
      { FSDriver } = await import('flydrive/drivers/fs');
    const disk = new Disk(new FSDriver({ location: directory, visibility: 'private' }));
    f = await httpRouteFixture((router, input) => {
      uploads = new TestResumableUploads({
        disk,
        records: records as any,
        maxSize: 1024 * 1024,
        ...limits,
        origins: ['http://127.0.0.1'],
        log: input.log,
        authorizePending: async () => false,
        audit: (_actor, event) => audit(event),
        ...(filesystem ? { stagingFilesystem: { root: directory, reserveBytes: 100 } } : {}),
      });
      const available = { free: 10000, size: 20000, diskPath: directory };
      checkSpace = sinon.stub(uploads, 'checkDiskSpace').resolves(available);
      mountDatastreamReadRoutes(router, {
        ...input,
        records: records as any,
        datastream: datastream as any,
      });
      mountResumableUploadRoutes(router, { ...input, uploads });
    });
    return disk;
  }
  const create = (suffix = '') =>
    fetch(f.url + base + suffix, {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': '1000',
        'Upload-Metadata': 'filename ' + Buffer.from('file.txt').toString('base64'),
      },
    });
  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'sr-p8-resumable-'));
    filesystem = true;
    records = {
      getMeta: sinon.stub().resolves({
        redboxOid: 'oid-1',
        metaMetadata: { brandId: 'brand-1' },
        authorization: { view: ['alice'], edit: ['alice'] },
      }),
      hasEditAccess: sinon.stub().returns(true),
      hasViewAccess: sinon.stub().returns(true),
      getAttachments: sinon.stub().resolves([]),
    };
    datastream = { getDatastream: sinon.stub() };
  });
  afterEach(async () => {
    try {
      await f?.close();
      await uploads?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
      sinon.restore();
    }
  });
  it('returns routed attachment URLs from the actual tus server', async function () {
    await start();
    const response = await create();
    expect(response.status).to.equal(201);
    expect(response.headers.get('Location')).to.match(/^\/default\/portal\/record\/oid-1\/attach\/[a-f0-9]{32}$/);
  });
  it('normalizes trailing slash upload locations', async function () {
    await start();
    const response = await create('/');
    expect(response.status).to.equal(201);
    expect(response.headers.get('Location')).to.match(/^\/default\/portal\/record\/oid-1\/attach\/[a-f0-9]{32}$/);
    expect(response.headers.get('Location')).not.to.include('//');
  });
  it('never exposes the internal tus mount in generated public locations', async function () {
    await start();
    const response = await create();
    expect(response.status).to.equal(201);
    expect(response.headers.get('Location')).not.to.include('/uploads/attachments');
    expect(response.headers.get('Location')).to.include('/default/portal/record/oid-1/attach/');
  });
  it('stores resume state on the explicitly supplied StorageManager disk', async function () {
    const disk = await start();
    const response = await create();
    expect(response.status).to.equal(201);
    const id = response.headers.get('Location')!.split('/').pop()!;
    expect(await disk.exists('.tus/' + id + '/info.json')).to.equal(true);
  });
  it('needs only the supplied disk and no legacy attachment-directory configuration', async function () {
    await start();
    const response = await create();
    expect(response.status).to.equal(201);
    expect(await readdir(directory)).not.to.deep.equal([]);
  });
  it('checks free space against the selected filesystem staging root', async function () {
    await start();
    expect((await create()).status).to.equal(201);
    expect(checkSpace.calledOnceWithExactly(directory)).to.equal(true);
  });
  it('does not query local free space for non-filesystem staging configuration', async function () {
    filesystem = false;
    await start();
    expect((await create()).status).to.equal(201);
    expect(checkSpace.called).to.equal(false);
  });
  it('uses the staging root independently of unrelated database disk configuration', async function () {
    await start();
    expect((await create()).status).to.equal(201);
    expect(checkSpace.firstCall.args[0]).to.equal(directory);
    expect(checkSpace.firstCall.args[0]).not.to.equal('/legacy/mongodb-disk');
  });
  it('rejects a declared total above the configured server limit before creating staging state', async function () {
    await start({ maxSize: 999 });
    const response = await create();
    assert.equal(response.status, 413);
    await response.text();
    await uploads.drain();
    assert.deepEqual(await readdir(directory), []);
  });

  for (const [maxChunkSize, maxChunkBytes] of [[2, 4], [4, 2]]) {
    it('honours both PATCH limits at the mounted server with chunk size ' + maxChunkSize, async function () {
      await start({ maxChunkSize, maxChunkBytes });
      const created = await create();
      const location = created.headers.get('location');
      assert(location);
      await created.text();
      const response = await fetch(new URL(location, f.url), {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0',
      },
        body: Buffer.alloc(3),
      });
      assert.equal(response.status, 413);
      await response.text();
      await uploads.drain();
      const head = await fetch(new URL(location, f.url), { method: 'HEAD', headers: { 'Tus-Resumable': '1.0.0' } });
      assert.equal(head.headers.get('upload-offset'), '0');
    });
  }

  it('joins an interrupted PATCH and audits only the successful retry through drain', async function () {
    this.timeout(12000);
    const events: string[] = [];
    let retrying = false;
    const auditing = Promise.withResolvers<void>();
    const releaseAudit = Promise.withResolvers<void>();
    const disk = await start({}, async event => {
      events.push(event);
      if (retrying && event === 'attachment-upload-patch') {
        auditing.resolve();
        await releaseAudit.promise;
      }
    });
    const created = await create();
    assert.equal(created.status, 201);
    const location = created.headers.get('location');
    assert(location);
    const id = location.slice(location.lastIndexOf('/') + 1);
    await created.text();
    await uploads.drain();
    const headers = {
      'Tus-Resumable': '1.0.0',
      'Content-Type': 'application/offset+octet-stream',
      'Upload-Offset': '0',
    };
    const entered = Promise.withResolvers<void>();
    const providerDone = Promise.withResolvers<void>();
    const releaseWrite = Promise.withResolvers<void>();
    const original = TusStorageManagerDataStore.prototype.write;
    const writing = sinon.stub(TusStorageManagerDataStore.prototype, 'write').callsFake(async function (
      this: TusStorageManagerDataStore,
      ...args
    ) {
      entered.resolve();
      try {
        return await original.apply(this, args);
      } finally {
        providerDone.resolve();
        await releaseWrite.promise;
      }
    });
    const client = httpRequest(f.url + location, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Length': '1000' },
    });
    client.on('error', () => {});
    try {
      client.flushHeaders();
      await entered.promise;
      client.destroy();
      await providerDone.promise;
      let drained = false;
      const draining = uploads.drain().then(() => { drained = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(drained, false, 'drain abandoned the provider');
      releaseWrite.resolve();
      await draining;
      writing.restore();
      assert.deepEqual(events, ['attachment-upload-post']);
      const head = await fetch(f.url + location, { method: 'HEAD', headers: { 'Tus-Resumable': '1.0.0' } });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('upload-offset'), '0');
      assert.equal(await disk.exists(id), false);
      const staged = await readdir(directory, { recursive: true });
      assert.deepEqual(staged.filter(name => name.includes('parts' + path.sep)), []);

      const rejected = await fetch(f.url + location, {
        method: 'PATCH',
        headers: { ...headers, 'Upload-Offset': '1' },
        body: Buffer.from('x'),
      });
      assert.equal(rejected.status, 409);
      await rejected.text();
      await uploads.drain();
      assert.deepEqual(events, ['attachment-upload-post']);

      retrying = true;
      const body = Buffer.alloc(1000, 97);
      const retry = await fetch(f.url + location, { method: 'PATCH', headers, body });
      assert.equal(retry.status, 204);
      assert.equal(retry.headers.get('upload-offset'), '1000');
      await auditing.promise;
      let audited = false;
      const finished = uploads.drain().then(() => { audited = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(audited, false, 'drain abandoned the audit');
      releaseAudit.resolve();
      await finished;
      assert.deepEqual(events, ['attachment-upload-post', 'attachment-upload-completed', 'attachment-upload-patch']);
      assert.deepEqual(Buffer.from(await disk.getBytes(id)), body);
    } finally {
      client.destroy();
      releaseWrite.resolve();
      releaseAudit.resolve();
    }
  });

  it('settles raw tus work when authorization resumes after a client disconnect', async () => {
    await start();
    const created = await create();
    const location = created.headers.get('Location')!;
    await created.text();
    const entered = Promise.withResolvers<void>();
    const completed = Promise.withResolvers<void>();
    const original = uploads.handle.bind(uploads);
    let incoming: import('express').Request | undefined;
    sinon.stub(uploads, 'handle').callsFake(async (req, res) => {
      incoming = req;
      req.on('error', () => {});
      const closed = new Promise<void>(resolve => req.once('close', resolve));
      entered.resolve();
      await closed;
      assert(req.aborted);
      try {
        await original(req, res);
      } finally {
        completed.resolve();
      }
    });
    const req = httpRequest(f.url + location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0',
      },
    });
    req.on('error', () => {});
    req.write('partial');
    await entered.promise;
    req.destroy();
    try {
      const settled = await Promise.race([
        completed.promise.then(() => true),
        new Promise(resolve => setTimeout(() => resolve(false), 500)),
      ]);
      assert.equal(settled, true, 'raw tus operation remained pending after disconnect');
      await uploads.drain();
    } finally {
      incoming?.emit('error', new Error('negative-control cleanup'));
      await completed.promise;
    }
  });

  it('retains JSON404 for attachment API clients', async function () {
    await start();
    const response = await f.request(base + '/file-missing', {
      headers: { 'X-Source': 'jsclient', Accept: 'application/json' },
    });
    expect(response.status).to.equal(404);
    expect(response.body.message).to.equal('Attachment not found');
    expect(datastream.getDatastream.called).to.equal(false);
  });
  it('returns404 without attachment response headers when a registered stream is missing', async function () {
    await start();
    records.getAttachments.resolves([{ fileId: 'file-missing', name: 'missing.txt', mimeType: 'text/plain', size: 1 }]);
    datastream.getDatastream.rejects(new Error('attachment-not-found'));
    const response = await f.request(base + '/file-missing', { headers: { Accept: 'text/html' } });
    expect(response.status).to.equal(404);
    expect(response.headers.get('Content-Disposition')).to.equal(null);
    expect(response.text).not.to.include('attachment-not-found');
  });
  it('refuses uploads when the configured reserve would be consumed', async function () {
    await start();
    checkSpace.resolves({ free: 1100, size: 20000, diskPath: directory });
    const response = await create();
    expect(response.status).to.equal(500);
    expect(await readdir(directory)).to.deep.equal([]);
  });
  it('returns a sanitized server error when attachment listing fails', async function () {
    await start();
    records.getAttachments.rejects(new Error('boom PRIVATE'));
    const response = await f.request('/default/portal/record/oid-1/attachments');
    expect(response.status).to.equal(500);
    expect(response.text).not.to.include('PRIVATE');
    expect(datastream.getDatastream.called).to.equal(false);
  });

  it('checks available space on the staging filesystem through the installed module', async function () {
    await start();
    checkSpace.resetBehavior();
    checkSpace.callThrough();
    const response = await create();
    await response.text();
    await uploads.drain();
    assert.equal(response.status, 201);
    assert.ok(checkSpace.calledOnceWithExactly(directory));
    const { free } = await checkSpace.firstCall.returnValue;
    assert.ok(Number.isFinite(free));
  });

  it('rejects a failed disk space check before creating an upload', async function () {
    await start();
    const failure = new Error('synthetic disk inspection failure');
    checkSpace.rejects(failure);
    const response = await create();
    const text = await response.text();
    await uploads.drain();
    assert.equal(response.status, 500);
    assert.ok(!text.includes(failure.message));
    assert.ok(checkSpace.calledOnceWithExactly(directory));
    assert.deepEqual(await readdir(directory), []);
  });
});
