export interface GenerationConfig {
  documents: {
    maxFiles: number;
    maxFileBytes: number;
    maxTextBytes: number;
    maxPages: number;
    timeoutMs: number;
    concurrency: number;
  };
  enabled: boolean;
  adapters: string[];
  bootstrap: {
    enabled: boolean;
    directory: string;
  };
  artifacts: {
    encryptionKeyRef: string;
    encryptionKeyId: string;
    operationalExpiryMinutes: number;
    diagnosticRetentionDays: number;
    maxDiagnosticRetentionDays: number;
  };
  provider: {
    timeoutMs: number;
    maxRequestBytes: number;
    maxResponseBytes: number;
    maxRetries: number;
  };
  context: {
    maxTotalBytes: number;
    maxFieldBytes: number;
    maxKnowledgeChunks: number;
    maxChunkBytes: number;
  };
  queue: {
    executeJobName: string;
    cleanupJobName: string;
    concurrency: number;
    lockLifetimeMs: number;
  };
  limits: {
    perUserConcurrentRuns: number;
    perBrandConcurrentRuns: number;
    perUserDailyRuns: number;
    perBrandDailyRuns: number;
  };
  polling: {
    minMs: number;
    maxMs: number;
  };
  outbound: {
    allowedHosts: string[];
  };
  diagnostics: {
    allowAdminDiagnostics: boolean;
  };
}

export function generationDefaults(): GenerationConfig {
  return {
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
}

export function validateGenerationConfig(config: GenerationConfig): GenerationConfig {
  const fail = (message: string): never => {
    throw new Error(`Invalid generation configuration: ${message}`);
  };
  if (config.artifacts.diagnosticRetentionDays < 0 || config.artifacts.diagnosticRetentionDays > config.artifacts.maxDiagnosticRetentionDays) {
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
    if (!Number.isFinite(value) || value <= 0) {
      fail(`${name} must be positive`);
    }
  }
  if (!Number.isInteger(config.provider.maxRetries) || config.provider.maxRetries < 0) {
    fail('provider.maxRetries must be a non-negative integer');
  }
  if (config.context.maxFieldBytes > config.context.maxTotalBytes || config.context.maxChunkBytes > config.context.maxTotalBytes) {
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
