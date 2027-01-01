import { createRequire } from 'node:module';
import { coreModuleUrl } from '../utilities/modulePaths.mjs';
import { prepareSessionIndexes } from './sessions/indexes.js';
import type { PersistenceOwner } from './owner.js';
import { initializePersistence } from './runtime.js';
import { PersistenceError } from './errors.js';
import type { PersistenceGroup } from './types.js';
import { prepareAgendaIndexes } from '../queues/indexes.js';
import type { AgendaQueueOptions } from '../config/agendaQueue.config.js';
import type { PersistenceIndexInspection } from './indexes.js';

export interface IndexReport extends Omit<PersistenceIndexInspection, 'datastore'> {
  group: PersistenceGroup | 'cache' | 'agenda' | 'sessions';
}

export interface StorageIndexPreparation {
  inspectPrismaStagedStorage(app: PersistenceOwner): Promise<PersistenceIndexInspection[]>;
  ensurePrismaStagedStorageIndexes(app: PersistenceOwner): Promise<unknown>;
}

const loadMaintenanceModule = createRequire(new URL('persistence/maintenance.js', coreModuleUrl));

/** One entry per group; inspect every group before any explicit DDL. */
export async function prepareSelectedPersistenceIndexes(
  app: PersistenceOwner,
  mode: 'inspect' | 'ensure',
  selected: {
    storage?: StorageIndexPreparation;
    agenda?: AgendaQueueOptions;
    agendaPostgresql?: AgendaQueueOptions;
    session?: Record<string, unknown>;
  } = {}
): Promise<{ mode: string; ready: boolean; groups: IndexReport[] }> {
  await initializePersistence(app);
  const cache = await import('./cache/preflight.js');
  const migration = await import('./migration/preflight.js');
  const reference = await import('./reference/preflight.js');
  const configuration = await import('./configuration/preflight.js');
  const progress = await import('./progress/preflight.js');
  const emails = await import('./email/preflight.js');
  const exportJobs = await import('./exports/preflight.js');
  const harvest = await import('./harvest/preflight.js');
  const siem = await import('./siem/preflight.js');
  const figshare = await import('./figshare/preflight.js');
  const vocabulary = await import('./vocabulary/preflight.js');
  const branding = await import('./branding/preflight.js');
  const identity = await import('./identity/preflight.js');
  const storage = await import('./storage/preflight.js');
  // The optional bundled hook uses the extension entry and its original CommonJS resolution errors.
  const hook: StorageIndexPreparation =
    selected.storage ?? loadMaintenanceModule('@researchdatabox/sails-hook-redbox-storage-mongo/extension');
  const scopes: Array<{
    group: IndexReport['group'];
    inspect(app: PersistenceOwner): Promise<Omit<IndexReport, 'group'>[]>;
    ensure(app: PersistenceOwner): Promise<unknown>;
  }> = [
    {
      group: 'cache',
      inspect: async app => {
        const report = await cache.inspectCachePersistence(app);
        return [
          {
            collection: report.collection ?? 'cacheentry',
            name: report.name ?? 'cacheentry_name_unique',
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
    {
      group: 'emailTemplates',
      inspect: emails.inspectEmailPersistence,
      ensure: emails.ensureEmailPersistenceIndexes,
    },
    {
      group: 'exports',
      inspect: exportJobs.inspectExportPersistence,
      ensure: exportJobs.ensureExportPersistenceIndexes,
    },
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
        ...(await hook.inspectPrismaStagedStorage(app)),
      ],
      ensure: async app => {
        await storage.ensureStoragePersistenceIndexes(app);
        await hook.ensurePrismaStagedStorageIndexes(app);
      },
    },
  ];
  // Standalone maintenance can prepare indexes before the feature is enabled.
  const generation = app.config.generation;
  if (!generation || typeof generation !== 'object' || Reflect.get(generation, 'enabled') !== false) {
    const { inspectGenerationPersistence, ensureGenerationPersistenceIndexes } =
      await import('./generation/preflight.js');
    scopes.push({
      group: 'generation',
      inspect: inspectGenerationPersistence,
      ensure: ensureGenerationPersistenceIndexes,
    });
  }
  if (selected.agenda)
    scopes.push({
      group: 'agenda',
      inspect: app => prepareAgendaIndexes(app, selected.agenda!, 'inspect'),
      ensure: app => prepareAgendaIndexes(app, selected.agenda!, 'ensure'),
    });
  if (selected.agendaPostgresql) {
    const options = selected.agendaPostgresql;
    const { prepareAgendaPostgresqlIndexes } = await import('../queues/postgresql.js');
    scopes.push({
      group: 'agenda',
      inspect: () => prepareAgendaPostgresqlIndexes(options, 'inspect'),
      ensure: () => prepareAgendaPostgresqlIndexes(options, 'ensure'),
    });
  }
  if (selected.session)
    scopes.push({
      group: 'sessions',
      inspect: app => prepareSessionIndexes(app, selected.session!, 'inspect'),
      ensure: app => prepareSessionIndexes(app, selected.session!, 'ensure'),
    });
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
    for (const scope of scopes) await scope.ensure(app);
    groups = await inspect();
  }
  return { mode, ready: groups.every(report => report.index === 'ready' && !report.duplicateKeyGroups), groups };
}
