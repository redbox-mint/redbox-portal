import type { OniPublishingConfigData } from '../../configmodels/OniPublishing';
import type { OniRecordModel, ResolvedOniPublishingConfigData } from './types';
import type { BrandingModel } from '../../model/storage/BrandingModel';
import { resolveBrandId, resolveOniPublishingConfig as resolveOwned } from '../../integrations/oni/config';
export { resolveBrandId, getRequestedOniSiteName, resolveOniSite } from '../../integrations/oni/config';

type BrandConfigRecord = Record<string, unknown> & {
  oniPublishing?: Partial<OniPublishingConfigData>;
};
function getDeploymentOniPublishingConfig(): Partial<OniPublishingConfigData> | undefined {
  const defaults = typeof sails === 'undefined' ? undefined : sails.config?.brandingConfigurationDefaults;
  const oni = defaults != null && typeof defaults === 'object'
    ? (defaults as unknown as BrandConfigRecord).oniPublishing
    : undefined;
  return oni != null && typeof oni === 'object' ? oni : undefined;
}

function getAppConfigurationForBrand(brandName: string): BrandConfigRecord | undefined {
  const appConfigService =
    typeof AppConfigService === 'undefined'
      ? undefined
      : (AppConfigService as unknown as {
          getAppConfigurationForBrand?: (name: string) => unknown;
        });
  const fromService = appConfigService?.getAppConfigurationForBrand?.(brandName);
  if (fromService != null && typeof fromService === 'object') {
    return fromService as BrandConfigRecord;
  }
  const fromBrandingAware = sails.config?.brandingAware?.(brandName);
  if (fromBrandingAware != null && typeof fromBrandingAware === 'object') {
    return fromBrandingAware as unknown as BrandConfigRecord;
  }
  const defaults = sails.config?.brandingConfigurationDefaults;
  if (defaults != null && typeof defaults === 'object') {
    return defaults as unknown as BrandConfigRecord;
  }
  return undefined;
}

export function getBrandName(record?: OniRecordModel): string {
  const rawBrand = resolveBrandId(record);
  const brandingService = typeof BrandingService === 'undefined' ? undefined : BrandingService;
  if (brandingService == null) {
    return rawBrand;
  }
  const brandById =
    typeof brandingService.getBrandById === 'function' ? brandingService.getBrandById(rawBrand) : undefined;
  if (brandById?.name != null && String(brandById.name).trim() !== '') {
    return String(brandById.name);
  }
  const brandByName = typeof brandingService.getBrand === 'function' ? brandingService.getBrand(rawBrand) : undefined;
  if (brandByName != null) {
    const resolvedName = String((brandByName as { name?: unknown }).name ?? '').trim();
    return resolvedName === '' ? rawBrand : resolvedName;
  }
  sails.log.warn(`OniService - unable to resolve brand id or name '${rawBrand}'; using default branding config lookup`);
  return rawBrand;
}

export function getBrand(record?: OniRecordModel): BrandingModel {
  const brandName = getBrandName(record);
  const brand = BrandingService.getBrand(brandName);
  if (brand == null) {
    throw new Error(`Cannot resolve Oni publishing brand '${brandName}'`);
  }
  return brand;
}

export function resolveOniPublishingConfig(record?: OniRecordModel): ResolvedOniPublishingConfigData | null {
  return resolveOwned({
    configuration: getAppConfigurationForBrand,
    deployment: getDeploymentOniPublishingConfig(),
    appUrl: typeof sails === 'undefined' ? undefined : sails.config?.appUrl,
    brandById: id => typeof BrandingService === 'undefined' ? undefined : BrandingService.getBrandById?.(id),
    brandByName: name => typeof BrandingService === 'undefined' ? undefined : BrandingService.getBrand?.(name),
    warn: message => { if (typeof BrandingService !== 'undefined') sails.log.warn(message); },
  }, record);
}
