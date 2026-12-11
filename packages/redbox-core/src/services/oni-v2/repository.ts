import type { OniPublishingSiteConfig } from '../../configmodels/OniPublishing';
import type { DatastreamService } from '../../DatastreamService';
import type { Services as StorageManagerServices } from '../StorageManagerService';
import { Readable } from 'node:stream';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {
  OcflModuleAdapter,
  OcflStorageAdapter,
  OniCrateBuildResult,
  OniOcflRepository,
  OniPublishInput,
  ResolvedOniPublishingConfigData,
} from './types';
import { createStorageManagerOcflStoreClass } from './flydriveOcflStore';
import { createRootCollectionCrate } from './crate';
import { buildDatapubSnapshot, writeCrateMetadataArtifacts } from './artifacts';
import { runEffectProgram } from '../integration-v2/runtime';

export const OniDatastreamServiceTag = Context.Service<DatastreamService>('redbox/OniDatastreamService');

export function makeOniDatastreamLayer(service: DatastreamService) {
  return Layer.succeed(OniDatastreamServiceTag, service);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function resolveStorageManager(): StorageManagerServices.StorageManager {
  if (typeof StorageManagerService !== 'undefined') {
    return StorageManagerService;
  }
  const serviceName = String(sails.config?.storage?.serviceName ?? '');
  const storageManager = serviceName
    ? (sails.services?.[serviceName] as unknown as StorageManagerServices.StorageManager | undefined)
    : undefined;
  if (storageManager == null || typeof storageManager.disk !== 'function') {
    throw new Error('StorageManagerService is not available for Oni flydrive publishing');
  }
  return storageManager;
}

async function resolveStorageDisk(
  storageManager: StorageManagerServices.StorageManager,
  diskName: string
): Promise<StorageManagerServices.IDisk> {
  if (storageManager.isBootstrapped?.() === false && typeof storageManager.bootstrap === 'function') {
    await storageManager.bootstrap();
  }
  return storageManager.disk(diskName);
}

function getStorageDriver(storageConfig: unknown): string {
  return String((storageConfig as { driver?: unknown } | null | undefined)?.driver ?? '');
}

async function importOcflModule(): Promise<OcflModuleAdapter> {
  const moduleName = '@ocfl/ocfl';
  const imported = await import(moduleName);
  const moduleRecord = imported as Record<string, unknown>;
  const candidate = (moduleRecord.default ?? imported) as Record<string, unknown>;
  if (
    typeof candidate.OcflStore !== 'function' ||
    (typeof candidate.implementOcfl !== 'function' && typeof candidate.Ocfl !== 'function')
  ) {
    throw new Error('@ocfl/ocfl did not expose a supported implementation factory and OcflStore constructor');
  }
  return candidate as unknown as OcflModuleAdapter;
}

function isInvalidStorageRootError(error: unknown): boolean {
  return asError(error).message.toLowerCase().includes('invalid storage root');
}

function isMissingObjectError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException;
  const code = String(err.code ?? err.name ?? '').toUpperCase();
  const message = asError(error).message.toLowerCase();
  return (
    code === 'ENOENT' ||
    code.includes('NOT_FOUND') ||
    code.includes('NOSUCHKEY') ||
    message.includes('not found') ||
    message.includes('no such file') ||
    message.includes('does not exist')
  );
}

async function ensureStorageRoot(storage: OcflStorageAdapter): Promise<void> {
  try {
    await storage.load();
  } catch (error) {
    if (!isInvalidStorageRootError(error)) {
      throw error;
    }
    await storage.create();
    await storage.load();
  }
}

class FlydriveOniRepository implements OniOcflRepository {
  private storagePromise: Promise<OcflStorageAdapter> | null = null;

  constructor(
    private readonly config: ResolvedOniPublishingConfigData,
    private readonly site: OniPublishingSiteConfig,
    private readonly datastreamLayer: Layer.Layer<DatastreamService>,
    private readonly storageManager: StorageManagerServices.StorageManager = resolveStorageManager(),
    private readonly loadOcflModule: () => Promise<OcflModuleAdapter> = importOcflModule
  ) {}

