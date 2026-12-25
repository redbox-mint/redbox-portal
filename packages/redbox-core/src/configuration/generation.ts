import { z } from 'zod';
import { validateGenerationConfig } from '../config/generationDefaults';

const positive = z.number().int().positive();
const nonnegative = z.number().int().nonnegative();
const name = z.string().regex(/\S/);
export const generationSchema = z.strictObject({
  enabled: z.boolean(),
  adapters: z.array(name).min(1),
  bootstrap: z.strictObject({ enabled: z.boolean(), directory: name }),
  documents: z.strictObject({
    maxFiles: positive, maxFileBytes: positive, maxTextBytes: positive,
    maxPages: positive, timeoutMs: positive, concurrency: positive,
  }),
  artifacts: z.strictObject({
    encryptionKeyRef: z.string(), encryptionKeyId: name, operationalExpiryMinutes: positive,
    diagnosticRetentionDays: nonnegative, maxDiagnosticRetentionDays: nonnegative.max(30),
  }),
  provider: z.strictObject({
    timeoutMs: positive, maxRequestBytes: positive, maxResponseBytes: positive, maxRetries: nonnegative,
  }),
  context: z.strictObject({
    maxTotalBytes: positive, maxFieldBytes: positive, maxKnowledgeChunks: positive, maxChunkBytes: positive,
  }),
  queue: z.strictObject({
    executeJobName: z.literal('GenerationRunService-Execute'),
    cleanupJobName: z.literal('GenerationRunService-ExpireArtifacts'),
    concurrency: positive, lockLifetimeMs: positive,
  }),
  limits: z.strictObject({
    perUserConcurrentRuns: positive, perBrandConcurrentRuns: positive,
    perUserDailyRuns: positive, perBrandDailyRuns: positive,
  }),
  polling: z.strictObject({ minMs: positive, maxMs: positive }),
  outbound: z.strictObject({ allowedHosts: z.array(name) }),
  diagnostics: z.strictObject({ allowAdminDiagnostics: z.boolean() }),
});

// Cross-field constraints apply after independently supplied inputs have been merged.
export const completeGenerationSchema = generationSchema.refine(config => {
  try {
    validateGenerationConfig(config);
    return true;
  } catch {
    return false;
  }
});
