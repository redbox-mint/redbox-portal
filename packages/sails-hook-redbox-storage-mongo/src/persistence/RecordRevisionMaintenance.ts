import type { PersistenceOwner } from '@researchdatabox/redbox-core/extensions/storage';
import {
  prismaDatabase,
  prismaRecordRevisionBatches,
  postgresqlRecordRevisionBatches,
  postgresqlRepositoryUrl,
  persistenceOperation,
} from '@researchdatabox/redbox-core/extensions/storage';
import { runRecordRevisionBackfill } from './recordRevisionBackfill.js';
import type { BackfillOptions, RecordRevisionBackfillStats } from './recordRevisionBackfill.js';

export interface RecordRevisionMaintenance {
  readonly backend: 'prisma';
  backfill(options?: BackfillOptions): Promise<RecordRevisionBackfillStats>;
}
export function recordRevisionMaintenance(
  app: PersistenceOwner & { log: Pick<Console, 'warn' | 'info' | 'error'> }
): RecordRevisionMaintenance {
  return {
    backend: 'prisma',
    backfill: options =>
      persistenceOperation(app, async () => {
        const url = postgresqlRepositoryUrl(app, 'record');
        const batches = url
          ? await postgresqlRecordRevisionBatches(app, url)
          : prismaRecordRevisionBatches(await prismaDatabase(app, 'redboxStorage'));
        return runRecordRevisionBackfill(batches, app.log, options);
      }),
  };
}
