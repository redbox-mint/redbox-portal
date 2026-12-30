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

import { Injectable, Inject, InjectionToken, Optional } from '@angular/core';
import { Subject, firstValueFrom, map } from 'rxjs';
import { APP_BASE_HREF } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { get as _get, isEmpty as _isEmpty, isUndefined as _isUndefined, merge as _merge, set as _set } from 'lodash-es';

import { Service } from './service.interface';
import { HttpClientService } from './httpClient.service';
import { isLikelyNaturalLanguage } from '@researchdatabox/sails-ng-common/runtime';
import HttpApi from 'i18next-http-backend';
import LanguageDetector from 'i18next-browser-languagedetector';
import { ConfigService } from './config.service';
import { UtilityService } from './utility.service';
import { LoggerService } from './logger.service';

import { InitOptions, TOptions, createInstance, i18n } from 'i18next';

export type ITranslationOptions = Omit<TOptions, 'context'> & { context?: string };
type TranslationResult = ReturnType<i18n['t']>;
export const PORTAL_I18N_TEST_OPTIONS = new InjectionToken<InitOptions>('PORTAL_I18N_TEST_OPTIONS');

/**
 * Translation related functions. Uses i18next library to support translation source for both frontend and backend.
 *
 * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
 *
 *
 */
@Injectable()
export class TranslationService extends HttpClientService implements Service {
  protected override config: any;
  protected subjects: any;
  protected translatorReady: boolean = false;
  private initPromise?: Promise<this>;
  public loadPath: string = '';
  public ts: any;
  protected i18NextOpts: any;
  private requestOptions: any = null as any;
  private readonly i18NextService: i18n;
  private readonly translationChanges = new Subject<void>();
  public readonly translationChanges$ = this.translationChanges.asObservable();
  protected i18NextOptsDefault = {
    load: 'languageOnly',
    supportedLngs: ['en'],
    fallbackLng: 'en',
    debug: true,
    returnEmptyString: true,
    // Angular escapes text and attribute bindings; escaping here would display
    // HTML entities for interpolated labels, URLs and dates.
    interpolation: { escapeValue: false },
    // Legacy ReDBox keys often include ":" (e.g. "@dmpt-foaf:fundedBy_foaf:Agent"),
    // so ":" cannot be treated as an i18next namespace separator.
    nsSeparator: false,
    ns: ['translation'],
    // lang detection plugin options
    detection: {
      // order and from where user language should be detected
      order: ['cookie'],
      // keys or params to lookup language from
      lookupCookie: 'lng',
      // cache user language on
      caches: ['cookie'],
      // optional expire and domain for set cookie
      cookieMinutes: 10080, // 7 days
      // cookieDomain: I18NEXT_LANG_COOKIE_DOMAIN
    },
  };

  private readonly translationKeyValueCache: Map<string, TranslationResult> = new Map();

  private buildTranslationCacheKey(...parts: unknown[]): string {
    return JSON.stringify(parts.map(part => this.serializeTranslationCacheKeyPart(part)));
  }

  private serializeTranslationCacheKeyPart(value: unknown, seen: WeakSet<object> = new WeakSet<object>()): string {
    if (value === null) {
      return 'null';
    }

    if (value === undefined) {
      return 'undefined';
    }

    if (Array.isArray(value)) {
      if (seen.has(value)) {
        return 'array:[circular]';
      }

      seen.add(value);
      const items = value.map(item => this.serializeTranslationCacheKeyPart(item, seen));
      seen.delete(value);

      return `array:[${items.join(',')}]`;
    }

    if (typeof value === 'object') {
      const objectValue = value as Record<string, unknown>;
      if (seen.has(objectValue)) {
        return 'object:[circular]';
      }

      seen.add(objectValue);
      const entries = Object.keys(objectValue)
        .sort()
        .map(key => `${key}:${this.serializeTranslationCacheKeyPart(objectValue[key], seen)}`);
      seen.delete(objectValue);

      return `object:{${entries.join(',')}}`;
    }

    return `${typeof value}:${String(value)}`;
  }

  constructor(
    @Inject(HttpClient) protected override http: HttpClient,
    @Inject(APP_BASE_HREF) public override rootContext: string,
    @Inject(UtilityService) protected override utilService: UtilityService,
    @Inject(ConfigService) protected override configService: ConfigService,
    @Inject(LoggerService) private loggerService: LoggerService,
    @Optional() @Inject(PORTAL_I18N_TEST_OPTIONS) private testingOptions?: InitOptions
  ) {
    super(http, rootContext, utilService, configService);
    this.subjects = {};
    this.subjects['init'] = new Subject<any>();
    this.ts = new Date().getTime();
    this.i18NextService = createInstance();
    // default loadPath
    this.loadPath = `${this.rootContext}/default/rdmp/locales/{{lng}}/{{ns}}.json`;
    this.i18NextService.on('initialized', () => this.translationChanges.next());
    this.i18NextService.on('loaded', () => {
      this.translationKeyValueCache.clear();
      this.translationChanges.next();
    });
    this.i18NextService.on('languageChanged', () => {
      this.translationKeyValueCache.clear();
      this.translationChanges.next();
    });
  }

