import { hostService } from './hostService';
import { Services as Owned } from '../branding/BrandingLogo';
import { getBrandingRepository, mongoDatabase, registerPersistenceResource } from '../persistence/runtime';

export namespace Services {
  export class BrandingLogo extends hostService(Owned.BrandingLogo) {
    protected override _exportedMethods: string[] = [
      'getCacheTtlMs',
      'pruneExpiredEntries',
      'setCache',
      'getFromCache',
      'isStorageNotFoundError',
      'isLegacyGridFsObjectId',
      'extForContentType',
      'getMaxBytes',
      'getFaviconMaxBytes',
      'isSvg',
      'sanitizeAndValidate',
      'putLogo',
      'putFavicon',
      'putDraftImage',
      'storeDraftImage',
      'reconcileAssets',
      'getBinary',
      'getBinaryAsync',
      'getCurrentFaviconBinary',
      'getLegacyGridFsBinary',
      'readLegacyGridFsBinary',
    ];

    constructor() {
      super({
        get repository() { return getBrandingRepository(); },
        disk: () => StorageManagerService.primaryDisk(),
        get log() { return sails.log; },
        get config() { return sails.config.branding ?? {}; },
        sanitize: (...args) => DomSanitizerService.sanitize(...args),
        uploadImage: input => BrandingService.uploadImage(input),
        registerLegacyReader: resource => {
          if (!sails.config?.datastores?.mongodb) return false;
          registerPersistenceResource(sails, 'legacy-logo-gridfs', resource);
          return true;
        },
        legacyDatabase: () => mongoDatabase(sails, 'mongodb'),
      });
    }
  }
}

declare global {
  let BrandingLogoService: Services.BrandingLogo;
}
