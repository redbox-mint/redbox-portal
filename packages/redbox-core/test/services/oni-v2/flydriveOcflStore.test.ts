import { expect } from 'chai';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { ApplicationRuntime } from '../../../src/application';
import { runAcceptedPersistenceWork } from '../../../src/persistence/runtime';
import { Services as Oni } from '../../../src/integrations/Oni';
import * as sinon from 'sinon';
import { createStorageManagerOcflStoreClass, isMissingObjectError } from '../../../src/services/oni-v2/flydriveOcflStore';

class BaseStore {
  constructor(_options: Record<string, unknown>) {}
}

function harness(keyEncoding: 'flydrive' | 'raw' = 'flydrive') {
  const disk: any = {
    getMetaData: sinon.stub(),
    listAll: sinon.stub().resolves({ objects: [], paginationToken: undefined }),
    getStream: sinon.stub().returns(Readable.from(Buffer.from('streamed'))),
    get: sinon.stub().resolves('text'),
    getBytes: sinon.stub().resolves(Buffer.from('bytes')),
    put: sinon.stub().resolves(),
    putStream: sinon.stub().resolves(),
    copy: sinon.stub().resolves(),
    exists: sinon.stub().resolves(false),
    move: sinon.stub().resolves(),
    delete: sinon.stub().resolves(),
    deleteAll: sinon.stub().resolves(),
  };
  const Store = createStorageManagerOcflStoreClass(BaseStore);
  const store: any = new Store({
    disk,
    root: '/repo',
    workspace: '/work',
    prefix: '/oni/',
    keyEncoding,
  });
  return { disk, store };
}

function rawDriverHarness() {
  const result = harness('raw');
  const driver = {
    getMetaData: sinon.stub(),
    listAll: sinon.stub().resolves({ objects: [], paginationToken: undefined }),
    getStream: sinon.stub().returns(Readable.from(Buffer.from('raw-streamed'))),
    get: sinon.stub().resolves('ocfl_1.1\n'),
    getBytes: sinon.stub().resolves(Buffer.from('raw-bytes')),
    put: sinon.stub().resolves(),
    putStream: sinon.stub().resolves(),
    copy: sinon.stub().resolves(),
    exists: sinon.stub().resolves(false),
    move: sinon.stub().resolves(),
    delete: sinon.stub().resolves(),
    deleteAll: sinon.stub().resolves(),
  };
  result.disk.driver = driver;
  const Store = createStorageManagerOcflStoreClass(BaseStore);
  const store: any = new Store({
    disk: result.disk,
    root: '/repo',
    workspace: '/work',
    prefix: '/oni/',
    keyEncoding: 'raw',
  });
  return { disk: result.disk, driver, store };
}

