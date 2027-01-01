const require = createRequire(import.meta.url);

const collaborators: any = {};
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import { createRequire } from 'node:module';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Readable } from 'node:stream';
import { installRepositoryFixtures, restoreRepositoryFixtures, createDomainFixture } from './testHelper.js';
import { Datastream } from '../../src/Datastream.js';

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise(resolve => setImmediate(resolve));
  }
}

describe('StandardDatastreamService', function () {
  let fixture: any;
  let mockStorageManager: any;
  let mockStagingDisk: any;
  let mockPrimaryDisk: any;

  beforeEach(function () {
    // Create mock disks
    mockStagingDisk = {
      exists: sinon.stub().resolves(true),
      get: sinon.stub().resolves('file-contents'),
      getStream: sinon.stub().resolves(Readable.from(Buffer.from('test-data'))),
      move: sinon.stub().rejects(new Error('move not supported')),
      getBytes: sinon.stub().resolves(new Uint8Array([1, 2, 3])),
      getMetaData: sinon.stub().resolves({
        contentType: 'application/pdf',
        contentLength: 1024,
        etag: 'abc123',
        lastModified: new Date(),
      }),
      put: sinon.stub().resolves(),
      putStream: sinon.stub().resolves(),
      delete: sinon.stub().resolves(),
      deleteAll: sinon.stub().resolves(),
      listAll: sinon.stub().resolves({ objects: [] }),
    };

    mockPrimaryDisk = {
      exists: sinon.stub().resolves(true),
      get: sinon.stub().resolves('file-contents'),
      getStream: sinon.stub().resolves(Readable.from(Buffer.from('test-data'))),
      getBytes: sinon.stub().resolves(new Uint8Array([1, 2, 3])),
      getMetaData: sinon.stub().resolves({
        contentType: 'application/pdf',
        contentLength: 1024,
        etag: 'abc123',
        lastModified: new Date(),
      }),
      put: sinon.stub().resolves(),
      putStream: sinon.stub().resolves(),
      delete: sinon.stub().resolves(),
      deleteAll: sinon.stub().resolves(),
      listAll: sinon.stub().resolves({ objects: [] }),
    };

    mockStorageManager = {
      stagingDisk: sinon.stub().returns(mockStagingDisk),
      primaryDisk: sinon.stub().returns(mockPrimaryDisk),
      getMergedStorageConfig: sinon.stub().returns({ keyPrefix: 'attachments/' }),
      disk: sinon.stub().callsFake((name: string) => {
        if (name === 'staging') return mockStagingDisk;
        if (name === 'primary') return mockPrimaryDisk;
        throw new Error(`Unknown disk: ${name}`);
      }),
      isBootstrapped: sinon.stub().returns(true),
    };

    fixture = createDomainFixture({
      config: {
        appPath: '/app',
        storage: {
          serviceName: 'standarddatastreamservice',
          defaultDisk: 'primary',
          stagingDisk: 'staging',
          primaryDisk: 'primary',
          disks: {},
        },
        record: {
          attachments: {
            file: {
              directory: '/tmp/staging',
            },
          },
        },
      },
      collaborators: {
        storagemanagerservice: mockStorageManager,
      },
    });

    installRepositoryFixtures();
    collaborators.StorageManagerService = mockStorageManager;
  });

  afterEach(function () {
    const { Services } = require('../../src/services/StandardDatastreamService');
    (Services.StandardDatastream as any).promotionGuards?.clear?.();
    restoreRepositoryFixtures();
    sinon.restore();
  });

  for (const binding of [
    undefined,
    { redboxActor: 'other', redboxBrand: 'brand', redboxRecord: 'record' },
    { redboxActor: 'actor', redboxBrand: 'other', redboxRecord: 'record' },
    { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'other' },
    { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'record' },
    { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'pending-oid' },
  ])
    it(`checks staging ownership before promotion (${JSON.stringify(binding)})`, async () => {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({ disks: mockStorageManager, forms: {}, log: fixture.log });
      mockPrimaryDisk.exists.resolves(false);
      mockPrimaryDisk.getMetaData.rejects(new Error('Not found'));
      mockStagingDisk.get.resolves(JSON.stringify({ id: 'file', size: 9, offset: 9, metadata: binding }));
      const accepted =
        binding?.redboxActor === 'actor' &&
        binding?.redboxBrand === 'brand' &&
        ['record', 'pending-oid'].includes(binding?.redboxRecord ?? '');
      const work = service.addDatastream('record', new Datastream({ fileId: 'file' }), undefined, {
        actorId: 'actor',
        brandId: 'brand',
      });
      if (accepted) await work;
      else await require('node:assert/strict').rejects(work, /ownership/);
      expect(mockPrimaryDisk.putStream.callCount).to.equal(accepted ? 1 : 0);
      expect(mockStagingDisk.delete.callCount).to.equal(accepted ? 1 : 0);
      if (!accepted) expect(mockStagingDisk.getStream.called).to.equal(false);
    });

  describe('exports', function () {
    it('should export all DatastreamService methods', function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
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

  describe('staging completion', function () {
    it('accepts durable bytes when a reader consumes tus sidecars during a save ownership check', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({ disks: mockStorageManager, forms: {}, log: fixture.log });
      const observed = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let primary = false,
        sidecars = true,
        reads = 0;
      const missing = () => Object.assign(new Error('not found'), { code: 'ENOENT' });
      mockPrimaryDisk.exists.callsFake(async () => primary);
      mockPrimaryDisk.getMetaData.callsFake(async () => {
        if (!primary) throw missing();
        return { contentLength: 4 };
      });
      mockPrimaryDisk.putStream.callsFake(async (_key: string, stream: Readable) => {
        for await (const _chunk of stream) {
          /* Consume the actual concatenation stream. */
        }
        primary = true;
      });
      mockStagingDisk.exists.callsFake(async (key: string) => sidecars && key.endsWith('/info.json'));
      mockStagingDisk.get.callsFake(async () => {
        if (++reads === 1) {
          observed.resolve();
          await release.promise;
        }
        if (!sidecars) throw missing();
        return JSON.stringify({
          id: 'file',
          size: 4,
          offset: 4,
          metadata: {
            redboxActor: 'actor',
            redboxBrand: 'brand',
            redboxRecord: 'record',
          },
        });
      });
      mockStagingDisk.listAll.callsFake(async (prefix: string) => ({
        objects: sidecars && prefix === '.tus/file/parts/' ? [{ key: prefix + '00000000000000000000' }] : [],
      }));
      mockStagingDisk.getStream.callsFake(async () => Readable.from(Buffer.from('body')));
      mockStagingDisk.deleteAll.callsFake(async () => {
        sidecars = false;
      });
      const authority = { actorId: 'actor', brandId: 'brand' };
      const save = service.addDatastream('record', new Datastream({ fileId: 'file' }), undefined, authority);
      // Observe the rejection immediately while the competing reader runs.
      void save.catch(() => {});
      try {
        await observed.promise;
        expect(await service.getDatastream('record', 'file', authority)).to.have.property('readstream');
        expect(sidecars).to.equal(false);
      } finally {
        release.resolve();
      }
      expect(await save).to.deep.equal({ success: true, key: 'attachments/record/file' });
      expect(mockPrimaryDisk.putStream.calledOnce).to.equal(true);
    });

    for (const progress of [{ size: 9, offset: 3 }, { offset: 3 }, { size: 9, offset: 10 }])
      it(`retains resumable bytes until upload completion (${JSON.stringify(progress)})`, async () => {
        const { Services } = require('../../src/services/StandardDatastreamService');
        const service = new Services.StandardDatastream({ disks: mockStorageManager, forms: {}, log: fixture.log });
        mockPrimaryDisk.exists.resolves(false);
        mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
        mockStagingDisk.exists.callsFake(async (key: string) => key !== 'file');
        mockStagingDisk.get.resolves(
          JSON.stringify({
            id: 'file',
            ...progress,
            metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'record' },
          })
        );
        mockStagingDisk.listAll.callsFake(async (prefix: string) => ({
          objects: prefix === '.tus/file/parts/' ? [{ key: '.tus/file/parts/00000000000000000000' }] : [],
        }));
        await require('node:assert/strict').rejects(
          service.addDatastream('record', new Datastream({ fileId: 'file' }), undefined, {
            actorId: 'actor',
            brandId: 'brand',
          }),
          /complete/
        );
        expect(mockPrimaryDisk.putStream.called).to.equal(false);
        expect(mockStagingDisk.getStream.called).to.equal(false);
        expect(mockStagingDisk.delete.called).to.equal(false);
        expect(mockStagingDisk.deleteAll.called).to.equal(false);
      });
  });

  describe('staging read ownership', function () {
    for (const binding of [
      undefined,
      { redboxActor: 'other', redboxBrand: 'brand', redboxRecord: 'record' },
      { redboxActor: 'actor', redboxBrand: 'other', redboxRecord: 'record' },
      { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'other' },
      { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'pending-oid' },
    ])
      it(`refuses lazy adoption of foreign or unbound staging (${JSON.stringify(binding)})`, async () => {
        const { Services } = require('../../src/services/StandardDatastreamService');
        const service = new Services.StandardDatastream({ disks: mockStorageManager, forms: {}, log: fixture.log });
        mockPrimaryDisk.exists.resolves(false);
        mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
        mockStagingDisk.get.resolves(JSON.stringify({ id: 'file', size: 9, offset: 9, metadata: binding }));
        await require('node:assert/strict').rejects(
          service.getDatastream('record', 'file', { actorId: 'actor', brandId: 'brand' })
        );
        expect(mockPrimaryDisk.putStream.called).to.equal(false);
        expect(mockStagingDisk.getStream.called).to.equal(false);
        expect(mockStagingDisk.delete.called).to.equal(false);
        expect(mockStagingDisk.deleteAll.called).to.equal(false);
      });

    it('never adopts staging from an internal read without an owning actor and brand', async () => {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({ disks: mockStorageManager, forms: {}, log: fixture.log });
      mockPrimaryDisk.exists.resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.get.resolves(
        JSON.stringify({
          id: 'file',
          size: 9,
          offset: 9,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'record' },
        })
      );
      await require('node:assert/strict').rejects(service.getDatastream('record', 'file'));
      expect(mockPrimaryDisk.putStream.called).to.equal(false);
      expect(mockStagingDisk.getStream.called).to.equal(false);
      expect(mockStagingDisk.delete.called).to.equal(false);
    });
  });

  describe('getDatastreamFingerprint', function () {
    it('identifies stored bytes from primary disk metadata without reading them', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
      mockPrimaryDisk.getMetaData.resolves({
        contentLength: 9,
        etag: 'etag-1',
        lastModified: new Date('2026-01-01T00:00:00.000Z'),
      });
      expect(await service.getDatastreamFingerprint('oid-123', 'file-1')).to.equal('etag-1:9:2026-01-01T00:00:00.000Z');
      expect(mockPrimaryDisk.getMetaData.calledWith('attachments/oid-123/file-1')).to.be.true;
      expect(mockPrimaryDisk.getStream.called).to.be.false;
    });

    it('reports no fingerprint without an ETag or before the attachment reaches the primary disk', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
      mockPrimaryDisk.getMetaData.resolves({ contentLength: 9, etag: '', lastModified: new Date() });
      expect(await service.getDatastreamFingerprint('oid-123', 'file-1')).to.equal(undefined);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      expect(await service.getDatastreamFingerprint('oid-123', 'file-1')).to.equal(undefined);
    });
  });

  describe('addDatastream', function () {
    it('should read from staging disk and write to primary disk', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStagingDisk.move.resolves();

      const ds = new Datastream({ fileId: 'move-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(mockStagingDisk.move.called).to.be.false;
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/move-file-id');
      expect(mockStagingDisk.delete.calledOnce).to.be.true;
    });

    it('should delete the staged file only after a successful primary write', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const ds = new Datastream({ fileId: 'ordered-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(mockStagingDisk.getStream.calledBefore(mockPrimaryDisk.putStream)).to.be.true;
      expect(mockPrimaryDisk.putStream.calledBefore(mockStagingDisk.delete)).to.be.true;
      expect(mockStagingDisk.delete.firstCall.args[0]).to.equal('ordered-file-id');
    });

    it('should keep the staged file when the primary write fails', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStorageManager.getMergedStorageConfig.returns({ keyPrefix: 'uploads' });

      const ds = new Datastream({ fileId: 'move-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('uploads/oid-123/move-file-id');
    });

    it('should write to a GridFS-backed primary disk through the storage manager abstraction', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const gridfsPrimaryDisk = {
        exists: sinon.stub().resolves(true),
        get: sinon.stub().resolves('file-contents'),
        getStream: sinon.stub().resolves(Readable.from(Buffer.from('test-data'))),
        getBytes: sinon.stub().resolves(new Uint8Array([1, 2, 3])),
        getMetaData: sinon.stub().resolves({
          contentType: 'application/pdf',
          contentLength: 1024,
          etag: 'abc123',
          lastModified: new Date(),
        }),
        put: sinon.stub().resolves(),
        putStream: sinon.stub().resolves(),
        delete: sinon.stub().resolves(),
        deleteAll: sinon.stub().resolves(),
        listAll: sinon.stub().resolves({ objects: [] }),
      };

      mockStorageManager.primaryDisk.returns(gridfsPrimaryDisk);

      const ds = new Datastream({ fileId: 'gridfs-file-id' });
      await service.addDatastream('oid-123', ds);

      expect(gridfsPrimaryDisk.putStream.calledOnce).to.be.true;
      expect(gridfsPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/gridfs-file-id');
    });

    it('should throw when staging file does not exist', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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

      expect(fixture.log.warn.called).to.be.false;
    });

    it('should bound recursive storage not found checks for circular cause chains', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStagingDisk.exists.resolves(false);
      mockPrimaryDisk.exists.resolves(false);
      const circularError = Object.assign(new Error('wrapped storage failure'), { name: 'StorageError' }) as Error & {
        cause?: unknown;
      };
      circularError.cause = circularError;
      mockPrimaryDisk.getMetaData.rejects(circularError);

      const ds = new Datastream({ fileId: 'missing-file' });
      try {
        await service.addDatastream('oid-123', ds);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('Attachment not found in staging');
      }

      expect(fixture.log.warn.called).to.be.true;
    });

    it('should treat an already-promoted primary object as a successful add', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const ds1 = new Datastream({ fileId: 'file-1' });
      const ds2 = new Datastream({ fileId: 'file-2' });

      const response = await service.addDatastreams('oid-123', [ds1, ds2]);

      expect(response.success).to.be.true;
      expect(response.message).to.include('file-1');
      expect(response.message).to.include('file-2');
      expect(mockPrimaryDisk.putStream.callCount).to.equal(2);
    });

    it('should report failure when a datastream upload fails', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const response = await service.addDatastreams('oid-123', []);

      expect(response.success).to.be.true;
    });
  });

  describe('removeDatastream', function () {
    it('reaps an applied physical delete tombstone once object absence is confirmed', async function () {
      const metadataService = {
        markDeleted: sinon.stub().resolves(),
        deleteByStorageKey: sinon.stub().resolves(),
        recordAccess: sinon.stub().resolves(),
      };
      fixture.collaborators.attachmentmetadataservice = metadataService;
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const ds = new Datastream({ fileId: 'file-to-delete' });
      await service.removeDatastream('oid-123', ds);

      expect(mockPrimaryDisk.delete.calledOnce).to.be.true;
      expect(mockPrimaryDisk.delete.firstCall.args[0]).to.equal('attachments/oid-123/file-to-delete');
    });

    it('should not throw when file does not exist', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockPrimaryDisk.delete.rejects(new Error('file not found'));

      const ds = new Datastream({ fileId: 'missing-file' });
      // Should not throw
      const result = await service.removeDatastream('oid-123', ds);
      expect(result).to.deep.equal({ success: true });
    });
  });

  describe('staging cleanup ownership', function () {
    for (const binding of [
      undefined,
      { redboxActor: 'other', redboxBrand: 'brand', redboxRecord: 'record' },
      { redboxActor: 'actor', redboxBrand: 'other', redboxRecord: 'record' },
      { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'other' },
    ])
      it(`retains foreign or unbound cancelled staging (${JSON.stringify(binding)})`, async () => {
        const { Services } = require('../../src/services/StandardDatastreamService');
        const service = new Services.StandardDatastream({ disks: mockStorageManager, forms: {}, log: fixture.log });
        mockStagingDisk.get.resolves(JSON.stringify({ id: 'file', size: 9, offset: 3, metadata: binding }));
        await require('node:assert/strict').rejects(
          service.removeStagedDatastream('file', { oid: 'record', actorId: 'actor', brandId: 'brand' })
        );
        expect(mockStagingDisk.delete.called).to.equal(false);
        expect(mockStagingDisk.deleteAll.called).to.equal(false);
      });
  });

  describe('removeStagedDatastream', function () {
    it('removes only the bounded staging object and its TUS sidecars', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStagingDisk.get.resolves(
        JSON.stringify({
          id: 'staged-file-1',
          size: 9,
          offset: 3,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'pending-oid' },
        })
      );
      await service.removeStagedDatastream('staged-file-1', { oid: 'record', actorId: 'actor', brandId: 'brand' });

      expect(mockStagingDisk.delete.firstCall.args[0]).to.equal('staged-file-1');
      expect(mockStagingDisk.deleteAll.getCalls().map((call: sinon.SinonSpyCall) => call.args[0])).to.deep.equal([
        '.tus/staged-file-1/parts/',
        'tus/staged-file-1/parts/',
      ]);
      expect(mockPrimaryDisk.delete.notCalled).to.equal(true);
    });

    it('rejects a path-shaped staging identity before accessing storage', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
      let resolveMetadata!: (row: undefined) => void;
      const findOneByStorageKey = sinon.stub().returns(
        new Promise(resolve => {
          resolveMetadata = resolve;
        })
      );
      fixture.collaborators.attachmentmetadataservice = { findOneByStorageKey };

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
      const failure = new Error('metadata database unavailable');
      fixture.collaborators.attachmentmetadataservice = {
        findOneByStorageKey: sinon.stub().rejects(failure),
      };

      try {
        await service.getDatastream('oid-123', 'file-123');
        expect.fail('Expected metadata lookup failure');
      } catch (error) {
        expect(error).to.equal(failure);
      }
      expect(mockPrimaryDisk.getStream.called).to.be.false;
    });

    it('should return an object with a readstream', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const result = await service.getDatastream('oid-123', 'file-123');

      expect(result).to.have.property('readstream');
      expect(result).to.have.property('contentType', 'application/pdf');
      expect(result).to.have.property('size', 1024);

      // Check correct key was used
      expect(mockPrimaryDisk.exists.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
      expect(mockPrimaryDisk.getStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
    });

    it('should throw when file does not exist', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStagingDisk.get.resolves(
        JSON.stringify({
          id: 'file-123',
          size: 9,
          offset: 9,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'oid-123' },
        })
      );

      mockPrimaryDisk.exists.onFirstCall().resolves(false);
      mockPrimaryDisk.exists.onSecondCall().resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.exists.resolves(true);

      const result = await service.getDatastream('oid-123', 'file-123', { actorId: 'actor', brandId: 'brand' });

      expect(result).to.have.property('readstream');
      expect(mockStagingDisk.getStream.firstCall.args[0]).to.equal('file-123');
      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
      expect(mockStagingDisk.delete.firstCall.args[0]).to.equal('file-123');
      expect(mockPrimaryDisk.getStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
    });

    it('keeps a stranded staging file when promotion to primary fails', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStagingDisk.get.resolves(
        JSON.stringify({
          id: 'file-123',
          size: 9,
          offset: 9,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'oid-123' },
        })
      );

      mockPrimaryDisk.exists.resolves(false);
      mockStagingDisk.exists.resolves(true);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockPrimaryDisk.putStream.rejects(new Error('primary promotion failed'));

      try {
        await service.getDatastream('oid-123', 'file-123', { actorId: 'actor', brandId: 'brand' });
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).to.include('primary promotion failed');
      }

      expect(mockStagingDisk.delete.called).to.be.false;
    });

    it('should still return readstream when getMetaData fails', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockPrimaryDisk.getMetaData.rejects(new Error('no metadata'));

      const result = await service.getDatastream('oid-123', 'file-123');

      expect(result).to.have.property('readstream');
      expect(result).to.have.property('contentType', '');
      expect(result).to.have.property('size', 0);
    });

    it('reads durable primary bytes when another reader consumes tus sidecars during an absence probe', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        forms: collaborators.FormsService,
        log: fixture.log,
      });
      const observed = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let primary = false,
        sidecars = true,
        probes = 0;
      const missing = () => Object.assign(new Error('not found'), { code: 'ENOENT' });
      mockPrimaryDisk.exists.callsFake(async () => {
        const available = primary;
        if (++probes === 1) {
          observed.resolve();
          await release.promise;
        }
        return available;
      });
      mockPrimaryDisk.getMetaData.callsFake(async () => {
        if (!primary) throw missing();
        return { contentLength: 4 };
      });
      mockPrimaryDisk.putStream.callsFake(async (_key: string, stream: Readable) => {
        for await (const _chunk of stream) {
          /* Consume the real tus concatenation stream. */
        }
        primary = true;
      });
      mockStagingDisk.exists.callsFake(async (key: string) => sidecars && key.endsWith('/info.json'));
      mockStagingDisk.get.callsFake(async () => {
        if (!sidecars) throw missing();
        return JSON.stringify({
          id: 'file',
          size: 4,
          offset: 4,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'record' },
        });
      });
      mockStagingDisk.listAll.callsFake(async (prefix: string) => ({
        objects: sidecars && prefix === '.tus/file/parts/' ? [{ key: prefix + '00000000000000000000' }] : [],
      }));
      mockStagingDisk.getStream.callsFake(async () => Readable.from(Buffer.from('body')));
      mockStagingDisk.getMetaData.resolves({ contentLength: 4 });
      mockStagingDisk.deleteAll.callsFake(async () => {
        sidecars = false;
      });
      const authority = { actorId: 'actor', brandId: 'brand' };
      const slow = service.getDatastream('record', 'file', authority);
      try {
        await observed.promise;
        const fast = await service.getDatastream('record', 'file', authority);
        expect(fast).to.have.property('readstream');
        expect(sidecars).to.equal(false);
      } finally {
        release.resolve();
      }
      expect(await slow).to.have.property('readstream');
      expect(mockPrimaryDisk.putStream.calledOnce).to.equal(true);
    });

    it('coalesces concurrent staging promotions for the same file', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      let resolvePromotion: (() => void) | undefined;
      mockStagingDisk.get.resolves(
        JSON.stringify({
          id: 'file-123',
          size: 9,
          offset: 9,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'oid-123' },
        })
      );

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

      const firstRead = service.getDatastream('oid-123', 'file-123', { actorId: 'actor', brandId: 'brand' });
      const secondRead = service.getDatastream('oid-123', 'file-123', { actorId: 'actor', brandId: 'brand' });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStagingDisk.get.resolves(
        JSON.stringify({
          id: 'file-123',
          size: 9,
          offset: 9,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'oid-123' },
        })
      );

      mockPrimaryDisk.exists.onCall(0).resolves(false);
      mockPrimaryDisk.exists.onCall(1).resolves(false);
      mockPrimaryDisk.exists.onCall(2).resolves(true);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.exists.resolves(true);
      mockPrimaryDisk.putStream.rejects(new Error('already exists'));

      const result = await service.getDatastream('oid-123', 'file-123', { actorId: 'actor', brandId: 'brand' });

      expect(result).to.have.property('readstream');
      expect(mockStagingDisk.delete.calledOnce).to.be.true;
    });

    it('ignores already-deleted staging files after promotion', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStagingDisk.get.resolves(
        JSON.stringify({
          id: 'file-123',
          size: 9,
          offset: 9,
          metadata: { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'oid-123' },
        })
      );

      mockPrimaryDisk.exists.onFirstCall().resolves(false);
      mockPrimaryDisk.exists.onSecondCall().resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      mockStagingDisk.exists.resolves(true);
      mockStagingDisk.delete.rejects(new Error('ENOENT'));

      const result = await service.getDatastream('oid-123', 'file-123', { actorId: 'actor', brandId: 'brand' });

      expect(result).to.have.property('readstream');
      expect(mockPrimaryDisk.putStream.calledOnce).to.be.true;
    });
  });

  describe('listDatastreams', function () {
    it('should list a specific file when fileId is provided', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const result = await service.listDatastreams('oid-123', 'file-123');

      expect(result).to.be.an('array').with.length(1);
      expect(result[0]).to.have.property('filename', 'attachments/oid-123/file-123');
      expect(result[0]).to.have.property('contentType', 'application/pdf');
    });

    it('should return empty array when specific file does not exist', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockPrimaryDisk.exists.resolves(false);

      const result = await service.listDatastreams('oid-123', 'missing-file');

      expect(result).to.be.an('array').with.length(0);
    });

    it('should list all files under an oid prefix when fileId is empty', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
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
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      mockStorageManager.getMergedStorageConfig.returns({ keyPrefix: 'uploads' });

      await service.listDatastreams('oid-123', '');

      expect(mockPrimaryDisk.listAll.calledOnce).to.be.true;
      expect(mockPrimaryDisk.listAll.firstCall.args[0]).to.equal('uploads/oid-123/');
    });

    it('should fall back to an empty key prefix when storage config does not provide one', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
      mockStorageManager.getMergedStorageConfig.returns({});

      await service.getDatastream('oid-123', 'file-123');

      expect(mockPrimaryDisk.exists.firstCall.args[0]).to.equal('oid-123/file-123');
    });

    it('should use the configured key prefix for migration-compatible keys', async function () {
      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });
      const ds = new Datastream({ fileId: 'file-123' });

      await service.addDatastream('oid-123', ds);

      expect(mockPrimaryDisk.putStream.firstCall.args[0]).to.equal('attachments/oid-123/file-123');
    });
  });

  describe('updateDatastream', function () {
    it('should call FormsService.getFormByName and process attachment diffs', function (done) {
      // Set up a global FormsService mock
      const mockFormsService = {
        getFormByName: sinon.stub().returns(of({ configuration: { attachmentFields: ['dataLocations'] } })),
      };
      collaborators.FormsService = mockFormsService;

      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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

          delete collaborators.FormsService;
          done();
        },
        error: (err: any) => {
          delete collaborators.FormsService;
          done(err);
        },
      });
    });

    it('should support legacy top-level form attachmentFields', function (done) {
      const mockFormsService = {
        getFormByName: sinon.stub().returns(of({ attachmentFields: ['dataLocations'] })),
      };
      collaborators.FormsService = mockFormsService;

      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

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

          delete collaborators.FormsService;
          done();
        },
        error: (err: any) => {
          delete collaborators.FormsService;
          done(err);
        },
      });
    });

    it('should handle null form gracefully', function (done) {
      const mockFormsService = {
        getFormByName: sinon.stub().returns(of(null)),
      };
      collaborators.FormsService = mockFormsService;

      const { Services } = require('../../src/services/StandardDatastreamService');
      const service = new Services.StandardDatastream({
        disks: mockStorageManager,
        get attachments() {
          return fixture.collaborators.attachmentmetadataservice;
        },
        get forms() {
          return collaborators.FormsService;
        },
        log: fixture.log,
      });

      const record = {
        metaMetadata: { form: 'unknown-form' },
        metadata: {},
      };

      const fileIdsAdded: any[] = [];

      service.updateDatastream('oid-123', record, {}, mockStagingDisk, fileIdsAdded).subscribe({
        next: () => {
          // Should complete without errors even with null form
          delete collaborators.FormsService;
          done();
        },
        error: (err: any) => {
          delete collaborators.FormsService;
          done(err);
        },
      });
    });
  });
});
