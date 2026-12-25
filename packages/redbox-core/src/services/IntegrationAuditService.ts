import { hostService, drainBeforeShutdown } from './hostService';
import { Services as Owned } from '../queries/IntegrationAudits';
import type { StorageService } from '../StorageService';
export type {
  IntegrationAuditContext,
  IntegrationAuditLogResult,
  IntegrationAuditTraceEvent,
  IntegrationAuditTraceRecord,
  IntegrationAuditTraceLogResult,
  IntegrationOutcomeSeverity,
  IntegrationOutcome,
  IntegrationStatusRecordContext,
  IntegrationStatusSummary,
  IntegrationOutcomeMapper,
} from '../queries/IntegrationAudits';

export namespace Services {
  export class IntegrationAuditService extends hostService(Owned.IntegrationAuditService) {
    storageService!: StorageService;
    protected override _exportedMethods: string[] = [
      'init',
      'startAudit',
      'completeAudit',
      'failAudit',
      'getAuditLog',
      'getTraceAuditLog',
      'getStatusSummary',
      'getStatusSummaryWithOutcomes',
      'registerOutcomeMapper',
      'storeIntegrationAudit',
    ];

    constructor() {
      const storage = () => this.storageService;
      super({
        get storage() { return storage(); },
        get log() { return sails.log; },
        get environment() { return String(sails.config.environment ?? process.env.NODE_ENV ?? ''); },
        enqueue: (name, entry) => AgendaQueueService.now(name, entry),
        emitSecurityEvent: async entry => {
          if (typeof SecurityEventService !== 'undefined') await SecurityEventService.emitFromIntegrationAudit(entry);
        },
        storageRejected: response => {
          if (!_.isEmpty(response?.message)) {
            sails.log.error(`${this.logHeader} Storage response message: ${response.message}`);
          }
          if (!_.isNil(response?.details)) {
            sails.log.error(`${this.logHeader} Storage response details: ${JSON.stringify(response.details)}`);
          }
        },
      });
    }

    private shutdownRegistered = false;
    public override async init(): Promise<void> {
      if (this.shutdownRegistered) return;
      this.shutdownRegistered = true;
      this.registerSailsHook('after', ['hook:redbox:storage:ready', 'hook:redbox:datastream:ready', 'ready'],
        () => this.getServices());
      drainBeforeShutdown(this);
    }

    private getServices(ref: IntegrationAuditService = this) {
      ref.getStorageService(ref);
    }

    getStorageService(ref: IntegrationAuditService = this) {
      ref.storageService = sails.services[sails.config.storage.serviceName] as unknown as StorageService;
    }
  }
}

declare global {
  let IntegrationAuditService: Services.IntegrationAuditService;
}
