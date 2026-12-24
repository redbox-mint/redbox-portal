import { hostService } from './hostService';
import { getConfigurationRepositories } from '../persistence/runtime';
import { join } from 'node:path';
import * as Owned from '../translations/I18nEntries';

export namespace Services {
  export type Bundle = Owned.Bundle;
  export const isBundle = Owned.isBundle;
  export class I18nEntries extends hostService(Owned.I18nEntries) {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'flatten',
      'unflatten',
      'setNested',
      'removeNested',
      'defaultValues',
      'editorRows',
      'editorEntries',
      'languageSummaries',
      'revertEntry',
      'exportBundle',
      'importError',
      'importPlan',
      'previewImport',
      'applyImport',
      'updateDisplayName',
      'resolveBrandingId',
      'buildUid',
      'getEntry',
      'setEntry',
      'deleteEntry',
      'listEntries',
      'getBundle',
      'listBundles',
      'addMissingDefaultEntriesFromBundle',
      'setBundle',
      'updateBundleEnabled',
      'composeNamespace',
      'syncEntriesFromBundle',
      'resolveBundleContentFormat',
      'sanitizeHtmlValue',
      'normalizeContentFormat',
      'loadCentralizedMeta',
      'loadLanguageNames',
      'getLanguageDisplayName',
    ];

    constructor() {
      super({
        get log() { return sails.log; },
        get repository() { return getConfigurationRepositories(); },
        getBrand: name => BrandingService.getBrand(name),
        getBrandById: id => BrandingService.getBrandById(id),
        get localesDirectory() { return join(sails.config.appPath, 'language-defaults'); },
        get namespaces() { return sails.config.i18n?.next?.init?.ns as string[]; },
        get supportedLanguages() { return sails.config.i18n?.next?.init?.supportedLngs as string[]; },
        get allowedClasses() { return sails.config.i18n?.editor?.allowedClasses; },
        reloadResources: id => TranslationService.reloadResources(id),
      });
    }
  }
}

declare global {
  let I18nEntriesService: Services.I18nEntries;
}
