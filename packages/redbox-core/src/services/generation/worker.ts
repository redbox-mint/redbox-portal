import { credentialGuard } from './credentialGuard';
import type { GenerationConfig } from '../../config/generationDefaults';
import type { GenerationRunRepository, RunChanges } from '../../persistence/generation-run/GenerationRunRepository';
import type { GenerationProfileRepository } from '../../persistence/generation-profile/GenerationProfileRepository';
import type { GenerationModelRepository } from '../../persistence/generation-model/GenerationModelRepository';
import type { GenerationModelConnectionAttributes, GenerationModelDeploymentAttributes } from '../../model/generation/GenerationModels';
import { GENERATION_RUN_TRANSITIONS } from '../../model/generation/GenerationRuns';
import { GENERATION_ERROR_CODES } from '../../model/generation';
import { envelopeFromArtifact, type GenerationEncryptedEnvelope } from './Crypto';
import { buildEvidenceAliases } from './Schema';
import type { GenerationPrompt } from './Prompt';
import type { GenerationSchema } from './Schema';
import {
  asGenerationError,
  canonicalHash,
  GenerationArtifactPayload,
  GenerationDeploymentConfig,
  GenerationError,
  GenerationEvidence,
  GenerationProviderAdapter,
} from '../../model/generation';
import type { GenerationRunAttributes } from '../../model/generation/GenerationRuns';
import type { GenerationProfileVersionAttributes } from '../../model/generation/GenerationProfiles';
interface CryptoLike {
  decrypt<T>(brandId: string, runId: string, envelope: GenerationEncryptedEnvelope): Promise<T>;
  encrypt(brandId: string, runId: string, payload: unknown): Promise<GenerationEncryptedEnvelope>;
}
interface KnowledgeLike { retrieve(brandId: string, versions: string[], tags: string[], limits: { maxChunks: number; maxBytes: number }): Promise<GenerationEvidence[]>; }

export type QueueJob = { attrs?: { data?: { brandId?: string; runId?: string; attemptCount?: number } }; data?: { brandId?: string; runId?: string; attemptCount?: number } };

export interface WorkerInputs {
  runs: () => GenerationRunRepository;
  profiles: () => GenerationProfileRepository;
  models: () => GenerationModelRepository;
  authorize(run: GenerationRunAttributes, profile: GenerationProfileVersionAttributes): Promise<void>;
  config: GenerationConfig;
  enabled: boolean;
  crypto(): CryptoLike;
  knowledge(): KnowledgeLike;
  schema(): Pick<GenerationSchema, 'buildProviderSchema' | 'validateCandidate'>;
  prompt(): Pick<GenerationPrompt, 'build'>;
  provider(connection: GenerationModelConnectionAttributes, deployment: GenerationModelDeploymentAttributes, run: GenerationRunAttributes): GenerationProviderAdapter;
  resolve(ref: string): Promise<string>;
}

type Status = GenerationRunAttributes['status'];

export async function executeQueuedRun(job: QueueJob, input: WorkerInputs): Promise<void> {
  try {
    await deliver(job, input);
  } catch {
    // Both hosts may persist the rejection, including failures during recovery.
    throw new Error('Generation delivery failed');
  }
}