  private async getStorage(): Promise<OcflStorageAdapter> {
    if (this.storagePromise != null) {
      return this.storagePromise;
    }
    const storageConfig = this.site.storage;
    const storageDriver = getStorageDriver(storageConfig);
    if (storageDriver !== 'flydrive') {
      throw new Error(`Oni site storage driver '${storageDriver}' is not supported by FlydriveOniRepository`);
    }

    this.storagePromise = (async () => {
      const ocfl = await this.loadOcflModule();
      const disk = await resolveStorageDisk(this.storageManager, storageConfig.diskName);
      const storeClass = createStorageManagerOcflStoreClass(ocfl.OcflStore);
      const storeOptions = {
        disk,
        root: storageConfig.rootPath,
        workspace: storageConfig.workspacePath,
        prefix: storageConfig.prefix,
        keyEncoding: storageConfig.keyEncoding,
      };
      const flydriveOcfl =
        typeof ocfl.implementOcfl === 'function'
          ? ocfl.implementOcfl(storeClass, storeOptions)
          : new ocfl.Ocfl!(storeClass, storeOptions);
      return flydriveOcfl.storage(
        {
          root: storageConfig.rootPath,
          workspace: storageConfig.workspacePath,
          ocflVersion: '1.1',
          layout: {
            extensionName: '000N-path-direct-storage-layout',
          },
        },
        storeOptions
      );
    })().catch(error => {
      this.storagePromise = null;
      throw error;
    });
    return this.storagePromise;
  }

  async ensureStorageRoot(): Promise<void> {
    await ensureStorageRoot(await this.getStorage());
  }

  async ensureRootCollection(config: ResolvedOniPublishingConfigData, _site?: OniPublishingSiteConfig): Promise<void> {
    const storage = await this.getStorage();
    const rootCollectionObject = storage.object(config.rootCollection.rootCollectionId);
    try {
      await rootCollectionObject.load();
      return;
    } catch (error) {
      if (!isMissingObjectError(error)) {
        throw error;
      }
    }
    const rootCrate = createRootCollectionCrate(config);
    await rootCollectionObject.update(async transaction => {
      await writeCrateMetadataArtifacts(
        (filename, contents) => transaction.write(filename, contents, 'utf8'),
        rootCrate,
        config.metadata
      );
    }, 'REPLACE');
  }

  async writeDatasetObject(crate: OniCrateBuildResult, input: OniPublishInput): Promise<void> {
    const storage = await this.getStorage();
    const object = storage.object(crate.rootId);
    const datapubFilename =
      typeof this.config.metadata.datapubFilename === 'string' ? this.config.metadata.datapubFilename.trim() : '';
    const datapubJson =
      datapubFilename !== ''
        ? buildDatapubSnapshot(crate, input, this.config.writeBack?.doiUrlPlaceholder ?? '')
        : undefined;
    await object.update(async transaction => {
      await writeCrateMetadataArtifacts(
        (filename, contents) => transaction.write(filename, contents, 'utf8'),
        crate.crateJson,
        this.config.metadata
      );
      if (datapubJson !== undefined) {
        await transaction.write(datapubFilename, datapubJson, 'utf8');
      }
      for (const attachment of crate.attachments) {
        const datastream = await runEffectProgram(
          Effect.gen(function* () {
            const service = yield* OniDatastreamServiceTag;
            return yield* Effect.tryPromise({
              try: () => service.getDatastream(crate.dataRecordOid, attachment.fileId),
              catch: error => error,
            });
          }).pipe(Effect.provide(this.datastreamLayer))
        );
        if (datastream.readstream != null) {
          // StandardDatastreamService uses zero when the attachment length is unknown.
          await transaction.write(
            attachment.logicalPath,
            Readable.toWeb(datastream.readstream as Readable),
            typeof datastream.size === 'number' && datastream.size > 0 ? { contentLength: datastream.size } : undefined
          );
        } else {
          const body = datastream.body ?? '';
          await transaction.write(
            attachment.logicalPath,
            typeof body === 'string' || body instanceof Uint8Array ? body : Buffer.from(String(body))
          );
        }
      }
    }, 'REPLACE');
    sails.log.verbose(`OniService:: wrote OCFL object ${crate.rootId} for publication ${input.oid}`);
  }
}

export function createOniRepository(
  config: ResolvedOniPublishingConfigData,
  site: OniPublishingSiteConfig,
  datastreamService: DatastreamService,
  storageManager?: StorageManagerServices.StorageManager,
  loadOcflModule?: () => Promise<OcflModuleAdapter>
): OniOcflRepository {
  const storageDriver = getStorageDriver(site.storage);
  if (storageDriver !== 'flydrive') {
    throw new Error(
      `Oni publishing site storage driver '${storageDriver}' is not supported. Configure site.storage.driver as 'flydrive'.`
    );
  }
  return new FlydriveOniRepository(
    config,
    site,
    makeOniDatastreamLayer(datastreamService),
    storageManager,
    loadOcflModule
  );
}
