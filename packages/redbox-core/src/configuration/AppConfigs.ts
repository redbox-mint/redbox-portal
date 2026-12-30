import { normalizeAuthorizedRule } from '../utilities/AuthorizedEmailAccess.js';
import { testIntegrationConnection } from '../integrations/IntegrationConnectionTest.js';
import {
  integrationKeySchema,
  type IntegrationConnectionResult,
  type IntegrationKey,
} from '../api-routes/groups/appconfig.js';
import type { ConfigurationRepositories } from '../persistence/configuration/ConfigurationRepositories.js';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import _ from 'lodash';
import { AppConfigAlreadyExistsError } from './brand.js';
import { siemSecretPaths, existingSiemSecretPath } from '../services/siem/SiemConfigSecrets.js';
// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { AppConfiguration as AppConfigAttributes } from '../persistence/configuration/ConfigurationRepositories.js';
import type { ConfigModelRegistry, ConfigModelInfo } from './ConfigModelRegistry.js';
import type { BrandingConfigurationDefaultsConfig } from '../config/brandingConfigurationDefaults.config.js';
import { RESERVED_DASHBOARD_APP_CONFIG_KEYS } from './dashboardKeys.js';
import { validateIntegrationConfig } from '../configmodels/IntegrationConfigValidation.js';
import type { AuthorizedDomainsEmails } from '../configmodels/AuthorizedDomainsEmails.js';
import { AppConfigSecrets, isAppConfigSecretReference, type AppConfigBundleLease } from './AppConfigSecrets.js';
import { appConfigSecrets } from '../config/appConfigSecrets.config.js';

export const APP_CONFIG_SECRET_MASK = '__REDACTED__';
export const APP_CONFIG_SECRET_CLEAR = '__CLEAR_SECRET__';

type AppConfigData = Record<string, unknown>;
type AppConfigRecordLike = AppConfigAttributes & Record<string, unknown>;
const APP_CONFIG_PRESENT_KEYS_SYMBOL = Symbol.for('redbox.appConfig.presentKeys');

export interface AppConfigsInput {
  readonly repository: ConfigurationRepositories;
  readonly models: Pick<ConfigModelRegistry, 'getConfigKeys' | 'getModelInfo' | 'register'>;
  readonly config: {
    readonly brandingConfigurationDefaults?: BrandingConfigurationDefaultsConfig;
    readonly appConfigSecrets?: Partial<import('../config/appConfigSecrets.config.js').AppConfigSecretsConfig>;
  };
  readonly log: ILogger;
  availableBrands(): readonly string[];
  getBrand(name: string): BrandingModel;
}

/**
 * AppConfig related functions...
 *
 *
 */
export class AppConfigs {
  public constructor(private readonly input: AppConfigsInput) {}
  protected get logger(): ILogger {
    return this.input.log;
  }
  public initialize(): Promise<void> {
    return this.bootstrap();
  }
  public async close(): Promise<void> {
    this.secretStore?.close();
    this.brandingAppConfigMap = {};
  }

  brandingAppConfigMap: Record<
    string,
    BrandingConfigurationDefaultsConfig & { authorizedDomainsEmails?: AuthorizedDomainsEmails }
  > = {};
  private secretStore?: AppConfigSecrets;
  private configWriteGates = new Map<string, Promise<void>>();

  public bootstrap = (): Promise<void> => {
    this.brandingAppConfigMap = {};
    return this.bootstrapAsync();
  };

  private async bootstrapAsync() {
    const availableBrandings = this.input.availableBrands();
    for (const availableBranding of availableBrandings) {
      const branding: BrandingModel = this.input.getBrand(availableBranding);
      const appConfigObject = await this.loadAppConfigurationModel(branding.id);
      this.brandingAppConfigMap[availableBranding] = appConfigObject as BrandingConfigurationDefaultsConfig & {
        authorizedDomainsEmails?: AuthorizedDomainsEmails;
      };
    }
  }

  private prepareBrandingCache(
    branding: BrandingModel,
    configKey: string,
    hydrated: AppConfigData,
    fallback?: BrandingConfigurationDefaultsConfig
  ): BrandingConfigurationDefaultsConfig & { authorizedDomainsEmails?: AuthorizedDomainsEmails } {
    const current = this.brandingAppConfigMap[branding.name] ?? fallback;
    const next: Record<string, unknown> = { ...(current ?? this.createDefaultConfiguration()) };
    next[configKey] = hydrated;
    const presentKeys: Set<string> = Reflect.get(current ?? {}, APP_CONFIG_PRESENT_KEYS_SYMBOL) ?? new Set<string>();
    Object.defineProperty(next, APP_CONFIG_PRESENT_KEYS_SYMBOL, {
      value: new Set([...presentKeys, configKey]),
      enumerable: false,
      configurable: true,
    });
    return next as unknown as BrandingConfigurationDefaultsConfig & {
      authorizedDomainsEmails?: AuthorizedDomainsEmails;
    };
  }