describe('Oni Flydrive OCFL store', () => {
  for (const web of [false, true]) for (const rejectUpload of [false, true])
    it(`joins ${web ? 'Web' : 'Node'} writable abort cleanup when the disk ${rejectUpload ? 'rejects' : 'resolves'}`, async () => {
      const { store, disk } = harness();
      const owner = { config: {}, log: nothingLogger };
      const release = Promise.withResolvers<void>();
      let uploadSettled = false, callerSettled = false;
      disk.putStream.callsFake(async (_key: string, source: Readable) => {
        source.on('error', () => {});
        await release.promise; uploadSettled = true;
        if (rejectUpload) throw new Error('disk abort failed');
      });
      const oni = new Oni.OniService({ runWork: <T>(fn: () => Promise<T>) => runAcceptedPersistenceWork(owner, fn) } as any);
      const app = new ApplicationRuntime(owner, [{ name: 'oni', create: () => ({
        initialize: async () => {}, drain: () => oni.drain(), close: () => oni.close(),
      }) }]);
      try {
        await app.initialize(); await app.activate();
        const entered = Promise.withResolvers<void>();
        const work = (oni as any).retain(async () => {
          if (web) {
            const stream = await store.createWritable('/repo/file');
            entered.resolve(); await stream.abort(new Error('caller aborted')).catch(() => {});
          } else {
            const stream = await store.createWriteStream('/repo/file');
            const completion = finished(stream).catch(() => {});
            stream.destroy(new Error('caller aborted')); entered.resolve(); await completion;
          }
          callerSettled = true;
        });
        await entered.promise;
        await assert.rejects(app.stop({ deadlineMs: 15 }), /deadline/);
        assert.equal(uploadSettled, false); assert.equal(callerSettled, false);
        release.resolve(); await work; await app.stop({ deadlineMs: 1000 });
        assert.equal(uploadSettled, true); assert.equal(callerSettled, true);
      } finally { release.resolve(); await app.stop(); }
    });

  for (const rejectUpload of [false, true])
    it(`joins normal writable finalization when the disk ${rejectUpload ? 'rejects' : 'resolves'}`, async () => {
      const { store, disk } = harness();
      const release = Promise.withResolvers<void>();
      let settled = false;
      disk.putStream.callsFake(async (_key: string, source: Readable) => {
        source.on('error', () => {}); source.resume(); await release.promise;
        if (rejectUpload) throw new Error('disk failed');
      });
      const stream = await store.createWriteStream('/repo/file');
      const completion = finished(stream);
      void completion.then(() => { settled = true; }, () => { settled = true; });
      stream.end('content'); await new Promise(resolve => setImmediate(resolve));
      assert.equal(settled, false); release.resolve();
      if (rejectUpload) await assert.rejects(completion, /disk failed/); else await completion;
      assert.equal(settled, true);
    });

  it('maps root, workspace, encoded, and raw keys', () => {
    const { store } = harness();
    expect(store.keyFor('/repo')).to.equal('oni');
    expect(store.keyFor('/work')).to.equal('oni/__workspace__');
    expect(store.keyFor('/repo/object/inventory.json')).to.equal('oni/object/inventory.json');
    expect(store.keyFor('/work/staging/a=b')).to.equal('oni/__workspace__/staging/a%3Db');

    const raw = harness('raw').store;
    expect(raw.keyFor('/repo/a=b')).to.equal('oni/a=b');
  });

  it('rejects traversal outside the storage prefix before driver access', () => {
    for (const encoding of ['flydrive', 'raw'] as const) {
      const { store, disk } = harness(encoding);
      expect(() => store.keyFor('../../outside')).to.throw('configured storage prefix');
      expect(() => store.keyFor('folder\\..\\outside')).to.throw('configured storage prefix');
      expect(disk.put.called).to.equal(false);
    }
  });

  it('stats files, directories, and missing paths', async () => {
    const { disk, store } = harness();
    const modified = new Date('2025-01-01T00:00:00Z');
    disk.getMetaData.resolves({ contentLength: 12, lastModified: modified });
    const file = await store.stat('/repo/file.txt');
    expect(file.size).to.equal(12);
    expect(file.mtime).to.equal(modified);
    expect(file.isFile()).to.equal(true);

    disk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
    disk.listAll.resolves({ objects: [{ key: 'oni/folder/child.txt' }] });
    const directory = await store.stat('/repo/folder');
    expect(directory.isDirectory()).to.equal(true);

    disk.listAll.resolves({ objects: [] });
    try {
      await store.stat('/repo/missing');
      expect.fail('Expected ENOENT');
    } catch (error: any) {
      expect(error.code).to.equal('ENOENT');
    }
  });

  it('reads, writes, streams, and copies objects', async () => {
    const { disk, store } = harness();
    expect(await store.readFile('/repo/a.txt', 'utf8')).to.equal('text');
    expect(Buffer.from(await store.readFile('/repo/a.bin')).toString()).to.equal('bytes');
    await store.writeFile('/repo/a.txt', 'value', { contentType: 'text/plain' });
    await store.writeFile('/repo/a.bin', Readable.from('value'));
    await store.copyFile('/repo/a.txt', '/repo/b.txt');
    expect(disk.put.calledOnce).to.equal(true);
    expect(disk.putStream.calledOnce).to.equal(true);
    expect(disk.copy.calledOnceWith('oni/a.txt', 'oni/b.txt')).to.equal(true);
    expect(await store.createReadStream('/repo/a.txt')).to.equal(disk.getStream.returnValues[0]);
    const readable = await store.createReadable('/repo/a.txt');
    expect(readable).to.be.instanceOf(ReadableStream);
    expect(await new Response(readable).text()).to.equal('streamed');

    disk.get.rejects(
      Object.assign(new Error('cannot read file'), {
        code: 'E_CANNOT_READ_FILE',
        cause: Object.assign(new Error('no such file'), { code: 'ENOENT' }),
      })
    );
    try {
      await store.readFile('/repo/missing', 'utf8');
      expect.fail('Expected ENOENT');
    } catch (error: any) {
      expect(error.code).to.equal('ENOENT');
    }
  });

  it('keeps encoded OCFL keys by default through the underlying FlyDrive driver', async () => {
    const driver = {
      get: sinon.stub().resolves('ocfl_1.1\n'),
      put: sinon.stub().resolves(),
    };
    const disk: any = {
      driver,
      get: sinon.stub().rejects(new Error('should not call KeyNormalizer disk')),
      put: sinon.stub().rejects(new Error('should not call KeyNormalizer disk')),
    };
    const Store = createStorageManagerOcflStoreClass(BaseStore);
    const store: any = new Store({
      disk,
      root: '/repo',
      workspace: '/work',
      prefix: 'ocfl/public',
    });

    expect(store.keyEncoding).to.equal('flydrive');
    expect(store.keyFor('/repo/0=ocfl_1.1')).to.equal('ocfl/public/0%3Docfl_1.1');
    await store.writeFile('/repo/0=ocfl_1.1', 'ocfl_1.1\n');
    expect(await store.readFile('/repo/0=ocfl_1.1', 'utf8')).to.equal('ocfl_1.1\n');
    expect(driver.put.calledOnceWith('ocfl/public/0%3Docfl_1.1', 'ocfl_1.1\n')).to.equal(true);
    expect(driver.get.calledOnceWithExactly('ocfl/public/0%3Docfl_1.1')).to.equal(true);
    expect(disk.put.called).to.equal(false);
    expect(disk.get.called).to.equal(false);
  });

  it('unwraps real FlyDrive exceptions but rejects ambiguous and non-object storage errors', async () => {
    const { errors } = await import('flydrive');
    const wrap = (cause: Error) => new errors.E_CANNOT_READ_FILE(['key'], { cause });
    const missing = Object.assign(new Error('missing'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
    expect(isMissingObjectError(wrap(wrap(missing)))).to.be.true;
    const cyclic = new Error('not found');
    cyclic.cause = cyclic;
    for (const failure of [
      cyclic, new Error('not found'), { statusCode: 404 }, { code: 'BUCKET_NOT_FOUND' },
      { code: 'NoSuchBucket', name: 'NotFound', status: 404 },
      { name: 'AccessDenied', cause: missing }, { name: 'NoSuchKey', statusCode: 403 },
      { code: 'InvalidAccessKeyId', statusCode: 404 }, { status: 401, cause: missing },
      wrap(Object.assign(new Error('not found'), { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } })),
      wrap(Object.assign(new Error('not found'), { name: 'NotFound', $metadata: { httpStatusCode: 503 } })),
    ]) {
      expect(isMissingObjectError(failure)).to.be.false;
    }
  });

  it('propagates non-missing E_CANNOT_READ_FILE failures instead of converting them to ENOENT', async () => {
    const { disk, store } = harness('raw');
    for (const err of [
      Object.assign(new Error('cannot read file'), {
        code: 'E_CANNOT_READ_FILE',
        cause: Object.assign(new Error('permission denied'), { code: 'EACCES' }),
      }),
      Object.assign(new Error('cannot read file'), {
        code: 'E_CANNOT_READ_FILE',
        cause: Object.assign(new Error('internal error'), { statusCode: 500 }),
      }),
      Object.assign(new Error('cannot read file'), { code: 'E_CANNOT_READ_FILE' }),
    ]) {
      disk.get.rejects(err);
      let caught: any;
      try {
        await store.readFile('/repo/protected', 'utf8');
      } catch (error) {
        caught = error;
      }
      expect(caught).to.equal(err);
      expect(caught.code).to.equal('E_CANNOT_READ_FILE');
    }
  });

  it('bypasses the Flydrive key normalizer for explicitly configured raw OCFL keys', async () => {
    const { disk, driver, store } = rawDriverHarness();
    const modified = new Date('2025-01-01T00:00:00Z');
    driver.getMetaData.resolves({ contentLength: 12, lastModified: modified });
    driver.listAll.resolves({
      objects: [{ key: 'oni/folder/a=b.txt', isFile: true }],
      paginationToken: undefined,
    });
    driver.exists.onCall(0).resolves(true);
    driver.exists.onCall(1).resolves(true);
    driver.exists.onCall(2).resolves(false);

    expect(await store.readFile('/repo/0=ocfl_1.1', 'utf8')).to.equal('ocfl_1.1\n');
    await store.writeFile('/repo/0=ocfl_1.1', 'ocfl_1.1\n');
    await store.writeFile('/repo/stream=a', Readable.from(Buffer.from('streamed')));
    const stat = await store.stat('/repo/meta=data');
    expect(stat.size).to.equal(12);
    const readable = await store.createReadable('/repo/read=stream');
    expect(readable).to.be.instanceOf(ReadableStream);
    expect(await new Response(readable).text()).to.equal('raw-streamed');
    expect(await store.readdir('/repo/folder')).to.deep.equal(['a=b.txt']);
    await store.copyFile('/repo/source=a', '/repo/target=b');
    await store.move('/repo/source=a', '/repo/target=b');
    await store.remove('/repo/target=b');
    await store.remove('/repo/folder=a');

    expect(driver.get.calledOnceWithExactly('oni/0=ocfl_1.1')).to.equal(true);
    expect(driver.put.calledOnceWith('oni/0=ocfl_1.1', 'ocfl_1.1\n')).to.equal(true);
    expect(driver.putStream.calledOnceWith('oni/stream=a')).to.equal(true);
    expect(driver.getMetaData.calledOnceWithExactly('oni/meta=data')).to.equal(true);
    expect(driver.getStream.calledOnceWithExactly('oni/read=stream')).to.equal(true);
    expect(driver.listAll.calledOnceWith('oni/folder/', { recursive: false })).to.equal(true);
    expect(driver.copy.calledOnceWithExactly('oni/source=a', 'oni/target=b')).to.equal(true);
    expect(driver.move.calledOnceWithExactly('oni/source=a', 'oni/target=b')).to.equal(true);
    expect(driver.delete.calledOnceWithExactly('oni/target=b')).to.equal(true);
    expect(driver.deleteAll.calledOnceWithExactly('oni/folder=a/')).to.equal(true);
    expect(disk.get.called).to.equal(false);
    expect(disk.put.called).to.equal(false);
    expect(disk.putStream.called).to.equal(false);
    expect(disk.getMetaData.called).to.equal(false);
    expect(disk.getStream.called).to.equal(false);
    expect(disk.listAll.called).to.equal(false);
    expect(disk.copy.called).to.equal(false);
    expect(disk.exists.called).to.equal(false);
    expect(disk.move.called).to.equal(false);
    expect(disk.delete.called).to.equal(false);
    expect(disk.deleteAll.called).to.equal(false);

    driver.get.rejects(Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }));
    try {
      await store.readFile('/repo/missing=key', 'utf8');
      expect.fail('Expected ENOENT');
    } catch (error: any) {
      expect(error.code).to.equal('ENOENT');
    }
  });

  it('writes OCFL Web streams through Flydrive with their supplied content length', async () => {
    const { disk, store } = harness('raw');
    let uploaded = '';
    disk.putStream.callsFake(async (_key: string, stream: Readable) => {
      for await (const chunk of stream) {
        uploaded += Buffer.from(chunk).toString();
      }
    });

    await store.writeFile('/repo/data/synthetic.csv', Readable.toWeb(Readable.from('synthetic')), {
      contentLength: 9,
    });

    expect(uploaded).to.equal('synthetic');
    expect(disk.put.called).to.equal(false);
    expect(disk.putStream.calledOnce).to.equal(true);
    expect(disk.putStream.firstCall.args[0]).to.equal('oni/data/synthetic.csv');
    expect(disk.putStream.firstCall.args[2]).to.deep.equal({ contentLength: 9 });
  });

  it('lists paginated directory entries and exposes opendir', async () => {
    const { disk, store } = harness();
    disk.listAll.onFirstCall().resolves({
      objects: [
        { key: 'oni/folder/a%3Db.txt', isFile: true, contentLength: 4 },
        { key: 'oni/folder/sub/child.txt', isFile: true },
      ],
      paginationToken: 'next',
    });
    disk.listAll.onSecondCall().resolves({
      objects: [{ key: 'oni/folder/c.txt', isFile: true }],
      paginationToken: undefined,
    });

    const entries = await store.readDirectoryEntries('/repo/folder');
    expect(entries).to.deep.include.members([
      { name: 'a=b.txt', isFile: true, isDirectory: false },
      { name: 'sub', isFile: true, isDirectory: true },
      { name: 'c.txt', isFile: true, isDirectory: false },
    ]);
    disk.listAll.resetBehavior();
    disk.listAll.resolves({
      objects: [{ key: 'oni/folder/a%3Db.txt', isFile: true }],
      paginationToken: undefined,
    });
    const dir = await store.opendir('/repo/folder');
    expect((await dir.read()).name).to.equal('a=b.txt');
    await dir.close();

    disk.listAll.resetBehavior();
    disk.listAll.resolves({
      objects: [{ key: 'oni/folder/a%3Db.txt', contentLength: 4 }],
      paginationToken: undefined,
    });
    const listed: any[] = [];
    for await (const item of await store.list('/repo/folder', { recursive: true })) listed.push(item);
    expect(listed[0]).to.include({ name: 'a=b.txt', path: 'a=b.txt', size: 4 });
  });

  it('moves and removes both files and directory trees', async () => {
    const { disk, store } = harness();
    disk.exists.resolves(true);
    await store.move('/repo/source', '/repo/target');
    await store.remove('/repo/target');
    expect(disk.move.calledWith('oni/source', 'oni/target')).to.equal(true);
    expect(disk.delete.calledWith('oni/target')).to.equal(true);

    disk.exists.resolves(false);
    disk.listAll.resolves({
      objects: [{ key: 'oni/source/a.txt' }, { key: 'oni/source/sub/b.txt' }],
      paginationToken: undefined,
    });
    await store.move('/repo/source', '/repo/target');
    await store.remove('/repo/source');
    expect(disk.move.calledWith('oni/source/a.txt', 'oni/target/a.txt')).to.equal(true);
    expect(disk.deleteAll.calledWith('oni/source/')).to.equal(true);
    expect(await store.mkdir('/repo/new')).to.equal('/repo/new');
  });
});
