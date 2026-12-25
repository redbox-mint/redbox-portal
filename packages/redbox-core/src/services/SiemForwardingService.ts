import { hostService, drainBeforeShutdown } from './hostService';
import { getSiemRepository } from '../persistence/runtime';
import { Services as Owned } from '../integrations/SiemForwarding';

function configuration(name: string) {
  const config = AppConfigService.getAppConfigurationForBrand(name);
  return config && 'siem' in config ? config.siem : {};
}

export namespace Services {
  export class SiemForwardingService extends hostService(Owned.SiemForwardingService) {
    protected override _exportedMethods: string[] = [
      'forwardSecurityEvents',
      'init',
      'drain',
      'retryFailedDeliveries',
      'testDestination',
      'getDeliveryStatus',
    ];

    private shutdownRegistered = false;
    public override async init(): Promise<void> {
      if (this.shutdownRegistered) return;
      this.shutdownRegistered = true;
      drainBeforeShutdown(this);
    }

    constructor() {
      super({
        get repository() { return getSiemRepository(); },
        configuration: id => {
          const brand = BrandingService.getBrandById(id) ?? BrandingService.getBrand(id);
          return brand ? configuration(brand.name) : {};
        },
        brandIds: () => {
          const names = typeof BrandingService.getAvailable === 'function' ? BrandingService.getAvailable() : [];
          return names.map(name => BrandingService.getBrand(name)?.id)
            .filter((id): id is string => typeof id === 'string' && id.trim() !== '');
        },
      });
      this.logHeader = 'SiemForwardingService::';
    }
  }
}
