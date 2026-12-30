import { createHash } from 'node:crypto';
import {
  translationImportMaxBytes,
  translationImportValues,
  translationTarget,
} from '../api-routes/groups/admin-translation.js';
import { currentRequestChronicle } from '../utilities/RequestChronicleContext.js';
import type { ConfigurationRepositories } from '../persistence/configuration/ConfigurationRepositories.js';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import _ from 'lodash';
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
import type { TranslationBundle as I18nBundleAttributes } from '../persistence/configuration/ConfigurationRepositories.js';
import type { TranslationEntry as I18nTranslationAttributes } from '../persistence/configuration/ConfigurationRepositories.js';
import { sanitizeTranslationHtml } from '../utilities/TranslationHtml.js';

export class TranslationImportError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export interface TranslationEntriesInput {
  readonly repository: Pick<ConfigurationRepositories, 'bundles' | 'translations'>;
  readonly log: ILogger;
  readonly localesDirectory: string;
  readonly namespaces?: readonly string[];
  readonly supportedLanguages?: readonly string[];
  readonly allowedClasses?: Record<string, string[]>;
  getBrand(name: string): BrandingModel | null;
  getBrandById(id: string): BrandingModel | null;
  reloadResources(brandId: string): void | Promise<void>;
}

/** Namespace delivery observations contain identifiers and outcomes, never translation content. */
export type NamespaceReadObservation =
  | { readonly kind: 'packaged'; readonly file: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'resolved'; readonly metadataRemoved: boolean };

export type Bundle = I18nBundleAttributes;
export type I18nData = Record<string, unknown>;
type TranslationContentFormat = 'plain' | 'html';
type MetaEntry = { category?: string; description?: string; contentFormat?: unknown };
type MetaMap = Record<string, MetaEntry>;
type BundleSetOptions = { splitToEntries?: boolean; overwriteEntries?: boolean };

export function isBundle(obj: unknown): obj is Bundle {
  return !!obj && typeof obj === 'object' && 'data' in obj && 'locale' in obj;
}

/**
 * I18nEntriesService: Manage i18next translations stored in DB.
 * - Per-key entries in I18nTranslation
 * - Whole-namespace bundles in I18nBundle
 */
export class I18nEntries {
  public constructor(private readonly input: TranslationEntriesInput) {}
  protected get logger(): ILogger {
    return this.input.log;
  }

