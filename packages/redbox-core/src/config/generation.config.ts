import { z } from 'zod';
import type { ConfigurationInput } from '../configuration/resolution.js';

const positive = z.number().int().positive();
const nonnegative = z.number().int().nonnegative();
const strings = z.array(z.string().trim().min(1));
export const generationSchema = z.strictObject({
  enabled: z.boolean(),
  adapters: strings.min(1),
  documents: z.strictObject({
    maxFiles: positive,
    maxFileBytes: positive,
    maxTextBytes: positive,
    maxPages: positive,
    timeoutMs: positive,
    concurrency: positive,
  }),
  bootstrap: z.strictObject({ enabled: z.boolean(), directory: z.string().min(1) }),
  artifacts: z.strictObject({
    encryptionKeyRef: z.string(),
    encryptionKeyId: z.string().min(1),
    operationalExpiryMinutes: positive,
    diagnosticRetentionDays: nonnegative,
    maxDiagnosticRetentionDays: nonnegative.max(30),
  }),
  provider: z.strictObject({
    timeoutMs: positive,
    maxRequestBytes: positive,
    maxResponseBytes: positive,
    maxRetries: nonnegative,
  }),
  context: z.strictObject({
    maxTotalBytes: positive,
    maxFieldBytes: positive,
    maxKnowledgeChunks: positive,
    maxChunkBytes: positive,
  }),
  queue: z.strictObject({
    executeJobName: z.literal('GenerationRunService-Execute'),
    cleanupJobName: z.literal('GenerationRunService-ExpireArtifacts'),
    concurrency: positive,
    lockLifetimeMs: positive,
  }),
  limits: z.strictObject({
    perUserConcurrentRuns: positive,
    perBrandConcurrentRuns: positive,
    perUserDailyRuns: positive,
    perBrandDailyRuns: positive,
  }),
  polling: z.strictObject({ minMs: positive, maxMs: positive }),
  outbound: z.strictObject({ allowedHosts: strings }),
  diagnostics: z.strictObject({ allowAdminDiagnostics: z.boolean() }),
});

export type GenerationConfig = z.infer<typeof generationSchema>;

export const generation: GenerationConfig = {
  documents: {
    maxFiles: 5,
    maxFileBytes: 5 * 1024 * 1024,
    maxTextBytes: 64_000,
    maxPages: 200,
    timeoutMs: 15_000,
    concurrency: 2,
  },
  enabled: false,
  adapters: ['bedrock', 'openrouter', 'fake'],
  bootstrap: {
    enabled: true,
    directory: 'generation',
  },
  artifacts: {
    encryptionKeyRef: '',
    encryptionKeyId: 'generation-v1',
    operationalExpiryMinutes: 120,
    diagnosticRetentionDays: 7,
    maxDiagnosticRetentionDays: 30,
  },
  provider: {
    timeoutMs: 90_000,
    maxRequestBytes: 512_000,
    maxResponseBytes: 256_000,
    maxRetries: 1,
  },
  context: {
    maxTotalBytes: 256_000,
    maxFieldBytes: 16_000,
    maxKnowledgeChunks: 40,
    maxChunkBytes: 8_000,
  },
  queue: {
    executeJobName: 'GenerationRunService-Execute',
    cleanupJobName: 'GenerationRunService-ExpireArtifacts',
    concurrency: 2,
    lockLifetimeMs: 120_000,
  },
  limits: {
    perUserConcurrentRuns: 2,
    perBrandConcurrentRuns: 10,
    perUserDailyRuns: 25,
    perBrandDailyRuns: 500,
  },
  polling: {
    minMs: 1_000,
    maxMs: 10_000,
  },
  outbound: {
    allowedHosts: ['openrouter.ai'],
  },
  diagnostics: {
    allowAdminDiagnostics: false,
  },
};

const fail = (message: string): never => {
  throw new Error(`Invalid generation configuration: ${message}`);
};

