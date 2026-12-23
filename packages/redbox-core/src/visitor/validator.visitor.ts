import {
  type HtmlValidationInput,
  ValidatorFormConfigVisitor as OwnedVisitor,
} from '../forms/ValidatorFormConfigVisitor';
import type { ILogger } from '@researchdatabox/sails-ng-common';
export * from '../forms/ValidatorFormConfigVisitor';

export function sailsHtmlInput(): HtmlValidationInput {
  return {
    sanitizeWithProfile: (value, profile) => DomSanitizerService.sanitizeWithProfile(value, profile),
    htmlSanitizationMode: () => sails.config.record?.form?.htmlSanitizationMode ?? 'sanitize',
  };
}

export class ValidatorFormConfigVisitor extends OwnedVisitor {
  constructor(logger: ILogger, html = sailsHtmlInput()) {
    super(logger, html);
  }
}
