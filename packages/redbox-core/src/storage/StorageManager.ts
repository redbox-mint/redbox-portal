import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { PersistenceOwner } from '../persistence/owner';
import { StorageConfig, DiskConfig, GridFSDriverOptions, Visibility, storage as defaultStorageConfig } from '../config/storage.config';
import { GridFSDriver } from './GridFSDriver';

/**
 * StorageManager
 *
 * Wraps Flydrive v2 to provide a multi-disk storage abstraction.
 * Configures disks based on injected configuration and exposes
 * accessors for staging and primary disks.
 *
 * Flydrive is ESM-only; we load it via processDynamicImports().
 */
export namespace Services {
  type DiskConstructor = new (driver: unknown) => IDisk;
  type FSDriverConstructor = new (opts: { location: string | URL; visibility?: Visibility }) => unknown;
  type S3DriverConstructor = new (opts: Record<string, unknown>) => unknown;
  type GridFSDriverConstructor = new (opts?: GridFSDriverOptions) => unknown;

  type FlydriveModule = { Disk: DiskConstructor };
  type FSDriverModule = { FSDriver: FSDriverConstructor };
  type S3DriverModule = { S3Driver: S3DriverConstructor };

  const isFlydriveModule = (value: unknown): value is FlydriveModule => {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record.Disk === 'function';
  };

  const isFSDriverModule = (value: unknown): value is FSDriverModule => {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record.FSDriver === 'function';
  };

  const isS3DriverModule = (value: unknown): value is S3DriverModule => {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const record = value as Record<string, unknown>;
    return typeof record.S3Driver === 'function';
  };

  /**
   * Internal interface matching the Flydrive Disk public API surface
   * that we actually use. This avoids referencing ESM-only types at
   * compile-time while preserving type-safety for callers.
   */
  export interface IDisk {
    /** Optional cleanup-only discovery; unfinished uploads are not readable disk objects. */
    listIncompleteUploads?(prefix: string): Promise<{ key: string; lastModified: Date }[]>;
    exists(key: string): Promise<boolean>;
    get(key: string): Promise<string>;
    getStream(key: string): Promise<import('node:stream').Readable>;
    getBytes(key: string): Promise<Uint8Array>;
    getMetaData(
      key: string
    ): Promise<{ contentType?: string; contentLength: number; etag: string; lastModified: Date }>;
    put(key: string, contents: string | Uint8Array, options?: Record<string, unknown>): Promise<void>;
    putStream(key: string, contents: import('node:stream').Readable, options?: Record<string, unknown>): Promise<void>;
    copy(source: string, destination: string, options?: Record<string, unknown>): Promise<void>;
    copyFromFs(source: string | URL, destination: string, options?: Record<string, unknown>): Promise<void>;
    move(source: string, destination: string, options?: Record<string, unknown>): Promise<void>;
    moveFromFs(source: string | URL, destination: string, options?: Record<string, unknown>): Promise<void>;
    delete(key: string): Promise<void>;
    deleteAll(prefix?: string): Promise<void>;
    listAll(
      prefix?: string,
      options?: { recursive?: boolean; paginationToken?: string }
    ): Promise<{
      paginationToken?: string;
      objects: Iterable<unknown>;
    }>;
  }

  export class StorageManager {
    protected logHeader: string = 'StorageManagerService::';

    // Flydrive module references (loaded dynamically since ESM-only)
    protected _DiskConstructor: DiskConstructor | null = null;
    protected _FSDriver: FSDriverConstructor | null = null;
    protected _S3Driver: S3DriverConstructor | null = null;
    protected _GridFSDriver: GridFSDriverConstructor | undefined;

    // Map of instantiated disks, keyed by disk name
    private _disks: Map<string, IDisk> = new Map();
    private _bootstrapped: boolean = false;
    private _bootstrapPromise: Promise<void> | null = null;

    public constructor(
      protected readonly input: { config: Partial<StorageConfig>; log: ILogger; owner?: PersistenceOwner }
    ) {}

    protected get logger(): ILogger {
      return this.input.log;
    }

    /** Load ESM drivers before registering disks. Concurrent bootstrap calls join this attempt. */
    public initialize(): Promise<void> {
      return this.start(true);
    }

