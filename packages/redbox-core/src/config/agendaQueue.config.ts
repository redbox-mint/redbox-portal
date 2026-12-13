import type { BackoffStrategy } from 'agenda';

/**
 * Agenda Queue Config Interface
 * (sails.config.agendaQueue)
 *
 * Agenda job queue configuration.
 */
import { generation } from './generation.config';

export interface AgendaJobSchedule {
    method: 'every' | 'schedule' | 'now';
    intervalOrSchedule?: string;
    data?: unknown;
    opts?: {
        timezone?: string;
        skipImmediate?: boolean;
        forkMode?: boolean;
    };
}

export type AgendaQueueBackend = 'mongodb' | 'sqs';

const AGENDA_QUEUE_BACKENDS: AgendaQueueBackend[] = ['mongodb', 'sqs'];

export function parseAgendaQueueBackend(value: string | undefined, source = 'agendaQueue.options.backend'): AgendaQueueBackend | undefined {
    if (typeof value === 'undefined') {
        return undefined;
    }
    if ((AGENDA_QUEUE_BACKENDS as string[]).includes(value)) {
        return value as AgendaQueueBackend;
    }
    throw new Error(`Invalid ${source} value '${value}'. Expected one of: ${AGENDA_QUEUE_BACKENDS.join(', ')}.`);
}

export function parseAgendaHistoryRetentionHours(value: string | undefined, source = 'agendaQueue.options.historyRetentionHours'): number | undefined {
    if (typeof value === 'undefined') {
        return undefined;
    }
    const hours = Number(value);
    if (Number.isFinite(hours) && hours >= 0) {
        return hours;
    }
    throw new Error(`Invalid ${source} value '${value}'. Expected a non-negative number of hours.`);
}

export interface AgendaQueueSqsOptions {
    queueUrl: string;
    region?: string;
    endpoint?: string;
    queueType?: 'standard' | 'fifo';
    waitTimeSeconds?: number;
    visibilityTimeout?: number;
    fifoMessageGroupIdStrategy?: 'jobName' | 'fixed';
    fifoMessageGroupId?: string;
    maxMessagesPerPoll?: number;
}

export interface AgendaJobOptions {
    /** Durable automatic retry policy, persisted by the configured Agenda backend. */
    backoff?: BackoffStrategy;
    /** Lock lifetime in milliseconds */
    lockLifetime?: number;
    /** Maximum number of locks */
    lockLimit?: number;
    /** Number of concurrent jobs */
    concurrency?: number;
    /** Priority level */
    priority?: 'lowest' | 'low' | 'normal' | 'high' | 'highest' | number;
}

export interface AgendaJobConfig {
    /** Function to execute: 'service.method' format */
    fnName: string;
    /** Queue backend override */
    backend?: AgendaQueueBackend;
    /** Job options */
    options?: AgendaJobOptions;
    /** Schedule configuration */
    schedule?: AgendaJobSchedule;
}

export interface AgendaJobDefinition extends AgendaJobConfig {
    /** Unique job name */
    name: string;
}

export type AgendaJobsConfig = Record<string, AgendaJobConfig>;

export interface AgendaQueueOptions {
    /** Maximum drain wait in milliseconds; defaults to 30000. A timeout retains resource ownership for retry. */
    drainTimeoutMs?: number;
    /** Default backend for jobs without an override */
    backend?: AgendaQueueBackend;
    /** MongoDB connection string */
    db?: string;
    /** Mongo client limits for Agenda's own connection; both default to 30000ms. */
    mongoOptions?: { socketTimeoutMS?: number; waitQueueTimeoutMS?: number };
    /** MongoDB collection name */
    collection?: string;
    /** Backend connection deadline in milliseconds (default 30000). */
    connectionTimeoutMs?: number;
    /** Default lock lifetime */
    defaultLockLifetime?: number;
    /** Process every interval */
    processEvery?: string;
    /** Hours to retain completed jobs in the history collection */
    historyRetentionHours?: number;
    /** SQS backend configuration */
    sqs?: AgendaQueueSqsOptions;
}

