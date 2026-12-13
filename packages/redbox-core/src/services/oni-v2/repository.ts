import type { OniPublishingSiteConfig } from '../../configmodels/OniPublishing';
import type { DatastreamService } from '../../DatastreamService';
import type { Services as StorageManagerServices } from '../StorageManagerService';
import { Readable } from 'node:stream';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import {
  AnyRecord,
  OcflModuleAdapter,
  OcflStorageAdapter,
  OniCrateBuildResult,
  OniOcflRepository,
  OniPublishInput,
  ResolvedOniPublishingConfigData,
} from './types';
import { createStorageManagerOcflStoreClass, isMissingObjectError } from './flydriveOcflStore';
import { CANONICAL_JSONLD_FILENAME, LEGACY_JSONLD_FILENAME, planOniOutputs, validateOutputPaths } from './outputPaths';
import { createRootCollectionCrate } from './crate';
import {
  buildDatapubSnapshot,
  parseRootDescriptor,
  validateRootPreview,
  writeCrateMetadataArtifacts,
} from './artifacts';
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

class FlydriveOniRepository implements OniOcflRepository {
  private storageReadFailure?: Error;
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
      const storeClass = createStorageManagerOcflStoreClass(ocfl.OcflStore, error => {
        this.storageReadFailure = asError(error);
      });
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
    const storage = await this.getStorage();
    // OCFL 0.4 uses allSettled for the root marker and layout. A denied
    // or failed read can otherwise surface as just "Invalid storage root".
    this.storageReadFailure = undefined;
    try {
      await storage.load();
    } catch (error) {
      if (this.storageReadFailure) throw this.storageReadFailure;
      if (!(error instanceof Error) || error.message !== 'Invalid storage root') throw error;
      await storage.create();
      await storage.load();
    }
    if (this.storageReadFailure) throw this.storageReadFailure;
  }

  async ensureRootCollection(config: ResolvedOniPublishingConfigData, _site?: OniPublishingSiteConfig): Promise<void> {
    const plan = planOniOutputs(config.metadata);
    const storage = await this.getStorage();
    const root = storage.object(config.rootCollection.rootCollectionId);
    try {
      await root.load();
    } catch (error) {
      if (!isMissingObjectError(error)) throw error;
    }

    // @ocfl/ocfl 0.4 also resolves load() with no inventory for a new object.
    const existing = new Set(Array.from(root.inventory?.files() ?? [], file => file.logicalPath));
    const missing = plan.cratePaths.filter(path => !existing.has(path));
    validateOutputPaths(missing, existing);

    // Verify every configured artifact, even if no additions are needed. Read
    // failures must propagate separately from malformed or unrelated content.
    const rootId = config.rootCollection.rootCollectionId;
    const read = async (path: string) => {
      const file = root.getFile(path);
      if (!file) throw new Error(`Missing OCFL inventory entry for '${path}'`);
      return file.text();
    };
    let source: string | undefined;
    let published: AnyRecord | undefined;
    for (const path of plan.descriptors) {
      if (!existing.has(path)) continue;
      const descriptor = parseRootDescriptor(await read(path), path, rootId);
      source ??= path;
      published ??= descriptor;
    }
    if (plan.preview && existing.has(plan.preview)) {
      validateRootPreview(await read(plan.preview), plan.preview, rootId);
    }
    if (!missing.length) return;

    // A renamed descriptor can still inherit edits from the previous standard name.
    if (!source) {
      source = [CANONICAL_JSONLD_FILENAME, LEGACY_JSONLD_FILENAME].find(path => existing.has(path));
      if (source) published = parseRootDescriptor(await read(source), source, rootId);
    }
    const rootCrate = published ?? createRootCollectionCrate(config);
    await root.update(async transaction => {
      await writeCrateMetadataArtifacts(
        (filename, contents) => transaction.write(filename, contents, 'utf8'),
        rootCrate,
        plan,
        existing,
        source
      );
    }, root.inventory ? 'MERGE' : 'REPLACE');
  }

  async writeDatasetObject(crate: OniCrateBuildResult, input: OniPublishInput): Promise<void> {
    const plan = planOniOutputs(this.config.metadata, crate.attachments);
    const storage = await this.getStorage();
    const object = storage.object(crate.rootId);
    const datapubJson = plan.snapshot
      ? buildDatapubSnapshot(crate, input, this.config.writeBack?.doiUrlPlaceholder ?? '')
      : undefined;
    await object.update(async transaction => {
      await writeCrateMetadataArtifacts(
        (filename, contents) => transaction.write(filename, contents, 'utf8'),
        crate.crateJson,
        plan
      );
      if (plan.snapshot && datapubJson !== undefined) {
        await transaction.write(plan.snapshot, datapubJson, 'utf8');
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
