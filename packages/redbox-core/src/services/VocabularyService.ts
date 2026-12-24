import { drainBeforeShutdown, hostService } from './hostService';
import { getVocabularyRepositories, runAcceptedPersistenceWork } from '../persistence/runtime';
import { Services as Owned } from '../vocabulary/Vocabulary';

export namespace Services {
  export type VocabularyEntryInput = Owned.VocabularyEntryInput;
  export type VocabularyInput = Owned.VocabularyInput;
  export type VocabularyListOptions = Owned.VocabularyListOptions;
  export type VocabularyTreeNode = Owned.VocabularyTreeNode;
  export type VocabularyEntriesOptions = Owned.VocabularyEntriesOptions;
  export type VocabularyEntriesResponse = Owned.VocabularyEntriesResponse;
  export type VocabularyChildrenNode = Owned.VocabularyChildrenNode;
  export type VocabularyChildrenResponse = Owned.VocabularyChildrenResponse;
  export type VocabularyExpandPathResponse = Owned.VocabularyExpandPathResponse;
  export import ExternallyManagedVocabularyError = Owned.ExternallyManagedVocabularyError;
  export import InvalidParentIdError = Owned.InvalidParentIdError;
  export class VocabularyService extends hostService(Owned.VocabularyService) {
    protected override _exportedMethods: string[] = [
      'list',
      'getById',
      'getByIdOrSlug',
      'getEntries',
      'getChildren',
      'getEntryByNotation',
      'getAncestorChain',
      'expandPaths',
      'bootstrapData',
      'create',
      'update',
      'reorderEntries',
      'delete',
      'getTree',
      'normalizeEntry',
      'validateParent',
      'upsertEntries',
      'assertMutableVocabulary',
    ];

    constructor() {
      super({
        get log() { return sails.log; },
        get repository() { return getVocabularyRepositories(); },
        runAcceptedWork: operation => runAcceptedPersistenceWork(sails, operation),
        get config() { return sails.config; },
        getBrand: name => typeof BrandingService === 'undefined' ? null : BrandingService?.getBrand?.(name),
        listDefaultBrand: () => sails.config.auth.defaultBrand,
        defaultBrand: () => sails.services.brandingservice.getDefault?.() ?? sails.config?.auth?.defaultBrand ?? 'default',
        get rva() { return sails.services.rvaimportservice as unknown as typeof RvaImportService; },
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
  let VocabularyService: Services.VocabularyService;
}