  /** Expand only own properties; wildcard matches one literal key, including punctuation. */
  private getSecretPaths(configKey: string, data: unknown, forWrite = false): string[][] {
    const paths: string[][] = [];
    const unsafe = new Set(['__proto__', 'prototype', 'constructor']);
    if (configKey === 'siem') {
      return siemSecretPaths(data).filter(path => {
        if (forWrite && path.some(key => unsafe.has(key))) throw new Error('Unsafe AppConfig secret field key');
        return _.has(data, path);
      });
    }
    const visit = (value: unknown, parts: string[], path: string[]) => {
      if (parts.length === 0) {
        paths.push(path);
        return;
      }
      if (typeof value !== 'object' || value === null) return;
      const [part, ...rest] = parts;
      const keys = part === '*' ? Object.keys(value) : [part];
      for (const key of keys) {
        if (forWrite && unsafe.has(key)) throw new Error('Unsafe AppConfig secret field key');
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          visit(Reflect.get(value, key), rest, [...path, key]);
        }
      }
    };
    for (const field of this.getSecretFields(configKey)) visit(data, field.split('.'), []);
    return paths;
  }

  private setExistingSecretPath(data: object, path: string[], value: unknown): void {
    let parent: object = data;
    for (const key of path.slice(0, -1)) {
      if (!Object.prototype.hasOwnProperty.call(parent, key)) return;
      const next: unknown = Reflect.get(parent, key);
      if (typeof next !== 'object' || next === null) return;
      parent = next;
    }
    const key = path[path.length - 1];
    if (key !== undefined && Object.prototype.hasOwnProperty.call(parent, key)) {
      Object.defineProperty(parent, key, { value, writable: true, enumerable: true, configurable: true });
    }
  }

  private getSecretFields(configKey: string): string[] {
    // The AI models editor owns this key. Keep it out of generic configuration forms and defaults.
    if (configKey === 'generationProviderSecrets') return ['keys.*'];
    const fields = this.input.models.getModelInfo(configKey)?.secretFields ?? [];
    return configKey === 'siem' ? fields.filter(path => !path.includes('.headers.')) : fields;
  }

  private getSecretStore(): AppConfigSecrets {
    return (this.secretStore ??= new AppConfigSecrets(
      { ...appConfigSecrets, ...this.input.config.appConfigSecrets },
      { leases: () => this.input.repository.secretLeases, log: this.input.log }
    ));
  }

  private async hydrateSecretFields(
    configKey: string,
    configData: AppConfigData | null | undefined
  ): Promise<AppConfigData | null | undefined> {
    if (configData == null) return configData;
    const hydrated = _.cloneDeep(configData);
    for (const field of this.getSecretPaths(configKey, hydrated)) {
      const value: unknown = _.get(hydrated, field);
      if (isAppConfigSecretReference(value)) {
        this.setExistingSecretPath(hydrated, field, await this.getSecretStore().resolve(value));
      }
    }
    return hydrated;
  }

  private async storeSecretFields(
    brandId: string,
    configKey: string,
    incoming: AppConfigData,
    existing?: unknown,
    lease?: AppConfigBundleLease
  ): Promise<AppConfigData> {
    const provider = this.input.config.appConfigSecrets?.provider ?? 'database';
    if (provider !== 'database' && provider !== 'aws-secrets-manager') {
      throw new Error('Unsupported appConfigSecrets.provider');
    }
    const layout = this.input.config.appConfigSecrets?.layout ?? 'per-field';
    if (layout !== 'per-field' && layout !== 'brand-json') throw new Error('Unsupported appConfigSecrets.layout');
    const bundle = provider === 'aws-secrets-manager' && layout === 'brand-json';
    const changes = new Map<string, string | null>();
    const bundledFields: Array<{ field: string[]; key: string }> = [];
    // References are backend-owned. Forms submit only values, masks, or clear markers.
    const incomingSecretPaths = this.getSecretPaths(configKey, incoming, true);
    const existingSecretPaths = this.getSecretPaths(configKey, existing);
    for (const field of incomingSecretPaths) {
      const value: unknown = _.get(incoming, field);
      if (value != null && typeof value !== 'string') {
        throw new Error(`AppConfig secret field '${field.join('.')}' must be a string`);
      }
    }
    const hasBundledReferences = existingSecretPaths.some(field => {
      const value: unknown = _.get(existing, field);
      return isAppConfigSecretReference(value) && value.$appConfigSecret.key !== undefined;
    });
    if ((bundle && (incomingSecretPaths.length > 0 || existingSecretPaths.length > 0)) || hasBundledReferences) {
      await this.getSecretStore().synchronizeBundle(brandId, 'save', lease);
    }
    const stored = this.mergeSecretFields(configKey, incoming, existing) as AppConfigData;
    for (const field of this.getSecretPaths(configKey, stored, true)) {
      const value: unknown = _.get(stored, field);
      if (isAppConfigSecretReference(value)) {
        if (bundle && value.$appConfigSecret.key === undefined) {
          const key = JSON.stringify([configKey, ...field]);
          changes.set(key, await this.getSecretStore().resolve(value));
          bundledFields.push({ field, key });
        }
        continue;
      }
      if (!this.shouldMaskSecretValue(value)) continue;
      const previous: unknown = _.get(existing, field);
      // Bundled plaintext comparisons run under the distributed lease in
      // storeBundle, so a stale local value cannot suppress a requested change.
      if (isAppConfigSecretReference(previous) && !(bundle && previous.$appConfigSecret.key !== undefined)) {
        let previousValue: string | undefined;
        try {
          previousValue = await this.getSecretStore().resolve(previous);
        } catch (error) {
          // An explicit replacement can recover from a deleted/inaccessible old secret.
          // Database mode must never turn an AWS reference into plaintext.
          if (provider !== 'aws-secrets-manager') throw error;
        }
        if (value === previousValue && (!bundle || previous.$appConfigSecret.key !== undefined)) {
          _.set(stored, field, previous);
          continue;
        }
      }
      if (provider === 'aws-secrets-manager') {
        if (bundle) {
          const key = JSON.stringify([configKey, ...field]);
          changes.set(key, String(value));
          bundledFields.push({ field, key });
        } else {
          _.set(
            stored,
            field,
            await this.getSecretStore().store(brandId, configKey, JSON.stringify(field), String(value))
          );
        }
      } else if (isAppConfigSecretReference(_.get(existing, field))) {
        throw new Error('Enable AWS Secrets Manager to replace an externally stored AppConfig secret');
      }
    }
    if (bundle) {
      // Remove cleared/omitted bundled fields without rewriting any other configuration key.
      for (const field of this.getSecretPaths(configKey, existing)) {
        const previous: unknown = _.get(existing, field);
        if (
          isAppConfigSecretReference(previous) &&
          previous.$appConfigSecret.key !== undefined &&
          !this.shouldMaskSecretValue(_.get(stored, field))
        ) {
          changes.set(previous.$appConfigSecret.key, null);
        }
      }
      if (changes.size > 0) {
        const arn = await this.getSecretStore().storeBundle(brandId, changes, lease);
        if (bundledFields.length > 0 && !arn) throw new Error('AWS Secrets Manager did not return a bundle ARN');
        for (const { field, key } of bundledFields) {
          _.set(stored, field, { $appConfigSecret: { provider: 'aws-secrets-manager', arn: arn!, key } });
        }
      }
    }
    return stored;
  }

  private isMaskedSecretPlaceholder(value: unknown): boolean {
    return typeof value === 'string' && value === APP_CONFIG_SECRET_MASK;
  }

  private shouldMaskSecretValue(value: unknown): boolean {
    if (typeof value === 'string') {
      return value.trim() !== '';
    }
    return value != null;
  }

  private maskSecretFields<T>(configKey: string, configData: T): T {
    const secretFields = this.getSecretFields(configKey);
    if ((secretFields.length === 0 && configKey !== 'siem') || configData == null) {
      return configData;
    }
    const masked = _.cloneDeep(configData);
    this.getSecretPaths(configKey, masked).forEach((fieldPath: string[]) => {
      if (_.has(masked, fieldPath) && this.shouldMaskSecretValue(_.get(masked, fieldPath))) {
        this.setExistingSecretPath(masked as object, fieldPath, APP_CONFIG_SECRET_MASK);
      }
    });
    return masked;
  }

  private mergeSecretFields(configKey: string, incomingConfig: unknown, existingConfig?: unknown): unknown {
    const secretFields = this.getSecretFields(configKey);
    if ((secretFields.length === 0 && configKey !== 'siem') || incomingConfig == null) {
      return incomingConfig;
    }

    const merged = _.cloneDeep(incomingConfig);
    this.getSecretPaths(configKey, merged, true).forEach((fieldPath: string[]) => {
      const incomingValue = _.get(merged, fieldPath);
      if (this.isMaskedSecretPlaceholder(incomingValue)) {
        // A SIEM destination ID cannot authorize moving credentials to a different target.
        const existingPath =
          configKey === 'siem' ? existingSiemSecretPath(merged, existingConfig, fieldPath) : fieldPath;
        if (existingPath && _.has(existingConfig, existingPath)) {
          _.set(merged, fieldPath, _.get(existingConfig, existingPath));
        } else {
          _.unset(merged, fieldPath);
        }
      } else if (incomingValue === APP_CONFIG_SECRET_CLEAR) {
        _.unset(merged, fieldPath);
      }
    });
    return merged;
  }

  private prepareConfigModelForForm(configKey: string, model: unknown): object {
    const formAdapter = this.input.models.getModelInfo(configKey)?.formAdapter?.toForm;
    const transformed = typeof formAdapter === 'function' ? formAdapter(_.cloneDeep(model)) : _.cloneDeep(model);
    return transformed as object;
  }

  private prepareConfigModelForSave(configKey: string, model: unknown): AppConfigData {
    const formAdapter = this.input.models.getModelInfo(configKey)?.formAdapter?.fromForm;
    const transformed = typeof formAdapter === 'function' ? formAdapter(_.cloneDeep(model)) : _.cloneDeep(model);
    if (configKey === 'authorizedDomainsEmails') {
      if (!transformed || typeof transformed !== 'object' || Array.isArray(transformed)) {
        throw Object.assign(new Error('Invalid authorized domains and emails configuration'), { status: 400 });
      }
      for (const key of ['domainsAaf', 'emailsAaf', 'domainsOidc', 'emailsOidc']) {
        const rules = (transformed as AppConfigData)[key];
        if (rules === undefined) continue;
        if (!Array.isArray(rules) || rules.some(rule => typeof rule !== 'string')) {
          throw Object.assign(new Error('Authorized rules must be lists of strings'), { status: 400 });
        }
        (transformed as AppConfigData)[key] = [
          ...new Set(rules.map(rule => normalizeAuthorizedRule(rule, key.startsWith('domains')))),
        ];
      }
    }
    return transformed as AppConfigData;
  }

  public getAppConfigurationForBrand(
    brandName: string
  ): BrandingConfigurationDefaultsConfig & { authorizedDomainsEmails?: AuthorizedDomainsEmails } {
    return _.get(
      this.brandingAppConfigMap,
      brandName,
      this.input.config.brandingConfigurationDefaults == undefined
        ? {}
        : this.input.config.brandingConfigurationDefaults
    ) as BrandingConfigurationDefaultsConfig & { authorizedDomainsEmails?: AuthorizedDomainsEmails };
  }

  /** Safe admin view; backend consumers continue to use the hydrated cache. */
  public getMaskedAppConfigurationForBrand(brandName: string, configKey?: string): unknown {
    const configuration = this.getAppConfigurationForBrand(brandName);
    const masked = _.cloneDeep(configuration) as unknown as Record<string, unknown>;
    for (const key of new Set([...this.input.models.getConfigKeys(), ...Object.keys(masked)])) {
      if (_.has(masked, key)) _.set(masked, key, this.maskSecretFields(key, _.get(masked, key)));
    }
    return configKey ? _.get(masked, configKey, null) : masked;
  }

  public getAllConfigurationForBrand = (brandId: string): Promise<AppConfigAttributes[]> => {
    return this.input.repository.appConfigs.listForBrand(brandId) as unknown as Promise<AppConfigAttributes[]>;
  };

  private getConfigRecordTimestamp(record: AppConfigRecordLike | undefined): number {
    const updatedAt = Date.parse(String(record?.updatedAt ?? ''));
    if (!Number.isNaN(updatedAt)) {
      return updatedAt;
    }
    const createdAt = Date.parse(String(record?.createdAt ?? ''));
    if (!Number.isNaN(createdAt)) {
      return createdAt;
    }
    return 0;
  }

  private chooseLatestConfigRecord(records: AppConfigAttributes[]): AppConfigAttributes | undefined {
    return records.reduce<AppConfigAttributes | undefined>((latest, current) => {
      if (latest == null) {
        return current;
      }
      return this.getConfigRecordTimestamp(current as AppConfigRecordLike) >=
        this.getConfigRecordTimestamp(latest as AppConfigRecordLike)
        ? current
        : latest;
    }, undefined);
  }

  private reduceToLatestConfigRecords(records: AppConfigAttributes[]): AppConfigAttributes[] {
    const latestByKey = new Map<string, AppConfigAttributes>();

    for (const record of records) {
      const key = String(record.configKey ?? '');
      const currentLatest = latestByKey.get(key);
      if (currentLatest == null) {
        latestByKey.set(key, record);
        continue;
      }
      if (
        this.getConfigRecordTimestamp(record as AppConfigRecordLike) >=
        this.getConfigRecordTimestamp(currentLatest as AppConfigRecordLike)
      ) {
        latestByKey.set(key, record);
      }
    }

    return Array.from(latestByKey.values());
  }

  private async findLatestConfigRecord(brandId: string, configKey: string): Promise<AppConfigAttributes | undefined> {
    const records = await (this.input.repository.appConfigs.listForBrand(brandId, configKey) as unknown as Promise<
      AppConfigAttributes[]
    >);
    if (records.length > 1) {
      this.input.log.warn(
        `Multiple appconfig records found for branding '${brandId}' and key '${configKey}'. Using the most recently updated record.`
      );
    }
    return this.chooseLatestConfigRecord(records);
  }

  private createDefaultConfiguration(): Record<string, unknown> {
    const appConfiguration: Record<string, unknown> = {};
    const modelNames = this.input.models.getConfigKeys();
    for (const modelName of modelNames) {
      const modelInfo = this.input.models.getModelInfo(modelName);
      if (!modelInfo) {
        continue;
      }
      const modelClass = modelInfo.class;
      const defaultModel = new modelClass();
      _.set(appConfiguration, modelName, defaultModel);
    }

    // grab any default branding configuration we're overriding in config
    _.merge(appConfiguration, this.input.config.brandingConfigurationDefaults);

    return appConfiguration;
  }

  public async loadAppConfigurationModel(
    brandId: string
  ): Promise<BrandingConfigurationDefaultsConfig & { authorizedDomainsEmails?: AuthorizedDomainsEmails }> {
    const appConfiguration = this.createDefaultConfiguration();
    const appConfigItems: AppConfigAttributes[] = await this.getAllConfigurationForBrand(brandId);
    const latestAppConfigItems = this.reduceToLatestConfigRecords(appConfigItems).filter(item => {
      // Provider credentials are resolved on demand and never joined to the brand's page configuration.
      if (item.configKey === 'generationProviderSecrets') return false;
      if (this.isSafeConfigKey(item.configKey)) return true;
      this.input.log.warn(
        `Skipping legacy AppConfig row with an unsafe configuration key for branding '${brandId}'. Review hook filenames and migrate the row explicitly.`
      );
      return false;
    });
    if (this.reduceToLatestConfigRecords(appConfigItems).length !== appConfigItems.length) {
      this.input.log.warn(
        `Duplicate appconfig records detected for branding '${brandId}'. Using the most recently updated record for each config key.`
      );
    }
    // An explicit reload refreshes each distinct ARN once; all fields in a brand
    // bundle share that request. Routine reads and saves reuse the resolved values.
    const references = new Set<string>();
    let hasBundledReferences = false;
    for (const item of latestAppConfigItems) {
      for (const field of this.getSecretPaths(item.configKey, item.configData)) {
        const value: unknown = _.get(item.configData, field);
        if (isAppConfigSecretReference(value)) {
          references.add(value.$appConfigSecret.arn);
          hasBundledReferences ||= value.$appConfigSecret.key !== undefined;
        }
      }
    }
    for (const arn of references) this.secretStore?.invalidate(arn);
    if (hasBundledReferences) await this.getSecretStore().synchronizeBundle(brandId, 'load');
    for (const appConfigItem of latestAppConfigItems) {
      _.set(
        appConfiguration,
        appConfigItem.configKey,
        await this.hydrateSecretFields(appConfigItem.configKey, appConfigItem.configData)
      );
    }
    Object.defineProperty(appConfiguration, APP_CONFIG_PRESENT_KEYS_SYMBOL, {
      value: new Set(latestAppConfigItems.map(item => item.configKey)),
      enumerable: false,
      configurable: true,
    });
    return appConfiguration as unknown as BrandingConfigurationDefaultsConfig & {
      authorizedDomainsEmails?: AuthorizedDomainsEmails;
    };
  }

  public async getAppConfigByBrandAndKey(brandId: string, configKey: string): Promise<unknown> {
    this.assertSafeConfigKey(configKey);
    const dbConfig = await this.findLatestConfigRecord(brandId, configKey);

    // If no config exists in the DB return the default settings
    if (dbConfig != null) {
      return this.maskSecretFields(configKey, dbConfig.configData);
    }

    let config = _.get(this.input.config.brandingConfigurationDefaults, configKey, {});
    if (_.isEmpty(config)) {
      const modelInfo: ConfigModelInfo | undefined = this.input.models.getModelInfo(configKey);
      if (modelInfo == null) {
        throw Error(`No config found for config key ${configKey}`);
      }
      const modelClass = modelInfo.class;
      config = new modelClass();
    }
    return this.maskSecretFields(configKey, config);
  }

  public async hasConfigOverride(brandId: string, configKey: string): Promise<boolean> {
    return (await this.findLatestConfigRecord(brandId, configKey)) != null;
  }

  private readonly connectionAttempts = new Map<string, number>();
  /** Delete only this brand's override, including legacy duplicate rows. */
  public async resetConfig(branding: BrandingModel, configKey: string): Promise<{ reset: boolean }> {
    this.assertWritableConfigKey(configKey);
    if (!this.input.models.getModelInfo(configKey)) {
      throw Object.assign(new Error('Unknown app config'), { status: 400 });
    }
    return this.withConfigWriteLock(String(branding.id), configKey, async (existing, lease) => {
      const defaults = _.get(this.createDefaultConfiguration(), [configKey]) as AppConfigData;
      const hydrated = await this.hydrateSecretFields(configKey, defaults);
      if (lease) await this.getSecretStore().checkBundleSave(lease);
      await this.input.repository.appConfigs.removeForBrandAndKey(String(branding.id), configKey);
      // Publish after persistence; rebase so concurrent writes to other keys survive.
      const next = this.prepareBrandingCache(branding, configKey, hydrated!);
      const presentKeys: Set<string> = Reflect.get(next, APP_CONFIG_PRESENT_KEYS_SYMBOL);
      presentKeys.delete(configKey);
      this.brandingAppConfigMap[branding.name] = next;
      return { reset: existing != null };
    });
  }

  /** Tests only the hydrated runtime config shown in the form, without changing its cache or storage. */
  public async testConnection(
    brandName: string,
    userId: string,
    key: IntegrationKey,
    draft: Record<string, unknown> = {}
  ): Promise<{ result: IntegrationConnectionResult; retryAfter?: number }> {
    const started = Date.now();
    if (!integrationKeySchema.safeParse(key).success || !userId || !brandName)
      throw new Error('Invalid connection test scope');
    // Bound idle entries, and reserve synchronously before any asynchronous work.
    for (const [scope, at] of this.connectionAttempts) if (started - at >= 5000) this.connectionAttempts.delete(scope);
    const scope = JSON.stringify([brandName, userId]);
    const previous = this.connectionAttempts.get(scope);
    if (previous !== undefined)
      return {
        retryAfter: Math.max(1, Math.ceil((5000 - (started - previous)) / 1000)),
        result: {
          ok: false,
          status: 'misconfigured',
          latencyMs: 0,
          message: 'Please wait five seconds between connection tests.',
        },
      };
    this.connectionAttempts.set(scope, started);
    const info = this.input.models.getModelInfo(key)!;
    const ctor = info.class as { new (): object };
    const saved = _.get(this.getAppConfigurationForBrand(brandName), [key], new ctor());
    const merged = _.mergeWith({}, saved, draft, (_value, source) =>
      Array.isArray(source) ? _.cloneDeep(source) : undefined
    );
    for (const path of this.getSecretPaths(key, merged, true)) {
      const value = _.get(merged, path);
      if (value != null && typeof value !== 'string')
        return {
          result: {
            ok: false,
            status: 'misconfigured',
            latencyMs: Date.now() - started,
            message: 'Secret fields must contain text values.',
          },
        };
      // Blank inputs in the editor mean keep the current stored secret.
      if (value === '' || value === APP_CONFIG_SECRET_MASK) _.set(merged, path, _.get(saved, path));
      if (value === APP_CONFIG_SECRET_CLEAR) _.unset(merged, path);
    }
    return { result: await testIntegrationConnection(key, merged) };
  }

  /** Remove this brand's stored override and immediately reload its defaults. */
  public async resetConfigOverride(branding: BrandingModel, configKey: string): Promise<unknown> {
    this.assertWritableConfigKey(configKey);
    await this.input.repository.appConfigs.removeForBrandAndKey(String(branding.id), configKey);
    this.brandingAppConfigMap[branding.name] = await this.loadAppConfigurationModel(String(branding.id));
    return this.getAppConfigByBrandAndKey(branding.id, configKey);
  }

  /**
   * Retired dashboard keys cannot be written through generic configuration
   * operations: independent dashboard settings are revision-checked and live in
   * the DashboardConfiguration model. The migration reads legacy rows directly.
   */
  private isSafeConfigKey(configKey: string): boolean {
    return (
      typeof configKey === 'string' &&
      configKey.length > 0 &&
      !/[.[\]]/.test(configKey) &&
      !['__proto__', 'prototype', 'constructor'].includes(configKey)
    );
  }

  private assertSafeConfigKey(configKey: string): void {
    if (!this.isSafeConfigKey(configKey)) throw new Error('AppConfig key must be a single safe configuration name');
  }

  private assertWritableConfigKey(configKey: string): void {
    this.assertSafeConfigKey(configKey);
    if (configKey === 'generationProviderSecrets')
      throw Object.assign(new Error('Provider keys must be managed through AI models.'), { status: 403 });
    if (RESERVED_DASHBOARD_APP_CONFIG_KEYS.includes(configKey)) {
      const error = new Error(
        `Config key "${configKey}" is retired. Dashboard settings are managed through the dashboard configuration editor or /api/dashboard-config.`
      ) as Error & { status: number; code: string };
      error.status = 410;
      error.code = 'legacy-operation-retired';
      throw error;
    }
  }

  /** Order persistence/cache publication per key, or per brand for shared JSON bundles. */
  private async withConfigWriteLock<T>(
    brandId: string,
    configKey: string,
    write: (existing: AppConfigAttributes | undefined, lease?: AppConfigBundleLease) => Promise<T>
  ): Promise<T> {
    const bundle =
      this.input.config.appConfigSecrets?.provider === 'aws-secrets-manager' &&
      this.input.config.appConfigSecrets.layout === 'brand-json';
    const key = JSON.stringify([brandId, bundle ? null : configKey]);
    const previous = this.configWriteGates.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    this.configWriteGates.set(key, gate);
    await previous;
    try {
      const readAndWrite = async (lease: AppConfigBundleLease) =>
        write(await this.findLatestConfigRecord(brandId, configKey), lease);
      // Acquire before reading the row, including saves that omit/clear every
      // secret: another node may be adding one to this same key right now.
      if (bundle && this.getSecretFields(configKey).length > 0) {
        return await this.getSecretStore().withBundleSave(brandId, readAndWrite);
      }
      // Existing bundle references still require coordination after a layout
      // or provider change. Re-read the row inside the lease in write().
      const existing = await this.findLatestConfigRecord(brandId, configKey);
      if (this.getSecretFields(configKey).length > 0) {
        if (
          this.getSecretPaths(configKey, existing?.configData).some(field => {
            const value: unknown = _.get(existing?.configData, field);
            return isAppConfigSecretReference(value) && value.$appConfigSecret.key !== undefined;
          })
        )
          return await this.getSecretStore().withBundleSave(brandId, readAndWrite);
      }
      return await write(existing);
    } finally {
      release();
      if (this.configWriteGates.get(key) === gate) this.configWriteGates.delete(key);
    }
  }

  /** Workers may execute in another process. Resolve the current brand's key from durable storage. */
  public async getGenerationProviderKey(brandId: string, key: string): Promise<string> {
    const configKey = 'generationProviderSecrets';
    const row = await this.findLatestConfigRecord(brandId, configKey);
    const keys = row?.configData?.keys;
    if (!keys || typeof keys !== 'object' || !Object.hasOwn(keys, key)) return '';
    const value: unknown = Reflect.get(keys, key);
    if (isAppConfigSecretReference(value)) return this.getSecretStore().resolve(value);
    return typeof value === 'string' ? value : '';
  }

  public async setGenerationProviderKey(brandId: string, key: string, value: string): Promise<void> {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key) || ['constructor', 'prototype'].includes(key))
      throw new Error('Invalid provider key');
    const configKey = 'generationProviderSecrets';
    await this.withConfigWriteLock(brandId, configKey, async (existing, lease) => {
      const incoming = this.maskSecretFields(configKey, existing?.configData ?? { keys: {} }) as {
        keys: Record<string, string>;
      };
      incoming.keys ??= {};
      incoming.keys[key] = value || APP_CONFIG_SECRET_CLEAR;
      const stored = await this.storeSecretFields(brandId, configKey, incoming, existing?.configData, lease);
      if (lease) await this.getSecretStore().checkBundleSave(lease);
      if (existing) await this.input.repository.appConfigs.replaceForBrandAndKey(brandId, configKey, stored);
      else
        await this.input.repository.appConfigs.createConfiguration({
          branding: brandId,
          configKey,
          configData: stored,
        });
    });
  }

  public async createOrUpdateConfig(
    branding: BrandingModel,
    configKey: string,
    configData: AppConfigData
  ): Promise<unknown> {
    this.assertWritableConfigKey(configKey);
    validateIntegrationConfig(configKey, configData);
    return this.withConfigWriteLock(String(branding.id), configKey, async (dbConfig, lease) => {
      const preparedConfigData = this.prepareConfigModelForSave(configKey, configData);
      const mergedConfigData = await this.storeSecretFields(
        String(branding.id),
        configKey,
        preparedConfigData,
        dbConfig?.configData ??
          (configKey === 'siem'
            ? _.get(this.getAppConfigurationForBrand(branding.name), 'siem')
            : _.get(this.createDefaultConfiguration(), [configKey])),
        lease
      );

      const hydrated = await this.hydrateSecretFields(configKey, mergedConfigData);
      const nextCache = this.prepareBrandingCache(branding, configKey, hydrated!);
      if (lease) await this.getSecretStore().checkBundleSave(lease);
      // Hydrate and prepare defaults before persistence; cache publication needs no AWS reads.
      let record;
      if (dbConfig == null) {
        record = await this.input.repository.appConfigs.createConfiguration({
          branding: branding.id,
          configKey: configKey,
          configData: mergedConfigData,
        });
      } else {
        record = await this.input.repository.appConfigs.replaceForBrandAndKey(
          String(branding.id),
          configKey,
          mergedConfigData
        );
      }

      // Rebase on the current cache in case a different key was saved while the DB write awaited.
      this.brandingAppConfigMap[branding.name] = this.prepareBrandingCache(branding, configKey, hydrated!, nextCache);
      return this.maskSecretFields(configKey, (record as unknown as AppConfigAttributes).configData);
    });
  }

  public async createConfig(brandName: string, configKey: string, configData: AppConfigData): Promise<unknown> {
    this.assertWritableConfigKey(configKey);
    validateIntegrationConfig(configKey, configData);
    const branding: BrandingModel = this.input.getBrand(brandName);
    return this.withConfigWriteLock(String(branding.id), configKey, async (dbConfig, lease) => {
      const preparedConfigData = this.prepareConfigModelForSave(configKey, configData);

      // Create if no config exists
      if (dbConfig == null) {
        const stored = await this.storeSecretFields(
          String(branding.id),
          configKey,
          preparedConfigData,
          configKey === 'siem'
            ? _.get(this.getAppConfigurationForBrand(branding.name), 'siem')
            : _.get(this.createDefaultConfiguration(), [configKey]),
          lease
        );
        const hydrated = await this.hydrateSecretFields(configKey, stored);
        const nextCache = this.prepareBrandingCache(branding, configKey, hydrated!);
        if (lease) await this.getSecretStore().checkBundleSave(lease);
        const createdRecord = await this.input.repository.appConfigs.createConfiguration({
          branding: branding.id,
          configKey,
          configData: stored,
        });
        this.brandingAppConfigMap[branding.name] = this.prepareBrandingCache(branding, configKey, hydrated!, nextCache);
        return this.maskSecretFields(configKey, (createdRecord as unknown as AppConfigAttributes).configData);
      }

      throw new AppConfigAlreadyExistsError(configKey, brandName);
    });
  }

  public async getAppConfigForm(
    branding: BrandingModel,
    configForm: string
  ): Promise<{
    model: object;
    schema: unknown;
    fieldOrder: string[];
    title?: string;
    descriptionKey?: string;
    secretFields: string[];
    sections?: ConfigModelInfo['sections'];
    requiresSetup?: boolean;
    hasOverride: boolean;
  }> {
    const appConfig = this.getAppConfigurationForBrand(branding.name);

    const modelDefinition: ConfigModelInfo | undefined = this.input.models.getModelInfo(configForm);
    if (!modelDefinition) {
      throw new Error(`Config model not found for form ${configForm}`);
    }
    const modelCtor = modelDefinition.class;
    const model = _.get(appConfig, configForm, new modelCtor()) as object;
    const properties = (modelDefinition.schema as { properties?: Record<string, unknown> })?.properties ?? {};
    const configured = modelCtor.getFieldOrder?.() ?? [];
    const fieldOrder = [...new Set([...configured, ...Object.keys(properties)])].filter(key =>
      Object.hasOwn(properties, key)
    );
    const preparedModel = this.prepareConfigModelForForm(configForm, model);
    const configData = {
      model: this.maskSecretFields(configForm, preparedModel),
      schema: modelDefinition.schema,
      fieldOrder,
      title: modelDefinition.title,
      descriptionKey: modelDefinition.descriptionKey,
      secretFields: modelDefinition.secretFields ?? [],
      sections: modelDefinition.sections,
      requiresSetup: modelDefinition.requiresSetup,
      hasOverride: await this.hasConfigOverride(String(branding.id), configForm),
    };
    return configData;
  }

  /** Register a model and its static JSON Schema for the branding administration form. */
  public registerConfigModel(info: ConfigModelInfo & { key: string }): void {
    const { key } = info;
    this.input.models.register(key, info);
    // ensure existing branding app configs get a default instance if not present
    if (this.brandingAppConfigMap) {
      try {
        const defaultInstance = new info.class();
        Object.keys(this.brandingAppConfigMap).forEach(brandName => {
          const brandConfig = this.brandingAppConfigMap[brandName] || {};
          if (_.get(brandConfig, key) === undefined) {
            _.set(brandConfig, key, defaultInstance);
          }
          this.brandingAppConfigMap[brandName] = brandConfig;
        });
      } catch {
        this.input.log.warn(`registerConfigModel: could not instantiate default for ${key}.`);
      }
    }
  }
}
