import type { EmailContextKind } from '@researchdatabox/sails-ng-common';
import { emailTemplateContextKind as kind, integrationEmailTemplateIds as ids } from '../integrations/EmailTemplateContext';

/** The comparison host alone can fall back to startup defaults when no resolver is registered. */
export async function integrationConfig(brandId: string): Promise<unknown> {
  return typeof AppConfigService !== 'undefined'
    ? await AppConfigService.getAppConfigByBrandAndKey(brandId, 'integrationNotification')
    : (sails.config.brandingConfigurationDefaults as unknown as Record<string, unknown>)?.integrationNotification;
}

export async function integrationEmailTemplateIds(brandId: string): Promise<Set<string>> {
  return ids(brandId, integrationConfig);
}

export async function emailTemplateContextKind(brandId: string, templateId: string): Promise<EmailContextKind> {
  return kind(brandId, templateId, integrationConfig);
}
