import { hostService } from './hostService';
import { Services as Owned } from '../branding/Branding';
import type { BrandingModel } from '../model/storage/BrandingModel';
import { getBrandingRepository } from '../persistence/runtime';
import { getBrandingPositiveInt } from '../config/branding.config';
import type { CacheEntryRepository } from '../persistence/cache/CacheEntryRepository';
import { getCacheEntryRepository } from '../persistence/cache/runtime';
export type { BrandingVersionEntry, BrandingHealthWarning, BrandingAdminState } from '../branding/Branding';

export namespace Services {
  export class Branding extends hostService(Owned.Branding) {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'loadAvailableBrands',
      'getDefault',
      'getBrand',
      'getAvailable',
      'getBrandAndPortalPath',
      'getFaviconUrl',
      'getBrandNameFromReq',
      'getBrandFromReq',
      'getPortalFromReq',
      'getFullPath',
      'getRootContext',
      'getBrandById',
      'getBrandingFromDB',
      'getActiveTypefaceFontInfo',
      'hasActiveCustomTypeface',
      'getAdminState',
      'listVersions',
      'saveDraft',
      'uploadImage',
      'resetDraft',
      'draftImage',
      'previewImage',
      'uploadTypefaceFace',
      'removeTypefaceFace',
      'useDefaultTypography',
      'revertTypefaceDraft',
      'preview',
      'previewVersion',
      'fetchPreview',
      'publish',
      'restore',
      'rollback',
      'refreshBrandingCache',
    ];

    constructor(cacheEntries: () => CacheEntryRepository = () => getCacheEntryRepository()) {
      super({
        get repository() { return getBrandingRepository(); },
        cacheEntries,
        get log() { return sails.log; },
        get theme() { return BrandingThemeCssService; },
        get typeface() { return BrandingTypefaceService; },
        get logo() { return BrandingLogoService; },
        disk: () => StorageManagerService.primaryDisk(),
        positiveInt: getBrandingPositiveInt,
        get previewTtlSeconds() { return _.get(sails, 'config.branding.previewTtlSeconds', 300); },
      });
      this.bootstrap = this.bootstrap.bind(this);
      this.loadAvailableBrands = this.loadAvailableBrands.bind(this);
      this.getDefault = this.getDefault.bind(this);
      this.getBrand = this.getBrand.bind(this);
      this.getBrandById = this.getBrandById.bind(this);
      this.getAvailable = this.getAvailable.bind(this);
    }

    public getBrandAndPortalPath(req: Sails.ReqParamProvider): string {
      const branding = this.getBrandNameFromReq(req);
      const portal = this.getPortalFromReq(req);
      const rootContext = this.getRootContext();
      if (_.isEmpty(rootContext)) {
        return `/${branding}/${portal}`;
      } else {
        return `${rootContext}/${branding}/${portal}`;
      }
    }

    public getFaviconUrl(req: Sails.ReqParamProvider): string {
      return `${this.getBrandAndPortalPath(req)}/images/favicon`;
    }

    public getRootContext(): string {
      const rootContext = sails.config.http.rootContext;
      if (_.isEmpty(rootContext)) {
        return ``;
      } else {
        return `/${rootContext}`;
      }
    }

    public getFullPath(req: Sails.ReqParamProvider): string {
      return sails.config.appUrl + this.getBrandAndPortalPath(req);
    }

    public getBrandNameFromReq(req: Sails.ReqParamProvider): string {
      let branding = null;
      if (req && req.params) {
        const paramBranding = req.params['branding'];
        branding = typeof paramBranding === 'string' ? paramBranding : null;
      }
      if (branding == null && req) {
        if (req.body != null) {
          const bodyBranding = req.body.branding;
          branding = typeof bodyBranding === 'string' ? bodyBranding : null;
        }
      }
      if (branding == null && req) {
        if (req.session != null) {
          const sessionBranding = req.session.branding;
          branding = typeof sessionBranding === 'string' ? sessionBranding : null;
        }
      }
      if (branding == null) {
        branding = sails.config.auth.defaultBrand;
      }

      return branding;
    }

    public getBrandFromReq(req: Sails.ReqParamProvider): BrandingModel {
      return this.getBrand(this.getBrandNameFromReq(req));
    }

    public getPortalFromReq(req: Sails.ReqParamProvider): string {
      let portal = null;
      if (req && req.params) {
        const paramPortal = req.params['portal'];
        portal = typeof paramPortal === 'string' ? paramPortal : null;
      }
      if (portal == null && req) {
        if (req.body != null) {
          const bodyPortal = req.body.portal;
          portal = typeof bodyPortal === 'string' ? bodyPortal : null;
        }
      }
      if (portal == null && req) {
        if (req.session != null) {
          const sessionPortal = req.session.portal;
          portal = typeof sessionPortal === 'string' ? sessionPortal : null;
        }
      }
      if (portal == null) {
        portal = sails.config.auth.defaultPortal;
      }

      return portal;
    }
  }
}

declare global {
  let BrandingService: Services.Branding;
}
