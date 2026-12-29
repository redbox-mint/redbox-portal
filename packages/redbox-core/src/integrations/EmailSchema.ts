import type {
  EmailContextSchema,
  EmailContextSchemaResponse,
  EmailSchemaTargetsResponse,
} from '@researchdatabox/sails-ng-common';
import type { BrandingModel } from '../model';
import type { FormRecordAccessContext } from '../forms/Forms';
import type { EmailNotificationConfig } from '../config/emailnotification.config';
import type { Services as Mail } from './Email';
import { FieldDescriptionError, type Services as Fields } from '../queries/FieldDescriptions';
import { curatedEmailContextSchema, integrationEmailContextSchema, emailTemplateContextKind, type IntegrationConfig } from './EmailTemplateContext';
import { EmailTemplateError, emailTemplateDefinition } from './EmailTemplates';

export interface EmailSchemaInputs {
  config: EmailNotificationConfig;
  fields(): Pick<Fields.FieldDescriptions, 'schemaTargets' | 'describeMetadata'>;
  integrationConfig: IntegrationConfig;
  email(): Pick<Mail.Email, 'buildPreviewContext'>;
}

export const MAX_EMAIL_SCHEMA_BYTES = 524288;
const blocked = new Set(['__proto__', 'constructor', 'prototype']);

function cap<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_EMAIL_SCHEMA_BYTES)
    throw new EmailTemplateError('LENGTH_LIMIT', 'Email schema assistance exceeds its response limit.');
  return value;
}

export async function emailSchemaTargets(
  fieldDescriptions: EmailSchemaInputs['fields'],
  brand: BrandingModel,
  caller: FormRecordAccessContext
): Promise<EmailSchemaTargetsResponse> {
  try {
    return cap(await fieldDescriptions().schemaTargets(brand, caller));
  } catch (error) {
    return fieldError(error);
  }
}
function fieldError(error: unknown): never {
  if (error instanceof FieldDescriptionError)
    throw new EmailTemplateError(error.code, 'Field assistance is unavailable.');
  throw error;
}

/** Rebase local document references when embedding metadata in the context schema. */
function embedMetadata(value: unknown, depth = 0): unknown {
  if (depth > 64) throw new EmailTemplateError('LENGTH_LIMIT', 'Email schema nesting limit exceeded.');
  if (Array.isArray(value)) return value.map(child => embedMetadata(child, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = Object.create(null);
  for (const [key, child] of Object.entries(value)) {
    if (blocked.has(key) || ['$id', '$schema'].includes(key)) continue;
    if (key === '$ref' && typeof child === 'string') {
      // No remote resolution in the editor. Unrepresentable references stay permissive.
      if (child === '#') out[key] = '#/properties/record/properties/metadata';
      else if (child.startsWith('#/')) out[key] = '#/properties/record/properties/metadata' + child.slice(1);
    } else out[key] = embedMetadata(child, depth + 1);
  }
  return out;
}

export async function emailContextSchema(
  inputs: EmailSchemaInputs,
  brand: BrandingModel,
  portal: string,
  caller: FormRecordAccessContext,
  recordType: unknown,
  stage?: unknown,
  templateId?: unknown
): Promise<EmailContextSchemaResponse> {
  if (templateId !== undefined) {
    if (typeof templateId !== 'string') throw new EmailTemplateError('UNKNOWN_TEMPLATE', 'Unknown email template.');
    emailTemplateDefinition(templateId, inputs.config);
    if ((await emailTemplateContextKind(String(brand.id), templateId, inputs.integrationConfig)) === 'integration') {
      const display = await inputs.email().buildPreviewContext(templateId, {}, String(brand.id));
      return cap({
        recordType: '',
        stage: '',
        contextKind: 'integration',
        precision: 'integration',
        schema: integrationEmailContextSchema(templateId, String(brand.id), inputs.config, display.portal as Record<string, unknown>),
      });
    }
  }
  try {
    const { description, metadataSchema } = await inputs.fields().describeMetadata(
      brand,
      portal,
      caller,
      recordType,
      stage
    );
    return cap({
      recordType: description.recordType,
      stage: description.stage,
      contextKind: 'record',
      precision: description.precision,
      completeness: description.completeness,
      schema: curatedEmailContextSchema(embedMetadata(metadataSchema) as EmailContextSchema, inputs.config),
    });
  } catch (error) {
    return fieldError(error);
  }
}
