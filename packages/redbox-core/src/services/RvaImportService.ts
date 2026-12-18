import { hostService } from './hostService';
import { getVocabularyRepositories } from '../persistence/runtime';
import { Services as Owned } from '../vocabulary/RvaImport';

export namespace Services {
  export class RvaImport extends hostService(Owned.RvaImport) {
    protected override _exportedMethods: string[] = [
      'searchRva',
      'importRvaVocabulary',
      'syncRvaVocabulary',
    ];

    constructor() {
      super({
        get log() { return sails.log; },
        get repository() { return getVocabularyRepositories(); },
        reportSyncFailure: (message, error) => sails.log?.error?.(message, error),
        get vocabulary() { return VocabularyService; },
        defaultBrand: () => String(sails.config?.auth?.defaultBrand || 'default'),
        baseUrl: () => sails.config.vocab?.rva?.baseUrl ?? 'https://vocabs.ardc.edu.au/registry',
      });
    }
  }
}

declare global {
  let RvaImportService: Services.RvaImport;
}
