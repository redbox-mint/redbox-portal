import { getEmailRepository, getBrandingRepository } from '../persistence/runtime';
import { ownedService } from './ownedService';
import { EmailTemplateLifecycle, emailAdminSetting as setting } from '../integrations/EmailTemplateLifecycle';
import * as templates from '../integrations/EmailTemplates';
import type { EmailTemplateContent, EmailTemplateError } from '../integrations/EmailTemplates';
export type { EmailHistoryRow } from '../persistence/email/EmailRepository';
export * from '../integrations/EmailTemplates';

export function emailTemplateDefinition(templateId: string, config = sails.config.emailnotification) {
  return templates.emailTemplateDefinition(templateId, config);
}
export function emailTemplateContextRoots(config = sails.config.emailnotification) {
  return templates.emailTemplateContextRoots(config);
}
export function validateEmailLength(value: string, field: 'subject' | 'body', config = sails.config.emailnotification) {
  return templates.validateEmailLength(value, field, config);
}
export function emailTemplateComplexityLimits(config = sails.config.emailnotification) {
  return templates.emailTemplateComplexityLimits(config);
}
export function hardenEmailSubject(subject: string, config = sails.config.emailnotification) {
  return templates.hardenEmailSubject(subject, config);
}
export function validateEmailTemplate(content: EmailTemplateContent, validateContext = true, parsed?: templates.EmailTemplateAsts, config = sails.config.emailnotification) {
  return templates.validateEmailTemplate(content, validateContext, parsed, config);
}
export function readEmailTemplateDefault(templateId: string, config = sails.config.emailnotification) {
  return templates.readEmailTemplateDefault(templateId, config);
}

export function emailAdminSetting(key: 'historyMaxVersions' | 'maxPreviewContextBytes'): number {
  return setting(key, sails.config.emailnotification);
}

const Service = ownedService(EmailTemplateLifecycle, () => ({
  get config() { return sails.config.emailnotification; },
  repository: () => getEmailRepository(),
  brand: async id => Boolean(await getBrandingRepository().getBrand({ id })),
  // The comparison receiver records the original safe failure in its chronicle.
  warn: () => {},
}));

export namespace Services {
  export class EmailTemplates extends Service {
    protected override _exportedMethods: string[] = [
      'bootstrap',
      'get',
      'list',
      'reportInvalidOverrides',
      'reportInconsistencies',
      'reconcileTransition',
      'getDefault',
      'create',
      'update',
      'upsert',
      'reset',
      'resolve',
    ];

    protected override storageFailure(failure: EmailTemplateError): void {
      this.updateChronicle({ emailTemplateStorageOutcome: 'failed' }, [failure]);
    }

    protected override pruningFailure(): void {
      this.updateChronicle({ emailHistoryPruningOutcome: 'failed' }, [], 'warn');
    }
  }
}

declare global {
  const EmailTemplateService: Services.EmailTemplates;
}
