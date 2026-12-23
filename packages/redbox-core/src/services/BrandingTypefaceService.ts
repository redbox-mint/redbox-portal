import { hostService } from './hostService';
import { Services as Owned } from '../branding/BrandingTypeface';
import { getBrandingRepository } from '../persistence/runtime';
import { getBrandingPositiveInt } from '../config/branding.config';
export { BrandingTypefaceError, type BrandingTypefaceErrorCode, type BrandingTypefaceSlotDescriptor,
  type InspectAndStoreFaceInput, type BrandingTypefaceReconciliationResult } from '../branding/BrandingTypeface';

export namespace Services {
  export class BrandingTypeface extends hostService(Owned.BrandingTypeface) {
    protected override _exportedMethods: string[] = [
      'slotDescriptor',
      'storageKey',
      'publicUrl',
      'parseStorageKey',
      'mismatchWarnings',
      'enforceFamilyLimit',
      'inspectAndStoreFace',
      'faceExists',
      'readFace',
      'assertTypefaceAvailable',
      'collectReferencedKeys',
      'isKeyReferenced',
      'reconcileAssets',
    ];

    constructor() {
      super({
        get repository() { return getBrandingRepository(); },
        disk: () => StorageManagerService.primaryDisk(),
        get log() { return sails.log; },
        get rootContext() { return sails.config.http?.rootContext; },
        positiveInt: getBrandingPositiveInt,
      });
    }
  }
}

declare global {
  let BrandingTypefaceService: Services.BrandingTypeface;
}
