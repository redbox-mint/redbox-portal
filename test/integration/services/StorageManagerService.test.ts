const { portalFixture: fixture } = require('../../helpers/portalFixture.cjs');
import { expect } from 'chai';
import { StorageManagerService as StorageManagerServicesModule } from '@researchdatabox/redbox-core';
const { Services: StorageManagerServices } = StorageManagerServicesModule;
import { Readable } from 'node:stream';

describe('StorageManagerService', function () {
  let originalStorageConfig: unknown;
  let manager: InstanceType<typeof StorageManagerServices.StorageManager>;

  beforeEach(function () {
    originalStorageConfig = (fixture.config as Record<string, unknown>).storage;
    (fixture.config as Record<string, unknown>).storage = {
      serviceName: 'standarddatastreamservice',
      defaultDisk: 'primary',
      stagingDisk: 'staging',
      primaryDisk: 'primary',
      disks: {
        staging: { driver: 'fs', config: { root: '/tmp/staging' } },
        primary: { driver: 'fs', config: { root: '/tmp/primary' } },
      },
    };

    manager = new StorageManagerServices.StorageManager({
      get config() {
        return fixture.config.storage;
      },
      log: fixture.log,
      owner: fixture.owner,
    });

    (manager as unknown as { _DiskConstructor: (new (driver: unknown) => unknown) | null })._DiskConstructor = class {
      constructor(_driver: unknown) {
        return {
          exists: async () => false,
          get: async () => '',
          getStream: async () => Readable.from([]),
          getBytes: async () => new Uint8Array(),
          getMetaData: async () => ({ contentLength: 0, etag: '', lastModified: new Date() }),
          put: async () => {},
          putStream: async () => {},
          copy: async () => {},
          copyFromFs: async () => {},
          move: async () => {},
          moveFromFs: async () => {},
          delete: async () => {},
          deleteAll: async () => {},
          listAll: async () => ({ objects: [] }),
        };
      }
    };
    (
      manager as unknown as {
        _FSDriver: (new (opts: { location: string | URL; visibility?: string }) => unknown) | null;
      }
    )._FSDriver = class {
      constructor(_opts: { location: string | URL; visibility?: string }) {}
    };
  });

  afterEach(function () {
    (fixture.config as Record<string, unknown>).storage = originalStorageConfig;
  });

  it('bootstraps configured disks and resolves them', async function () {
    await manager.bootstrap();
    const staging = manager.stagingDisk();
    const primary = manager.primaryDisk();

    expect(staging).to.exist;
    expect(primary).to.exist;
    expect(manager.isBootstrapped()).to.equal(true);
  });

  it('merges storage config and exposes the default key prefix', function () {
    const storageConfig = manager.getMergedStorageConfig();

    expect(storageConfig.keyPrefix).to.equal('attachments/');
  });

  it('passes extended S3 options through to the S3 driver', async function () {
    const capturedDrivers: unknown[] = [];
    (fixture.config as Record<string, unknown>).storage = {
      serviceName: 'standarddatastreamservice',
      stagingDisk: undefined,
      primaryDisk: undefined,
      disks: {
        s3disk: {
          driver: 's3',
          config: {
            key: 'AK',
            secret: 'SK',
            bucket: 'bucket',
            region: 'us-east-1',
            endpoint: 'http://localhost:9000',
            forcePathStyle: true,
            bucketEndpoint: false,
            tls: false,
            useAccelerateEndpoint: true,
            supportsACL: false,
          },
        },
      },
    };

    manager = new StorageManagerServices.StorageManager({
      get config() {
        return fixture.config.storage;
      },
      log: fixture.log,
      owner: fixture.owner,
    });
    (manager as unknown as { _DiskConstructor: (new (driver: unknown) => unknown) | null })._DiskConstructor = class {
      constructor(driver: unknown) {
        capturedDrivers.push(driver);
        return {
          exists: async () => false,
          get: async () => '',
          getStream: async () => Readable.from([]),
          getBytes: async () => new Uint8Array(),
          getMetaData: async () => ({ contentLength: 0, etag: '', lastModified: new Date() }),
          put: async () => {},
          putStream: async () => {},
          copy: async () => {},
          copyFromFs: async () => {},
          move: async () => {},
          moveFromFs: async () => {},
          delete: async () => {},
          deleteAll: async () => {},
          listAll: async () => ({ objects: [] }),
        };
      }
    };

    let capturedOpts: Record<string, unknown> | undefined;
    (manager as unknown as { _S3Driver: (new (opts: Record<string, unknown>) => unknown) | null })._S3Driver = class {
      constructor(opts: Record<string, unknown>) {
        capturedOpts = opts;
      }
    };

    await manager.bootstrap();

    expect(capturedDrivers).to.have.length(1);
    expect(capturedOpts).to.include({
      endpoint: 'http://localhost:9000',
      forcePathStyle: true,
      bucketEndpoint: false,
      tls: false,
      useAccelerateEndpoint: true,
      supportsACL: false,
    });
  });

  it('throws when staging disk name is not configured', async function () {
    (fixture.config as Record<string, unknown>).storage = {
      serviceName: 'standarddatastreamservice',
      stagingDisk: 'missing',
      primaryDisk: 'primary',
      disks: {
        primary: { driver: 'fs', config: { root: '/tmp/primary' } },
      },
    };

    try {
      await manager.bootstrap();
      expect.fail('Should have thrown');
    } catch (err: any) {
      expect(err.message).to.include("stagingDisk 'missing' is not defined");
    }
  });
});