export function validateGenerationConfig(config: GenerationConfig): GenerationConfig {
  if (
    config.artifacts.diagnosticRetentionDays < 0 ||
    config.artifacts.diagnosticRetentionDays > config.artifacts.maxDiagnosticRetentionDays
  ) {
    fail(`diagnosticRetentionDays must be between 0 and ${config.artifacts.maxDiagnosticRetentionDays}`);
  }
  const positiveValues: Array<[string, number]> = [
    ...Object.entries(config.documents).map(([key, value]): [string, number] => [`documents.${key}`, value]),
    ['operationalExpiryMinutes', config.artifacts.operationalExpiryMinutes],
    ['provider.timeoutMs', config.provider.timeoutMs],
    ['provider.maxRequestBytes', config.provider.maxRequestBytes],
    ['provider.maxResponseBytes', config.provider.maxResponseBytes],
    ['context.maxTotalBytes', config.context.maxTotalBytes],
    ['context.maxFieldBytes', config.context.maxFieldBytes],
    ['context.maxKnowledgeChunks', config.context.maxKnowledgeChunks],
    ['context.maxChunkBytes', config.context.maxChunkBytes],
    ['queue.concurrency', config.queue.concurrency],
    ['queue.lockLifetimeMs', config.queue.lockLifetimeMs],
    ['limits.perUserConcurrentRuns', config.limits.perUserConcurrentRuns],
    ['limits.perBrandConcurrentRuns', config.limits.perBrandConcurrentRuns],
    ['limits.perUserDailyRuns', config.limits.perUserDailyRuns],
    ['limits.perBrandDailyRuns', config.limits.perBrandDailyRuns],
    ['polling.minMs', config.polling.minMs],
    ['polling.maxMs', config.polling.maxMs],
  ];
  for (const [name, value] of positiveValues) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      fail(`${name} must be positive`);
    }
  }
  if (!Number.isInteger(config.provider.maxRetries) || config.provider.maxRetries < 0) {
    fail('provider.maxRetries must be a non-negative integer');
  }
  if (
    config.context.maxFieldBytes > config.context.maxTotalBytes ||
    config.context.maxChunkBytes > config.context.maxTotalBytes
  ) {
    fail('individual context limits must not exceed context.maxTotalBytes');
  }
  if (config.polling.maxMs < config.polling.minMs) {
    fail('polling.maxMs must be greater than or equal to polling.minMs');
  }
  if (config.enabled && !config.artifacts.encryptionKeyRef.trim()) {
    fail('artifacts.encryptionKeyRef is required when generation is enabled');
  }
  if (!config.adapters.length) {
    fail('at least one adapter must be configured');
  }
  return config;
}

// The v6 loader applies only declared inputs and validates the merged configuration offline.
const parseBoolean = (value: string) => z.enum(['true', 'false']).parse(value.trim().toLowerCase()) === 'true';
const parseList = (value: string) =>
  value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
