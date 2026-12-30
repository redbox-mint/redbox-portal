import type { PortalApplicationContext } from './application.js';
import type { portalDataPlan } from './data.js';
import type { RecordModel } from '../../model/storage/RecordModel.js';
import type { UserModel } from '../../model/storage/UserModel.js';
import type { RelatedMetadataRequest } from '@researchdatabox/sails-ng-common';
import { EmailTemplateAdmin } from '../../integrations/EmailTemplateAdmin.js';
import { EmailTemplateError } from '../../integrations/EmailTemplatePolicy.js';
import { portalFieldDescriptions } from './fieldDescriptions.js';

export function enrichEmailRecord(data: ReturnType<typeof portalDataPlan>) {
  return async (
    input: Record<string, unknown>,
    principal: Record<string, unknown>,
    request: RelatedMetadataRequest
  ) => {
    const record = input as unknown as RecordModel;
    const ref = data.reference,
      records = data.records.get();
    const brand = ref.branding.get().getBrandById(record.metaMetadata.brandId);
    if (!brand) throw new EmailTemplateError('UNKNOWN_BRAND', 'Unknown notification brand.');
    const user = principal as unknown as UserModel;
    const context = { brand, user, audience: 'service' as const, serviceId: 'EmailService' };
    return records.enrichWithRelatedMetadata(record, context, request);
  };
}

export function portalEmailAdmin(portal: PortalApplicationContext) {
  const { data, config, providers } = portal;
  const ref = data.reference;
  const email = providers.email.get();
  const configuration = (brandId: string) =>
    ref.appConfigs.get().getAppConfigByBrandAndKey(brandId, 'integrationNotification');
  const brand = (id: string) => ref.branding.get().getBrandById(id);
  const service = new EmailTemplateAdmin(providers.emailTemplateInput, {
    email,
    configuration,
    brand,
    getMeta: oid => data.records.get().getMeta(oid),
    hasViewAccess: (...args) => data.records.get().hasViewAccess(...args),
    sanitizeEmail: (...args) => ref.sanitizer.get().sanitizeEmail(...args),
    label: type => config.recordtype?.[type]?.labels?.name,
    candidates: async (owner, user, text, afterOid, limit) => {
      const result = await data
        .storage()
        .getRecords(
          '',
          undefined,
          0,
          limit,
          user.username,
          user.roles ?? [],
          owner,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            afterOid,
            count: false,
            authorization: 'record-view',
            ...(text
              ? {
                  anyOf: [
                    { field: 'metadata.title', value: text, match: 'contains' as const },
                    { field: 'redboxOid', value: text, match: 'exact' as const },
                  ],
                }
              : {}),
          }
        );
      if (!result.success || !Array.isArray(result.items)) throw new Error('Record query unavailable');
      return result.items as unknown as RecordModel[];
    },
  });
  return {
    service,
    brand,
    fields: portalFieldDescriptions(portal),
    email,
    configuration,
    config: config.emailnotification,
    rootContext: config.server.rootContext,
  };
}