  /** i18next HTTP-backend data: persisted bundle, composed entries, then packaged defaults. */
  public async getNamespace(
    brand: BrandingModel,
    locale: string,
    namespace = 'translation',
    observe?: (observation: NamespaceReadObservation) => void
  ): Promise<unknown | null> {
    const bundle = await this.getBundle(brand, locale, namespace);
    let data: unknown = bundle?.data;
    if (!bundle) {
      const entries = await this.listEntries(brand, locale, namespace);
      if (entries.length) data = this.composeNamespace(entries);
      else {
        // A decoded URL must never escape the configured, packaged defaults directory.
        if (!/^[A-Za-z0-9_-]+$/.test(locale) || !/^[A-Za-z0-9_-]+$/.test(namespace)) {
          observe?.({ kind: 'missing' });
          return null;
        }
        const { readFile } = await import('node:fs/promises');
        const { join } = await import('node:path');
        try {
          const file = join(this.input.localesDirectory, locale, namespace + '.json');
          const payload: unknown = JSON.parse(await readFile(file, 'utf8'));
          observe?.({ kind: 'packaged', file });
          return payload;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            observe?.({ kind: 'missing' });
            return null;
          }
          throw error;
        }
      }
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const result = { ...data } as Record<string, unknown>;
      delete result._meta;
      observe?.({ kind: 'resolved', metadataRemoved: Object.hasOwn(data, '_meta') });
      return result;
    }
    observe?.({ kind: 'resolved', metadataRemoved: false });
    return data ?? {};
  }

  public async listLanguages(
    brand: BrandingModel
  ): Promise<Array<{ code: string; displayName: string; enabled: boolean }>> {
    const bundles = await this.listBundles(brand);
    const codes = new Set(this.input.supportedLanguages ?? []);
    for (const bundle of bundles) if (bundle.locale) codes.add(bundle.locale);
    const byLocale = new Map(bundles.map(bundle => [bundle.locale, bundle]));
    const languages = await Promise.all(
      [...codes].map(async code => ({
        code,
        displayName: byLocale.get(code)?.displayName || (await this.getLanguageDisplayName(code)),
        enabled: byLocale.get(code)?.enabled !== false,
      }))
    );
    return languages.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  /**
   * Seed default i18n bundles into DB from language-defaults for the default brand.
   * - Only creates bundles if none exist (no overwrite).
   * @param languages Optional list of languages to bootstrap. If omitted, scans language-defaults.
   */
  public async bootstrap(languages?: string[]): Promise<void> {
    try {
      const fs = await import('node:fs');
      const path = await import('node:path');

      // Discover supported languages by scanning language-defaults directory
      const localesDir = this.input.localesDirectory;
      const supported: string[] = [];
      const namespaces: string[] = (this.input.namespaces ? [...this.input.namespaces] : undefined) || ['translation'];

      if (languages && languages.length > 0) {
        supported.push(...languages);
      } else {
        if (fs.existsSync(localesDir)) {
          const entries = fs.readdirSync(localesDir, { withFileTypes: true });
          supported.push(
            ...entries
              .filter(d => d.isDirectory())
              .filter(d => namespaces.some(ns => fs.existsSync(path.join(localesDir, d.name, `${ns}.json`))))
              .map(d => d.name)
          );
        }

        // Fallback to config if no directories found
        if (supported.length === 0) {
          supported.push(
            ...((this.input.supportedLanguages ? [...this.input.supportedLanguages] : undefined) || ['en'])
          );
        }
      }

      // Default brand
      const defaultBrand: BrandingModel | null = this.input.getBrand('default');
      if (!defaultBrand) {
        this.logger.warn('Default brand not found, skipping seeding');
        return;
      }

      for (const lng of supported) {
        for (const ns of namespaces) {
          try {
            const filePath = path.join(localesDir, lng, `${ns}.json`);
            if (!fs.existsSync(filePath)) {
              continue; // nothing to seed/sync for this pair
            }

            const json = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const existing = await this.getBundle(defaultBrand, lng, ns);
            if (!existing) {
              // First-time seed: create bundle and split to entries (no overwrite)
              await this.setBundle(defaultBrand, lng, ns, json, undefined, {
                splitToEntries: true,
                overwriteEntries: false,
              });
              this.logger.debug(`Seeded bundle ${defaultBrand.id}:${lng}:${ns}`);
            } else {
              const existingFlat = this.flatten(existing.data || {});
              const defaultFlatAll = this.flatten(json);
              const defaultFlat: I18nData = {};
              let hasMissingDefaults = false;

              for (const key of Object.keys(defaultFlatAll)) {
                if (key === '_meta' || key.startsWith('_meta.')) continue;
                defaultFlat[key] = defaultFlatAll[key];
                if (!Object.prototype.hasOwnProperty.call(existingFlat, key)) {
                  hasMissingDefaults = true;
                }
              }

              if (!hasMissingDefaults) {
                this.logger.debug(`No default key changes for ${defaultBrand.id}:${lng}:${ns}`);
                continue;
              }

              const { _meta, ...stored } = existing.data;
              const mergedData = this.unflatten({ ...defaultFlat, ...this.flatten(stored) });
              if (_meta || json._meta) mergedData._meta = _.defaultsDeep({}, _meta, json._meta);
              const updatedBundle = await this.input.repository.bundles.reviseBundle(String(existing.id), {
                data: mergedData,
              });
              const bundleToSync = updatedBundle || { ...existing, data: mergedData };
              const createdCount = await this.addMissingDefaultEntriesFromBundle(bundleToSync, json);

              this.logger.debug(
                `Merged defaults and added ${createdCount} entries for ${defaultBrand.id}:${lng}:${ns}`
              );
            }
          } catch {
            this.logger.debug('Skipping seed/sync for', lng, ns, 'due to error:');
          }
        }
      }
    } catch {
      this.logger.warn('I18nEntriesService.bootstrap failed:');
    }
  }

  // Basic flatten utility for dot-notation keys that fits the pattern required for i18next entries
  private flatten(obj: I18nData | null | undefined, prefix = '', out: I18nData = {}): I18nData {
    const safeObj: I18nData = obj ?? {};
    for (const key of Object.keys(safeObj)) {
      const value = safeObj[key];
      const newKey = prefix ? `${prefix}.${key}` : key;
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        this.flatten(value as I18nData, newKey, out);
      } else {
        out[newKey] = value;
      }
    }
    return out;
  }

  // i18next accepts flat dotted keys as well as nested objects. Keep a whole
  // root flat when nesting it would overwrite a value that is also a prefix.
  private unflatten(flatObj: I18nData): I18nData {
    const result: I18nData = {};
    const keys = Object.keys(flatObj || {}).filter(
      key => !key.split('.').some(part => ['__proto__', 'constructor', 'prototype'].includes(part))
    );
    const keySet = new Set(keys);
    const flatRoots = new Set<string>();
    for (const key of keys) {
      const parts = key.split('.');
      for (let i = 1; i < parts.length; i++) {
        if (keySet.has(parts.slice(0, i).join('.'))) flatRoots.add(parts[0]);
      }
    }
    for (const key of keys) {
      const parts = key.split('.');
      if (flatRoots.has(parts[0])) {
        result[key] = flatObj[key];
        continue;
      }
      let cursor = result;
      for (const part of parts.slice(0, -1)) {
        if (!Object.hasOwn(cursor, part)) cursor[part] = {};
        cursor = cursor[part] as I18nData;
      }
      cursor[parts[parts.length - 1]] = flatObj[key];
    }
    return result;
  }

  private setNested(obj: I18nData, dottedKey: string, value: unknown): void {
    if (!obj || dottedKey.split('.').some(part => ['__proto__', 'constructor', 'prototype'].includes(part))) return;
    const { _meta, ...values } = obj;
    const flat = this.flatten(values);
    flat[dottedKey] = value;
    const data = this.unflatten(flat);
    Object.keys(obj).forEach(key => delete obj[key]);
    Object.assign(obj, data);
    if (_meta !== undefined) obj._meta = _meta;
  }

  private removeNested(obj: I18nData, dottedKey: string): void {
    if (!obj || dottedKey.split('.').some(part => ['__proto__', 'constructor', 'prototype'].includes(part))) return;
    const { _meta, ...values } = obj;
    const flat = this.flatten(values);
    delete flat[dottedKey];
    const data = this.unflatten(flat);
    Object.keys(obj).forEach(key => delete obj[key]);
    Object.assign(obj, data);
    if (_meta !== undefined) obj._meta = _meta;
  }

  /** Effective installation defaults: English keys, then locale-specific values. */
  public async defaultValues(locale: string, namespace: string): Promise<Record<string, string>> {
    if (!translationTarget.safeParse({ locale, namespace }).success) throw new Error('Invalid translation target');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const values: Record<string, string> = {};
    for (const code of new Set(['en', locale])) {
      let data: I18nData;
      try {
        data = JSON.parse(await fs.readFile(path.join(this.input.localesDirectory, code, `${namespace}.json`), 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      for (const [key, value] of Object.entries(this.flatten(data))) {
        if (!key.startsWith('_meta.') && key !== '_meta' && typeof value === 'string') values[key] = value;
      }
    }
    return values;
  }

  private editorRows(data: I18nData, defaults: Record<string, string>, entries: I18nTranslationAttributes[] = []) {
    const values = this.flatten(data);
    const metadata = new Map(entries.map(entry => [entry.key, entry]));
    return Array.from(new Set([...Object.keys(defaults), ...Object.keys(values)]))
      .filter(key => key !== '_meta' && !key.startsWith('_meta.'))
      .sort()
      .map(key => {
        const value = typeof values[key] === 'string' ? (values[key] as string) : '';
        const hasDefault = Object.prototype.hasOwnProperty.call(defaults, key);
        const provenance =
          hasDefault && !value.trim() ? 'missing' : hasDefault && value === defaults[key] ? 'default' : 'override';
        const entry = metadata.get(key);
        return {
          key,
          value,
          category: entry?.category ?? undefined,
          description: entry?.description ?? undefined,
          contentFormat: entry?.contentFormat ?? undefined,
          provenance,
          hasDefault,
        };
      });
  }

  public async editorEntries(branding: BrandingModel, locale: string, namespace: string) {
    const bundle = await this.getBundle(branding, locale, namespace);
    if (!bundle) return null;
    const defaults = await this.defaultValues(locale, namespace);
    const entries = await this.listEntries(branding, locale, namespace);
    return this.editorRows(bundle.data || {}, defaults, entries);
  }

  public async languageSummaries(branding: BrandingModel) {
    const bundles = (await this.listBundles(branding)).filter(bundle => bundle.namespace === 'translation');
    const codes = new Set([...(this.input.supportedLanguages ?? []), ...bundles.map(bundle => bundle.locale)]);
    const result = [];
    const names = await this.loadLanguageNames();
    for (const code of codes) {
      const bundle = bundles.find(b => b.locale === code);
      const rows = this.editorRows(bundle?.data || {}, await this.defaultValues(code, 'translation'));
      result.push({
        code,
        displayName: bundle?.displayName || names[code] || code,
        enabled: bundle?.enabled !== false,
        translated: rows.filter(row => row.value.trim().length > 0).length,
        total: rows.length,
      });
    }
    return result.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  public async revertEntry(branding: BrandingModel, locale: string, namespace: string, key: string) {
    const bundle = await this.getBundle(branding, locale, namespace);
    if (!bundle) return null;
    const defaults = await this.defaultValues(locale, namespace);
    if (!Object.prototype.hasOwnProperty.call(defaults, key)) return null;
    // Keep stored content-format metadata and its existing sanitization rules.
    const meta = bundle.data._meta as MetaMap | undefined;
    const entry = await this.getEntry(branding, locale, namespace, key);
    const contentFormat =
      entry?.contentFormat ?? meta?.[key]?.contentFormat ?? (await this.loadCentralizedMeta())[key]?.contentFormat;
    return this.setEntry(branding, locale, namespace, key, defaults[key], {
      bundleId: bundle.id,
      contentFormat,
      strictBundleSync: true,
    });
  }

  public async exportBundle(branding: BrandingModel, locale: string, namespace: string, overridesOnly = false) {
    const bundle = await this.getBundle(branding, locale, namespace);
    if (!bundle) return null;
    const rows = this.editorRows(bundle.data || {}, await this.defaultValues(locale, namespace));
    const stored = this.flatten(bundle.data || {});
    return Object.fromEntries(
      rows
        .filter(row => typeof stored[row.key] === 'string' && (!overridesOnly || row.provenance === 'override'))
        .map(row => [row.key, row.value])
    );
  }

  private importError(message: string, status = 400): never {
    throw new TranslationImportError(message, status);
  }

  private async importPlan(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    json: string,
    keepUnknown: boolean
  ) {
    if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > translationImportMaxBytes) {
      this.importError('Import exceeds 2 MiB', 413);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch (_error) {
      this.importError('Invalid JSON');
    }
    const validated = translationImportValues.safeParse(parsed);
    if (!validated.success)
      this.importError('Expected a flat JSON object of string values with valid keys (maximum 10000 keys)');
    const bundle = await this.getBundle(branding, locale, namespace);
    if (!bundle) this.importError('Bundle not found', 404);
    const defaults = await this.defaultValues(locale, namespace);
    const stored = this.flatten(bundle.data || {});
    const entries = await this.listEntries(branding, locale, namespace);
    const metadata = new Map(entries.map(entry => [entry.key, entry]));
    const centralizedMeta = await this.loadCentralizedMeta();
    const fileMeta = (bundle.data?._meta as MetaMap) || {};
    const counts = { added: 0, changed: 0, unchanged: 0, unknown: 0, ignored: 0 };
    const items = Object.keys(validated.data)
      .sort()
      .map(key => {
        const hasStored = Object.prototype.hasOwnProperty.call(stored, key);
        const unknown = !hasStored && !Object.prototype.hasOwnProperty.call(defaults, key);
        if (unknown) counts.unknown++;
        const entry = metadata.get(key);
        const format =
          this.normalizeContentFormat(entry?.contentFormat) ??
          this.normalizeContentFormat(fileMeta[key]?.contentFormat ?? centralizedMeta[key]?.contentFormat);
        const after = this.sanitizeHtmlValue(validated.data[key], format) as string;
        const before = typeof stored[key] === 'string' ? (stored[key] as string) : null;
        const action =
          unknown && !keepUnknown ? 'ignored' : !hasStored ? 'added' : before === after ? 'unchanged' : 'changed';
        counts[action]++;
        return { key, before, after, action, format };
      });
    // This token binds the language, brand, input, unknown-key choice and the
    // exact values/defaults/formats used in the preview. No preview is persisted.
    const previewToken = createHash('sha256')
      .update(
        JSON.stringify([
          this.resolveBrandingId(branding),
          locale,
          namespace,
          bundle.id,
          bundle.data,
          defaults,
          json,
          keepUnknown,
          items,
        ])
      )
      .digest('hex');
    const sample = items
      .filter(item => item.action !== 'unchanged')
      .slice(0, 20)
      .map(({ key, before, after, action }) => ({ key, before, after, action }));
    return { counts, sample, previewToken, items, bundleId: String(bundle.id) };
  }

  public async previewImport(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    json: string,
    keepUnknown = false
  ) {
    const { counts, sample, previewToken } = await this.importPlan(branding, locale, namespace, json, keepUnknown);
    return { counts, sample, previewToken };
  }

  public async applyImport(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    json: string,
    keepUnknown: boolean,
    previewToken: string
  ) {
    const plan = await this.importPlan(branding, locale, namespace, json, keepUnknown);
    if (previewToken !== plan.previewToken) this.importError('Preview is stale; preview again', 409);
    const results: Array<{ key: string; status: string; message?: string }> = [];
    for (const item of plan.items) {
      if (item.action === 'ignored' || item.action === 'unchanged') {
        results.push({ key: item.key, status: item.action });
        continue;
      }
      try {
        const saved = await this.setEntry(branding, locale, namespace, item.key, item.after, {
          bundleId: plan.bundleId,
          contentFormat: item.format,
          noReload: true,
          strictBundleSync: true,
        });
        if (!saved) throw new Error('Entry not saved');
        results.push({ key: item.key, status: 'applied' });
      } catch (_error) {
        results.push({
          key: item.key,
          status: 'failed',
          message: 'Entry or bundle write failed; preview again before retrying',
        });
      }
    }
    await this.input.reloadResources(this.resolveBrandingId(branding));
    return {
      counts: plan.counts,
      results,
      applied: results.filter(item => item.status === 'applied').length,
      failed: results.filter(item => item.status === 'failed').length,
    };
  }

  public async updateDisplayName(branding: BrandingModel, locale: string, namespace: string, displayName: string) {
    // One metadata-only write: no entry reads, bundle sync or resource reload.
    const bundle = await this.input.repository.bundles.setDisplayName(
      this.resolveBrandingId(branding),
      locale,
      namespace,
      displayName
    );
    return bundle ? { locale: bundle.locale, namespace: bundle.namespace, displayName: bundle.displayName } : null;
  }

  private resolveBrandingId(
    branding: BrandingModel | string | { id?: string | number; _id?: string | number } | null | undefined
  ): string {
    if (!branding) return 'global';
    if (typeof branding === 'string') return branding;
    if (typeof branding === 'object' && branding !== null) {
      if ('id' in branding && branding.id != null) return String(branding.id);
      if ('_id' in branding && branding._id != null) return String(branding._id);
    }
    return String(branding);
  }

  private buildUid(branding: BrandingModel, locale: string, namespace: string, key: string): string {
    const brandingPart = this.resolveBrandingId(branding);
    const ns = namespace || 'translation';
    return `${brandingPart}:${locale}:${ns}:${key}`;
  }

  public async getEntry(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    key: string
  ): Promise<I18nTranslationAttributes | null> {
    const uid = this.buildUid(branding, locale, namespace, key);
    return await this.input.repository.translations.findByUid(uid);
  }

  public async setEntry(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    key: string,
    value: unknown,
    options?: {
      bundleId?: string;
      category?: string;
      contentFormat?: unknown;
      description?: string;
      noReload?: boolean;
      strictBundleSync?: boolean;
    }
  ): Promise<I18nTranslationAttributes | null> {
    const brandingId = this.resolveBrandingId(branding);
    const existing = await this.getEntry(branding, locale, namespace, key);
    const contentFormat = this.normalizeContentFormat(options?.contentFormat);
    const sanitizedValue = this.sanitizeHtmlValue(value, contentFormat ?? existing?.contentFormat);
    const updates: Partial<I18nTranslationAttributes> = {
      value: sanitizedValue,
      branding: brandingId,
      locale,
      namespace,
      key,
    };
    if (options?.bundleId) updates.bundle = options.bundleId;
    if (options?.category !== undefined) updates.category = options.category;
    if (options?.description !== undefined) updates.description = options.description;
    if (contentFormat !== undefined) updates.contentFormat = contentFormat;

    const saved = (
      existing
        ? await this.input.repository.translations.reviseEntry(String(existing.id), updates)
        : await this.input.repository.translations.createEntry(updates)
    ) as I18nTranslationAttributes | null;

    if (!saved && options?.strictBundleSync) throw new Error('Entry not saved');
    // Keep I18nBundle.data in sync for this branding/locale/namespace
    try {
      let bundle = await this.getBundle(branding, locale, namespace);
      if (options?.strictBundleSync && (!bundle || (options.bundleId && bundle.id !== options.bundleId)))
        throw new Error('Bundle no longer exists');
      if (!bundle) {
        // Create a minimal bundle containing this key
        const data = this.unflatten({ [key]: sanitizedValue });
        bundle = (await this.input.repository.bundles.createBundle({
          data,
          branding: brandingId,
          locale,
          namespace,
        })) as unknown as I18nBundleAttributes;
        // Backfill the entry's bundle relation if not set via options
        if (!options?.bundleId && saved?.id) {
          await this.input.repository.translations.reviseEntry(String(saved.id), { bundle: bundle.id });
        }
      } else {
        const data = bundle.data || {};
        this.setNested(data, key, sanitizedValue);
        const updated = await this.input.repository.bundles.reviseBundle(String(bundle.id), { data });
        if (options?.strictBundleSync && !updated) throw new Error('Bundle no longer exists');
      }
    } catch (error) {
      if (options?.strictBundleSync) throw error;
      this.logger.warn('Bundle sync failed for', brandingId, locale, namespace, key);
    }

    // Trigger i18next cache refresh (best-effort) unless suppressed (e.g., batch operations)
    if (!options?.noReload) {
      try {
        await this.input.reloadResources(brandingId);
      } catch {
        const chronicle = currentRequestChronicle();
        chronicle?.addInfo({ translationReloadFailed: true });
        chronicle?.addError(new Error('Translation resource reload failed'));
      }
    }
    return saved ?? null;
  }

  public async deleteEntry(branding: BrandingModel, locale: string, namespace: string, key: string): Promise<boolean> {
    const brandingId = this.resolveBrandingId(branding);
    const uid = this.buildUid(branding, locale, namespace, key);
    const deleted = await this.input.repository.translations.removeByUid(uid);
    // Keep bundle in sync by removing the key path if it exists
    if (deleted) {
      try {
        const bundle = await this.getBundle(branding, locale, namespace);
        if (bundle?.data) {
          this.removeNested(bundle.data, key);
          await this.input.repository.bundles.reviseBundle(String(bundle.id), { data: bundle.data });
        }
      } catch {
        this.logger.warn('Bundle sync (remove) failed for', brandingId, locale, namespace, key);
      }
    }
    return !!deleted;
  }

  public async listEntries(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    keyPrefix?: string
  ): Promise<I18nTranslationAttributes[]> {
    const brandingId = this.resolveBrandingId(branding);
    return (await this.input.repository.translations.listForLocale(
      brandingId,
      locale,
      namespace,
      keyPrefix,
      true
    )) as unknown as I18nTranslationAttributes[];
  }

  public async getBundle(
    branding: BrandingModel,
    locale: string,
    namespace: string
  ): Promise<I18nBundleAttributes | null> {
    const brandingId = this.resolveBrandingId(branding);
    const uid = `${brandingId}:${locale}:${namespace || 'translation'}`;
    return await this.input.repository.bundles.findByUid(uid);
  }

  public async listBundles(branding: BrandingModel): Promise<I18nBundleAttributes[]> {
    const brandingId = this.resolveBrandingId(branding);
    return (await this.input.repository.bundles.listForBrand(brandingId)) as unknown as I18nBundleAttributes[];
  }

  private async addMissingDefaultEntriesFromBundle(
    bundle: I18nBundleAttributes,
    defaultData: I18nData
  ): Promise<number> {
    const brandingId = this.resolveBrandingId(
      bundle.branding as BrandingModel | string | { id?: string | number; _id?: string | number }
    );
    const locale = bundle.locale ?? 'en';
    const namespace = bundle.namespace ?? 'translation';
    const bundleId = bundle.id != null ? String(bundle.id) : undefined;
    const centralizedMeta = await this.loadCentralizedMeta();
    const fileMeta: MetaMap =
      defaultData && typeof defaultData._meta === 'object' ? (defaultData._meta as MetaMap) : {};
    const meta = { ...centralizedMeta, ...fileMeta };
    const flatAll = this.flatten(defaultData || {});
    const flat: I18nData = {};

    Object.keys(flatAll).forEach(key => {
      if (key === '_meta' || key.startsWith('_meta.')) return;
      flat[key] = flatAll[key];
    });

    const existingEntries = (await this.input.repository.translations.listForLocale(
      brandingId,
      locale,
      namespace
    )) as unknown as I18nTranslationAttributes[];
    const existingKeys = new Set(existingEntries.map(entry => entry.key));
    const records: Partial<I18nTranslationAttributes>[] = [];

    for (const key of Object.keys(flat)) {
      if (existingKeys.has(key)) continue;

      let value = flat[key];
      if (value === null || value === undefined) {
        value = key;
      }

      const record: Partial<I18nTranslationAttributes> = {
        branding: brandingId,
        bundle: bundleId,
        key,
        locale,
        namespace,
        value,
      };

      if (meta[key]?.category !== undefined) record.category = meta[key].category;
      if (meta[key]?.description !== undefined) record.description = meta[key].description;

      const contentFormat = this.normalizeContentFormat(meta[key]?.contentFormat);
      if (contentFormat !== undefined) record.contentFormat = contentFormat;

      records.push(record);
    }

    if (records.length === 0) {
      return 0;
    }

    await this.input.repository.translations.addEntries(records);

    try {
      await this.input.reloadResources(brandingId);
    } catch {
      const chronicle = currentRequestChronicle();
      chronicle?.addInfo({ translationReloadFailed: true });
      chronicle?.addError(new Error('Translation resource reload failed'));
    }

    return records.length;
  }

  public async setBundle(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    data: I18nData,
    displayName?: string,
    options?: BundleSetOptions
  ): Promise<I18nBundleAttributes | null> {
    const brandingId = this.resolveBrandingId(branding);
    // Validate before writing the bundle, including imports that do not split to entries.
    const centralizedMeta = await this.loadCentralizedMeta();
    const fileMeta: MetaMap = data && typeof data._meta === 'object' ? (data._meta as MetaMap) : {};
    const meta = { ...centralizedMeta, ...fileMeta };
    const existingEntries = await this.listEntries(branding, locale, namespace);
    const entriesByKey = new Map(existingEntries.map(entry => [entry.key, entry]));
    const shouldSplitToEntries = options?.splitToEntries ?? true;
    const shouldOverwriteEntries = options?.overwriteEntries ?? true;
    data = _.cloneDeep(data);
    const sanitizeValues = (object: I18nData, prefix = ''): void => {
      for (const [part, value] of Object.entries(object)) {
        const key = prefix ? `${prefix}.${part}` : part;
        if (['__proto__', 'constructor', 'prototype'].includes(part)) {
          delete object[part];
          continue;
        }
        if (key === '_meta' || key.startsWith('_meta.')) continue;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          sanitizeValues(value as I18nData, key);
        } else {
          const format = this.resolveBundleContentFormat(
            entriesByKey.get(key),
            meta[key]?.contentFormat,
            shouldSplitToEntries && shouldOverwriteEntries
          );
          object[part] = this.sanitizeHtmlValue(value, format);
        }
      }
    };
    sanitizeValues(data);
    const sanitizedData = data;

    // Use provided display name or get default for the language
    const finalDisplayName = displayName || (await this.getLanguageDisplayName(locale));

    const existing = await this.getBundle(branding, locale, namespace);
    let bundle: I18nBundleAttributes | null;
    if (existing) {
      bundle = (await this.input.repository.bundles.reviseBundle(String(existing.id), {
        data: sanitizedData,
        branding: brandingId,
        locale,
        namespace,
        displayName: finalDisplayName,
      })) as I18nBundleAttributes | null;
    } else {
      bundle = (await this.input.repository.bundles.createBundle({
        data: sanitizedData,
        branding: brandingId,
        locale,
        namespace,
        displayName: finalDisplayName,
      })) as unknown as I18nBundleAttributes;
    }
    // Keep full-update behaviour by default, but allow bootstrap to seed without overwriting.
    try {
      if (bundle && shouldSplitToEntries) {
        await this.syncEntriesFromBundle(bundle, shouldOverwriteEntries);
      }
    } catch {
      this.logger.warn('Entry sync failed for', brandingId, locale, namespace);
    }
    // After full bundle update & sync, refresh translations
    try {
      await this.input.reloadResources(brandingId);
    } catch {
      const chronicle = currentRequestChronicle();
      chronicle?.addInfo({ translationReloadFailed: true });
      chronicle?.addError(new Error('Translation resource reload failed'));
    }
    return bundle ?? null;
  }

  public async updateBundleEnabled(
    branding: BrandingModel,
    locale: string,
    namespace: string,
    enabled: boolean
  ): Promise<I18nBundleAttributes> {
    const brandingId = this.resolveBrandingId(branding);

    const bundle = (await this.input.repository.bundles.setEnabled(
      brandingId,
      locale,
      namespace,
      enabled
    )) as I18nBundleAttributes | null;

    if (!bundle) {
      throw new Error(`Bundle not found for branding: ${brandingId}, locale: ${locale}, namespace: ${namespace}`);
    }

    return bundle;
  }

  public composeNamespace(entries: Array<{ key: string; value?: unknown }>): I18nData {
    const flat: I18nData = {};
    for (const e of entries) {
      flat[e.key] = e.value;
    }
    return this.unflatten(flat);
  }

  /**
   * Copy bundle values into translation entries and prune keys absent from the source.
   * Non-overwriting syncs retain custom entries and persist normalised bundle values
   * before inserting missing entries in a batch.
   */
  public async syncEntriesFromBundle(
    bundleOrId: I18nBundleAttributes | string | number,
    overwrite = false
  ): Promise<void> {
    const bundle = isBundle(bundleOrId) ? bundleOrId : await this.input.repository.bundles.findById(String(bundleOrId));
    if (!bundle) throw new Error('Bundle not found');

    const { branding, locale, namespace, id: bundleId } = bundle;
    const safeLocale = locale ?? 'en';
    const safeNamespace = namespace ?? 'translation';
    const brandingId = this.resolveBrandingId(
      branding as BrandingModel | string | { id?: string | number; _id?: string | number }
    );
    const data: I18nData = bundle.data || {};

    // Load centralized metadata
    const centralizedMeta = await this.loadCentralizedMeta();

    // Extract optional metadata map at root level: { [keyPath]: { category?, description? } }
    // File-specific _meta overrides centralized meta
    const fileMeta: MetaMap = data && typeof data._meta === 'object' ? (data._meta as MetaMap) : {};

    // Merge centralized meta with file-specific meta (file-specific takes precedence)
    const meta = { ...centralizedMeta, ...fileMeta };

    // Flatten the data then strip any _meta entries
    const flatAll = this.flatten(data || {});
    const flat: I18nData = {};
    Object.keys(flatAll).forEach(k => {
      if (k === '_meta' || k.startsWith('_meta.')) return; // skip meta keys
      flat[k] = flatAll[k];
    });
    const keys = Object.keys(flat);

    // Ensure we have a BrandingModel for downstream calls
    const brandingModel: BrandingModel =
      this.input.getBrandById(brandingId) || this.input.getBrand(brandingId) || ({ id: brandingId } as BrandingModel);

    // Track existing keys to detect removals
    const existingEntries = (await this.input.repository.translations.listForLocale(
      brandingId,
      safeLocale,
      safeNamespace
    )) as unknown as I18nTranslationAttributes[];
    const entriesByKey = new Map(existingEntries.map(entry => [entry.key, entry]));
    const existingKeysSet = new Set(entriesByKey.keys());
    const newEntries: Array<Partial<I18nTranslationAttributes> & { key: string }> = [];

    for (const key of keys) {
      let val: unknown = flat[key];
      existingKeysSet.delete(key); // still present
      const existing = overwrite
        ? await this.getEntry(brandingModel, safeLocale, safeNamespace, key)
        : entriesByKey.get(key);

      if (existing && !overwrite) continue;

      if (val === null || val === undefined) {
        val = key; // preserve intentional empty strings, but avoid nullish bundle values
      }
      if (!overwrite) {
        // Seed missing entries in one write, preserving existing translations.
        const contentFormat = this.resolveBundleContentFormat(existing, meta[key]?.contentFormat, false);
        const sanitizedValue = this.sanitizeHtmlValue(val, contentFormat);
        newEntries.push({
          branding: brandingId,
          bundle: bundleId != null ? String(bundleId) : undefined,
          key,
          locale: safeLocale,
          namespace: safeNamespace,
          value: sanitizedValue,
          category: meta[key]?.category,
          contentFormat,
          description: meta[key]?.description,
        });
        continue;
      }
      await this.setEntry(brandingModel, safeLocale, safeNamespace, key, val, {
        bundleId: bundleId != null ? String(bundleId) : undefined,
        category: meta?.[key]?.category,
        contentFormat: this.resolveBundleContentFormat(existing, meta?.[key]?.contentFormat, overwrite),
        description: meta?.[key]?.description,
        noReload: true,
      });
    }
    if (newEntries.length > 0) {
      // Public callers may supply a bundle-like object whose data or id differs
      // from storage. Merge only missing entries into the current stored bundle.
      let storedBundle = await this.getBundle(brandingModel, safeLocale, safeNamespace);
      const { _meta, ...stored } = storedBundle?.data ?? {};
      const merged = this.flatten(stored);
      for (const entry of newEntries) merged[entry.key] = entry.value;
      const mergedData = this.unflatten(merged);
      if (_meta !== undefined) mergedData._meta = _meta;
      // Persist normalisation first so a partially failed entry batch can be
      // retried without leaving unsafe HTML or nullish values in the bundle.
      if (!storedBundle) {
        storedBundle = await this.input.repository.bundles.createBundle({
          branding: brandingId,
          locale: safeLocale,
          namespace: safeNamespace,
          data: mergedData,
        });
      } else if (!_.isEqual(mergedData, storedBundle.data)) {
        await this.input.repository.bundles.reviseBundle(String(storedBundle.id), { data: mergedData });
      }
      for (const entry of newEntries) {
        entry.bundle = String(storedBundle.id);
      }
      await this.input.repository.translations.addEntries(newEntries);
    }
    for (const obsoleteKey of existingKeysSet) {
      try {
        await this.deleteEntry(brandingModel, safeLocale, safeNamespace, String(obsoleteKey));
      } catch {
        this.logger.warn('Failed to prune obsolete key', obsoleteKey);
      }
    }
    // Bulk operation complete; reload once
    try {
      await this.input.reloadResources(brandingId);
    } catch {
      const chronicle = currentRequestChronicle();
      chronicle?.addInfo({ translationReloadFailed: true });
      chronicle?.addError(new Error('Translation resource reload failed'));
    }
  }

  private resolveBundleContentFormat(
    existing: I18nTranslationAttributes | null | undefined,
    metadataFormat: unknown,
    overwrite: boolean
  ): TranslationContentFormat | undefined {
    // Bundle-only imports and non-overwriting syncs retain entry metadata. Defaults must not
    // bypass HTML validation (or rewrite literal plain text) when that format stays unchanged.
    const storedFormat = this.normalizeContentFormat(existing?.contentFormat);
    return existing && !overwrite ? storedFormat : (this.normalizeContentFormat(metadataFormat) ?? storedFormat);
  }

  private sanitizeHtmlValue(value: unknown, format?: TranslationContentFormat | null): unknown {
    if (format !== 'html' || typeof value !== 'string') return value;
    return sanitizeTranslationHtml(value, this.input.allowedClasses);
  }

  private normalizeContentFormat(value: unknown): TranslationContentFormat | undefined {
    return value === 'html' || value === 'plain' ? value : undefined;
  }

  /**
   * Load centralized metadata from language-defaults/meta.json.
   * This metadata provides additional context and information about
   * the translation keys and their usage, and is only used for
   * bootstrapping default values into the database.
   *
   * The file itself is fairly large, so instead of storing it in
   * `configuration.[...]` for the lifetime of the app, it is read
   * directly from disk at the time it is needed.
   *
   * See README for more details on how this file is used.
   */
  public async loadCentralizedMeta(): Promise<MetaMap> {
    try {
      const fs = await import('node:fs');
      const path = await import('node:path');

      const metaPath = path.join(this.input.localesDirectory, 'meta.json');
      if (fs.existsSync(metaPath)) {
        const metaContent = fs.readFileSync(metaPath, 'utf8');
        return JSON.parse(metaContent) as MetaMap;
      }
      return {};
    } catch {
      this.logger.warn('Error loading meta.json:');
      return {};
    }
  }

  /**
   * Load language display names from language-defaults/language-names.json
   */
  public async loadLanguageNames(): Promise<Record<string, string>> {
    try {
      const fs = await import('node:fs');
      const path = await import('node:path');

      const namesPath = path.join(this.input.localesDirectory, 'language-names.json');
      if (fs.existsSync(namesPath)) {
        const namesContent = fs.readFileSync(namesPath, 'utf8');
        return JSON.parse(namesContent) as Record<string, string>;
      }
      return {};
    } catch {
      this.logger.warn('Error loading language-names.json:');
      return {};
    }
  }

  /**
   * Get display name for a language locale
   */
  public async getLanguageDisplayName(locale: string): Promise<string> {
    const languageNames = await this.loadLanguageNames();
    return languageNames[locale] || locale; // fallback to locale code if name not found
  }
}
