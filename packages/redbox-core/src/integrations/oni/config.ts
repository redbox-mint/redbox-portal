import _ from 'lodash';
import {
  OniPublishing,
  type OniPublishingConfigData,
  type OniPublishingSiteConfig,
} from '../../configmodels/OniPublishing';
import { BrandingModel } from '../../model/storage/BrandingModel';
import { RBValidationError } from '../../model/RBValidationError';
import type { OniRecordModel, ResolvedOniPublishingConfigData } from '../../services/oni-v2/types';

const APP_CONFIG_PRESENT_KEYS_SYMBOL = Symbol.for('redbox.appConfig.presentKeys');
type BrandConfigRecord = {
  oniPublishing?: Partial<OniPublishingConfigData>;
  [APP_CONFIG_PRESENT_KEYS_SYMBOL]?: ReadonlySet<string>;
};

function parseOptionalBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes') return true;
    if (trimmed === 'false' || trimmed === '0' || trimmed === 'no') return false;
  }
  return fallback;
}

function parsePositiveNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

function resolveAppUrl(value?: string): string {
  const raw = value?.trim();
  return (raw || 'http://localhost:1500').replace(/\/+$/, '');
}

function defaultSitePublicPath(siteName: string): string {
  return siteName === 'public' ? '/publication' : `/${siteName}`;
}

function stripBlankDeploymentStrings(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.trim() === '' ? undefined : value;
  }
  if (Array.isArray(value)) {
    return _.cloneDeep(value);
  }
  if (value == null || typeof value !== 'object') {
    return value;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const cleaned = stripBlankDeploymentStrings(entry);
    if (cleaned !== undefined) {
      result[key] = cleaned;
    }
  }
  return result;
}

function mergeOniPublishingConfig(
  url?: string,
  deploymentConfig?: Partial<OniPublishingConfigData>,
  defaultBrandConfig?: Partial<OniPublishingConfigData>,
  brandConfig?: Partial<OniPublishingConfigData>
): ResolvedOniPublishingConfigData {
  // Blank strings in deployment/env overrides (e.g. exported empty sails_brandingConfigurationDefaults__oniPublishing__* vars)
  // are treated as unset everywhere in the deployment layer, including nested custom sites.
  const sanitizedDeployment = (stripBlankDeploymentStrings(deploymentConfig ?? {}) ?? {}) as Partial<OniPublishingConfigData>;
  const withDeployment = _.mergeWith(
    new OniPublishing(),
    sanitizedDeployment,
    (_targetValue, sourceValue) => {
      if (Array.isArray(sourceValue)) return sourceValue;
      return undefined;
    }
  );

  // Brand AppConfig overrides (default brand and secondary brand) may deliberately clear
  // optional strings such as htmlPreviewFilename, datapubFilename, or adminToken.
  const merged = _.mergeWith(
    withDeployment,
    _.cloneDeep(defaultBrandConfig ?? {}),
    _.cloneDeep(brandConfig ?? {}),
    (_targetValue, sourceValue) => {
      if (Array.isArray(sourceValue)) return sourceValue;
      return undefined;
    }
  ) as ResolvedOniPublishingConfigData;

  merged.enabled = parseOptionalBoolean(merged.enabled, true);
  merged.rootCollection.enableDatasetToUseDefaultLicense = parseOptionalBoolean(
    merged.rootCollection.enableDatasetToUseDefaultLicense,
    true
  );
  merged.selection.allowUnclassified = parseOptionalBoolean(merged.selection.allowUnclassified, false);
  if (merged.metadata.writeLegacyJsonld !== undefined) {
    merged.metadata.writeLegacyJsonld = parseOptionalBoolean(merged.metadata.writeLegacyJsonld, false);
  }
  const appUrl = resolveAppUrl(url);
  for (const [siteName, site] of Object.entries(merged.sites ?? {})) {
    if (site == null || typeof site !== 'object') continue;
    site.enabled = parseOptionalBoolean(site.enabled, true);
    site.useCleanUrl = parseOptionalBoolean(site.useCleanUrl, false);
    if (site.trailingSlash !== undefined) {
      site.trailingSlash = parseOptionalBoolean(site.trailingSlash, false);
    }
    const trimmedUrl = typeof site.publicUrl === 'string' ? site.publicUrl.trim() : '';
    if (trimmedUrl === '') {
      site.publicUrl = `${appUrl}${defaultSitePublicPath(siteName)}`;
    } else if (trimmedUrl.startsWith('/') && !trimmedUrl.startsWith('//')) {
      site.publicUrl = `${appUrl}${trimmedUrl}`;
    } else {
      site.publicUrl = trimmedUrl;
    }
    if (site.ingestion != null && typeof site.ingestion === 'object') {
      site.ingestion.enabled = parseOptionalBoolean(site.ingestion.enabled, false);
      // Built-in sites inherit their apiUrl from OniPublishing; a custom site without one fails validation.
      site.ingestion.apiUrl = typeof site.ingestion.apiUrl === 'string' ? site.ingestion.apiUrl.trim() : '';
      site.ingestion.adminToken = typeof site.ingestion.adminToken === 'string'
        ? site.ingestion.adminToken
        : '';
      site.ingestion.forceReindex = parseOptionalBoolean(site.ingestion.forceReindex, false);
      site.ingestion.pollIntervalMs = parsePositiveNumber(site.ingestion.pollIntervalMs, 500);
      site.ingestion.timeoutMs = parsePositiveNumber(site.ingestion.timeoutMs, 120_000);
    }
  }
  return merged;
}

