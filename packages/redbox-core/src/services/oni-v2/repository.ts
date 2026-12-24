import type { OniPublishingSiteConfig } from '../../configmodels/OniPublishing';
import type { DatastreamService } from '../../DatastreamService';
import type { Services as StorageManagerServices } from '../StorageManagerService';
import type { OcflModuleAdapter, OniOcflRepository, ResolvedOniPublishingConfigData } from './types';
import { createOniRepository as createOwned } from '../../integrations/oni/repository';
export { OniDatastreamServiceTag, makeOniDatastreamLayer } from '../../integrations/oni/repository';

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

export function createOniRepository(
  config: ResolvedOniPublishingConfigData,
  site: OniPublishingSiteConfig,
  datastreamService: DatastreamService,
  storageManager?: StorageManagerServices.StorageManager,
  loadOcflModule?: () => Promise<OcflModuleAdapter>
): OniOcflRepository {
  return createOwned({
    get storageManager() { return storageManager ?? resolveStorageManager(); },
    get log() { return sails.log; },
  }, config, site, datastreamService, loadOcflModule);
}