    protected async processDynamicImports(): Promise<void> {
      try {
        const flydriveModule: unknown = await import('flydrive');
        if (isFlydriveModule(flydriveModule)) {
          this._DiskConstructor = flydriveModule.Disk;
        } else {
          this.logger.verbose(`${this.logHeader} Flydrive module missing Disk export`);
        }
      } catch (err) {
        this._DiskConstructor = null;
        this.logger.error(`${this.logHeader} Failed to import flydrive module`, err);
      }
      // Use variables for subpath imports to prevent TypeScript from trying to resolve
      // them at compile-time (flydrive uses package.json exports which require moduleResolution: nodenext)
      const fsDriverPath = 'flydrive/drivers/fs';
      const s3DriverPath = 'flydrive/drivers/s3';
      try {
        const fsModule: unknown = await import(/* webpackIgnore: true */ fsDriverPath);
        if (isFSDriverModule(fsModule)) {
          this._FSDriver = fsModule.FSDriver;
        }
      } catch {
        this.logger.verbose(`${this.logHeader} FSDriver not available`);
      }
      try {
        const s3Module: unknown = await import(/* webpackIgnore: true */ s3DriverPath);
        if (isS3DriverModule(s3Module)) {
          this._S3Driver = s3Module.S3Driver;
        }
      } catch {
        this.logger.verbose(`${this.logHeader} S3Driver not available`);
      }
    }

    /**
     * Bootstrap the storage manager.
     * Validates config and creates Disk instances for each configured disk.
     */
    public bootstrap(): Promise<void> {
      return this.start(false);
    }

    private start(loadDrivers: boolean): Promise<void> {
      if (this._bootstrapped) return Promise.resolve();
      this._bootstrapPromise ??= this.performBootstrap(loadDrivers).catch(err => {
        this._bootstrapPromise = null;
        throw err;
      });
      return this._bootstrapPromise;
    }

    public getMergedStorageConfig(): StorageConfig {
      const rawStorageConfig = this.input.config;
      return {
        ...defaultStorageConfig,
        ...rawStorageConfig,
        disks:
          rawStorageConfig.disks && Object.keys(rawStorageConfig.disks).length > 0
            ? rawStorageConfig.disks
            : defaultStorageConfig.disks,
      };
    }

    private async performBootstrap(loadDrivers: boolean): Promise<void> {
      if (loadDrivers) await this.processDynamicImports();

      const storageConfig = this.getMergedStorageConfig();
      const disks = new Map<string, IDisk>();

      if (!storageConfig.disks || Object.keys(storageConfig.disks).length === 0) {
        throw new Error('StorageManagerService: no disks configured in storage.disks and no defaults available');
      }

      // Validate that staging and primary disk names reference configured disks
      const diskNames = Object.keys(storageConfig.disks);
      if (storageConfig.stagingDisk && !diskNames.includes(storageConfig.stagingDisk)) {
        throw new Error(
          `StorageManagerService: stagingDisk '${storageConfig.stagingDisk}' is not defined in storage.disks`
        );
      }
      if (storageConfig.primaryDisk && !diskNames.includes(storageConfig.primaryDisk)) {
        throw new Error(
          `StorageManagerService: primaryDisk '${storageConfig.primaryDisk}' is not defined in storage.disks`
        );
      }

      // Create disks
      for (const [name, diskConf] of Object.entries(storageConfig.disks)) {
        // Defaults include an auxiliary GridFS export disk even for filesystem-only applications.
        if (
          storageConfig.disks === defaultStorageConfig.disks &&
          name === 'exports' &&
          diskConf.driver === 'gridfs' &&
          !this._GridFSDriver &&
          !this.input.owner &&
          ![storageConfig.defaultDisk, storageConfig.primaryDisk, storageConfig.stagingDisk].includes(name)
        ) {
          continue;
        }
        const driver = this.createDriver(name, diskConf);
        if (this._DiskConstructor) {
          const disk = new this._DiskConstructor(driver);
          if (driver instanceof GridFSDriver) {
            disk.listIncompleteUploads = driver.listIncompleteUploads.bind(driver);
          }
          disks.set(name, disk);
        } else {
          throw new Error('StorageManagerService: Flydrive Disk constructor unavailable');
        }
      }

      this.logger.verbose(`${this.logHeader} Bootstrapped with disks: ${Array.from(disks.keys()).join(', ')}`);
      this._disks = disks;
      this._bootstrapped = true;
    }

