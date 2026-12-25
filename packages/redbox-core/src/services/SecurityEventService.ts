import { hostService, drainBeforeShutdown } from './hostService';
import { getSiemRepository } from '../persistence/runtime';
import { Services as Owned } from '../integrations/SecurityEvents';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}



function configuration(name: string) {
  const config = AppConfigService.getAppConfigurationForBrand(name);
  return config && 'siem' in config ? config.siem : {};
}

export namespace Services {
  export class SecurityEventService extends hostService(Owned.SecurityEventService) {
    protected override _exportedMethods: string[] = [
      'emitSecurityEvent',
      'requestContext',
      'emitRequestFailure',
      'emitFromUserAudit',
      'emitFromRecordAudit',
      'emitFromIntegrationAudit',
      'emitFromAttachmentAudit',
      'storeSecurityEvent',
      'init',
      'drain',
      'queryEvents',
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
        get log() { return sails.log; },
        brand: value => BrandingService.getBrandById(value) ?? BrandingService.getBrand(value),
        configuration,
        enqueue: async (name, data) => AgendaQueueService.now(name, data),
        record: oid => RecordsService.getMeta(oid),
      });
    }

    /** Selected request fields only: never include body, cookies, headers or session. */
    public requestContext(req: Sails.Req): Record<string, unknown> {
      const brand = BrandingService.getBrandFromReq(req);
      return {
        brandId: brand?.id,
        portalId: BrandingService.getPortalFromReq(req),
        method: req.method,
        path: req.path,
        ip: req.ip,
        userAgent: req.headers?.['user-agent'],
      };
    }

    public async emitRequestFailure(
      req: Sails.Req,
      eventType: 'authentication.login.failure' | 'authorization.failure',
      source: string,
      subject?: Record<string, unknown>
    ): Promise<void> {
      try {
        const context = this.requestContext(req);
        if (typeof context.brandId !== 'string' || !context.brandId) return;
        await this.emitSecurityEvent({
          brandId: context.brandId,
          portalId: typeof context.portalId === 'string' ? context.portalId : undefined,
          eventType,
          category: eventType === 'authorization.failure' ? 'authorization' : 'authentication',
          severity: 'warning',
          source,
          actor: isRecord(req.user)
            ? { id: req.user.id, username: req.user.username, email: req.user.email }
            : undefined,
          subject,
          requestContext: context,
        });
      } catch {
        sails.log.error(`${this.logHeader} Failed to capture request security event`);
      }
    }
  }
}

declare global {
  let SecurityEventService: Services.SecurityEventService;
}
