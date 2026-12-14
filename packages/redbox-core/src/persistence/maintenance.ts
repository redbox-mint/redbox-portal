import type { AgendaQueueOptions } from '../config/agendaQueue.config';
import type { PersistenceOwner } from './owner';
import {
  canBootstrapPersistence,
  initializeOwnedPersistence,
  initializePersistence,
  runAcceptedPersistenceWork,
} from './runtime';
import { PersistenceError } from './errors';
import type { PersistenceGroup } from './types';
import type { PersistenceIndexInspection } from './indexes';

export interface IndexReport extends Omit<PersistenceIndexInspection, 'datastore'> {
  group: PersistenceGroup | 'cache' | 'agenda' | 'sessions';
}

export interface StorageIndexPreparation {
  inspectPrismaStagedStorage(app: PersistenceOwner): Promise<PersistenceIndexInspection[]>;
  ensurePrismaStagedStorageIndexes(app: PersistenceOwner): Promise<unknown>;
}

interface Selection {
  storage: StorageIndexPreparation;
  agenda?: AgendaQueueOptions;
  session?: Record<string, unknown>;
}

type Mode = 'inspect' | 'ensure';

// A runtime provider can return unchecked values. Snapshot only the declared fields
// so later readiness checks never reread provider getters or publish extra data.
function stagedReports(rows: PersistenceIndexInspection[]): PersistenceIndexInspection[] {
  try {
    if (!Array.isArray(rows)) throw new TypeError();
    const reports: PersistenceIndexInspection[] = [];
    const length = rows.length;
    for (let i = 0; i < length; i++) {
      const row = rows[i];
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new TypeError();
      const { datastore, collection, name, index, duplicateKeyGroups } = row;
      if (
        (datastore !== 'mongodb' && datastore !== 'redboxStorage') ||
        typeof collection !== 'string' ||
        !collection.trim() ||
        typeof name !== 'string' ||
        !name.trim() ||
        (index !== 'ready' && index !== 'missing' && index !== 'conflicting') ||
        (duplicateKeyGroups !== undefined && (!Number.isSafeInteger(duplicateKeyGroups) || duplicateKeyGroups < 0))
      )
        throw new TypeError();
      reports.push({
        datastore,
        collection,
        name,
        index,
        ...(duplicateKeyGroups !== undefined && { duplicateKeyGroups }),
      });
    }
    return reports;
  } catch {
    throw new PersistenceError('index-inspection', 'Invalid staged storage index inspection result.');
  }
}

function storageProvider(selected?: Selection): StorageIndexPreparation {
  try {
    const provider: StorageIndexPreparation = selected
      ? selected.storage
      : require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/preflight');
    const { inspectPrismaStagedStorage, ensurePrismaStagedStorageIndexes } = provider;
    if (typeof inspectPrismaStagedStorage !== 'function' || typeof ensurePrismaStagedStorageIndexes !== 'function')
      throw new TypeError();
    return {
      inspectPrismaStagedStorage: inspectPrismaStagedStorage.bind(provider),
      ensurePrismaStagedStorageIndexes: ensurePrismaStagedStorageIndexes.bind(provider),
    };
  } catch {
    throw new PersistenceError('configuration', 'Storage index preparation methods are unavailable.');
  }
}

/** The caller owns cleanup. Hold admission through the final inspection. */
export async function prepareSelectedPersistenceIndexes(
  ...args: [app: Sails.Application, mode: Mode] | [app: PersistenceOwner, mode: Mode, selected: Selection]
): Promise<{ mode: string; ready: boolean; groups: IndexReport[] }> {
  const [app, mode, selected] = args;
  if (!canBootstrapPersistence(app)) throw new PersistenceError('lifecycle', 'Persistence is unavailable or draining.');
  if (args.length === 2) await initializePersistence(args[0]);
  else {
    if (!selected) throw new PersistenceError('configuration', 'Storage index preparation is required.');
    initializeOwnedPersistence(app);
  }
  return runAcceptedPersistenceWork(app, () => prepareIndexes(app, mode, selected));
}

