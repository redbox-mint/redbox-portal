import type { BrandingModel } from '../../model/storage/BrandingModel';
import type { FormRecordAccessContext } from '../../forms/Forms';
import { emailContextSchema, emailSchemaTargets, type EmailSchemaInputs } from '../../integrations/EmailSchema';
import { emailTemplateAdvice } from '../../integrations/EmailTemplateAdvice';
import { emailTemplateContextKind } from '../../integrations/EmailTemplateContext';
import { lintEmailTemplateSchema } from '../../integrations/EmailTemplateSchemaLint';
import { EmailTemplateError } from '../../integrations/EmailTemplates';
import type { PortalDomainConfiguration } from '../../configuration/PortalDomainConfiguration';
import { EmailTemplatePreview, type EmailPreviewInputs } from '../../integrations/EmailTemplatePreview';
import type { AppConfigs } from '../../configuration/AppConfigs';
import { EmailTemplateEditor } from '../../integrations/EmailTemplateEditor';
import type { EmailNotificationConfig } from '../../config/emailnotification.config';
import { EmailTemplateLifecycle, type EmailLifecycleInputs } from '../../integrations/EmailTemplateLifecycle';
import { getBrandingRepository } from '../../persistence/branding/runtime';
import { getEmailRepository } from '../../persistence/email/runtime';
import type { PersistenceOwner } from '../../persistence/owner';

/** Repository groups belong to this portal and become available during initialization. */
function inputs(owner: PersistenceOwner, config: EmailNotificationConfig): EmailLifecycleInputs {
  return {
    config,
    repository: () => getEmailRepository(owner),
    brand: async id => Boolean(await getBrandingRepository(owner).getBrand({ id })),
    warn: outcome => owner.log.warn(outcome === 'storage'
      ? 'Email template storage operation failed.'
      : 'Email template history pruning failed.'),
  };
}

export function portalEmailTemplates(owner: PersistenceOwner, config: EmailNotificationConfig): EmailTemplateLifecycle {
  return new EmailTemplateLifecycle(inputs(owner, config));
}

function editorInputs(owner: PersistenceOwner, appConfigs: () => Pick<AppConfigs, 'getAppConfigByBrandAndKey'>) {
  return {
    integrationConfig: (id: string) => appConfigs().getAppConfigByBrandAndKey(id, 'integrationNotification'),
    cleanupFailed: () => owner.log.warn('Published email draft cleanup failed.'),
  };
}

export function portalEmailEditor(
  owner: PersistenceOwner,
  config: EmailNotificationConfig,
  appConfigs: () => Pick<AppConfigs, 'getAppConfigByBrandAndKey'>
): Omit<EmailTemplateEditor, keyof EmailTemplateLifecycle> {
  const editor = new EmailTemplateEditor(inputs(owner, config), editorInputs(owner, appConfigs));
  return {
    catalogue: editor.catalogue.bind(editor),
    getEditorState: editor.getEditorState.bind(editor),
    validate: editor.validate.bind(editor),
    saveDraft: editor.saveDraft.bind(editor),
    discardDraft: editor.discardDraft.bind(editor),
    publish: editor.publish.bind(editor),
    resetToDefault: editor.resetToDefault.bind(editor),
    listHistory: editor.listHistory.bind(editor),
    getHistoryVersion: editor.getHistoryVersion.bind(editor),
    restoreToDraft: editor.restoreToDraft.bind(editor),
    startDraftFromDefault: editor.startDraftFromDefault.bind(editor),
  };
}

interface PreviewData {
  reference: {
    branding: { get(): { getBrandById: EmailPreviewInputs['brand'] } };
    appConfigs: { get(): Pick<AppConfigs, 'getAppConfigByBrandAndKey'> };
    sanitizer: { get(): Pick<EmailPreviewInputs, 'sanitizeEmail'> };
  };
  records: { get: EmailPreviewInputs['records'] };
  storage: EmailPreviewInputs['storage'];
}

