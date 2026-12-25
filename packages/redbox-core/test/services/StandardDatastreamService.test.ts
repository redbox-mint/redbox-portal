import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Readable } from 'node:stream';
import { expect } from 'chai';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { Services } from '../../src/storage/StandardDatastream';
import type { AttachmentMetadataServiceContract } from '../../src/persistence/storage/StorageRepositories';
import { Datastream } from '../../src/Datastream';

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise(resolve => setImmediate(resolve));
  }
}

describe('StandardDatastreamService', function () {
  const sandbox = sinon.createSandbox();
  let warn: sinon.SinonStub;
  let forms: { getFormByName: sinon.SinonStub };
  let attachments: AttachmentMetadataServiceContract | undefined;

  function metadata(overrides: Partial<AttachmentMetadataServiceContract>): AttachmentMetadataServiceContract {
    const unexpected = (): never => { throw new Error('Unexpected attachment operation'); };
    return {
      upsert: sandbox.stub().resolves(), recordAccess: sandbox.stub().resolves(),
      findByOid: unexpected, findUnresolvedByOid: unexpected, findUnresolvedByStagingFileId: unexpected,
      findOneByStorageKey: unexpected, prepareMutations: unexpected, markMutation: unexpected,
      hasCleanupClaim: unexpected, claimExpiredStagingCleanup: unexpected, beginStagingCleanup: unexpected,
      authorizeStagingCleanup: unexpected, releaseStagingCleanup: unexpected, completeStagingCleanup: unexpected,
      recoverStagingCleanup: unexpected, rebindOid: unexpected, markDeleted: unexpected,
      deleteByStorageKey: unexpected, ...overrides,
    };
  }

  const authority = { actorId: 'actor-1', brandId: 'brand-1' };

  function bindStaging(id: string) {
    mockStagingDisk.get.resolves(JSON.stringify({
      id, size: 9, offset: 9,
      metadata: { redboxActor: authority.actorId, redboxBrand: authority.brandId, redboxRecord: 'oid-123' },
    }));
    mockStagingDisk.getMetaData.resolves({ contentLength: 9 });
  }

  // Exercise the host dispatch contract separately from the standalone instance.
  class HostedDatastream extends Services.StandardDatastream {
    protected override get host(): Services.StandardDatastream { return this; }
  }

  function createService(Service = Services.StandardDatastream) {
    return new Service({
      disks: mockStorageManager,
      forms,
      get attachments() { return attachments; },
      log: { ...nothingLogger, warn },
    });
  }
  let mockStorageManager: any;
  let mockStagingDisk: any;
  let mockPrimaryDisk: any;

  beforeEach(function () {
    // Create mock disks
    mockStagingDisk = {
      exists: sandbox.stub().resolves(true),
      get: sandbox.stub().resolves('file-contents'),
      getStream: sandbox.stub().resolves(Readable.from(Buffer.from('test-data'))),
      move: sandbox.stub().rejects(new Error('move not supported')),
      getBytes: sandbox.stub().resolves(new Uint8Array([1, 2, 3])),
      getMetaData: sandbox.stub().resolves({
        contentType: 'application/pdf',
        contentLength: 1024,
        etag: 'abc123',
        lastModified: new Date(),
      }),
      put: sandbox.stub().resolves(),
      putStream: sandbox.stub().resolves(),
      delete: sandbox.stub().resolves(),
      deleteAll: sandbox.stub().resolves(),
      listAll: sandbox.stub().resolves({ objects: [] }),
    };

    mockPrimaryDisk = {
      exists: sandbox.stub().resolves(true),
      get: sandbox.stub().resolves('file-contents'),
      getStream: sandbox.stub().resolves(Readable.from(Buffer.from('test-data'))),
      getBytes: sandbox.stub().resolves(new Uint8Array([1, 2, 3])),
      getMetaData: sandbox.stub().resolves({
        contentType: 'application/pdf',
        contentLength: 1024,
        etag: 'abc123',
        lastModified: new Date(),
      }),
      put: sandbox.stub().resolves(),
      putStream: sandbox.stub().resolves(),
      delete: sandbox.stub().resolves(),
      deleteAll: sandbox.stub().resolves(),
      listAll: sandbox.stub().resolves({ objects: [] }),
    };

    mockStorageManager = {
      stagingDisk: sandbox.stub().returns(mockStagingDisk),
      primaryDisk: sandbox.stub().returns(mockPrimaryDisk),
      getMergedStorageConfig: sandbox.stub().returns({ keyPrefix: 'attachments/' }),
      disk: sandbox.stub().callsFake((name: string) => {
        if (name === 'staging') return mockStagingDisk;
        if (name === 'primary') return mockPrimaryDisk;
        throw new Error(`Unknown disk: ${name}`);
      }),
      isBootstrapped: sandbox.stub().returns(true),
    };

    warn = sandbox.stub();
    forms = { getFormByName: sandbox.stub().throws(new Error('Unexpected form lookup')) };
    attachments = undefined;
  });

  afterEach(() => { sandbox.restore(); });

  describe('exports', function () {
    it('should export all DatastreamService methods', function () {
      const service = createService();
      const exported = service;

      expect(exported).to.have.property('addDatastreams');
      expect(exported).to.have.property('updateDatastream');
      expect(exported).to.have.property('removeDatastream');
      expect(exported).to.have.property('addDatastream');
      expect(exported).to.have.property('addAndRemoveDatastreams');
      expect(exported).to.have.property('getDatastream');
      expect(exported).to.have.property('listDatastreams');
      expect(exported).to.have.property('getDatastreamFingerprint');
    });
  });

  describe('getDatastreamFingerprint', function () {
    it('identifies stored bytes from primary disk metadata without reading them', async function () {
      const service = createService();
      mockPrimaryDisk.getMetaData.resolves({ contentLength: 9, etag: 'etag-1', lastModified: new Date('2026-01-01T00:00:00.000Z') });
      expect(await service.getDatastreamFingerprint('oid-123', 'file-1')).to.equal('etag-1:9:2026-01-01T00:00:00.000Z');
      expect(mockPrimaryDisk.getMetaData.calledWith('attachments/oid-123/file-1')).to.be.true;
      expect(mockPrimaryDisk.getStream.called).to.be.false;
    });

    it('reports no fingerprint without an ETag or before the attachment reaches the primary disk', async function () {
      const service = createService();
      mockPrimaryDisk.getMetaData.resolves({ contentLength: 9, etag: '', lastModified: new Date() });
      expect(await service.getDatastreamFingerprint('oid-123', 'file-1')).to.equal(undefined);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      expect(await service.getDatastreamFingerprint('oid-123', 'file-1')).to.equal(undefined);
    });
  });

  describe('addDatastream', function () {
    it('should read from staging disk and write to primary disk', async function () {
      const service = createService();

      const ds = new Datastream({ fileId: 'test-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(mockStagingDisk.exists.calledOnce).to.be.true;
      expect(mockStagingDisk.exists.firstCall.args[0]).to.equal('test-file-id');

      // Should read from staging with just the fileId
      expect(mockStagingDisk.getStream.calledOnce).to.be.true;
      expect(mockStagingDisk.getStream.firstCall.args[0]).to.equal('test-file-id');

      // Should write to primary with oid/fileId key
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/test-file-id');
    });

    it('should not use staging disk move for cross-disk promotion', async function () {
      const service = createService();

      mockStagingDisk.move.resolves();

      const ds = new Datastream({ fileId: 'move-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(mockStagingDisk.move.called).to.be.false;
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/move-file-id');
      expect(mockStagingDisk.delete.calledOnce).to.be.true;
    });

    it('should delete the staged file only after a successful primary write', async function () {
      const service = createService();

      const ds = new Datastream({ fileId: 'ordered-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(mockStagingDisk.getStream.calledBefore(mockPrimaryDisk.putStream)).to.be.true;
      expect(mockPrimaryDisk.putStream.calledBefore(mockStagingDisk.delete)).to.be.true;
      expect(mockStagingDisk.delete.firstCall.args[0]).to.equal('ordered-file-id');
    });

    it('should keep the staged file when the primary write fails', async function () {
      const service = createService();

      mockPrimaryDisk.putStream.rejects(new Error('primary write failed'));

      const ds = new Datastream({ fileId: 'failed-file-id' });
      try {
        await service.addDatastream('oid-123', ds);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('primary write failed');
      }

      expect(mockStagingDisk.delete.called).to.be.false;
    });

    it('should normalize a key prefix without a trailing slash', async function () {
      const service = createService();

      mockStorageManager.getMergedStorageConfig.returns({ keyPrefix: 'uploads' });

      const ds = new Datastream({ fileId: 'move-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('uploads/oid-123/move-file-id');
    });

    it('should write to a GridFS-backed primary disk through the storage manager abstraction', async function () {
      const service = createService();

      const gridfsPrimaryDisk = {
        exists: sandbox.stub().resolves(true),
        get: sandbox.stub().resolves('file-contents'),
        getStream: sandbox.stub().resolves(Readable.from(Buffer.from('test-data'))),
        getBytes: sandbox.stub().resolves(new Uint8Array([1, 2, 3])),
        getMetaData: sandbox.stub().resolves({
          contentType: 'application/pdf',
          contentLength: 1024,
          etag: 'abc123',
          lastModified: new Date(),
        }),
        put: sandbox.stub().resolves(),
        putStream: sandbox.stub().resolves(),
        delete: sandbox.stub().resolves(),
        deleteAll: sandbox.stub().resolves(),
        listAll: sandbox.stub().resolves({ objects: [] }),
      };

      mockStorageManager.primaryDisk.returns(gridfsPrimaryDisk);

      const ds = new Datastream({ fileId: 'gridfs-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(gridfsPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(gridfsPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/gridfs-file-id');
    });

    it('should throw when staging file does not exist', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));

      const ds = new Datastream({ fileId: 'missing-file' });
      try {
        await service.addDatastream('oid-123', ds);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Attachment not found in staging');
      }
    });

    it('should treat wrapped S3 not found metadata errors as a missing primary object', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.resolves(false);
      const wrappedNotFound = Object.assign(new Error('Unable to retrieve metadata: UnknownError'), {
        cause: Object.assign(new Error('UnknownError'), { name: 'NotFound' }),
      });
      mockPrimaryDisk.getMetaData.rejects(wrappedNotFound);

      const ds = new Datastream({ fileId: 'missing-file' });
      try {
        await service.addDatastream('oid-123', ds);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Attachment not found in staging');
      }

      expect(warn.called).to.be.false;
    });

    it('should bound recursive storage not found checks for circular cause chains', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.resolves(false);
      const circularError = Object.assign(new Error('wrapped storage failure'), { name: 'StorageError' }) as Error & {
        cause?: unknown;
      };
      circularError.cause = circularError;
      mockPrimaryDisk.getMetaData.rejects(circularError);

      const ds = new Datastream({ fileId: 'missing-file' });
      await assert.rejects(service.addDatastream('oid-123', ds), error => error === circularError);
      expect(warn.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.notCalled).to.be.true;
      warn.resetHistory();
      const hosted = createService(HostedDatastream);
      try {
        await hosted.addDatastream('oid-123', ds);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Attachment not found in staging');
      }

      expect(warn.called).to.be.true;
    });

    it('should treat an already-promoted primary object as a successful add', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.withArgs('attachments/oid-123/already-promoted-file').resolves(true);

      const ds = new Datastream({ fileId: 'already-promoted-file' });
      const result = await service.addDatastream('oid-123', ds);

      expect(result).to.deep.equal({ success: true, key: 'attachments/oid-123/already-promoted-file' });
      expect(mockStagingDisk.getStream.called).to.be.false;
      expect(mockPrimaryDisk.putStream.called).to.be.false;
      expect(mockStagingDisk.delete.called).to.be.false;
    });

    it('should succeed when a concurrent promotion completes during the TUS parts attempt', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      // First primary check loses the race; the re-check after the TUS attempt wins.
      mockPrimaryDisk.exists.onFirstCall().resolves(false);
      mockPrimaryDisk.exists.onSecondCall().resolves(true);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));

      const ds = new Datastream({ fileId: 'raced-file' });
      const result = await service.addDatastream('oid-123', ds);

      expect(result).to.deep.equal({ success: true, key: 'attachments/oid-123/raced-file' });
      expect(mockPrimaryDisk.putStream.called).to.be.false;
      expect(mockStagingDisk.getStream.called).to.be.false;
    });

    it('should treat primary metadata as proof of an already-promoted object', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.withArgs('attachments/oid-123/metadata-visible-file').resolves(false);
      mockPrimaryDisk.getMetaData.withArgs('attachments/oid-123/metadata-visible-file').resolves({
        contentType: 'text/plain',
        contentLength: 373,
        etag: 'metadata-etag',
        lastModified: new Date(),
      });

      const ds = new Datastream({ fileId: 'metadata-visible-file' });
      const result = await service.addDatastream('oid-123', ds);

      expect(result).to.deep.equal({ success: true, key: 'attachments/oid-123/metadata-visible-file' });
      expect(mockPrimaryDisk.getMetaData.calledWith('attachments/oid-123/metadata-visible-file')).to.be.true;
      expect(mockStagingDisk.getStream.called).to.be.false;
      expect(mockPrimaryDisk.putStream.called).to.be.false;
      expect(mockStagingDisk.delete.called).to.be.false;
    });

    it('should promote TUS parts when legacy and current prefixes contain equivalent parts', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.listAll.callsFake((prefix: string) => {
        if (prefix === '.tus/tus-file/parts/') {
          return Promise.resolve({ objects: [{ key: 'tus/tus-file/parts/00000000000000000000' }] });
        }
        if (prefix === 'tus/tus-file/parts/') {
          return Promise.resolve({ objects: [{ key: 'tus/tus-file/parts/00000000000000000000' }] });
        }
        return Promise.resolve({ objects: [] });
      });
      mockStagingDisk.getMetaData.callsFake((key: string) => {
        if (key.endsWith('/parts/00000000000000000000')) {
          return Promise.resolve({ contentLength: 9 });
        }
        return Promise.reject(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      });
      mockStagingDisk.getStream.callsFake(() => Readable.from(Buffer.from('test-data')));
      mockPrimaryDisk.putStream.callsFake(async (_key: string, stream: Readable) => {
        for await (const _chunk of stream) {
          // Consume the lazy stream so part reads happen in the test.
        }
      });

      const ds = new Datastream({ fileId: 'tus-file' });
      const result = await service.addDatastream('oid-123', ds);

      expect(result).to.deep.equal({ success: true, key: 'attachments/oid-123/tus-file' });
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/tus-file');
      expect(mockStagingDisk.getStream.calledOnceWithExactly('tus/tus-file/parts/00000000000000000000')).to.be.true;
    });

    it('should reject TUS parts when legacy and current prefixes contain different parts', async function () {
      const service = createService();

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.listAll.callsFake((prefix: string) => {
        if (prefix === '.tus/tus-file/parts/') {
          return Promise.resolve({ objects: [{ key: '.tus/tus-file/parts/0' }] });
        }
        if (prefix === 'tus/tus-file/parts/') {
          return Promise.resolve({ objects: [{ key: 'tus/tus-file/parts/1' }] });
        }
        return Promise.resolve({ objects: [] });
      });
      mockStagingDisk.getMetaData.resolves({ contentLength: 9 });

      const ds = new Datastream({ fileId: 'tus-file' });
      try {
        await service.addDatastream('oid-123', ds);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Ambiguous TUS upload parts');
      }
    });
  });

  describe('addDatastreams', function () {
    it('should add multiple datastreams and return success response', async function () {
      const service = createService();

      const ds1 = new Datastream({ fileId: 'file-1' });
      const ds2 = new Datastream({ fileId: 'file-2' });

      const response = await service.addDatastreams('oid-123', [ds1, ds2]);

      expect(response.success).to.be.true;
      expect(response.message).to.include('file-1');
      expect(response.message).to.include('file-2');
      expect(mockPrimaryDisk.putStream.callCount).to.equal(2);
    });

    it('should report failure when a datastream upload fails', async function () {
      const service = createService();

      // Make the second getStream call fail
      mockStagingDisk.getStream.onSecondCall().rejects(new Error('read error'));

      const ds1 = new Datastream({ fileId: 'file-1' });
      const ds2 = new Datastream({ fileId: 'file-2' });

      const response = await service.addDatastreams('oid-123', [ds1, ds2]);

      expect(response.success).to.be.false;
      expect(response.message).to.include('Successfully uploaded');
      expect(response.message).to.include('Failed to upload');
    });

    it('should return success for an empty datastreams array', async function () {
      const service = createService();

      const response = await service.addDatastreams('oid-123', []);

      expect(response.success).to.be.true;
    });
  });

  describe('removeDatastream', function () {
    it('reaps an applied physical delete tombstone once object absence is confirmed', async function () {
      const metadataService = {
        markDeleted: sandbox.stub().resolves(),
        deleteByStorageKey: sandbox.stub().resolves(),
        recordAccess: sandbox.stub().resolves(),
      };
      attachments = metadata(metadataService);
      const service = createService();
      const ds = new Datastream({
        fileId: 'file-to-delete',
        attachmentId: 'attachment-1',
        generation: 'generation-1',
      });

      await service.removeDatastream('oid-123', ds);

      expect(metadataService.markDeleted.calledOnce).to.equal(true);
      expect(metadataService.deleteByStorageKey.calledOnceWithExactly('attachments/oid-123/file-to-delete')).to.equal(
        true
      );
      expect(metadataService.markDeleted.calledBefore(metadataService.deleteByStorageKey)).to.equal(true);
    });

    it('should delete the file from primary disk', async function () {
      const service = createService();

      const ds = new Datastream({ fileId: 'file-to-delete' });
      await service.removeDatastream('oid-123', ds);

      expect(mockPrimaryDisk.delete.calledOnce).to.be.true;
      expect(mockPrimaryDisk.delete.firstCall.args[0]).to.equal('attachments/oid-123/file-to-delete');
    });

    it('should not throw when file does not exist', async function () {
      const service = createService();

      mockPrimaryDisk.delete.rejects(Object.assign(new Error('file not found'), { code: 'ENOENT' }));

      const ds = new Datastream({ fileId: 'missing-file' });
      const missing = new Error('file not found');
      mockPrimaryDisk.delete.onFirstCall().rejects(missing);
      await assert.rejects(service.removeDatastream('oid-123', ds), error => error === missing);
      const result = await service.removeDatastream('oid-123', ds);
      expect(result).to.deep.equal({ success: true });
    });
  });

  describe('removeStagedDatastream', function () {
    it('removes only the bounded staging object and its TUS sidecars', async function () {
      const service = createService();

      bindStaging('staged-file-1');
      await service.removeStagedDatastream('staged-file-1', { ...authority, oid: 'oid-123' });

      expect(mockStagingDisk.delete.firstCall.args[0]).to.equal('staged-file-1');
      expect(mockStagingDisk.deleteAll.getCalls().map((call: sinon.SinonSpyCall) => call.args[0])).to.deep.equal([
        '.tus/staged-file-1/parts/',
        'tus/staged-file-1/parts/',
      ]);
      expect(mockPrimaryDisk.delete.notCalled).to.equal(true);
    });

    it('rejects a path-shaped staging identity before accessing storage', async function () {
      const service = createService();

      let failure: unknown;
      try {
        await service.removeStagedDatastream('../../outside-staging');
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.equal('Invalid staged attachment identity.');
      expect(mockStorageManager.stagingDisk.notCalled).to.equal(true);
      expect(mockStagingDisk.delete.notCalled).to.equal(true);
      expect(mockPrimaryDisk.delete.notCalled).to.equal(true);
    });
  });

  describe('addAndRemoveDatastreams', function () {
    it('should add then remove datastreams in order', async function () {
      const service = createService();

      const addDs = new Datastream({ fileId: 'add-file' });
      const removeDs = new Datastream({ fileId: 'remove-file' });

      await service.addAndRemoveDatastreams('oid-123', [addDs], [removeDs], mockStagingDisk);

      // Add should be called before remove
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.delete.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.calledBefore(mockPrimaryDisk.delete)).to.be.true;
    });
  });

  describe('getDatastream', function () {
    it('does not open an S3 body while attachment metadata is still pending', async function () {
      const service = createService();
      let resolveMetadata!: (row: undefined) => void;
      const findOneByStorageKey = sandbox.stub().returns(new Promise(resolve => { resolveMetadata = resolve; }));
      attachments = metadata({ findOneByStorageKey });

      const reading = service.getDatastream('oid-123', 'file-123');
      await waitFor(() => findOneByStorageKey.called);
      const openedBeforeMetadata = mockPrimaryDisk.getStream.called;
      resolveMetadata(undefined);
      const result = await reading;

      expect(openedBeforeMetadata).to.be.false;
      expect(result.size).to.equal(1024);
      expect(result).to.have.property('readstream');
    });

    it('does not leak an open body when attachment metadata lookup fails', async function () {
      const service = createService();
      const failure = new Error('metadata database unavailable');
      attachments = metadata({
        findOneByStorageKey: sandbox.stub().rejects(failure),
      });

      try {
        await service.getDatastream('oid-123', 'file-123');
        expect.fail('Expected metadata lookup failure');
      } catch (error) {
        expect(error).to.equal(failure);
      }
      expect(mockPrimaryDisk.getStream.called).to.be.false;
    });

    it('should return an object with a readstream', async function () {
      const service = createService();

      const result = await service.getDatastream('oid-123', 'file-123');

      expect(result).to.have.property('readstream');
      expect(result).to.have.property('contentType', 'application/pdf');
      expect(result).to.have.property('size', 1024);

      // Check correct key was used
      expect(mockPrimaryDisk.exists.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
      expect(mockPrimaryDisk.getStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
    });

    it('should throw when file does not exist', async function () {
      const service = createService();

      mockPrimaryDisk.exists.resolves(false);
      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));

      try {
        await service.getDatastream('oid-123', 'missing-file');
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Attachment not found');
      }
    });

    it('promotes a stranded staging file when primary is missing', async function () {
      const service = createService();
      bindStaging('file-123');

      mockPrimaryDisk.exists.onFirstCall().resolves(false);
      mockPrimaryDisk.exists.onSecondCall().resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.exists.resolves(true);

      const result = await service.getDatastream('oid-123', 'file-123', authority);

      expect(result).to.have.property('readstream');
      expect(mockStagingDisk.getStream.firstCall.args[0]).to.equal('file-123');
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
      expect(mockStagingDisk.delete.firstCall.args[0]).to.equal('file-123');
      expect(mockPrimaryDisk.getStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
    });

    it('keeps a stranded staging file when promotion to primary fails', async function () {
      const service = createService();
      bindStaging('file-123');

      mockPrimaryDisk.exists.resolves(false);
      mockStagingDisk.exists.resolves(true);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockPrimaryDisk.putStream.rejects(new Error('primary promotion failed'));

      try {
        await service.getDatastream('oid-123', 'file-123', authority);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('primary promotion failed');
      }

      expect(mockStagingDisk.delete.called).to.be.false;
    });

    it('should still return readstream when getMetaData fails', async function () {
      const service = createService();

      mockPrimaryDisk.getMetaData.rejects(new Error('no metadata'));

      const result = await service.getDatastream('oid-123', 'file-123');

      expect(result).to.have.property('readstream');
      expect(result).to.have.property('contentType', '');
      expect(result).to.have.property('size', 0);
    });

    it('coalesces concurrent staging promotions for the same file', async function () {
      const service = createService();
      bindStaging('file-123');

      let resolvePromotion: (() => void) | undefined;
      mockPrimaryDisk.exists.onCall(0).resolves(false);
      mockPrimaryDisk.exists.onCall(1).resolves(false);
      mockPrimaryDisk.exists.onCall(2).resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.exists.resolves(true);
      mockPrimaryDisk.putStream.callsFake(
        () =>
          new Promise<void>(resolve => {
            resolvePromotion = resolve;
          })
      );

      const firstRead = service.getDatastream('oid-123', 'file-123', authority);
      const secondRead = service.getDatastream('oid-123', 'file-123', authority);

      await waitFor(() => mockPrimaryDisk.putStream.calledOnce);

      expect(mockStagingDisk.getStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;

      resolvePromotion?.();

      const [firstResult, secondResult] = await Promise.all([firstRead, secondRead]);

      expect(firstResult).to.have.property('readstream');
      expect(secondResult).to.have.property('readstream');
      expect(mockStagingDisk.delete.calledOnce).to.be.true;
    });

    it('treats already-promoted writes as successful', async function () {
      const service = createService();
      bindStaging('file-123');

      mockPrimaryDisk.exists.onCall(0).resolves(false);
      mockPrimaryDisk.exists.onCall(1).resolves(false);
      mockPrimaryDisk.exists.onCall(2).resolves(true);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.exists.resolves(true);
      mockPrimaryDisk.putStream.rejects(new Error('already exists'));

      const result = await service.getDatastream('oid-123', 'file-123', authority);

      expect(result).to.have.property('readstream');
      expect(mockStagingDisk.delete.calledOnce).to.be.true;
    });

    it('ignores already-deleted staging files after promotion', async function () {
      const service = createService();
      bindStaging('file-123');

      mockPrimaryDisk.exists.onFirstCall().resolves(false);
      mockPrimaryDisk.exists.onSecondCall().resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.exists.resolves(true);
      mockStagingDisk.delete.rejects(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

      const result = await service.getDatastream('oid-123', 'file-123', authority);

      expect(result).to.have.property('readstream');
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
    });
  });

  describe('listDatastreams', function () {
    it('should list a specific file when fileId is provided', async function () {
      const service = createService();

      const result = await service.listDatastreams('oid-123', 'file-123');

      expect(result).to.be.an('array').with.length(1);
      expect(result[0]).to.have.property('filename', 'attachments/oid-123/file-123');
      expect(result[0]).to.have.property('contentType', 'application/pdf');
    });

    it('should return empty array when specific file does not exist', async function () {
      const service = createService();

      mockPrimaryDisk.exists.resolves(false);

      const result = await service.listDatastreams('oid-123', 'missing-file');

      expect(result).to.be.an('array').with.length(0);
    });

    it('should list all files under an oid prefix when fileId is empty', async function () {
      const service = createService();
      const lastModified = new Date('2026-05-13T07:01:32.533Z');

      mockPrimaryDisk.listAll.resolves({
        objects: [
          { key: 'attachments/oid-123/file-a', name: 'file-a' },
          { key: 'attachments/oid-123/file-b', name: 'file-b' },
        ],
      });
      mockPrimaryDisk.getMetaData.resolves({
        contentType: 'application/pdf',
        contentLength: 2048,
        etag: 'etag-123',
        lastModified,
      });

      const result = await service.listDatastreams('oid-123', '');

      expect(result).to.be.an('array').with.length(2);
      expect(mockPrimaryDisk.listAll.firstCall.args[0]).to.equal('attachments/oid-123/');
      expect(mockStagingDisk.listAll.called).to.be.false;
      expect(mockPrimaryDisk.getMetaData.calledTwice).to.be.true;
      expect(mockPrimaryDisk.getMetaData.firstCall.args[0]).to.equal('attachments/oid-123/file-a');
      expect(result[0]).to.include({
        filename: 'attachments/oid-123/file-a',
        contentType: 'application/pdf',
        contentLength: 2048,
        etag: 'etag-123',
        lastModified,
      });
    });

    it('should still list all files when metadata lookup fails', async function () {
      const service = createService();

      mockPrimaryDisk.listAll.resolves({
        objects: [{ key: 'attachments/oid-123/file-a', name: 'file-a' }],
      });
      mockPrimaryDisk.getMetaData.rejects(new Error('no metadata'));

      const result = await service.listDatastreams('oid-123', '');

      expect(result).to.be.an('array').with.length(1);
      expect(result[0]).to.have.property('filename', 'attachments/oid-123/file-a');
      expect(result[0]).not.to.have.property('lastModified');
    });

    it('should batch metadata lookups when listing many files', async function () {
      const service = createService();
      const lastModified = new Date('2026-05-13T07:01:32.533Z');
      const pendingMetadataResolvers: Array<(value: unknown) => void> = [];

      mockPrimaryDisk.listAll.resolves({
        objects: Array.from({ length: 11 }, (_, index) => ({
          key: `attachments/oid-123/file-${index}`,
          name: `file-${index}`,
        })),
      });
      mockPrimaryDisk.getMetaData.callsFake(
        (_key: string) =>
          new Promise((resolve: (value: unknown) => void) => {
            pendingMetadataResolvers.push(resolve);
          })
      );

      const resultPromise = service.listDatastreams('oid-123', '');

      await waitFor(() => mockPrimaryDisk.getMetaData.callCount === 10);
      expect(mockPrimaryDisk.getMetaData.callCount).to.equal(10);

      for (let index = 0; index < 10; index += 1) {
        pendingMetadataResolvers[index]({
          contentType: 'application/pdf',
          contentLength: 2048,
          etag: 'etag-123',
          lastModified,
        });
      }

      await waitFor(() => mockPrimaryDisk.getMetaData.callCount === 11);
      expect(mockPrimaryDisk.getMetaData.callCount).to.equal(11);

      pendingMetadataResolvers[10]({
        contentType: 'application/pdf',
        contentLength: 2048,
        etag: 'etag-123',
        lastModified,
      });

      const result = await resultPromise;

      expect(result).to.be.an('array').with.length(11);
      expect(result[0]).to.include({
        filename: 'attachments/oid-123/file-0',
        contentType: 'application/pdf',
        contentLength: 2048,
        etag: 'etag-123',
        lastModified,
      });
    });

    it('should normalize a key prefix without a trailing slash when listing all files', async function () {
      const service = createService();

      mockStorageManager.getMergedStorageConfig.returns({ keyPrefix: 'uploads' });

      await service.listDatastreams('oid-123', '');

      expect(mockPrimaryDisk.listAll.calledOnce).to.be.true;
      expect(mockPrimaryDisk.listAll.firstCall.args[0]).to.equal('uploads/oid-123/');
    });

    it('should fall back to an empty key prefix when storage config does not provide one', async function () {
      const service = createService();
      mockStorageManager.getMergedStorageConfig.returns({});

      await service.getDatastream('oid-123', 'file-123');

      expect(mockPrimaryDisk.exists.firstCall.args[0]).to.equal('oid-123/file-123');
    });

    it('should use the configured key prefix for migration-compatible keys', async function () {
      const service = createService();
      const ds = new Datastream({ fileId: 'file-123' });

      await service.addDatastream('oid-123', ds);

      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
    });
  });

  describe('updateDatastream', function () {
    it('should call FormsService.getFormByName and process attachment diffs', function (done) {
      const mockFormsService = {
        getFormByName: sandbox.stub().returns(of({ configuration: { attachmentFields: ['dataLocations'] } })),
      };
      forms = mockFormsService;

      const service = createService();

      const record = {
        metaMetadata: { form: 'test-form-1.0-draft', brandId: 'brand-1' },
        metadata: {
          dataLocations: [
            { fileId: 'existing-file', type: 'attachment' },
            { fileId: 'removed-file', type: 'attachment' },
          ],
        },
      };

      const newMetadata = {
        dataLocations: [
          { fileId: 'existing-file', type: 'attachment' },
          { fileId: 'new-file', type: 'attachment' },
        ],
      };

      const fileIdsAdded: any[] = [];

      service.updateDatastream('oid-123', record, newMetadata, mockStagingDisk, fileIdsAdded).subscribe({
        next: () => {
          // FormsService should have been called
          expect(mockFormsService.getFormByName.calledOnce).to.be.true;
          expect(mockFormsService.getFormByName.firstCall.args[0]).to.equal('test-form-1.0-draft');
          expect(mockFormsService.getFormByName.firstCall.args[2]).to.equal('brand-1');

          // new-file should have been added to fileIdsAdded
          const addedFileIds = fileIdsAdded.map((ds: any) => ds.fileId);
          expect(addedFileIds).to.include('new-file');

          done();
        },
        error: (err: any) => {
          done(err);
        },
      });
    });

    it('should support legacy top-level form attachmentFields', function (done) {
      const mockFormsService = {
        getFormByName: sandbox.stub().returns(of({ attachmentFields: ['dataLocations'] })),
      };
      forms = mockFormsService;

      const service = createService();

      const record = {
        metaMetadata: { form: 'test-form-1.0-draft', brandId: 'brand-1' },
        metadata: {
          dataLocations: [],
        },
      };

      const newMetadata = {
        dataLocations: [{ fileId: 'new-file', type: 'attachment' }],
      };

      const fileIdsAdded: any[] = [];

      service.updateDatastream('oid-123', record, newMetadata, mockStagingDisk, fileIdsAdded).subscribe({
        next: (reqs: Promise<unknown>[]) => {
          expect(reqs).to.have.length(1);
          expect(fileIdsAdded.map((ds: any) => ds.fileId)).to.deep.equal(['new-file']);

          done();
        },
        error: (err: any) => {
          done(err);
        },
      });
    });

    it('should handle null form gracefully', function (done) {
      const mockFormsService = {
        getFormByName: sandbox.stub().returns(of(null)),
      };
      forms = mockFormsService;

      const service = createService();

      const record = {
        metaMetadata: { form: 'unknown-form' },
        metadata: {},
      };

      const fileIdsAdded: any[] = [];

      service.updateDatastream('oid-123', record, {}, mockStagingDisk, fileIdsAdded).subscribe({
        next: () => {
          // Should complete without errors even with null form
          done();
        },
        error: (err: any) => {
          done(err);
        },
      });
    });
  });
});