  async initTranslator(): Promise<this> {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      await super.waitForInit();
      this.config = this.getConfig();
      // enable CSRF for admin calls and prepare default request options
      this.requestOptions = this.reqOptsJsonBodyOnly;
      this.enableCsrfHeader();
      // attach context for interceptor
      (this.requestOptions as any).context = this['httpContext'];
      this.loadPath = `${this.rootContext}/${this.config.branding}/${this.config.portal}/locales/{{lng}}/{{ns}}.json`;
      if (!_isEmpty(_get(this.config, 'i18NextOpts'))) {
        this.i18NextOpts = _merge({}, _get(this.config, 'i18NextOpts'));
        if (_isUndefined(_get(this.i18NextOpts, 'backend.loadPath'))) {
          _set(this.i18NextOpts, 'backend.loadPath', this.loadPath);
        }
        // Preserve explicit empty-string translations across the portal.
        // Some legacy bundles intentionally use "" to suppress a label.
        _set(this.i18NextOpts, 'returnEmptyString', this.i18NextOptsDefault.returnEmptyString);
        if (_isUndefined(_get(this.i18NextOpts, 'nsSeparator'))) {
          _set(this.i18NextOpts, 'nsSeparator', this.i18NextOptsDefault.nsSeparator);
        }
        if (_isUndefined(_get(this.i18NextOpts, 'interpolation.escapeValue'))) {
          _set(this.i18NextOpts, 'interpolation.escapeValue', this.i18NextOptsDefault.interpolation.escapeValue);
        }
      } else {
        this.loggerService.info(`Language service using default config`);
        this.i18NextOpts = _merge({}, this.i18NextOptsDefault);
        _set(this.i18NextOpts, 'backend.loadPath', this.loadPath);
      }

      if (!_isEmpty(this.testingOptions)) {
        this.i18NextOpts = _merge({}, this.i18NextOpts, this.testingOptions);
      }

      this.loggerService.log(`Using language loadpath: ${this.loadPath}`);

      const configLang = _get(this.config, 'lang');
      if (configLang && configLang !== 'en') {
        this.loggerService.info(`Language service using server-configured language: ${configLang}`);
        _set(this.i18NextOpts, 'lng', configLang);
      }

      try {
        this.i18NextService.use(HttpApi).use(LanguageDetector);
        await this.i18NextService.init(this.i18NextOpts);
        this.loggerService.info(`Language service ready`);
        this.translatorReady = true;
        this.translatorLoaded();
      } catch (error) {
        this.loggerService.error(`Failed to initialise language service:`);
        this.loggerService.error(JSON.stringify(error));
        this.initPromise = undefined;
        throw error;
      }

      return this;
    })().catch(error => {
      this.initPromise = undefined;
      throw error;
    });

    return this.initPromise;
  }

  translatorLoaded() {
    if (this.translatorReady) {
      this.subjects['init'].next(this);
      this.translationChanges.next();
    }
  }

  t(key: string | string[], options?: ITranslationOptions): TranslationResult;
  t(key: string | string[], defaultValue: string, options?: ITranslationOptions): TranslationResult;
  t(
    key: string | string[],
    defaultValueOrOptions?: string | ITranslationOptions,
    options?: ITranslationOptions
  ): TranslationResult {
    if (key === null || key === undefined || key === '' || (Array.isArray(key) && key.length === 0)) {
      return '';
    }

    const cacheKey = this.buildTranslationCacheKey(key, defaultValueOrOptions, options);

    if (this.translationKeyValueCache.has(cacheKey)) {
      return this.translationKeyValueCache.get(cacheKey);
    }

    // Guess at whether the key is a natural language string.
    // If it likely is natural langauge, just return it.
    if (!Array.isArray(key) && isLikelyNaturalLanguage(key)) {
      this.translationKeyValueCache.set(cacheKey, key);
      return key;
    }

    if (typeof key === 'string' && /^@[\w.:-]+$/.test(key)) {
      const lookup = typeof defaultValueOrOptions === 'object' ? defaultValueOrOptions : options;
      if (!this.i18NextService.exists(key, lookup) && this.i18NextService.exists(key.slice(1), lookup))
        key = key.slice(1);
    }

    if (typeof defaultValueOrOptions === 'string') {
      const result =
        options === undefined
          ? this.i18NextService.t(key, defaultValueOrOptions)
          : this.i18NextService.t(key, defaultValueOrOptions, options);
      this.translationKeyValueCache.set(cacheKey, result);
      return result;
    }

    if (defaultValueOrOptions === undefined) {
      const result = this.i18NextService.t(key);
      this.translationKeyValueCache.set(cacheKey, result);
      return result;
    }

    const result = this.i18NextService.t(key, defaultValueOrOptions);
    this.translationKeyValueCache.set(cacheKey, result);
    return result;
  }

  /** Change the current language and reload resources */
  public async changeLanguage(langCode: string): Promise<void> {
    await this.waitForInit();
    await this.i18NextService.changeLanguage(langCode);
  }

  /** Get the current language */
  public getCurrentLanguage(): string {
    if (!this.translatorReady) {
      return 'en'; // fallback
    }
    return this.i18NextService.language;
  }

  /** Read the effective namespace used by the portal without changing its selected language. */
  public translationResources() {
    return {
      scope: this.brandingAndPortalUrl,
      languages: [...(this.i18NextService.languages ?? [this.getCurrentLanguage()])],
      resource: (locale: string): Readonly<Record<string, unknown>> | undefined =>
        this.i18NextService.getResourceBundle(locale, 'translation'),
    };
  }

  public async loadTranslationResource(locale: string): Promise<Readonly<Record<string, unknown>>> {
    await this.waitForInit();
    return firstValueFrom(
      this.http.get<Record<string, unknown>>(
        `${this.brandingAndPortalUrl}/locales/${encodeURIComponent(locale)}/translation.json`,
        { headers: { 'Cache-Control': 'no-cache' } }
      )
    );
  }

  public override getInitSubject(): Subject<any> {
    return this.subjects['init'];
  }

  override async waitForInit(): Promise<any> {
    if (this.translatorReady) {
      return this;
    }
    return this.initTranslator();
  }

  public override isInitializing(): boolean {
    return !this.translatorReady;
  }

  public override getConfig(appName?: string) {
    return this.config;
  }

  // ===== Admin translation API (Angular app) =====
  /** List i18n entries for the current branding */
  public async listEntries(
    locale: string,
    namespace = 'translation',
    keyPrefix?: string
  ): Promise<
    Array<{
      key: string;
      value: any;
      description?: string;
      category?: string;
      contentFormat?: 'plain' | 'html';
      provenance?: 'default' | 'override' | 'missing';
      hasDefault?: boolean;
    }>
  > {
    await this.waitForInit();
    const url = `${this.brandingAndPortalUrl}/admin/translation/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/editor`;
    const req$ = this.http
      .get(url, this.requestOptions)
      .pipe(
        map((res: any) =>
          Array.isArray(res) ? res.filter(entry => !keyPrefix || entry.key.startsWith(keyPrefix)) : []
        )
      );
    return firstValueFrom(req$);
  }

  public translationExportUrl(locale: string, namespace: string): string {
    return `${this.brandingAndPortalUrl}/admin/translation/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/export`;
  }

  public async previewTranslationImport(
    locale: string,
    namespace: string,
    json: string,
    keepUnknown: boolean
  ): Promise<any> {
    await this.waitForInit();
    return firstValueFrom(
      this.http.post(
        `${this.brandingAndPortalUrl}/admin/translation/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/import/preview`,
        { json, keepUnknown },
        this.requestOptions
      )
    );
  }

  public async applyTranslationImport(
    locale: string,
    namespace: string,
    json: string,
    keepUnknown: boolean,
    previewToken: string
  ): Promise<any> {
    await this.waitForInit();
    return firstValueFrom(
      this.http.post(
        `${this.brandingAndPortalUrl}/admin/translation/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/import/apply`,
        { json, keepUnknown, previewToken },
        this.requestOptions
      )
    );
  }

  public async revertEntry(locale: string, namespace: string, key: string): Promise<any> {
    await this.waitForInit();
    return firstValueFrom(
      this.http.post(
        `${this.brandingAndPortalUrl}/admin/translation/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/revert`,
        { key },
        this.requestOptions
      )
    );
  }

  /** Create/update a single entry for the current branding */
  public async setEntry(
    locale: string,
    namespace: string,
    key: string,
    body: { value: any; category?: string; contentFormat?: 'plain' | 'html'; description?: string }
  ): Promise<any> {
    await this.waitForInit();
    const url = `${this.brandingAndPortalUrl}/app/i18n/entries/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/${encodeURIComponent(key)}`;
    const req$ = this.http.post(url, body, this.requestOptions).pipe(map(res => res));
    return firstValueFrom(req$);
  }

  /** List supported languages for current branding */
  public async listLanguages(
    includeCounts = false
  ): Promise<{ code: string; displayName: string; enabled?: boolean; translated?: number; total?: number }[]> {
    await this.waitForInit();
    const url = `${this.brandingAndPortalUrl}/${includeCounts ? 'admin/translation/languages' : 'locales'}`;
    const req$ = this.http.get(url, this.requestOptions).pipe(map((res: any) => (Array.isArray(res) ? res : [])));
    return firstValueFrom(req$);
  }

  /** Get bundle data for a specific language/namespace */
  public async getBundle(locale: string, namespace = 'translation'): Promise<any> {
    await this.waitForInit();
    const url = `${this.brandingAndPortalUrl}/app/i18n/bundles/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}`;
    const req$ = this.http.get(url, this.requestOptions).pipe(map(res => res));
    return firstValueFrom(req$);
  }

  /** Create/update bundle data for a specific language/namespace */
  public async setBundle(locale: string, namespace: string, data: any): Promise<any> {
    await this.waitForInit();
    const url = `${this.brandingAndPortalUrl}/app/i18n/bundles/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}`;
    const req$ = this.http.post(url, { data }, this.requestOptions).pipe(map(res => res));
    return firstValueFrom(req$);
  }

  /** Update the enabled status of a language bundle */
  public async updateBundleEnabled(locale: string, namespace: string, enabled: boolean): Promise<any> {
    await this.waitForInit();
    const url = `${this.brandingAndPortalUrl}/app/i18n/bundles/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/enabled`;
    const req$ = this.http.post(url, { enabled }, this.requestOptions).pipe(map(res => res));
    return firstValueFrom(req$);
  }

  /** Create a new language by copying from English (or specified source language) */
  public async createLanguage(
    newLocale: string,
    sourceLocale = 'en',
    namespace = 'translation',
    displayName?: string
  ): Promise<any> {
    try {
      // Get the source bundle (English by default)
      const sourceBundle = await this.getBundle(sourceLocale, namespace);
      if (!sourceBundle || !sourceBundle.data) {
        throw new Error(`Source language ${sourceLocale} not found or has no data`);
      }

      // Copy the source data to the new language
      const result = await this.setBundle(newLocale, namespace, sourceBundle.data);

      // If display name is provided, update the bundle with it
      if (displayName) {
        await this.updateLanguageDisplayName(newLocale, namespace, displayName);
      }

      // Now ensure all languages (including the new one) have lang-<langcode> entries for the language selector
      await this.ensureLanguageLabels(newLocale, namespace);

      return result;
    } catch (error) {
      console.error(`Failed to create language ${newLocale} from ${sourceLocale}:`, error);
      throw error;
    }
  }

  /** Update the display name for a language */
  public async updateLanguageDisplayName(locale: string, namespace = 'translation', displayName: string): Promise<any> {
    await this.waitForInit();

    const url = `${this.brandingAndPortalUrl}/admin/translation/${encodeURIComponent(locale)}/${encodeURIComponent(namespace)}/display-name`;
    return firstValueFrom(this.http.post(url, { displayName }, this.requestOptions));
  }

  /** Ensure all languages have lang-<langcode> entries for the language selector */
  private async ensureLanguageLabels(newLocale: string, namespace = 'translation'): Promise<void> {
    try {
      // Get all available languages
      const allLanguages = await this.listLanguages();

      // For each language, ensure it has lang-<langcode> entries for all other languages
      for (const currentLang of allLanguages) {
        try {
          const currentBundle = await this.getBundle(currentLang.code, namespace);
          if (!currentBundle || !currentBundle.data) {
            console.warn(`Skipping language label update for ${currentLang.code}: no bundle found`);
            continue;
          }

          let bundleData = { ...currentBundle.data };
          let needsUpdate = false;

          for (const targetLang of allLanguages) {
            const langKey = `lang-${targetLang.code}`;
            if (!bundleData[langKey]) {
              bundleData[langKey] = langKey;
              needsUpdate = true;
            }
          }

          // Update the bundle if we added any new language labels
          if (needsUpdate) {
            await this.setBundle(currentLang.code, namespace, bundleData);
          }
        } catch (e) {
          console.warn(`Failed to update language labels for ${currentLang.code}:`, e);
        }
      }
    } catch (error) {
      console.error('Failed to ensure language labels:', error);
    }
  }
}