    /**
     * Create a Flydrive driver from a DiskConfig entry.
     */
    private createDriver(name: string, diskConf: DiskConfig): unknown {
      switch (diskConf.driver) {
        case 'fs': {
          if (!this._FSDriver) {
            throw new Error(`StorageManagerService: FSDriver not available but disk '${name}' requires it`);
          }
          const visibility = diskConf.config.visibility ?? 'public';
          return new this._FSDriver({
            location: diskConf.config.root,
            visibility,
          });
        }
        case 's3': {
          if (!this._S3Driver) {
            throw new Error(`StorageManagerService: S3Driver not available but disk '${name}' requires it`);
          }
          const visibility = diskConf.config.visibility ?? 'public';
          const opts: Record<string, unknown> = {
            region: diskConf.config.region,
            bucket: diskConf.config.bucket,
            visibility,
            requestChecksumCalculation: diskConf.config.requestChecksumCalculation ?? 'WHEN_REQUIRED',
            supportsACL: this.normalizeOptionalBoolean(diskConf.config.supportsACL) ?? false,
          };
          const accessKeyId = String(diskConf.config.key ?? '').trim();
          const secretAccessKey = String(diskConf.config.secret ?? '').trim();
          if (accessKeyId && secretAccessKey) {
            opts.credentials = {
              accessKeyId,
              secretAccessKey,
            };
          }
          if (diskConf.config.endpoint) {
            opts.endpoint = diskConf.config.endpoint;
          }
          if (diskConf.config.forcePathStyle !== undefined) {
            opts.forcePathStyle = this.normalizeOptionalBoolean(diskConf.config.forcePathStyle);
          }
          if (diskConf.config.bucketEndpoint !== undefined) {
            opts.bucketEndpoint = this.normalizeOptionalBoolean(diskConf.config.bucketEndpoint);
          }
          if (diskConf.config.tls !== undefined) {
            opts.tls = this.normalizeOptionalBoolean(diskConf.config.tls);
          }
          if (diskConf.config.useAccelerateEndpoint !== undefined) {
            opts.useAccelerateEndpoint = this.normalizeOptionalBoolean(diskConf.config.useAccelerateEndpoint);
          }
          return new this._S3Driver(opts);
        }
        case 'gridfs': {
          const options = {
            datastore: this.normalizeGridFSString(diskConf.config.datastore, 'mongodb'),
            url: this.normalizeGridFSString(diskConf.config.url, ''),
            databaseName: this.normalizeGridFSString(diskConf.config.databaseName, ''),
            bucketName: this.normalizeGridFSString(diskConf.config.bucketName, 'fs'),
            visibility: diskConf.config.visibility ?? 'public',
          };
          if (this._GridFSDriver) return new this._GridFSDriver(options);
          const owner = this.input.owner;
          if (!owner) throw new Error(`StorageManagerService: GridFS disk '${name}' requires a persistence owner`);
          return new GridFSDriver(options, undefined, undefined, owner);
        }
        default: {
          const unknownConfig = diskConf as DiskConfig;
          throw new Error(`StorageManagerService: Unknown driver '${unknownConfig.driver}' for disk '${name}'`);
        }
      }
    }

    private normalizeGridFSString(value: string | undefined, fallback: string): string {
      return typeof value === 'string' && value.trim() ? value : fallback;
    }

    private normalizeOptionalBoolean(value: unknown): boolean | undefined {
      if (typeof value === 'boolean') {
        return value;
      }
      if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true') {
          return true;
        }
        if (normalized === 'false') {
          return false;
        }
      }
      return undefined;
    }

    /**
     * Get a disk by name.
     * @throws Error if disk is not found.
     */
    public disk(name: string): IDisk {
      const d = this._disks.get(name);
      if (!d) {
        throw new Error(
          `StorageManagerService: disk '${name}' is not registered. Available: ${Array.from(this._disks.keys()).join(', ')}`
        );
      }
      return d;
    }

    /**
     * Get the staging disk (where TUS uploads land).
     */
    public stagingDisk(): IDisk {
      const mergedStorage = this.getMergedStorageConfig();
      const stagingName = mergedStorage.stagingDisk ?? 'staging';
      return this.disk(stagingName);
    }

    /**
     * Get the merged config for a named disk.
     */
    public getDiskConfig(name: string): DiskConfig {
      const mergedStorage = this.getMergedStorageConfig();
      const diskConfig = mergedStorage.disks?.[name];
      if (!diskConfig) {
        throw new Error(
          `StorageManagerService: disk '${name}' is not registered. Available: ${Object.keys(mergedStorage.disks ?? {}).join(', ')}`
        );
      }
      return diskConfig;
    }

    /**
     * Get the merged config for the configured staging disk.
     */
    public getStagingDiskConfig(): DiskConfig {
      const mergedStorage = this.getMergedStorageConfig();
      const stagingName = mergedStorage.stagingDisk ?? 'staging';
      return this.getDiskConfig(stagingName);
    }

    /**
     * Get the primary disk (permanent file storage).
     */
    public primaryDisk(): IDisk {
      const mergedStorage = this.getMergedStorageConfig();
      const primaryName = mergedStorage.primaryDisk ?? 'primary';
      return this.disk(primaryName);
    }

    /**
     * Check if the manager has been bootstrapped.
     */
    public isBootstrapped(): boolean {
      return this._bootstrapped;
    }
  }
}
