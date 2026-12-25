import { generationDefaults, type GenerationConfig } from './generationDefaults';
export { validateGenerationConfig, type GenerationConfig } from './generationDefaults';

function envBoolean(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined) {
    return fallback;
  }
  return value.trim().toLowerCase() === 'true';
}

function envNumber(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envList(name: string, fallback: string[]): string[] {
  const value = process.env[name];
  return value === undefined
    ? fallback
    : value.split(',').map((item) => item.trim()).filter(Boolean);
}

const defaults = generationDefaults();
export const generation: GenerationConfig = {
  ...defaults,
  enabled: envBoolean('sails__generation_enabled', defaults.enabled),
  adapters: envList('sails__generation_adapters', defaults.adapters),
  bootstrap: {
    enabled: envBoolean('sails__generation_bootstrap_enabled', defaults.bootstrap.enabled),
    directory: process.env['sails__generation_bootstrap_directory'] ?? defaults.bootstrap.directory,
  },
  artifacts: {
    encryptionKeyRef: process.env['sails__generation_artifacts_encryptionKeyRef'] ?? defaults.artifacts.encryptionKeyRef,
    encryptionKeyId: process.env['sails__generation_artifacts_encryptionKeyId'] ?? defaults.artifacts.encryptionKeyId,
    operationalExpiryMinutes: envNumber('sails__generation_artifacts_operationalExpiryMinutes', defaults.artifacts.operationalExpiryMinutes),
    diagnosticRetentionDays: envNumber('sails__generation_artifacts_diagnosticRetentionDays', defaults.artifacts.diagnosticRetentionDays),
    maxDiagnosticRetentionDays: defaults.artifacts.maxDiagnosticRetentionDays,
  },
  provider: {
    timeoutMs: envNumber('sails__generation_provider_timeoutMs', defaults.provider.timeoutMs),
    maxRequestBytes: envNumber('sails__generation_provider_maxRequestBytes', defaults.provider.maxRequestBytes),
    maxResponseBytes: envNumber('sails__generation_provider_maxResponseBytes', defaults.provider.maxResponseBytes),
    maxRetries: envNumber('sails__generation_provider_maxRetries', defaults.provider.maxRetries),
  },
  context: {
    maxTotalBytes: envNumber('sails__generation_context_maxTotalBytes', defaults.context.maxTotalBytes),
    maxFieldBytes: envNumber('sails__generation_context_maxFieldBytes', defaults.context.maxFieldBytes),
    maxKnowledgeChunks: envNumber('sails__generation_context_maxKnowledgeChunks', defaults.context.maxKnowledgeChunks),
    maxChunkBytes: envNumber('sails__generation_context_maxChunkBytes', defaults.context.maxChunkBytes),
  },
  queue: {
    ...defaults.queue,
    concurrency: envNumber('sails__generation_queue_concurrency', defaults.queue.concurrency),
    lockLifetimeMs: envNumber('sails__generation_queue_lockLifetimeMs', defaults.queue.lockLifetimeMs),
  },
  limits: {
    perUserConcurrentRuns: envNumber('sails__generation_limits_perUserConcurrentRuns', defaults.limits.perUserConcurrentRuns),
    perBrandConcurrentRuns: envNumber('sails__generation_limits_perBrandConcurrentRuns', defaults.limits.perBrandConcurrentRuns),
    perUserDailyRuns: envNumber('sails__generation_limits_perUserDailyRuns', defaults.limits.perUserDailyRuns),
    perBrandDailyRuns: envNumber('sails__generation_limits_perBrandDailyRuns', defaults.limits.perBrandDailyRuns),
  },
  polling: {
    minMs: envNumber('sails__generation_polling_minMs', defaults.polling.minMs),
    maxMs: envNumber('sails__generation_polling_maxMs', defaults.polling.maxMs),
  },
  outbound: {
    allowedHosts: envList('sails__generation_outbound_allowedHosts', defaults.outbound.allowedHosts),
  },
  diagnostics: {
    allowAdminDiagnostics: envBoolean('sails__generation_diagnostics_allowAdminDiagnostics', defaults.diagnostics.allowAdminDiagnostics),
  },
};
