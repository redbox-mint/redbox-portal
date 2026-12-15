import { Services as services } from '../CoreService';
import type { StorageConfig, DiskConfig } from '../config/storage.config';
import { GridFSDriver } from '../storage/GridFSDriver';
import { Services as Storage } from '../storage/StorageManager';

// Only the Sails adapter uses the driver's legacy application default.
class HostStorage extends Storage.StorageManager {
  declare public _DiskConstructor: Storage.StorageManager['_DiskConstructor'];
  declare public _FSDriver: Storage.StorageManager['_FSDriver'];
  declare public _S3Driver: Storage.StorageManager['_S3Driver'];
  public override _GridFSDriver: Storage.StorageManager['_GridFSDriver'] = GridFSDriver;

  public loadDrivers(): Promise<void> {
    return this.processDynamicImports();
  }
}

export namespace Services {
  export type IDisk = Storage.IDisk;

  export class StorageManager extends services.Core.Service {
    protected _exportedMethods: string[] = [
      'init',
      'bootstrap',
      'disk',
      'stagingDisk',
      'primaryDisk',
      'isBootstrapped',
      'getMergedStorageConfig',
      'getDiskConfig',
      'getStagingDiskConfig',
    ];

    protected logHeader: string = 'StorageManagerService::';

    // CoreBase starts dynamic imports during super(), before derived fields initialize.
    declare private storage?: HostStorage;

    private get manager(): HostStorage {
      const service = this;
      return (this.storage ??= new HostStorage({
        get config() {
          return sails.config?.storage || {};
        },
        get log() {
          return service.logger;
        },
      }));
    }

    private _initRegistered: boolean = false;

    public override init(): void {
      if (this._initRegistered) {
        return;
      }

      this._initRegistered = true;
      this.registerSailsHook('after', 'ready', async () => {
        try {
          await this.bootstrap();
        } catch (err) {
          this.logger.error(`${this.logHeader} Failed during bootstrap from init():`, err);
        }
      });
    }

    protected override processDynamicImports(): Promise<void> {
      return this.manager.loadDrivers();
    }

    private set _DiskConstructor(value: HostStorage['_DiskConstructor']) {
      this.manager._DiskConstructor = value;
    }

    private set _FSDriver(value: HostStorage['_FSDriver']) {
      this.manager._FSDriver = value;
    }

    private set _S3Driver(value: HostStorage['_S3Driver']) {
      this.manager._S3Driver = value;
    }

    private set _GridFSDriver(value: HostStorage['_GridFSDriver']) {
      this.manager._GridFSDriver = value;
    }

    public bootstrap(): Promise<void> {
      return this.manager.bootstrap();
    }

    public getMergedStorageConfig(): StorageConfig {
      return this.manager.getMergedStorageConfig();
    }

    public disk(name: string): IDisk {
      return this.manager.disk(name);
    }

    public stagingDisk(): IDisk {
      return this.manager.stagingDisk();
    }

    public getDiskConfig(name: string): DiskConfig {
      return this.manager.getDiskConfig(name);
    }

    public getStagingDiskConfig(): DiskConfig {
      return this.manager.getStagingDiskConfig();
    }

    public primaryDisk(): IDisk {
      return this.manager.primaryDisk();
    }

    public isBootstrapped(): boolean {
      return this.manager.isBootstrapped();
    }
  }
}

declare global {
  const StorageManagerService: Services.StorageManager;
}