const parseText = (value: string) => value;
export const generationEnvironmentInputs: Record<string, ConfigurationInput> = {
  REDBOX_GENERATION_DOCUMENTS_MAX_FILES: { path: ['generation', 'documents', 'maxFiles'], parse: Number },
  REDBOX_GENERATION_DOCUMENTS_MAX_FILE_BYTES: { path: ['generation', 'documents', 'maxFileBytes'], parse: Number },
  REDBOX_GENERATION_DOCUMENTS_MAX_TEXT_BYTES: { path: ['generation', 'documents', 'maxTextBytes'], parse: Number },
  REDBOX_GENERATION_DOCUMENTS_MAX_PAGES: { path: ['generation', 'documents', 'maxPages'], parse: Number },
  REDBOX_GENERATION_DOCUMENTS_TIMEOUT_MS: { path: ['generation', 'documents', 'timeoutMs'], parse: Number },
  REDBOX_GENERATION_DOCUMENTS_CONCURRENCY: { path: ['generation', 'documents', 'concurrency'], parse: Number },
  REDBOX_GENERATION_ENABLED: { path: ['generation', 'enabled'], parse: parseBoolean },
  REDBOX_GENERATION_ADAPTERS: { path: ['generation', 'adapters'], parse: parseList },
  REDBOX_GENERATION_BOOTSTRAP_ENABLED: { path: ['generation', 'bootstrap', 'enabled'], parse: parseBoolean },
  REDBOX_GENERATION_BOOTSTRAP_DIRECTORY: { path: ['generation', 'bootstrap', 'directory'], parse: parseText },
  REDBOX_GENERATION_ARTIFACTS_ENCRYPTION_KEY_REF: {
    path: ['generation', 'artifacts', 'encryptionKeyRef'],
    parse: parseText,
  },
  REDBOX_GENERATION_ARTIFACTS_ENCRYPTION_KEY_ID: {
    path: ['generation', 'artifacts', 'encryptionKeyId'],
    parse: parseText,
  },
  REDBOX_GENERATION_ARTIFACTS_OPERATIONAL_EXPIRY_MINUTES: {
    path: ['generation', 'artifacts', 'operationalExpiryMinutes'],
    parse: Number,
  },
  REDBOX_GENERATION_ARTIFACTS_DIAGNOSTIC_RETENTION_DAYS: {
    path: ['generation', 'artifacts', 'diagnosticRetentionDays'],
    parse: Number,
  },
  REDBOX_GENERATION_PROVIDER_TIMEOUT_MS: { path: ['generation', 'provider', 'timeoutMs'], parse: Number },
  REDBOX_GENERATION_PROVIDER_MAX_REQUEST_BYTES: { path: ['generation', 'provider', 'maxRequestBytes'], parse: Number },
  REDBOX_GENERATION_PROVIDER_MAX_RESPONSE_BYTES: {
    path: ['generation', 'provider', 'maxResponseBytes'],
    parse: Number,
  },
  REDBOX_GENERATION_PROVIDER_MAX_RETRIES: { path: ['generation', 'provider', 'maxRetries'], parse: Number },
  REDBOX_GENERATION_CONTEXT_MAX_TOTAL_BYTES: { path: ['generation', 'context', 'maxTotalBytes'], parse: Number },
  REDBOX_GENERATION_CONTEXT_MAX_FIELD_BYTES: { path: ['generation', 'context', 'maxFieldBytes'], parse: Number },
  REDBOX_GENERATION_CONTEXT_MAX_KNOWLEDGE_CHUNKS: {
    path: ['generation', 'context', 'maxKnowledgeChunks'],
    parse: Number,
  },
  REDBOX_GENERATION_CONTEXT_MAX_CHUNK_BYTES: { path: ['generation', 'context', 'maxChunkBytes'], parse: Number },
  REDBOX_GENERATION_QUEUE_CONCURRENCY: { path: ['generation', 'queue', 'concurrency'], parse: Number },
  REDBOX_GENERATION_QUEUE_LOCK_LIFETIME_MS: { path: ['generation', 'queue', 'lockLifetimeMs'], parse: Number },
  REDBOX_GENERATION_LIMITS_PER_USER_CONCURRENT_RUNS: {
    path: ['generation', 'limits', 'perUserConcurrentRuns'],
    parse: Number,
  },
  REDBOX_GENERATION_LIMITS_PER_BRAND_CONCURRENT_RUNS: {
    path: ['generation', 'limits', 'perBrandConcurrentRuns'],
    parse: Number,
  },
  REDBOX_GENERATION_LIMITS_PER_USER_DAILY_RUNS: { path: ['generation', 'limits', 'perUserDailyRuns'], parse: Number },
  REDBOX_GENERATION_LIMITS_PER_BRAND_DAILY_RUNS: { path: ['generation', 'limits', 'perBrandDailyRuns'], parse: Number },
  REDBOX_GENERATION_POLLING_MIN_MS: { path: ['generation', 'polling', 'minMs'], parse: Number },
  REDBOX_GENERATION_POLLING_MAX_MS: { path: ['generation', 'polling', 'maxMs'], parse: Number },
  REDBOX_GENERATION_OUTBOUND_ALLOWED_HOSTS: { path: ['generation', 'outbound', 'allowedHosts'], parse: parseList },
  REDBOX_GENERATION_DIAGNOSTICS_ALLOW_ADMIN_DIAGNOSTICS: {
    path: ['generation', 'diagnostics', 'allowAdminDiagnostics'],
    parse: parseBoolean,
  },
};
