/**
 * Record Config Interface and Default Values
 * Auto-generated from config/record.js
 */

export interface RecordAuditingConfig {
  enabled: boolean;
  /** Maximum wait for a direct audit write in milliseconds; defaults to 5000. */
  writeTimeoutMs?: number;
  /** Maximum actual audit inserts in flight per RecordsService instance, including timed-out writes. */
  maxConcurrentWrites?: number;
  /** Total short direct-write attempts before durable recovery; defaults to 3. */
  writeAttempts?: number;
  /** Initial Effect retry delay in milliseconds, with exponential backoff and jitter. */
  retryDelayMs?: number;
  /** Separate recovery job so failed new audits do not join the legacy audit backlog. */
  recordAuditRecoveryJobName?: string;
  /** Legacy Agenda job name retained for outstanding audit jobs; new audits write directly to storage. */
  recordAuditJobName: string;
}

export interface RecordBaseUrlConfig {
  redbox: string;
  mint: string;
}

export interface RecordAPIEndpoint {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  readTimeout?: number;
}

export interface RecordContextVariableConfig {
  source: 'request' | 'metadata' | 'record';
  type?: 'session' | 'param' | 'user' | 'header';
  field?: string;
  parseUrl?: boolean;
  searchParams?: string;
}

export interface RecordExportConfig {
  maxRecords: number;
  background?: RecordExportBackgroundConfig;
}

export interface RecordExportBackgroundConfig {
  /** Name of a private disk from storage.disks. */
  diskName?: string;
  /** Download availability, measured from successful completion. */
  retentionHours?: number;
  /** Maximum time spent preparing a CSV after a worker claims it. */
  maxRunMinutes?: number;
  /** Maximum acknowledged queue wait before failing a request, independently of worker execution. */
  maxQueueMinutes?: number;
}

export interface RecordTransferConfig {
  maxRecordsPerPage: number;
}

export interface RecordSearchConfig {
  returnFields: string[];
  maxRecordsPerPage: number;
}

export interface RecordAttachmentsConfig {
  path: string;
  /**
   * Maximum body bytes per TUS PATCH or creation-with-upload request, across all
   * internal storage parts (buffered at up to 8 MiB each). Defaults to
   * record.maxUploadSize. Must be a positive safe integer.
   */
  maxChunkSize?: number;
  store?: 'file' | 's3';
  file?: {
    directory: string;
  };
  s3?: {
    bucket: string;
    region: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    endpoint?: string;
    partSize?: number;
  };
  /** @deprecated Use file.directory instead. */
  stageDir?: string;
  /** Retain conflict-recoverable staged blobs for this bounded interval. */
  stagingExpiryMs?: number;
}

export interface RecordFormConfig {
  htmlSanitizationMode: 'sanitize' | 'reject';
  returnMetadataOnSave: boolean;
  /** Maximum SVG source bytes accepted by the DOM sanitizer. */
  svgMaxBytes?: number;
}

export interface RecordConfig {
  /** Time zone used when converting timestamps to calendar dates. */
  calendarTimeZone?: string;
  auditing: RecordAuditingConfig;
  baseUrl: RecordBaseUrlConfig;
  maxUploadSize: number;
  mongodbDisk: string;
  diskSpaceThreshold: number;
  checkTotalSizeOfFilesInRecordLogLevel?: string;
  processRecordCountersLogLevel?: string;
  api: Record<string, RecordAPIEndpoint>;
  contextVariables: Record<string, RecordContextVariableConfig>;
  export: RecordExportConfig;
  transfer: RecordTransferConfig;
  search: RecordSearchConfig;
  attachments: RecordAttachmentsConfig;
  datastreamService?: string;
  helpEmail: string;
  form?: RecordFormConfig;
}

export const record: RecordConfig = {
  auditing: {
    enabled: true,
    writeTimeoutMs: 5000,
    maxConcurrentWrites: 8,
    writeAttempts: 3,
    retryDelayMs: 100,
    recordAuditRecoveryJobName: 'RecordsService-RecoverRecordAudit',
    recordAuditJobName: 'RecordsService-StoreRecordAudit',
  },
  baseUrl: {
    redbox: 'http://localhost:9000/redbox',
    mint: '',
  },
  maxUploadSize: 1073741824,
  mongodbDisk: '/attachments',
  diskSpaceThreshold: 10737418240,
  datastreamService: 'standarddatastreamservice',
  form: {
    htmlSanitizationMode: 'sanitize',
    returnMetadataOnSave: true,
  },
  api: {
    create: { method: 'post', url: '/api/v1/object/$packageType' },
    search: { method: 'get', url: '/api/v1/search' },
    query: { method: 'post', url: '/api/v2/query' },
    getMeta: { method: 'get', url: '/api/v1/recordmetadata/$oid' },
    info: { method: 'get', url: '/api/v1/info' },
    updateMeta: { method: 'post', url: '/api/v1/recordmetadata/$oid' },
    harvest: { method: 'post', url: '/api/v1.1/harvest/$packageType' },
    getDatastream: { method: 'get', url: '/api/v1/datastream/$oid', readTimeout: 120000 },
    addDatastream: { method: 'post', url: '/api/v1/datastream/$oid' },
    removeDatastream: { method: 'delete', url: '/api/v1/datastream/$oid' },
    addDatastreams: { method: 'put', url: '/api/v1/datastream/$oid' },
    addAndRemoveDatastreams: { method: 'patch', url: '/api/v1/datastream/$oid' },
    listDatastreams: { method: 'get', url: '/api/v2/datastream/$oid/list' },
    getRecordRelationships: { method: 'post', url: '/api/v2/recordmetadata/$oid/relationships' },
    delete: { method: 'delete', url: '/api/v1/object/$oid/delete' },
  },
  contextVariables: {
    '@branding': {
      source: 'request',
      type: 'session',
      field: 'branding',
    },
    '@portal': {
      source: 'request',
      type: 'session',
      field: 'portal',
    },
    '@oid': {
      source: 'request',
      type: 'param',
      field: 'oid',
    },
    '@user_name': {
      source: 'request',
      type: 'user',
      field: 'name',
    },
    '@user_email': {
      source: 'request',
      type: 'user',
      field: 'email',
    },
    '@user_username': {
      source: 'request',
      type: 'user',
      field: 'username',
    },
    '@metadata': {
      source: 'metadata',
    },
    '@record': {
      source: 'record',
    },
  },
  export: {
    maxRecords: 20,
    background: {
      diskName: 'exports',
      retentionHours: 24,
      maxRunMinutes: 60,
      maxQueueMinutes: 24 * 60,
    },
  },
  transfer: {
    maxRecordsPerPage: 1000000,
  },
  search: {
    returnFields: ['title', 'description', 'storage_id'],
    maxRecordsPerPage: 1000000,
  },
  attachments: {
    path: '/attach',
    store: 'file',
    file: {
      directory: '/attachments/staging',
    },
    stagingExpiryMs: 604800000,
  },
  helpEmail: 'support@redboxresearchdata.com.au',
};
