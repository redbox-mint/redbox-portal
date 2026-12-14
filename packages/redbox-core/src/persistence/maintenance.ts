import { initializePersistence } from './runtime';
import { PersistenceError } from './errors';
import type { PersistenceGroup } from './types';
import type { PersistenceIndexInspection } from './indexes';

interface IndexReport extends Omit<PersistenceIndexInspection, 'datastore'> {
  group: PersistenceGroup | 'cache';
}

/** One entry per group; inspect every group before any explicit DDL. */
export async function prepareSelectedPersistenceIndexes(
  app: Sails.Application,
  mode: 'inspect' | 'ensure'
): Promise<{ mode: string; ready: boolean; groups: IndexReport[] }> {
  await initializePersistence(app);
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
  const hook = require('@researchdatabox/sails-hook-redbox-storage-mongo/dist/persistence/preflight') as {
    inspectPrismaStagedStorage(app: Sails.Application): Promise<PersistenceIndexInspection[]>;
    ensurePrismaStagedStorageIndexes(app: Sails.Application): Promise<unknown>;
  };
  const email = require('./email/preflight') as typeof import('./email/preflight');
  const exportJob = require('./export-job/preflight') as typeof import('./export-job/preflight');
  const renditionJob = require('./rendition-job/preflight') as typeof import('./rendition-job/preflight');
  const generationModel = require('./generation-model/preflight') as typeof import('./generation-model/preflight');
  const knowledge = require('./knowledge/preflight') as typeof import('./knowledge/preflight');
  const generationProfile = require('./generation-profile/preflight') as typeof import('./generation-profile/preflight');
  const generationRun = require('./generation-run/preflight') as typeof import('./generation-run/preflight');
  const generationProvenance = require('./generation-provenance/preflight') as typeof import('./generation-provenance/preflight');
  const scopes: Array<{
    group: IndexReport['group'];
    inspect(app: Sails.Application): Promise<Omit<IndexReport, 'group'>[]>;
    ensure(app: Sails.Application): Promise<unknown>;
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
        ...(await hook.inspectPrismaStagedStorage(app)),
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
