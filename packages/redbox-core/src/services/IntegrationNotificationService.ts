import { firstValueFrom } from 'rxjs';
import { Services as Core } from '../CoreService';
import { EmailTemplateError } from './EmailTemplateService';
import { Services as Owned, EmailChannel as OwnedChannel } from '../integrations/IntegrationNotifications';
export type { IntegrationNotificationChannel, IntegrationNotificationPayload } from '../integrations/IntegrationNotifications';

const delivery = {
  get log() { return sails.log; },
  get email() { return EmailService; },
};

export class EmailChannel extends OwnedChannel {
  constructor() { super(delivery); }
}

export namespace Services {
  export class IntegrationNotificationService extends Core.Core.Service {
    protected override _exportedMethods = ['dispatch'];
    private readonly notifications = new Owned.IntegrationNotificationService({
      get log() { return delivery.log; },
      get email() { return delivery.email; },
      async configuration(brandId) {
        const id = brandId === undefined ? BrandingService.getDefault()?.id : BrandingService.getBrandById(brandId)?.id;
        if (!id) throw new EmailTemplateError('UNKNOWN_BRAND', 'Unknown integration notification brand.');
        return await AppConfigService.getAppConfigByBrandAndKey(id, 'integrationNotification') as Record<string, unknown> | null;
      },
      state: {
        get: key => firstValueFrom(CacheService.get(key)),
        async set(key, value, expiry) { CacheService.set(key, value, expiry); },
      },
    });

    public dispatch(job: Record<string, unknown>): Promise<void> {
      return this.notifications.dispatch(job);
    }
  }
}

declare global {
  let IntegrationNotificationService: Services.IntegrationNotificationService;
}
