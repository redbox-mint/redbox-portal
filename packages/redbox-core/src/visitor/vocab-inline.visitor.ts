import {
  type InlineVocabularyInput,
  VocabInlineFormConfigVisitor as OwnedVisitor,
} from '../forms/VocabInlineFormConfigVisitor';
import type { ILogger } from '@researchdatabox/sails-ng-common';
export * from '../forms/VocabInlineFormConfigVisitor';

export function sailsVocabularyInput(): InlineVocabularyInput {
  return {
    getEntries: (...args) => VocabularyService.getEntries(...args),
    defaultBrand: () => typeof sails === 'undefined' ? '' : sails?.config?.auth?.defaultBrand ?? '',
    defaultPortal: () => typeof sails === 'undefined' ? '' : sails?.config?.auth?.defaultPortal ?? '',
    inspectNamedQueryLookup: (queryId, branding, portal, config, caller) =>
      FormVocabularyService.inspectNamedQueryLookup(
        queryId,
        BrandingService.getBrand(branding),
        portal,
        config,
        caller,
      ),
  };
}

export class VocabInlineFormConfigVisitor extends OwnedVisitor {
  constructor(logger: ILogger, input = sailsVocabularyInput()) {
    super(logger, input);
  }
}
