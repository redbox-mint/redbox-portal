import _ from 'lodash';
import { ownedService } from './ownedService';
import { bindHostCallback, isHostBuiltin } from './record-hooks/hostBuiltins';
import { Services as Owned } from '../integrations/Email';
export { emailRecordUrl, normalizeRecipientAddresses, curateEmailRecordData, renderEmailAdminPreview,
  type EmailRenderContext } from '../integrations/Email';

export namespace Services {
  export class Email extends ownedService(Owned.Email, log => ({
      get log() { return log ?? sails.log; },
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
  })) {
    protected override _exportedMethods: string[] = [
      'sendMessage',
      'buildFromTemplate',
      'buildFromTemplateAsync',
      'validateExposedConfig',
      'buildPreviewContext',
      'sendTemplate',
      'sendRecordNotification',
      'evaluateProperties',
      'runTemplate',
    ];
  }
}

declare global {
  let EmailService: Services.Email;
}