/** Use the selected portal services without resolving them during construction. */
export function portalEmailPreview(
  owner: PersistenceOwner,
  config: Pick<PortalDomainConfiguration, 'emailnotification' | 'recordtype'>,
  data: PreviewData,
  providers: { email: { get: EmailPreviewInputs['email'] } }
) {
  if (!owner) throw new Error('A persistence owner is required for email preview.');
  const ref = data.reference;
  const lifecycle = inputs(owner, config.emailnotification);
  const display = new EmailTemplatePreview({
    ...lifecycle,
    brand: async id => await lifecycle.brand(id) && ref.branding.get().getBrandById(id)?.id === id,
  }, editorInputs(owner, () => ref.appConfigs.get()), {
    brand: id => ref.branding.get().getBrandById(id),
    records: () => data.records.get(),
    storage: () => data.storage(),
    email: () => providers.email.get(),
    sanitizeEmail: (body, removals) => ref.sanitizer.get().sanitizeEmail(body, removals),
    label: type => config.recordtype[type]?.labels?.name,
  });
  return {
    preview: display.preview.bind(display),
    previewContextFromRecord: display.previewContextFromRecord.bind(display),
    searchPreviewRecords: display.searchPreviewRecords.bind(display),
  };
}

interface SchemaRequest {
  brand: BrandingModel;
  portal: string;
  caller: FormRecordAccessContext;
}

/** All field and integration guidance is scoped to this request and its owning portal. */
export function portalEmailSchema(
  owner: PersistenceOwner,
  config: EmailNotificationConfig,
  data: { reference: Pick<PreviewData['reference'], 'branding' | 'appConfigs'> & { fieldDescriptions: EmailSchemaInputs['fields'] } },
  providers: { email: { get: EmailSchemaInputs['email'] } }
) {
  if (!owner) throw new Error('A persistence owner is required for email schema assistance.');
  const ref = data.reference;
  const lifecycle = inputs(owner, config);
  const settings = editorInputs(owner, () => ref.appConfigs.get());
  const editor = new EmailTemplateEditor(lifecycle, settings);
  const ports: EmailSchemaInputs = {
    config,
    fields: () => ref.fieldDescriptions(),
    integrationConfig: settings.integrationConfig,
    email: () => providers.email.get(),
  };
  function check({ brand, caller }: SchemaRequest) {
    const selected = brand?.id && ref.branding.get().getBrandById(brand.id);
    if (!selected || selected.id !== brand.id || selected.name !== brand.name ||
        caller?.brand?.id !== brand.id || !caller.user?.username) {
      throw new EmailTemplateError('FORBIDDEN', 'Field assistance is unavailable.');
    }
  }
  async function contextSchema(request: SchemaRequest, recordType?: unknown, stage?: unknown, templateId?: unknown) {
    check(request);
    return emailContextSchema(ports, request.brand, request.portal, request.caller, recordType, stage, templateId);
  }
  return {
    async schemaTargets(request: SchemaRequest) {
      check(request);
      return emailSchemaTargets(ports.fields, request.brand, request.caller);
    },
    contextSchema,
    async validate(request: SchemaRequest, templateId: string, body: () => Record<string, unknown>) {
      check(request);
      return emailTemplateAdvice(request.brand.id, templateId, {
        getDefault: (brand, id) => editor.getDefault(brand, id),
        body,
        validate: (content, parsed) => editor.validate(content, parsed),
        kind: (brand, id) => emailTemplateContextKind(brand, id, settings.integrationConfig),
        schema: (type, stage, id) => contextSchema(request, type, stage, id),
        lint: (content, schema, optional, precision, parsed) =>
          lintEmailTemplateSchema(config, content, schema, optional, precision, parsed),
      });
    },
  };
}

export { createEmailPreviewFrames as portalEmailPreviewFrames } from '../../integrations/EmailPreviewFrame';
