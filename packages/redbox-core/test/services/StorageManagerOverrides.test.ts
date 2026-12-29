import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import type { DiskConfig, StorageConfig } from '../../src/config/storage.config';
import { Services } from '../../src/storage/StorageManager';

describe('StorageManagerService production hook overrides', () => {
  const filesystem = (name: string): DiskConfig => ({ driver: 'fs', config: { root: join(root, name) } });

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
  }

  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'storage-overrides-'));
  });

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  async function productionApi() {
    const config: StorageConfig = {
      serviceName: 'tenant',
      stagingDisk: 'base',
      primaryDisk: 'base',
      disks: { base: filesystem('base') },
    };
    const api = new ChainedHook({ config, log: nothingLogger });
    assert(!('productionApi' in api));
    await api.initialize();
    assert.equal(api.isBootstrapped(), true);
    return api;
  }

  it('registers the disks returned by the entire configuration hook chain', async () => {
    const api = await productionApi();
    assert.deepEqual(api.getMergedStorageConfig().disks?.incoming, filesystem('tenant'));
    assert.notEqual(api.disk('incoming'), api.disk('stored'));
    assert.throws(() => api.disk('base'), /not registered/);
  });

  it('uses the merged override for named disk settings', async () => {
    const api = await productionApi();
    assert.deepEqual(api.getDiskConfig('incoming'), { ...filesystem('tenant'), selectedByHook: 'incoming' });
    assert.throws(() => api.getDiskConfig('base'), /not registered/);
  });

  it('resolves primary and staging disks through the public disk override', async () => {
    const api = await productionApi();
    assert.equal(Reflect.get(api.primaryDisk(), 'selectedByHook'), 'stored');
    assert.equal(Reflect.get(api.stagingDisk(), 'selectedByHook'), 'incoming');
  });

  it('resolves staging settings through the public named settings override', async () => {
    const api = await productionApi();
    assert.deepEqual(api.getStagingDiskConfig(), { ...filesystem('tenant'), selectedByHook: 'incoming' });
  });
});
