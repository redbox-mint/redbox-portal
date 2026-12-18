import _ from 'lodash';
import { bindHostCallback, isHostBuiltin } from './record-hooks/hostBuiltins';
import { Services as Owned } from '../integrations/Email';
export { emailRecordUrl, normalizeRecipientAddresses, curateEmailRecordData, renderEmailAdminPreview,
  type EmailRenderContext } from '../integrations/Email';

export namespace Services {
  export class Email extends Owned.Email {
    constructor(log?: import('@researchdatabox/sails-ng-common').ILogger) {
      super({
        log,
        get deliveryLog() { return sails.log; },
        get config() { return sails.config.emailnotification; },
        get templateContext() { return sails.config; },
        get disabled() { return String(_.get(sails.config, 'services.email.disabled', false)) === 'true'; },
        brand: id => typeof BrandingService === 'undefined' ? undefined : BrandingService.getBrandById?.(id),
        resolveTemplate: (...args) => EmailTemplateService.resolve(...args),
        enrich: (...args) => RecordsService.enrichWithRelatedMetadata(...args),
        sanitize: body => {
          if (!sails.config.dompurify?.profiles?.email) throw new Error('Email sanitization unavailable');
          return DomSanitizerService.sanitizeEmail(body);
        },
        bindHook: (declaration, name) => isHostBuiltin(name) ? bindHostCallback(declaration) : undefined,
        resolveHook: name => eval(name),
      });
    }
  }
}

declare global {
  let EmailService: Services.Email;
}