async function prepareIndexes(app: PersistenceOwner, mode: Mode, selected?: Selection) {
  const hook = storageProvider(selected);
  const cache = require('./cache/preflight') as typeof import('./cache/preflight');
  const migration = require('./migration/preflight') as typeof import('./migration/preflight');
  const reference = require('./reference/preflight') as typeof import('./reference/preflight');
  const configuration = require('./configuration/preflight') as typeof import('./configuration/preflight');
  const progress = require('./progress/preflight') as typeof import('./progress/preflight');
  const { savedGridPreflight } = require('./saved-grid/preflight') as typeof import('./saved-grid/preflight');
  const harvest = require('./harvest/preflight') as typeof import('./harvest/preflight');
  const siem = require('./siem/preflight') as typeof import('./siem/preflight');
  const figshare = require('./figshare/preflight') as typeof import('./figshare/preflight');
  const vocabulary = require('./vocabulary/preflight') as typeof import('./vocabulary/preflight');
  const branding = require('./branding/preflight') as typeof import('./branding/preflight');
  const identity = require('./identity/preflight') as typeof import('./identity/preflight');
  const storage = require('./storage/preflight') as typeof import('./storage/preflight');
  const email = require('./email/preflight') as typeof import('./email/preflight');
  const exportJob = require('./export-job/preflight') as typeof import('./export-job/preflight');
  const renditionJob = require('./rendition-job/preflight') as typeof import('./rendition-job/preflight');
  const generationModel = require('./generation-model/preflight') as typeof import('./generation-model/preflight');
  const knowledge = require('./knowledge/preflight') as typeof import('./knowledge/preflight');
  const generationProfile =
    require('./generation-profile/preflight') as typeof import('./generation-profile/preflight');
  const generationRun = require('./generation-run/preflight') as typeof import('./generation-run/preflight');
  const generationProvenance =
    require('./generation-provenance/preflight') as typeof import('./generation-provenance/preflight');
  const scopes: Array<{
    group: IndexReport['group'];
    inspect(app: PersistenceOwner): Promise<Omit<IndexReport, 'group'>[]>;
    preflight?(app: PersistenceOwner): Promise<unknown>;
    ensure(app: PersistenceOwner): Promise<unknown>;
  }> = [
    {
      group: 'cache',
      inspect: async app => {
        const report = await cache.inspectCachePersistence(app);
        return [
          {
            collection: 'cacheentry',
            name: 'cacheentry_name_unique',
            index: report.index,
            duplicateKeyGroups: report.duplicateNameGroups,
          },
        ];
      },
      ensure: cache.ensureCachePersistenceIndex,
    },
    {
      group: 'migration',
      inspect: async app => [await migration.inspectMigrationPersistence(app)],
      ensure: migration.ensureMigrationPersistenceIndex,
    },
    {
      group: 'reference',
      inspect: reference.inspectReferencePersistence,
      ensure: reference.ensureReferencePersistenceIndexes,
    },
    {
      group: 'configuration',
      inspect: configuration.inspectConfigurationPersistence,
      ensure: configuration.ensureConfigurationPersistenceIndexes,
    },
    {
      group: 'progress',
      inspect: progress.inspectProgressPersistence,
      ensure: progress.ensureProgressPersistenceIndexes,
    },
    { group: 'saved-grid', ...savedGridPreflight },
    { group: 'harvest', inspect: harvest.inspectHarvestPersistence, ensure: harvest.ensureHarvestPersistenceIndexes },
    { group: 'siem', inspect: siem.inspectSiemPersistence, ensure: siem.ensureSiemPersistenceIndexes },
    {
      group: 'figshare',
      inspect: figshare.inspectFigsharePersistence,
      ensure: figshare.ensureFigsharePersistenceIndexes,
    },
    {
      group: 'vocabulary',
      inspect: vocabulary.inspectVocabularyPersistence,
      ensure: vocabulary.ensureVocabularyPersistenceIndexes,
    },
    {
      group: 'branding',
      inspect: branding.inspectBrandingPersistence,
      ensure: branding.ensureBrandingPersistenceIndexes,
    },
    {
      group: 'identity',
      inspect: identity.inspectIdentityPersistence,
      ensure: identity.ensureIdentityPersistenceIndexes,
    },
    {
      group: 'storage',
      inspect: async app => [
        ...(await storage.inspectStoragePersistence(app)),
        ...stagedReports(await hook.inspectPrismaStagedStorage(app)),
      ],
      ensure: async app => {
        await storage.ensureStoragePersistenceIndexes(app);
        await hook.ensurePrismaStagedStorageIndexes(app);
      },
    },
    {
      group: 'export-job',
      inspect: exportJob.inspectExportJobPersistence,
      ensure: exportJob.ensureExportJobPersistenceIndexes,
    },
    {
      group: 'rendition-job',
      inspect: renditionJob.inspectRenditionJobPersistence,
      ensure: renditionJob.ensureRenditionJobPersistenceIndexes,
    },
    {
      group: 'generation-model',
      inspect: generationModel.inspectGenerationModelPersistence,
      ensure: generationModel.ensureGenerationModelPersistenceIndexes,
    },
    {
      group: 'knowledge',
      inspect: knowledge.inspectKnowledgePersistence,
      ensure: knowledge.ensureKnowledgePersistenceIndexes,
    },
    {
      group: 'generation-profile',
      inspect: generationProfile.inspectGenerationProfilePersistence,
      ensure: generationProfile.ensureGenerationProfilePersistenceIndexes,
    },
    {
      group: 'generation-run',
      inspect: generationRun.inspectGenerationRunPersistence,
      ensure: generationRun.ensureGenerationRunPersistenceIndexes,
    },
    {
      group: 'generation-provenance',
      inspect: generationProvenance.inspectGenerationProvenancePersistence,
      ensure: generationProvenance.ensureGenerationProvenancePersistenceIndexes,
    },
    {
      group: 'email',
      inspect: email.inspectEmailPersistence,
      ensure: email.ensureEmailPersistenceIndexes,
    },
  ];
  const { agenda, session } = selected ?? {};
  if (agenda) {
    const { prepareAgendaIndexes } = require('../queues/indexes') as typeof import('../queues/indexes');
    scopes.push({
      group: 'agenda',
      inspect: app => prepareAgendaIndexes(app, agenda, 'inspect'),
      preflight: app => prepareAgendaIndexes(app, agenda, 'preflight'),
      ensure: app => prepareAgendaIndexes(app, agenda, 'ensure'),
    });
  }
  if (session) {
    const { prepareSessionIndexes } = require('./sessions/indexes') as typeof import('./sessions/indexes');
    scopes.push({
      group: 'sessions',
      inspect: app => prepareSessionIndexes(app, session, 'inspect'),
      ensure: app => prepareSessionIndexes(app, session, 'ensure'),
    });
  }
  const inspect = async (): Promise<IndexReport[]> => {
    const reports: IndexReport[] = [];
    try {
      for (const scope of scopes)
        reports.push(...(await scope.inspect(app)).map(report => ({ ...report, group: scope.group })));
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      throw new PersistenceError(
        'index-inspection',
        'Persistence index inspection failed. Check effective application configuration and permissions.'
      );
    }
    return reports;
  };
  let groups = await inspect();
  if (mode === 'ensure' && !groups.some(report => report.index === 'conflicting' || report.duplicateKeyGroups)) {
    try {
      // Agenda readiness checks definitions only. Audit missing keys before any scope writes.
      for (const scope of scopes) await scope.preflight?.(app);
      for (const scope of scopes) await scope.ensure(app);
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      throw new PersistenceError('index-ensure', 'Persistence index preparation failed. Check data and permissions.');
    }
    groups = await inspect();
  }
  return { mode, ready: groups.every(report => report.index === 'ready' && !report.duplicateKeyGroups), groups };
}
