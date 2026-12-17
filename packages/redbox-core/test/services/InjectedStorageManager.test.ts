import assert from 'node:assert/strict';
import { nothingLogger as log } from '@researchdatabox/sails-ng-common';
import type { DiskConfig, StorageConfig } from '../../src/config/storage.config';
import { cleanupPersistence, initializeOwnedPersistence, persistenceStatus } from '../../src/persistence/runtime';
import { Services } from '../../src/storage/StorageManager';

describe('InjectedStorageManager', () => {
  const fs: DiskConfig = { driver: 'fs', config: { root: '/tmp/fixture' } };
  const grid: DiskConfig = { driver: 'gridfs', config: { bucketName: 'attachments' } };
  const s3 = (options: Record<string, unknown> = {}): DiskConfig => ({
    driver: 's3',
    config: { bucket: 'fixture', ...options },
  });
  const config = (primary: DiskConfig = fs) => ({ disks: { staging: fs, primary } });
  const manager = (storage: Partial<StorageConfig> = config()) => new Services.StorageManager({ config: storage, log });
  const ready = async (primary: DiskConfig = fs) => {
    const service = manager(config(primary));
    await service.initialize();
    return service;
  };
  const options = async (input: Record<string, unknown>) => {
    const disk = (await ready(s3(input))).primaryDisk();
    return Reflect.get(disk, 'driver').options;
  };

  describe('exports', () => {
    it('should export bootstrap, disk, stagingDisk, primaryDisk, isBootstrapped, getMergedStorageConfig, getDiskConfig, and getStagingDiskConfig methods', () => {
      const service = manager();
      for (const name of [
        'initialize',
        'bootstrap',
        'disk',
        'stagingDisk',
        'primaryDisk',
        'isBootstrapped',
        'getMergedStorageConfig',
        'getDiskConfig',
        'getStagingDiskConfig',
      ]) {
        assert.equal(typeof Reflect.get(service, name), 'function');
      }
    });
  });

  describe('bootstrap', () => {
    it('should fall back to default disks when no disks are configured', async () => {
      const service = manager({ disks: {} });
      await service.initialize();
      assert.equal(service.disk('staging'), service.stagingDisk());
      assert.equal(service.getMergedStorageConfig().keyPrefix, 'attachments/');
    });

    it('should fall back to default disks when disks is undefined', async () => {
      const service = manager({});
      await service.initialize();
      assert.equal(service.primaryDisk(), service.disk('primary'));
      assert.equal(service.getDiskConfig('exports').driver, 'gridfs');
      assert.throws(() => service.disk('exports'), /not registered/);
    });

    it('should throw if stagingDisk references a non-existent disk', async () => {
      await assert.rejects(manager({ ...config(), stagingDisk: 'missing' }).initialize(), /stagingDisk 'missing'/);
    });

    it('should throw if primaryDisk references a non-existent disk', async () => {
      await assert.rejects(manager({ ...config(), primaryDisk: 'missing' }).initialize(), /primaryDisk 'missing'/);
    });

    it('should not re-bootstrap if already bootstrapped', async () => {
      const service = await ready();
      const disk = service.primaryDisk();
      await service.bootstrap();
      assert.equal(service.primaryDisk(), disk);
    });

    it('should create disks when Disk constructor is available', async () => {
      const service = await ready();
      assert.notEqual(service.primaryDisk(), service.stagingDisk());
      assert.equal(typeof service.primaryDisk().getBytes, 'function');
    });

    it('should register mixed filesystem staging and S3 primary disks', async () => {
      const service = await ready(
        s3({ key: 'AK', secret: 'SK', region: 'us-east-1', endpoint: 'http://localhost:9000', forcePathStyle: true })
      );
      assert.equal(service.stagingDisk(), service.disk('staging'));
      assert.notEqual(service.stagingDisk(), service.primaryDisk());
      assert.deepEqual(Reflect.get(service.primaryDisk(), 'driver').options.credentials, {
        accessKeyId: 'AK',
        secretAccessKey: 'SK',
      });
    });

    it('should omit explicit S3 credentials when key and secret are empty so instance roles can be used', async () => {
      for (const input of [{ key: '', secret: '' }, { key: 'only' }, { secret: 'only' }]) {
        assert(!Object.hasOwn(await options(input), 'credentials'));
      }
    });

    it('should register a GridFS primary disk', async () => {
      const owner = { config: {}, log };
      initializeOwnedPersistence(owner);
      try {
        const service = new Services.StorageManager({ config: config(grid), owner, log });
        await service.initialize();
        const discover = service.primaryDisk().listIncompleteUploads;
        assert(discover);
        assert.equal(service.stagingDisk().listIncompleteUploads, undefined);
        await cleanupPersistence(owner);
        await assert.rejects(discover('attachments/'), /closed|draining/);
      } finally {
        await cleanupPersistence(owner);
      }
    });

    it('should not leave partially registered disks when S3 bootstrap fails', async () => {
      const storage = config(s3());
      const service = manager(storage);
      Reflect.set(service, '_DiskConstructor', class {});
      Reflect.set(service, '_FSDriver', class {});
      Reflect.set(
        service,
        '_S3Driver',
        class {
          constructor() {
            throw new Error('missing S3 dependency');
          }
        }
      );
      const attempts = await Promise.allSettled([service.bootstrap(), service.bootstrap()]);
      for (const result of attempts) {
        assert(result.status === 'rejected');
        assert.match(result.reason.message, /missing S3 dependency/);
      }
      assert.equal(service.isBootstrapped(), false);
      assert.throws(() => service.disk('staging'), /not registered/);
      storage.disks.primary = fs;
      await service.bootstrap();
      assert(service.stagingDisk());
      assert(service.primaryDisk());
    });

    it('should share concurrent bootstrap calls without duplicating disk registration', async () => {
      const service = manager();
      let count = 0;
      Reflect.set(
        service,
        '_DiskConstructor',
        class {
          constructor() {
            count++;
          }
        }
      );
      Reflect.set(service, '_FSDriver', class {});
      await Promise.all([service.bootstrap(), service.bootstrap(), service.bootstrap()]);
      assert.equal(count, 2);
    });
  });

  describe('disk', () => {
    it('should throw when requesting an unregistered disk', () => {
      assert.throws(() => manager().disk('missing'), /not registered/);
    });

    it('should return a registered disk by name', async () => {
      const service = await ready();
      assert.equal(service.disk('primary'), service.disk('primary'));
    });

    it('should include available disks when a registered manager is asked for a missing disk', async () => {
      const service = await ready();
      assert.throws(() => service.disk('missing'), /Available: staging, primary/);
    });
  });

  describe('stagingDisk', () => {
    it('should return the disk configured as stagingDisk', async () => {
      const service = manager({ ...config(), stagingDisk: 'primary' });
      await service.initialize();
      assert.equal(service.stagingDisk(), service.disk('primary'));
    });
  });

  describe('getDiskConfig', () => {
    it('should return the merged config for a named disk', () => {
      assert.equal(manager().getDiskConfig('primary'), fs);
    });

    it('should throw when a disk config is requested for a missing disk', () => {
      assert.throws(() => manager().getDiskConfig('missing'), /not registered.*staging, primary/);
    });
  });

  describe('getStagingDiskConfig', () => {
    it('should return the merged config for the staging disk', () => {
      assert.equal(manager({ ...config(grid), stagingDisk: 'primary' }).getStagingDiskConfig(), grid);
    });
  });

  describe('primaryDisk', () => {
    it('should return the disk configured as primaryDisk', async () => {
      const service = manager({ ...config(), primaryDisk: 'staging' });
      await service.initialize();
      assert.equal(service.primaryDisk(), service.disk('staging'));
    });
  });

  describe('createDriver', () => {
    it('should throw if FSDriver is not available but disk requires it', async () => {
      await assert.rejects(manager().bootstrap(), /FSDriver not available/);
    });

    it('should throw for an unknown driver type', async () => {
      const storage = config();
      Reflect.set(storage.disks, 'primary', { driver: 'missing' });
      await assert.rejects(manager(storage).initialize(), /Unknown driver 'missing'/);
    });

    it('should throw if S3Driver is not available but disk requires it', async () => {
      const service = manager(config(s3()));
      Reflect.set(service, '_DiskConstructor', class {});
      Reflect.set(service, '_FSDriver', class {});
      await assert.rejects(service.bootstrap(), /S3Driver not available/);
    });

    it('should create an S3 driver when S3Driver is available', async () => {
      const opts = await options({
        key: ' AK ',
        secret: ' SK ',
        region: 'us-east-1',
        endpoint: 'http://localhost:9000',
      });
      assert.deepEqual(opts.credentials, { accessKeyId: 'AK', secretAccessKey: 'SK' });
      assert.equal(opts.bucket, 'fixture');
      assert.equal(opts.region, 'us-east-1');
      assert.equal(opts.endpoint, 'http://localhost:9000');
    });

    it('should create a GridFS driver when configured', async () => {
      const service = manager(config(grid));
      let selected: unknown;
      Reflect.set(
        service,
        '_GridFSDriver',
        class {
          constructor(opts: unknown) {
            selected = opts;
          }
        }
      );
      await service.initialize();
      assert.deepEqual(selected, {
        datastore: 'mongodb',
        url: '',
        databaseName: '',
        bucketName: 'attachments',
        visibility: 'public',
      });
    });

    it('should pass through extended S3 driver options when configured', async () => {
      const extra = {
        forcePathStyle: true,
        bucketEndpoint: true,
        tls: false,
        useAccelerateEndpoint: true,
        supportsACL: true,
        visibility: 'private',
        requestChecksumCalculation: 'WHEN_SUPPORTED',
      };
      const opts = await options(extra);
      for (const [key, value] of Object.entries(extra)) assert.equal(opts[key], value);
    });

    it('should normalize string S3 boolean options from environment config', async () => {
      const opts = await options({
        forcePathStyle: 'true',
        bucketEndpoint: 'false',
        tls: 'false',
        useAccelerateEndpoint: 'true',
        supportsACL: 'false',
      });
      assert.equal(opts.forcePathStyle, true);
      assert.equal(opts.bucketEndpoint, false);
      assert.equal(opts.tls, false);
      assert.equal(opts.useAccelerateEndpoint, true);
      assert.equal(opts.supportsACL, false);
    });

    it('should omit extended S3 driver options when they are not configured', async () => {
      const opts = await options({});
      for (const key of ['endpoint', 'forcePathStyle', 'bucketEndpoint', 'tls', 'useAccelerateEndpoint'])
        assert(!Object.hasOwn(opts, key));
      assert.equal(opts.supportsACL, false);
      assert.equal(opts.visibility, 'public');
      assert.equal(opts.requestChecksumCalculation, 'WHEN_REQUIRED');
    });
  });

  it('uses defaults with an explicit owner and never reads a global host', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    const owner = { config: {}, log };
    initializeOwnedPersistence(owner);
    try {
      Object.defineProperty(globalThis, 'sails', {
        configurable: true,
        get() {
          throw new Error('ambient host');
        },
      });
      const service = new Services.StorageManager({ config: {}, log, owner });
      const attempt = service.initialize();
      assert.equal(service.initialize(), attempt);
      assert.equal(service.bootstrap(), attempt);
      await attempt;
      assert.equal(typeof service.disk('exports').listIncompleteUploads, 'function');
      assert.deepEqual(persistenceStatus(owner).resources, ['gridfs']);
      await assert.rejects(manager({ primaryDisk: 'exports' }).initialize(), /requires a persistence owner/);
      assert((await ready()).primaryDisk());
    } finally {
      if (previous) Object.defineProperty(globalThis, 'sails', previous);
      else Reflect.deleteProperty(globalThis, 'sails');
      await cleanupPersistence(owner);
    }
  });

  it('refuses to borrow a live host and retries with corrected application configuration', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    const host = { config: { storage: config() }, log };
    initializeOwnedPersistence(host);
    try {
      Object.defineProperty(globalThis, 'sails', { configurable: true, value: host });
      const storage = config(grid);
      const service = manager(storage);
      await assert.rejects(service.initialize(), /requires a persistence owner/);
      assert.deepEqual(persistenceStatus(host).resources, []);
      assert.throws(() => service.stagingDisk(), /not registered/);
      storage.disks.primary = fs;
      await service.initialize();
      assert.equal(service.primaryDisk(), service.disk('primary'));
    } finally {
      if (previous) Object.defineProperty(globalThis, 'sails', previous);
      else Reflect.deleteProperty(globalThis, 'sails');
      await cleanupPersistence(host);
    }
  });

  it('selects explicit and environment regions on the S3 client before network access', async () => {
    const previous = process.env.AWS_REGION;
    try {
      process.env.AWS_REGION = 'us-west-2';
      for (const region of ['us-east-1', undefined]) {
        const input = region ? { region, key: 'AK', secret: 'SK' } : {};
        const service = await ready(s3(input));
        const driver = Reflect.get(service.primaryDisk(), 'driver');
        const stop = new Error('stop before network');
        let selected: { config: { region(): Promise<string> }; destroy(): void } | undefined;
        driver.createHeadObjectCommand = (client: NonNullable<typeof selected>) => {
          selected = client;
          throw stop;
        };
        try {
          await assert.rejects(driver.exists('probe'), error => error === stop);
          assert(selected);
          assert.equal(await selected.config.region(), region ?? process.env.AWS_REGION);
          if (region) assert.deepEqual(driver.options.credentials, { accessKeyId: 'AK', secretAccessKey: 'SK' });
          else assert(!Object.hasOwn(driver.options, 'credentials'));
        } finally {
          selected?.destroy();
        }
      }
    } finally {
      if (previous === undefined) delete process.env.AWS_REGION;
      else process.env.AWS_REGION = previous;
    }
  });
});
