import type { RecordAuditModel } from '../model/storage/RecordAuditModel.js';
import type { StorageService } from '../StorageService.js';
import type { StorageServiceResponse } from '../StorageServiceResponse.js';

type AuditRecord = Record<string, unknown> | RecordAuditModel;

interface RecordAuditFollowups {
  emitSecurityEvent?(record: Record<string, unknown>): Promise<unknown>;
  retainFollowup?(work: Promise<void>): Promise<void>;
}

interface AuditPersistenceResult {
  readonly isSuccessful?: () => unknown;
  readonly success?: unknown;
}

export function auditPersistenceSucceeded(response: AuditPersistenceResult | null | undefined): boolean {
  if (!response) return false;
  try {
    if (typeof response.isSuccessful === 'function') {
      return response.isSuccessful() === true && response.success !== false;
    }
    return response.success === true;
  } catch {
    return false;
  }
}

export class RecordAuditRecorder {
  constructor(
    private readonly storage: () => Pick<StorageService, 'createRecordAudit'> | undefined,
    private readonly followups: RecordAuditFollowups,
    private readonly logError: (message: string) => void,
    private readonly logHeader: string
  ) {}

  async create(record: AuditRecord): Promise<StorageServiceResponse> {
    if (!this.storage()?.createRecordAudit) throw new Error('Durable record audit storage is unavailable.');
    // Resolve the provider again for the write, just as Records did with its storage getter.
    const response = await this.storage()!.createRecordAudit!(record);
    if (!auditPersistenceSucceeded(response)) {
      this.logError(`${this.logHeader} Failed to persist record audit.`);
      return response;
    }
    // An acknowledged replay already emitted its event on the original insert.
    if (response.metadata?.duplicate === true) return response;
    // Optional emission cannot change an already persisted audit outcome.
    const followup = (async () => {
      try {
        // A security event only carries the audit's own enumerable data.
        const auditFields: object = record;
        await this.followups.emitSecurityEvent?.({ ...auditFields });
      } catch {
        this.logError('Failed to emit record audit security event');
      }
    })();
    await (this.followups.retainFollowup ? this.followups.retainFollowup(followup) : followup);
    return response;
  }
}
