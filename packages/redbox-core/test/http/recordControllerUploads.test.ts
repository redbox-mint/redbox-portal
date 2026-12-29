import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import * as sinon from 'sinon';
import { record } from '../../src/config/record.config';
import { ResumableUploads, type ResumableUploadsInput } from '../../src/http/express/resumableUploads';
import { createSinonStubLogger } from '../logger.test';

class UploadProbe extends ResumableUploads {
  space() {
    return this.checkDiskSpace(tmpdir());
  }
}

describe('Browser attachment upload configuration', () => {
  async function input(maxSize: number): Promise<ResumableUploadsInput> {
    const { Disk } = await import('flydrive');
    const { FSDriver } = await import('flydrive/drivers/fs');
    return {
      disk: new Disk(new FSDriver({ location: tmpdir(), visibility: 'private' })),
      records: { getMeta: sinon.stub(), hasEditAccess: sinon.stub() },
      log: createSinonStubLogger(sinon),
      maxSize, origins: [], authorizePending: async () => false, audit: async () => {},
    };
  }
  afterEach(() => sinon.restore());

  for (const maxSize of [record.maxUploadSize, 12345]) {
    it('sets the actual server maximum to ' + maxSize, async () => {
      assert.equal(record.maxUploadSize, 1073741824);
      const uploads = new UploadProbe(await input(maxSize));
      try {
        assert.equal(Reflect.get(uploads, 'tus').options.maxSize, maxSize);
      } finally {
        await uploads.close();
      }
    });
  }

  it('rejects an unbounded configured chunk limit', async () => {
    const config = await input(12345);
    assert.throws(() => new UploadProbe({ ...config, maxChunkSize: Infinity }), /positive safe integers/);
  });

  it('loads the disk space provider from the compiled upload boundary', async () => {
    const uploads = new UploadProbe(await input(record.maxUploadSize));
    try {
      const space = await uploads.space();
      assert.equal(typeof space.free, 'number');
      assert.ok(space.free >= 0);
      assert.ok('size' in space && typeof space.size === 'number' && space.size > 0);
      assert.ok('diskPath' in space && typeof space.diskPath === 'string');
    } finally {
      await uploads.close();
    }
  });
});