export interface AgendaQueueConfig {
    /** Agenda options */
    options?: AgendaQueueOptions;
    /** Job definitions, keyed by unique job name */
    jobs: AgendaJobsConfig;
}

export const HARVEST_HISTORY_RETENTION_JOB_NAME = 'HarvestRunService-PruneHistory';

export const EXPORT_GENERATE_JOB_NAME = 'ExportService-GenerateCsv';
export const EXPORT_MAINTENANCE_JOB_NAME = 'ExportService-Maintenance';

export const SAVED_REVISION_HOOK_DISPATCH_JOB = 'RecordsService-DispatchSavedRevisionHooks';
export const RECORD_POST_COMMIT_RECONCILIATION_JOB_NAME = 'RecordsService-ReconcilePostCommitSave';

/** Daily orphan reconciliation for content-addressed brand typeface assets (design.md section 12). */
export const BRANDING_TYPEFACE_RECONCILE_JOB_NAME = 'BrandingTypefaceService-ReconcileAssets';

export const agendaQueue: AgendaQueueConfig = {
    options: {
        backend: parseAgendaQueueBackend(process.env['sails__agendaQueue_options_backend'], 'sails__agendaQueue_options_backend') ?? 'mongodb',
        db: process.env['sails__agendaQueue_options_db'] ?? '',
        collection: process.env['sails__agendaQueue_options_collection'] ?? 'agendaJobs',
        processEvery: process.env['sails__agendaQueue_options_processEvery'] ?? '5 seconds',
        historyRetentionHours: parseAgendaHistoryRetentionHours(process.env['sails__agendaQueue_options_historyRetentionHours'], 'sails__agendaQueue_options_historyRetentionHours') ?? 25,
    },
    jobs: {
        [EXPORT_GENERATE_JOB_NAME]: {
            fnName: 'exportservice.generateCsvJob',
            options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 }
        },
        [EXPORT_MAINTENANCE_JOB_NAME]: {
            fnName: 'exportservice.maintenanceJob',
            backend: 'mongodb',
            options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
            schedule: { method: 'every', intervalOrSchedule: '5 minutes', opts: { skipImmediate: true } }
        },
        [HARVEST_HISTORY_RETENTION_JOB_NAME]: {
            fnName: 'harvestrunservice.pruneHistoryJob',
            backend: 'mongodb',
            options: {
                lockLifetime: 10 * 60 * 1000,
                lockLimit: 1,
                concurrency: 1
            },
            schedule: {
                method: 'every',
                intervalOrSchedule: '1 day',
                opts: { skipImmediate: true }
            }
        },
        'SolrSearchService-CreateOrUpdateIndex': {
            fnName: 'solrsearchservice.solrAddOrUpdate',
            options: {
                lockLifetime: 3 * 1000,
                lockLimit: 1,
                concurrency: 1
            }
        },
        'SolrSearchService-DeleteFromIndex': {
            fnName: 'solrsearchservice.solrDelete',
            options: {
                lockLifetime: 3 * 1000,
                lockLimit: 1,
                concurrency: 1
            }
        },
        'RecordsService-RecoverRecordAudit': {
            fnName: 'recordsservice.recoverRecordAudit',
            options: {
                lockLifetime: 30 * 1000,
                lockLimit: 1,
                concurrency: 1,
                // Sails may reload the worker module, so constructor identity is not stable here.
                // Permanent failures are paused by the worker; transient failures keep retrying.
                backoff: ({ attempt, error }) => error.name === 'PermanentAuditWriteError' ? null
                    : Math.min(300000, 1000 * 2 ** Math.min(Math.max(attempt - 1, 0), 9))
            }
        },
        // Retained to drain audit snapshots queued before RecordsService began writing audits directly.
        'RecordsService-StoreRecordAudit': {
            fnName: 'recordsservice.storeRecordAudit',
            options: {
                lockLifetime: 30 * 1000,
                lockLimit: 1,
                concurrency: 1
            }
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
                backoff: ({ attempt }) => attempt < 5 ? Math.min(1000 * 2 ** attempt, 30_000) : null
            }
        },
        'IntegrationAuditService-StoreIntegrationAudit': {
            fnName: 'integrationauditservice.storeIntegrationAudit',
            options: {
                lockLifetime: 30 * 1000,
                lockLimit: 1,
                concurrency: 1
            }
        },
        'IntegrationNotificationService-Dispatch': {
            fnName: 'integrationnotificationservice.dispatch',
            options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 }
        },
        'SecurityEventService-StoreSecurityEvent': {
            fnName: 'securityeventservice.storeSecurityEvent',
            options: { lockLifetime: 30000, lockLimit: 1, concurrency: 1 }
        },
        'SiemForwardingService-ForwardSecurityEvents': {
            fnName: 'siemforwardingservice.forwardSecurityEvents',
            options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 }
        },
        'SiemForwardingService-RetryFailedDeliveries': {
            fnName: 'siemforwardingservice.retryFailedDeliveries',
            options: { lockLifetime: 120000, lockLimit: 1, concurrency: 1 },
            schedule: { method: 'every', intervalOrSchedule: '1 minute' }
        },
        'RaidMintRetryJob': {
            fnName: 'raidservice.mintRetryJob',

        },
        'MoveCompletedJobsToHistory': {
            fnName: 'agendaqueueservice.moveCompletedJobsToHistory',
            schedule: {
                method: 'every',
                intervalOrSchedule: '5 minutes'
            }
        },
        'Figshare-Vocabulary-Schedules': {
            fnName: 'figsharevocabularyservice.scheduledSyncJob', backend: 'mongodb',
            schedule: { method: 'every', intervalOrSchedule: '5 minutes', opts: { skipImmediate: true } },
            options: { concurrency: 1, lockLimit: 1, lockLifetime: 30 * 60 * 1000 }
        },
        'Figshare-SyncRecord': {
            fnName: 'figshareservice.syncRecordJob',
            backend: 'mongodb',
            options: { concurrency: 4, lockLimit: 4, lockLifetime: 120000 }
        },
        'Figshare-Dispatch': {
            fnName: 'figshareservice.dispatchSyncJob', backend: 'mongodb',
            schedule: { method: 'every', intervalOrSchedule: '30 seconds' },
            options: { concurrency: 1, lockLimit: 1, lockLifetime: 120000 }
        },
        'Figshare-PublishAfterUpload-Service': {
            fnName: 'figshareservice.publishAfterUploadFilesJob',
            options: {
                lockLifetime: 120 * 1000,
                lockLimit: 1,
                concurrency: 1
            }
        },
        'Figshare-UploadedFilesCleanup-Service': {
            fnName: 'figshareservice.deleteFilesFromRedbox',
            options: {
                lockLifetime: 120 * 1000,
                lockLimit: 1,
                concurrency: 1
            }
        },
        'Branding-Images-Reconcile': {
            fnName: 'brandinglogoservice.reconcileAssets',
            backend: 'mongodb',
            options: { lockLifetime: 10 * 60 * 1000, lockLimit: 1, concurrency: 1 },
            schedule: { method: 'every', intervalOrSchedule: '1 day', opts: { skipImmediate: true } }
        },
        [BRANDING_TYPEFACE_RECONCILE_JOB_NAME]: {
            fnName: 'brandingtypefaceservice.reconcileAssets',
            backend: 'mongodb',
            options: {
                lockLifetime: 10 * 60 * 1000,
                lockLimit: 1,
                concurrency: 1
            },
            schedule: {
                method: 'every',
                intervalOrSchedule: '1 day',
                opts: {
                    skipImmediate: true
                }
            }
        },
        'GenerationRunService-Execute': {
            fnName: 'generationworkerservice.executeQueuedRun',
            options: {
                lockLifetime: generation.queue.lockLifetimeMs,
                lockLimit: generation.queue.concurrency,
                concurrency: generation.queue.concurrency
            }
        },
        'GenerationRunService-ExpireArtifacts': {
            fnName: 'generationrunservice.expireAbandonedRuns',
            options: {
                lockLifetime: 60 * 1000,
                lockLimit: 1,
                concurrency: 1
            },
            schedule: {
                method: 'every',
                intervalOrSchedule: '15 minutes',
                opts: { skipImmediate: true }
            }
        }
    }
};
