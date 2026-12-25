import type { ApplicationMigration } from '@researchdatabox/redbox-core/application';
import { recordRevisionMaintenance } from '../persistence/RecordRevisionMaintenance';
import { RECORD_REVISION_BACKFILL_MIGRATION_NAME } from '../persistence/recordRevisionBackfill';

// Preserve the existing maintenance entry exports; native details live in the adapter.
export {
  RECORD_REVISION_BACKFILL_BATCH_SIZE,
  RECORD_REVISION_BACKFILL_MIGRATION_NAME,
} from '../persistence/recordRevisionBackfill';
export type { RecordRevisionBackfillStats } from '../persistence/recordRevisionBackfill';

export type StorageMigration = ApplicationMigration<Parameters<typeof recordRevisionMaintenance>[0]>;

export const recordRevisionBackfillMigration: StorageMigration = {
  name: RECORD_REVISION_BACKFILL_MIGRATION_NAME,
  async up(params): Promise<void> {
    if (!params?.context) throw new TypeError('Record revision backfill requires a persistence owner.');
    await recordRevisionMaintenance(params.context).backfill();
  },
};
