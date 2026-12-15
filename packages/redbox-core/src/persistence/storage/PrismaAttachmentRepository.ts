import { Services as CoreServices } from '../../CoreService';
import { retainHttpRequestFollowup } from '../../middleware/requestLifetime';
import type { CorePrismaClient } from '../prisma/client';
import { Services as Native } from './PrismaAttachments';

// Preserve the service logger namespace and its lazy Sails lookup.
const AttachmentLogger = class PrismaAttachmentRepository extends CoreServices.Core.Service {
  public get current() {
    return this.logger;
  }
};

export namespace Services {
  export class PrismaAttachmentRepository extends Native.PrismaAttachmentRepository {
    private readonly logging = new AttachmentLogger();

    protected get logger() {
      return this.logging.current;
    }

    constructor(client: CorePrismaClient) {
      super(client, {
        log: { error: message => this.logger.error(message) },
        get emitAccessEvent() {
          if (typeof SecurityEventService === 'undefined') return undefined;
          return SecurityEventService.emitFromAttachmentAudit.bind(SecurityEventService);
        },
        retainFollowup: work => retainHttpRequestFollowup(sails, work),
      });
    }
  }
}
