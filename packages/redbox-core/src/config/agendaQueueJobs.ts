import type { AgendaJobsConfig } from './agendaQueue.config.js';

export const HARVEST_HISTORY_RETENTION_JOB_NAME = 'HarvestRunService-PruneHistory';
export const EXPORT_GENERATE_JOB_NAME = 'ExportService-GenerateCsv';
export const EXPORT_MAINTENANCE_JOB_NAME = 'ExportService-Maintenance';
export const SAVED_REVISION_HOOK_DISPATCH_JOB = 'RecordsService-DispatchSavedRevisionHooks';
export const RECORD_POST_COMMIT_RECONCILIATION_JOB_NAME = 'RecordsService-ReconcilePostCommitSave';

/** Daily orphan reconciliation for content-addressed brand typeface assets (design.md section 12). */
export const BRANDING_TYPEFACE_RECONCILE_JOB_NAME = 'BrandingTypefaceService-ReconcileAssets';

/** Offline job data. The host binds handlers and environment values explicitly. */
export const agendaQueueDefaultJobs: AgendaJobsConfig = {
  [HARVEST_HISTORY_RETENTION_JOB_NAME]: {
    fnName: 'harvestrunservice.pruneHistoryJob',
    backend: 'mongodb',
    options: { lockLifetime: 10 * 60 * 1000, lockLimit: 1, concurrency: 1 },
    schedule: { method: 'every', intervalOrSchedule: '1 day', opts: { skipImmediate: true } },
  },
  [EXPORT_GENERATE_JOB_NAME]: {
    fnName: 'exportservice.generateCsvJob',
    options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
  },
  [EXPORT_MAINTENANCE_JOB_NAME]: {
    fnName: 'exportservice.maintenanceJob',
    backend: 'mongodb',
    options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
    schedule: { method: 'every', intervalOrSchedule: '5 minutes', opts: { skipImmediate: true } },
  },
  'SolrSearchService-CreateOrUpdateIndex': {
    fnName: 'solrsearchservice.solrAddOrUpdate',
    options: {
      lockLifetime: 3 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
  },
  'SolrSearchService-DeleteFromIndex': {
    fnName: 'solrsearchservice.solrDelete',
    options: {
      lockLifetime: 3 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
  },
  'RecordsService-RecoverRecordAudit': {
    fnName: 'recordsservice.recoverRecordAudit',
    options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
  },
  // Drain snapshots submitted before direct audit persistence was enabled.
  'RecordsService-StoreRecordAudit': {
    fnName: 'recordsservice.storeRecordAudit',
    options: {
      lockLifetime: 30 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
  },
  [SAVED_REVISION_HOOK_DISPATCH_JOB]: {
    fnName: 'recordsservice.dispatchSavedRevisionHooks',
    backend: 'mongodb',
    schedule: { method: 'every', intervalOrSchedule: '15 seconds' },
    options: { concurrency: 1, lockLimit: 1, lockLifetime: 120000 },
  },
  [RECORD_POST_COMMIT_RECONCILIATION_JOB_NAME]: {
    fnName: 'recordsservice.reconcilePostCommitSave',
    options: {
      lockLifetime: 30 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
  },
  'IntegrationAuditService-StoreIntegrationAudit': {
    fnName: 'integrationauditservice.storeIntegrationAudit',
    options: {
      lockLifetime: 30 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
  },
  'IntegrationNotificationService-Dispatch': {
    fnName: 'integrationnotificationservice.dispatch',
    options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
  },
  'SecurityEventService-StoreSecurityEvent': {
    fnName: 'securityeventservice.storeSecurityEvent',
    options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 },
  },
  'SiemForwardingService-ForwardSecurityEvents': {
    fnName: 'siemforwardingservice.forwardSecurityEvents',
    options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
  },
  'SiemForwardingService-RetryFailedDeliveries': {
    fnName: 'siemforwardingservice.retryFailedDeliveries',
    options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
    schedule: { method: 'every', intervalOrSchedule: '1 minute' },
  },
  RaidMintRetryJob: {
    fnName: 'raidservice.mintRetryJob',
  },
  MoveCompletedJobsToHistory: {
    fnName: 'agendaqueueservice.moveCompletedJobsToHistory',
    schedule: {
      method: 'every',
      intervalOrSchedule: '5 minutes',
    },
  },
  'Figshare-Vocabulary-Schedules': {
    fnName: 'figsharevocabularyservice.scheduledSyncJob',
    backend: 'mongodb',
    schedule: { method: 'every', intervalOrSchedule: '5 minutes', opts: { skipImmediate: true } },
    options: { concurrency: 1, lockLimit: 1, lockLifetime: 30 * 60 * 1000 },
  },
  'Figshare-SyncRecord': {
    fnName: 'figshareservice.syncRecordJob',
    options: { concurrency: 4, lockLimit: 4, lockLifetime: 120000 },
  },
  'Figshare-Dispatch': {
    fnName: 'figshareservice.dispatchSyncJob',
    backend: 'mongodb',
    schedule: { method: 'every', intervalOrSchedule: '30 seconds' },
    options: { concurrency: 1, lockLimit: 1, lockLifetime: 120000 },
  },
  'Figshare-PublishAfterUpload-Service': {
    fnName: 'figshareservice.publishAfterUploadFilesJob',
    options: {
      lockLifetime: 120 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
  },
  'Figshare-UploadedFilesCleanup-Service': {
    fnName: 'figshareservice.deleteFilesFromRedbox',
    options: {
      lockLifetime: 120 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
  },
  [BRANDING_TYPEFACE_RECONCILE_JOB_NAME]: {
    fnName: 'brandingtypefaceservice.reconcileAssets',
    backend: 'mongodb',
    options: {
      lockLifetime: 10 * 60 * 1000,
      lockLimit: 1,
      concurrency: 1,
    },
    schedule: {
      method: 'every',
      intervalOrSchedule: '1 day',
      opts: {
        skipImmediate: true,
      },
    },
  },
};

export function generationQueueJobs(
  queue: import('./generation.config.js').GenerationConfig['queue']
): AgendaJobsConfig {
  return {
    [queue.executeJobName]: {
      fnName: 'generationworkerservice.executeQueuedRun',
      options: { lockLifetime: queue.lockLifetimeMs, lockLimit: queue.concurrency, concurrency: queue.concurrency },
    },
    [queue.cleanupJobName]: {
      fnName: 'generationrunservice.expireAbandonedRuns',
      options: { lockLifetime: 60000, lockLimit: 1, concurrency: 1 },
      schedule: { method: 'every', intervalOrSchedule: '15 minutes', opts: { skipImmediate: true } },
    },
  };
}