function hasStoredAppConfigKey(config: BrandConfigRecord | undefined, key: string): boolean {
  const presentKeys = config?.[APP_CONFIG_PRESENT_KEYS_SYMBOL];
  return presentKeys instanceof Set ? presentKeys.has(key) : true;
}

export function resolveBrandId(record?: OniRecordModel): string {
  const raw = String(record?.metaMetadata?.brandId ?? record?.branding ?? '').trim();
  return raw === '' ? 'default' : raw;
}

export interface OniConfigurationInput {
  appUrl?: string;
  deployment?: Partial<OniPublishingConfigData>;
  configuration(name: string): BrandConfigRecord | undefined;
  brandById(value: string): BrandingModel | undefined;
  brandByName(value: string): BrandingModel | undefined;
  warn(message: string): void;
}
export function getBrandName(input: OniConfigurationInput, record?: OniRecordModel): string {
  const raw = resolveBrandId(record);
  const byId = input.brandById(raw);
  if (byId?.name != null && String(byId.name).trim() !== '') return String(byId.name);
  const byName = input.brandByName(raw);
  if (byName) return String(byName.name ?? '').trim() || raw;
  input.warn('OniService - unable to resolve publishing brand; using the configured lookup');
  return raw;
}
export function getBrand(input: OniConfigurationInput, record?: OniRecordModel): BrandingModel {
  const brand = input.brandByName(getBrandName(input, record));
  if (!brand) throw new Error('Cannot resolve Oni publishing brand');
  return brand;
}

export function resolveOniPublishingConfig(input: OniConfigurationInput, record?: OniRecordModel): ResolvedOniPublishingConfigData | null {
  const brandName = getBrandName(input, record);
  const deploymentRawConfig = input.deployment;
  const defaultAppConfig = input.configuration('default');
  const brandAppConfig = brandName === 'default' ? undefined : input.configuration(brandName);
  const defaultCandidate =
    defaultAppConfig != null && hasStoredAppConfigKey(defaultAppConfig, 'oniPublishing')
      ? defaultAppConfig.oniPublishing
      : undefined;
  const defaultRawConfig =
    defaultCandidate != null && typeof defaultCandidate === 'object' && defaultCandidate !== deploymentRawConfig
      ? defaultCandidate
      : undefined;
  const brandCandidate =
    brandAppConfig != null && hasStoredAppConfigKey(brandAppConfig, 'oniPublishing')
      ? brandAppConfig.oniPublishing
      : undefined;
  const brandRawConfig =
    brandCandidate != null && typeof brandCandidate === 'object' && brandCandidate !== deploymentRawConfig
      ? brandCandidate
      : undefined;
  if (
    deploymentRawConfig == null &&
    defaultRawConfig == null &&
    brandRawConfig == null
  ) {
    throw new Error(
      `Cannot resolve Oni publishing config for brand '${brandName}': oniPublishing app-config is missing`
    );
  }

  const resolved = mergeOniPublishingConfig(input.appUrl, deploymentRawConfig, defaultRawConfig, brandRawConfig);
  if (resolved.enabled !== true) {
    return null;
  }
  return resolved;
}

export function getRequestedOniSiteName(
  config: ResolvedOniPublishingConfigData,
  options: Record<string, unknown> = {}
): string {
  return String(options.site ?? config.defaultSite ?? '').trim();
}

export function resolveOniSite(
  config: ResolvedOniPublishingConfigData,
  options: Record<string, unknown> = {}
): { siteName: string; site: OniPublishingSiteConfig } {
  const requestedSite = getRequestedOniSiteName(config, options);
  if (requestedSite === '') {
    throw new RBValidationError({
      message: 'Cannot resolve Oni publishing site: options.site and oniPublishing.defaultSite are both empty',
      displayErrors: [
        {
          code: 'oni-site-missing',
          title: 'Oni publishing site is not configured',
          detail: 'Cannot resolve Oni publishing site: options.site and oniPublishing.defaultSite are both empty',
        },
      ],
    });
  }
  const site = config.sites[requestedSite];
  if (site == null) {
    throw new RBValidationError({
      message: `Unknown Oni publishing site '${requestedSite}'`,
      displayErrors: [
        {
          code: 'oni-site-unknown',
          title: 'Unknown Oni publishing site',
          detail: `Unknown Oni publishing site '${requestedSite}'`,
          meta: { site: requestedSite },
        },
      ],
    });
  }
  if (site.enabled !== true) {
    throw new RBValidationError({
      message: `Oni publishing site '${requestedSite}' is disabled`,
      displayErrors: [
        {
          code: 'oni-site-disabled',
          title: 'Oni publishing site is disabled',
          detail: `Oni publishing site '${requestedSite}' is disabled`,
          meta: { site: requestedSite },
        },
      ],
    });
  }
  return { siteName: requestedSite, site };
}
