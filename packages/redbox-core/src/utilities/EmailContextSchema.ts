import type {
  EmailContextSchema,
  EmailContextSchemaResponse,
  EmailSchemaTargetsResponse,
} from '@researchdatabox/sails-ng-common';
import type { BrandingModel } from '../model';
import type { FormRecordAccessContext } from '../services/FormsService';
import { Services as FieldServices } from '../services/FieldDescriptionsService';
import { curatedEmailContextSchema as curated, integrationEmailContextSchema as integration } from '../integrations/EmailTemplateContext';
import { emailSchemaTargets as targets, emailContextSchema as context } from '../integrations/EmailSchema';
import { integrationConfig } from './EmailTemplateContextKind';

export { MAX_EMAIL_SCHEMA_BYTES } from '../integrations/EmailSchema';
export { formMetadataSchema as emailFormMetadataSchema } from '../services/FieldDescriptionsService';

function fieldDescriptions(): Pick<FieldServices.FieldDescriptions, 'schemaTargets' | 'describeMetadata'> {
  return (
    (sails.services?.fielddescriptionsservice as unknown as FieldServices.FieldDescriptions | undefined) ??
    new FieldServices.FieldDescriptions()
  );
}

export async function emailSchemaTargets(
  brand: BrandingModel,
  caller: FormRecordAccessContext
): Promise<EmailSchemaTargetsResponse> {
  return targets(fieldDescriptions, brand, caller);
}

export function curatedEmailContextSchema(metadata: EmailContextSchema): EmailContextSchema {
  return curated(metadata, sails.config.emailnotification);
}

export function integrationEmailContextSchema(
  templateId: string,
  brandId: string,
  portal: Record<string, unknown> = {}
): EmailContextSchema {
  return integration(templateId, brandId, sails.config.emailnotification, portal);
}

export async function emailContextSchema(
  brand: BrandingModel,
  portal: string,
  caller: FormRecordAccessContext,
  recordType: unknown,
  stage?: unknown,
  templateId?: unknown
): Promise<EmailContextSchemaResponse> {
  return context({
    config: sails.config.emailnotification,
    fields: fieldDescriptions,
    integrationConfig,
    email: () => EmailService,
  }, brand, portal, caller, recordType, stage, templateId);
}
