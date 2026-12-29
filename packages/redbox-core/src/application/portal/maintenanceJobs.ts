import type { Services as Logos } from '../../branding/BrandingLogo';
import type { PersistenceOwner } from '../../persistence/owner';
import { mongoDatabase } from '../../persistence/runtime';
import type { AgendaJobHandler } from '../../queues/AgendaQueue';
import type { Services as Harvest } from '../../records/HarvestRuns';
import type { Services as Records } from '../../records/Records';
import type { StorageService } from '../../StorageService';
import { pruneHarvestHistory } from '../../utilities/HarvestHistoryRetention';
import type { Services as Vocabulary } from '../../vocabulary/FigshareVocabulary';

type HarvestInput = ConstructorParameters<typeof Harvest.HarvestRunService>[0];

/** HarvestRunService snapshots settings and tracks the entire provider promise during drain. */
export function portalHarvestRetention(
  owner: PersistenceOwner,
  database: typeof mongoDatabase = mongoDatabase
): NonNullable<HarvestInput['pruneHistory']> {
  return async (config, options, heartbeat) =>
    pruneHarvestHistory(await database(owner, 'mongodb'), config, options, heartbeat);
}

interface MaintenanceDomains {
  harvest(): Pick<Harvest.HarvestRunService, 'pruneHistoryJob'>;
  records(): Pick<Records.Records, 'recoverRecordAudit' | 'dispatchSavedRevisionHooks'> & {
    storageService: Pick<StorageService, 'pendingSavedRevisionHooks' | 'acknowledgeSavedRevisionHooks'>;
  };
  vocabulary(): Pick<Vocabulary.FigshareVocabularyService, 'scheduledSyncJob'>;
  logos(): Pick<Logos.BrandingLogo, 'reconcileAssets'>;
}

/** Definitions precede activation. Resolve the selected domains only on delivery. */
export function portalMaintenanceJobs(domains: MaintenanceDomains) {
  return {
    'harvestrunservice.pruneHistoryJob': async job => {
      await domains.harvest().pruneHistoryJob(job);
    },
    'recordsservice.recoverRecordAudit': async job => {
      // The generic recovery boundary reads attrs and invokes disable/save on the original Job.
      await domains.records().recoverRecordAudit(job as typeof job & Record<string, unknown>);
    },
    'recordsservice.dispatchSavedRevisionHooks': async () => {
      const records = domains.records();
      const storage = records.storageService;
      if (typeof storage.pendingSavedRevisionHooks !== 'function' ||
          typeof storage.acknowledgeSavedRevisionHooks !== 'function')
        throw new Error('Saved revision dispatch requires storage pending and acknowledgement operations.');
      await records.dispatchSavedRevisionHooks();
    },
    'figsharevocabularyservice.scheduledSyncJob': async () => {
      await domains.vocabulary().scheduledSyncJob();
    },
    'brandinglogoservice.reconcileAssets': async () => {
      // Use configured clock and grace defaults. The Agenda delivery is not an options object.
      await domains.logos().reconcileAssets();
    },
  } satisfies Record<string, AgendaJobHandler>;
}
