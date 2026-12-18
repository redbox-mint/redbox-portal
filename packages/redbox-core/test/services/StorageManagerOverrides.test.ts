import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import type { DiskConfig, StorageConfig } from '../../src/config/storage.config';
import { Services } from '../../src/services/StorageManagerService';

describe('StorageManagerService production hook overrides', () => {
  const filesystem = (name: string): DiskConfig => ({ driver: 'fs', config: { root: '/tmp/synthetic-' + name } });

  class ConfigHook extends Services.StorageManager {
    public override getMergedStorageConfig(): StorageConfig {
      const config = super.getMergedStorageConfig();
      return {
        ...config,
        stagingDisk: 'incoming',
        primaryDisk: 'stored',
        disks: { incoming: filesystem('incoming'), stored: filesystem('stored') },
      };
    }
  }

  class ChainedHook extends ConfigHook {
    public override getMergedStorageConfig(): StorageConfig {
      const config = super.getMergedStorageConfig();
      return { ...config, disks: { ...config.disks, incoming: filesystem(config.serviceName) } };
    }

    public override disk(name: string): Services.IDisk {
      const disk = super.disk(name);
      return Object.assign(disk, { selectedByHook: name });
    }

    public override getDiskConfig(name: string): DiskConfig {
      const disk = super.getDiskConfig(name);
      return Object.assign({}, disk, { selectedByHook: name });
    }

    public async productionApi() {
      await this.processDynamicImports();
      const api = this.exports() as Pick<
        Services.StorageManager,
        | 'bootstrap'
        | 'getMergedStorageConfig'
        | 'disk'
        | 'stagingDisk'
        | 'primaryDisk'
        | 'getDiskConfig'
        | 'getStagingDiskConfig'
      >;
      assert(!('productionApi' in api));
      await api.bootstrap();
      return api;
    }
  }

  let previousHost: PropertyDescriptor | undefined;
  let previousMode: string | undefined;

  beforeEach(() => {
    previousHost = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    previousMode = process.env.sails_redbox__mochaTesting;
    delete process.env.sails_redbox__mochaTesting;
    const storage: StorageConfig = {
      serviceName: 'tenant',
      stagingDisk: 'base',
      primaryDisk: 'base',
      disks: { base: filesystem('base') },
    };
    Object.defineProperty(globalThis, 'sails', {
      configurable: true,
      value: { config: { storage }, log: nothingLogger },
    });
  });

  afterEach(() => {
    if (previousHost) Object.defineProperty(globalThis, 'sails', previousHost);
    else Reflect.deleteProperty(globalThis, 'sails');
    if (previousMode === undefined) delete process.env.sails_redbox__mochaTesting;
    else process.env.sails_redbox__mochaTesting = previousMode;
  });

  it('registers the disks returned by the entire configuration hook chain', async () => {
    const api = await new ChainedHook(nothingLogger).productionApi();
    assert.deepEqual(api.getMergedStorageConfig().disks?.incoming, filesystem('tenant'));
    assert.notEqual(api.disk('incoming'), api.disk('stored'));
    assert.throws(() => api.disk('base'), /not registered/);
  });

  it('uses the merged override for named disk settings', async () => {
    const api = await new ChainedHook(nothingLogger).productionApi();
    assert.deepEqual(api.getDiskConfig('incoming'), { ...filesystem('tenant'), selectedByHook: 'incoming' });
    assert.throws(() => api.getDiskConfig('base'), /not registered/);
  });

  it('resolves primary and staging disks through the public disk override', async () => {
    const api = await new ChainedHook(nothingLogger).productionApi();
    assert.equal(Reflect.get(api.primaryDisk(), 'selectedByHook'), 'stored');
    assert.equal(Reflect.get(api.stagingDisk(), 'selectedByHook'), 'incoming');
  });

  it('resolves staging settings through the public named settings override', async () => {
    const api = await new ChainedHook(nothingLogger).productionApi();
    assert.deepEqual(api.getStagingDiskConfig(), { ...filesystem('tenant'), selectedByHook: 'incoming' });
  });
});