async function deliver(job: QueueJob, input: WorkerInputs): Promise<void> {
  const data = job?.attrs?.data ?? job?.data ?? {};
  const brandId = String(data.brandId ?? '');
  const runId = String(data.runId ?? '');
  if (!brandId || !runId) return;
  const store = input.runs();
  const scope = { id: runId, brandId };
  const read = async () => {
    const row = await store.run(scope);
    if (row && (row.id !== runId || row.brandId !== brandId)) throw new Error('Generation scope mismatch');
    return row;
  };
  const transition = (from: Status, to: Status, changes: RunChanges, attempt: number) => {
    if (!GENERATION_RUN_TRANSITIONS[from].includes(to)) throw new Error('Invalid generation transition');
    return store.transition(scope, [from], to, changes, attempt);
  };
  let claimedAttempt: number | undefined;
  async function owns(status: 'running' | 'validating', attempt: number) {
    const row = await read();
    if (!row || row.attemptCount !== attempt) return false;
    if (row.status === 'cancelRequested') await transition('cancelRequested', 'cancelled', { phase: row.phase }, attempt);
    if (row.status !== status) return false;
    if (claimedAttempt !== undefined && !(Date.parse(row.artifactExpiresAt) > Date.now()))
      throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation artifact expired');
    return true;
  }
  try {
    const current = await read();
    if (data.attemptCount !== undefined && data.attemptCount !== current?.attemptCount) return;
    if (current?.status === 'cancelRequested') {
      await transition('cancelRequested', 'cancelled', { phase: current.phase }, current.attemptCount);
      return;
    }
    if (!current || current.status !== 'queued') return;
    const run = await transition('queued', 'running', {
      phase: 'provider', startedAt: new Date().toISOString(), lastHeartbeatAt: new Date().toISOString(),
    }, current.attemptCount);
    if (!run) {
      // A concurrent cancellation can also win the queued claim.
      await owns('running', current.attemptCount);
      return;
    }
    if (run.id !== runId || run.brandId !== brandId || run.status !== 'running' || run.attemptCount !== current.attemptCount)
      throw new Error('Generation claim identity mismatch');
    claimedAttempt = run.attemptCount;
    if (!input.enabled) throw new GenerationError('GENERATION_NOT_CONFIGURED', 'Generation is disabled', true);
    const profile = await input.profiles().version(brandId, run.profileVersionId);
    const deployment = await input.models().deployment(brandId, run.modelDeploymentId);
    if (!profile || !deployment) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned generation configuration is unavailable');
    await input.authorize(run, profile);
    const connection = await input.models().connection(brandId, deployment.connectionId, true);
    if (!connection) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation connection is unavailable');
    const artifact = await store.artifact({ brandId, runId });
    if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation artifact expired');
    const crypto = input.crypto();
    const payload = await crypto.decrypt<GenerationArtifactPayload & { questions?: unknown[] }>(brandId, runId, envelopeFromArtifact(artifact));
    if (!payload.frozenInput) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Frozen generation context is unavailable');
    if (!run.inputDigest || canonicalHash(payload.frozenInput) !== run.inputDigest) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Frozen generation context does not match the accepted input');
    }
    const tags = [...new Set(profile.definition.targetFields.flatMap((field) => field.knowledgeTags ?? []))];
    const knowledgeService = input.knowledge();
    const bytes = Buffer.byteLength(JSON.stringify(payload.frozenInput), 'utf8');
    const budget = Math.min(input.config.context.maxTotalBytes, profile.definition.contextLimits.totalBytes);
    if (bytes > budget) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation input exceeds limits');
    const knowledge = await knowledgeService.retrieve(brandId, run.knowledgeCollectionVersionIds, tags, {
      maxChunks: Math.min(input.config.context.maxKnowledgeChunks, profile.definition.contextLimits.maxKnowledgeChunks),
      maxBytes: budget - bytes,
    });
    const evidence = [...payload.frozenInput.sourceEvidence, ...knowledge];
    const evidenceAliases = buildEvidenceAliases(evidence);
    const schemaService = input.schema();
    const responseSchema = schemaService.buildProviderSchema(profile.definition, evidence, evidenceAliases);
    const adapter = input.provider(connection, deployment, run);
    const secret = connection.secretRef ? await input.resolve(connection.secretRef) : undefined;
    const deploymentConfig: GenerationDeploymentConfig = {
      modelId: deployment.modelId, parameters: deployment.parameters ?? undefined, routingPolicy: deployment.routingPolicy ?? undefined,
      requiredCapabilities: deployment.requiredCapabilities,
    };
    const promptService = input.prompt();
    const providerRequest = promptService.build({
      brandId: run.brandId, correlationId: runId, definition: profile.definition, frozenInput: payload.frozenInput, knowledge,
      evidenceAliases, responseSchema,
      connection: { endpoint: connection.endpoint, timeoutMs: Math.min(connection.timeoutMs, input.config.provider.timeoutMs), nonSecretHeaders: connection.nonSecretHeaders ?? undefined },
      deployment: deploymentConfig,
    });
    const capabilities = await adapter.getCapabilities(deploymentConfig);
    if (!capabilities.structuredOutput || !capabilities.nonStreaming || !capabilities.textInput ||
        Object.entries(deployment.requiredCapabilities ?? {}).some(([key, needed]) =>
          needed && (!Object.hasOwn(capabilities, key) || Reflect.get(capabilities, key) !== true))) {
      throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation deployment lacks required capabilities');
    }
    const fresh = async (status: 'running' | 'validating') => {
      const latest = await store.artifact({ brandId, runId });
      if (!await owns(status, run.attemptCount)) return false;
      if (!latest || latest.id !== artifact.id || latest.ciphertext !== artifact.ciphertext)
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation artifact changed');
      if (!(Date.parse(latest.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now()))
        throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation artifact expired');
      return true;
    };
    if (Buffer.byteLength(JSON.stringify(providerRequest), 'utf8') > input.config.provider.maxRequestBytes)
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Generation request exceeds limits');
    const guard = secret ? credentialGuard(secret) : undefined;
    if (guard && (guard.contains(providerRequest) || providerRequest.messages.some(guard.message)))
      throw new GenerationError('GENERATION_REQUEST_INVALID', 'Unsafe provider request');
    if (!await fresh('running')) return;
    const signal = AbortSignal.timeout(Math.min(connection.timeoutMs, input.config.provider.timeoutMs));
    const outbound = structuredClone(providerRequest);
    const response = await adapter.invoke({ ...outbound, connection: { ...outbound.connection, secret } }, signal)
      .catch(error => {
        if (signal.aborted) throw new GenerationError('GENERATION_PROVIDER_TIMEOUT', 'Generation timed out', true);
        throw error;
      });
    if (!await owns('running', claimedAttempt)) return;
    if (signal.aborted) throw new GenerationError('GENERATION_PROVIDER_TIMEOUT', 'Generation timed out', true);
    if (Buffer.byteLength(response.content, 'utf8') > input.config.provider.maxResponseBytes ||
        (guard && (guard.contains(response) || guard.document(response.content))))
      throw new GenerationError('GENERATION_OUTPUT_PARSE_FAILED', 'Unsafe provider response');
    if (!await transition('running', 'validating', { phase: 'validation', lastHeartbeatAt: new Date().toISOString() }, claimedAttempt)) {
      await owns('running', claimedAttempt);
      return;
    }
    const candidate = schemaService.validateCandidate({
      runId, rawContent: response.content, definition: profile.definition, evidence, evidenceAliases,
      baseTargetDigest: payload.frozenInput.baseTargetDigest,
      maxResponseBytes: input.config.provider.maxResponseBytes,
    });
    const output = {
      ...payload, knowledge, providerRequest, rawResponse: response.content, candidate,
    } satisfies GenerationArtifactPayload & { questions?: unknown[] };
    if (guard?.contains(output)) throw new GenerationError('GENERATION_OUTPUT_PARSE_FAILED', 'Unsafe generation artifact');
    const envelope = await crypto.encrypt(brandId, runId, output);
    if (!await fresh('validating')) return;
    const saved = await store.replace(artifact, {
      ...envelope,
      contentKinds: ['frozenInput', 'knowledge', 'providerRequest', 'rawResponse', 'candidate', 'completionValues', ...(payload.documents?.length ? ['documents'] : [])],
    });
    if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation artifact changed concurrently');
    const completed = await transition('validating', 'completed', {
      phase: 'population', candidateDigest: candidate.candidateDigest,
      candidateSummary: {
        accepted: candidate.items.length,
        flagged: candidate.items.filter((item) => item.reviewRequired).length,
      },
      requestedProvider: connection.adapterId, requestedModel: deployment.modelId,
      actualProvider: response.actualProvider, actualModel: response.actualModel,
      routerMetadata: response.routerMetadata, usage: response.usage,
      completedAt: new Date().toISOString(), retryable: false,
    }, claimedAttempt);
    if (!completed) await owns('validating', claimedAttempt);
  } catch (error) {
    // A losing delivery must never settle the run owned by the winning worker.
    if (claimedAttempt === undefined) throw new Error('Generation claim failed');
    const failure = asGenerationError(error);
    const code = GENERATION_ERROR_CODES.includes(failure.code) ? failure.code : 'GENERATION_PROVIDER_UNAVAILABLE';
    const current = await read();
    if (!current || current.attemptCount !== claimedAttempt) return;
    if (current.status === 'cancelRequested') {
      await transition('cancelRequested', 'cancelled', { phase: current.phase }, claimedAttempt);
      return;
    }
    // A validation write can have committed before its acknowledgement failed.
    // Only reconcile the observed active state of our positively claimed attempt.
    if (current.status === 'running' || current.status === 'validating') {
      const failed = await transition(current.status, 'failed', {
        phase: current.status === 'running' ? 'provider' : 'validation', errorCode: code,
        errorSummary: code, retryable: failure.retryable === true,
      }, claimedAttempt);
      if (!failed && await owns(current.status, claimedAttempt)) throw new Error('Unresolved generation failure');
    }
  }
}
