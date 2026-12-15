import { strict as assert } from 'node:assert';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { Readable } from 'node:stream';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { Datastream } from '../../src/Datastream';
import { Services } from '../../src/storage/StandardDatastream';
import { Services as Host } from '../../src/services/StandardDatastreamService';

describe('Injected StandardDatastream', function () {
  const newDisk = () => ({
    exists: sinon.stub().resolves(true),
    get: sinon.stub(),
    getStream: sinon.stub().callsFake(async () => Readable.from(Buffer.from('test-data'))),
    getMetaData: sinon.stub().resolves({ contentLength: 9 }),
    put: sinon.stub().resolves(),
    putStream: sinon.stub().resolves(),
    delete: sinon.stub().resolves(),
    deleteAll: sinon.stub().resolves(),
    listAll: sinon.stub().resolves({ objects: [] }),
    copy: sinon.stub(),
    copyFromFs: sinon.stub(),
    getBytes: sinon.stub(),
    move: sinon.stub(),
    moveFromFs: sinon.stub(),
  });
  let mockPrimaryDisk: ReturnType<typeof newDisk>;
  let mockStagingDisk: ReturnType<typeof newDisk>;
  let service: Services.StandardDatastream;
  const authority = { actorId: 'actor', brandId: 'brand' };
  const binding = { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'record' };
  const file = new Datastream({ fileId: 'file' });
  function createService(stagingDisk = () => mockStagingDisk) {
    return new Services.StandardDatastream({
      disks: {
        primaryDisk: () => mockPrimaryDisk,
        stagingDisk,
        getMergedStorageConfig: sinon.stub().returns({ keyPrefix: 'attachments/' }),
      },
      forms: { getFormByName: () => of(null) },
      log: nothingLogger,
    });
  }

  beforeEach(() => {
    mockPrimaryDisk = newDisk();
    mockStagingDisk = newDisk();
    mockPrimaryDisk.exists.resolves(false);
    mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
    mockStagingDisk.get.resolves(JSON.stringify({ id: 'file', size: 9, offset: 9, metadata: binding }));
    service = createService();
  });

  afterEach(() => sinon.restore());

  for (const binding of [
    undefined,
    { redboxActor: 'other', redboxBrand: 'brand', redboxRecord: 'record' },
    { redboxActor: 'actor', redboxBrand: 'other', redboxRecord: 'record' },
    { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'other' },
    { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'record' },
    { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'pending-oid' },
  ])
    it(`checks staging ownership before promotion (${JSON.stringify(binding)})`, async () => {
      mockPrimaryDisk.exists.resolves(false);
      mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('Not found'), { code: 'ENOENT' }));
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
      else await assert.rejects(work, /ownership/);
      expect(mockPrimaryDisk.putStream.callCount).to.equal(accepted ? 1 : 0);
      expect(mockStagingDisk.delete.callCount).to.equal(accepted ? 1 : 0);
      if (!accepted) expect(mockStagingDisk.getStream.called).to.equal(false);
    });
  describe('staging completion', function () {
    it('accepts durable bytes when a reader consumes tus sidecars during a save ownership check', async function () {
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
        await assert.rejects(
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
        mockPrimaryDisk.exists.resolves(false);
        mockPrimaryDisk.getMetaData.rejects(Object.assign(new Error('not found'), { code: 'ENOENT' }));
        mockStagingDisk.get.resolves(JSON.stringify({ id: 'file', size: 9, offset: 9, metadata: binding }));
        await assert.rejects(service.getDatastream('record', 'file', { actorId: 'actor', brandId: 'brand' }));
        expect(mockPrimaryDisk.putStream.called).to.equal(false);
        expect(mockStagingDisk.getStream.called).to.equal(false);
        expect(mockStagingDisk.delete.called).to.equal(false);
        expect(mockStagingDisk.deleteAll.called).to.equal(false);
      });

    it('never adopts staging from an internal read without an owning actor and brand', async () => {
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
      await assert.rejects(service.getDatastream('record', 'file'));
      expect(mockPrimaryDisk.putStream.called).to.equal(false);
      expect(mockStagingDisk.getStream.called).to.equal(false);
      expect(mockStagingDisk.delete.called).to.equal(false);
    });
  });

  describe('staged cleanup', function () {
    for (const binding of [
      undefined,
      { redboxActor: 'other', redboxBrand: 'brand', redboxRecord: 'record' },
      { redboxActor: 'actor', redboxBrand: 'other', redboxRecord: 'record' },
      { redboxActor: 'actor', redboxBrand: 'brand', redboxRecord: 'other' },
    ])
      it(`retains foreign or unbound cancelled staging (${JSON.stringify(binding)})`, async () => {
        mockStagingDisk.get.resolves(JSON.stringify({ id: 'file', size: 9, offset: 3, metadata: binding }));
        await assert.rejects(
          service.removeStagedDatastream('file', { oid: 'record', actorId: 'actor', brandId: 'brand' })
        );
        expect(mockStagingDisk.delete.called).to.equal(false);
        expect(mockStagingDisk.deleteAll.called).to.equal(false);
      });
  });
  describe('removeStagedDatastream', function () {
    it('removes only the bounded staging object and its TUS sidecars', async function () {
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
  });
  it('reads durable primary bytes when another reader consumes tus sidecars during an absence probe', async function () {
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

  for (const operation of ['save', 'read', 'cleanup']) {
    it(`rejects a mismatched stored upload id during ${operation}`, async () => {
      mockStagingDisk.get.resolves(JSON.stringify({ id: 'other', size: 9, offset: 9, metadata: binding }));
      const work =
        operation === 'save'
          ? service.addDatastream('record', file, undefined, authority)
          : operation === 'read'
            ? service.getDatastream('record', 'file', authority)
            : service.removeStagedDatastream('file', { ...authority, oid: 'record' });
      await assert.rejects(work, /ownership/);
      sinon.assert.notCalled(mockStagingDisk.getStream);
      sinon.assert.notCalled(mockPrimaryDisk.putStream);
      sinon.assert.notCalled(mockStagingDisk.delete);
      sinon.assert.notCalled(mockStagingDisk.deleteAll);
    });
  }

  it('requires a persisted cleanup context and exact nonblank ownership', async () => {
    await assert.rejects(service.removeStagedDatastream('file'), /context/);
    await assert.rejects(service.removeStagedDatastream(' file ', { ...authority, oid: 'record' }), /identity/);
    mockStagingDisk.get.resolves(
      JSON.stringify({ id: 'file', size: 9, offset: 9, metadata: { ...binding, redboxActor: ' ' } })
    );
    const blank = { ...authority, actorId: ' ' };
    await assert.rejects(service.removeStagedDatastream('file', { ...blank, oid: 'record' }), /ownership/);
    await assert.rejects(service.addDatastream('record', file, undefined, blank), /ownership/);
    await assert.rejects(service.getDatastream('record', 'file', blank), /ownership/);
    sinon.assert.notCalled(mockStagingDisk.delete);
    sinon.assert.notCalled(mockPrimaryDisk.putStream);
  });

  it('rejects incomplete reads and refuses pending adoption even for the sentinel oid', async () => {
    mockStagingDisk.get.resolves(JSON.stringify({ id: 'file', size: 9, offset: 2, metadata: binding }));
    await assert.rejects(service.getDatastream('record', 'file', authority), /complete/);
    mockStagingDisk.get.resolves(
      JSON.stringify({ id: 'file', size: 9, offset: 9, metadata: { ...binding, redboxRecord: 'pending-oid' } })
    );
    await assert.rejects(service.getDatastream('pending-oid', 'file', authority), /ownership/);
    sinon.assert.notCalled(mockPrimaryDisk.putStream);
  });

  it('uses only the validated disk for explicit saves and read recovery', async () => {
    const other = newDisk();
    const lookup = sinon.stub().returns(other);
    const owned = createService(lookup);
    await owned.addDatastream('record', file, mockStagingDisk, authority);
    sinon.assert.notCalled(lookup);
    lookup.onFirstCall().returns(mockStagingDisk);
    await owned.getDatastream('record', 'file', authority);
    sinon.assert.calledOnce(lookup);
    sinon.assert.notCalled(other.getStream);
    sinon.assert.calledTwice(mockStagingDisk.delete);
  });

  it('retains durable bytes and skips staging on a repeated save', async () => {
    mockPrimaryDisk.exists.resolves(true);
    await service.addDatastream('record', file, undefined, authority);
    sinon.assert.notCalled(mockStagingDisk.get);
    sinon.assert.notCalled(mockPrimaryDisk.putStream);
    sinon.assert.notCalled(mockStagingDisk.delete);
  });

  it('recognizes a missing filesystem object behind Flydrive’s default status', async () => {
    mockPrimaryDisk.getMetaData.rejects(
      Object.assign(new Error('Unable to retrieve metadata'), {
        code: 'E_CANNOT_GET_METADATA',
        status: 500,
        cause: Object.assign(new Error('missing'), { code: 'ENOENT' }),
      })
    );
    await service.addDatastream('record', file, undefined, authority);
    sinon.assert.calledOnce(mockPrimaryDisk.putStream);
  });

  it('propagates primary outages even when a wrapper contains a missing-looking key', async () => {
    const failure = Object.assign(new Error('Cannot retrieve ENOENT'), {
      code: 'E_CANNOT_GET_METADATA',
      status: 500,
      cause: Object.assign(new Error('not found'), { statusCode: 503 }),
    });
    mockPrimaryDisk.getMetaData.rejects(failure);
    await assert.rejects(
      service.addDatastream('record', new Datastream({ fileId: 'ENOENT' }), undefined, authority),
      e => e === failure
    );
    await assert.rejects(service.getDatastream('record', 'file', authority), e => e === failure);
    sinon.assert.notCalled(mockPrimaryDisk.putStream);
    sinon.assert.notCalled(mockStagingDisk.delete);
  });

  it('validates each reader before joining and isolates guards across owners', async () => {
    const started = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    mockPrimaryDisk.putStream.onFirstCall().callsFake(async () => {
      started.resolve();
      await release.promise;
    });
    const reading = service.getDatastream('record', 'file', authority);
    try {
      await started.promise;
      await assert.rejects(service.getDatastream('record', 'file', { ...authority, actorId: 'other' }), /ownership/);
      await createService().getDatastream('record', 'file', authority);
      sinon.assert.calledTwice(mockPrimaryDisk.putStream);
    } finally {
      release.resolve();
      await reading;
    }
  });

  it('dispatches nested add and remove operations to Sails hook overrides', async () => {
    const calls: string[] = [];
    class Hook extends Host.StandardDatastream {
      override async addDatastream() {
        calls.push('add');
      }
      override async removeDatastream() {
        calls.push('remove');
      }
    }
    await new Hook().addAndRemoveDatastreams('record', [file], [file], mockStagingDisk);
    assert.deepEqual(calls, ['add', 'remove']);
  });
});
