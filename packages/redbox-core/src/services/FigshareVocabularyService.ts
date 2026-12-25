import { drainBeforeShutdown, hostService } from './hostService';
import { getVocabularyRepositories, runAcceptedPersistenceWork } from '../persistence/runtime';
import { getCacheEntryRepository } from '../persistence/cache/runtime';
import { resolveFigshareVocabularyConfig } from './figshare-v2/config';
import { Services as Owned } from '../vocabulary/FigshareVocabulary';

export namespace Services {
  export type BootstrapFigshareImportItem = Owned.BootstrapFigshareImportItem;
  export type BootstrapFigshareImportsFile = Owned.BootstrapFigshareImportsFile;
  export type ActorContext = Owned.ActorContext;
  export type CreatePreviewInput = Owned.CreatePreviewInput;
  export type SyncPreviewSummary = Owned.SyncPreviewSummary;
  export type SyncPreview = Owned.SyncPreview;
  export type PreviewPageQuery = Owned.PreviewPageQuery;
  export type PagedPreview = Owned.PagedPreview;
  export type ManualMappingInput = Owned.ManualMappingInput;
  export type ApplyDecisions = Owned.ApplyDecisions;
  export type ApplyResult = Owned.ApplyResult;
  export type CrosswalkSummary = Owned.CrosswalkSummary;
  export type CrosswalkMappingChange = Owned.CrosswalkMappingChange;
  export type SourceCategoryOption = Owned.SourceCategoryOption;
  export type CrosswalkLocalEntryOption = Owned.CrosswalkLocalEntryOption;
  export type CrosswalkUsage = Owned.CrosswalkUsage;
  export type ResolveCategoriesInput = Owned.ResolveCategoriesInput;
  export type ResolveCategoriesResult = Owned.ResolveCategoriesResult;
  export type CrosswalkOutput = Owned.CrosswalkOutput;
  export type ResolveCrosswalkValuesInput = Owned.ResolveCrosswalkValuesInput;
  export type ResolveCrosswalkValuesResult = Owned.ResolveCrosswalkValuesResult;
  export class FigshareVocabularyService extends hostService(Owned.FigshareVocabularyService) {
    protected override _exportedMethods: string[] = [
      'discoverTaxonomies',
      'createPreview',
      'getPreview',
      'applyPreview',
      'updateSource',
      'scheduledSyncJob',
      'cloneMirror',
      'listSources',
      'getSource',
      'listSourceCategories',
      'listSyncRuns',
      'listCrosswalks',
      'getCrosswalk',
      'getCrosswalkUsage',
      'createCrosswalk',
      'listCrosswalkLocalEntries',
      'listCrosswalkMappings',
      'saveMappings',
      'approveCrosswalk',
      'deleteCrosswalk',
      'resolveCategories',
      'resolveCrosswalkValues',
      'bootstrapData',
    ];

    constructor() {
      super({
        get log() { return sails.log; },
        get repository() { return getVocabularyRepositories(); },
        runAcceptedWork: operation => runAcceptedPersistenceWork(sails, operation),
        reportCompensationFailure: (message, error) => sails.log.error(message, error),
        get claims() { return getCacheEntryRepository(); },
        configuration: resolveFigshareVocabularyConfig,
        appConfiguration: name => (sails.services?.appconfigservice as {
          getAppConfigurationForBrand?: (brandName: string) => Record<string, unknown> | undefined;
        } | undefined)?.getAppConfigurationForBrand?.(name),
        get bootstrapDataPath() { return sails.config.bootstrap?.bootstrapDataPath; },
        get bootstrapFigshareImports() { return sails.config.vocab?.bootstrapFigshareImports; },
        brandName(id) {
          const brand = typeof BrandingService === 'undefined' ? undefined : BrandingService?.getBrandById?.(id);
          return brand?.name != null && String(brand.name).trim() ? String(brand.name) : String(id);
        },
        defaultBrandId() {
          const brand = sails.services?.brandingservice?.getDefault?.() as { id?: unknown; _id?: unknown } | undefined;
          return String(brand?.id ?? brand?._id ?? '').trim();
        },
      });
    }

    private shutdownRegistered = false;

    public override bootstrapData(): Promise<void> {
      // Registration must precede the first import, even if its caller times out.
      if (!this.shutdownRegistered) {
        drainBeforeShutdown(this);
        this.shutdownRegistered = true;
      }
      return super.bootstrapData();
    }
  }
}

declare global {
  let FigshareVocabularyService: Services.FigshareVocabularyService;
}
