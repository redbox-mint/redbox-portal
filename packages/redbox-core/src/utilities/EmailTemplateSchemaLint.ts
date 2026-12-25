import { lintEmailTemplateSchema as lint } from '../integrations/EmailTemplateSchemaLint';
import type { EmailTemplateAsts } from '../integrations/EmailTemplates';
import type {
  EmailAdminContent,
  EmailAdminDiagnostic,
  EmailContextSchema,
  EmailContextSchemaResponse,
} from '@researchdatabox/sails-ng-common';

export function lintEmailTemplateSchema(
  content: EmailAdminContent,
  schema: EmailContextSchema,
  includeOptional = false,
  precision: EmailContextSchemaResponse['precision'] = 'record-schema',
  parsed?: EmailTemplateAsts
): EmailAdminDiagnostic[] {
  return lint(sails.config.emailnotification, content, schema, includeOptional, precision, parsed);
}
