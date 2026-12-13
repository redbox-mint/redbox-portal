import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { getGenerationModelRepository as models } from '../persistence/generation-model/runtime';
import { authorizeRun } from './generation/authorize-run';
import { Services as services } from '../CoreService';
import {
  asGenerationError,
  canonicalHash,
  GenerationArtifactPayload,
  GenerationDeploymentConfig,
  GenerationError,
  GenerationEvidence,
  GenerationProviderAdapter,
} from '../model/generation';
import type { GenerationRunAttributes } from '../model/generation/GenerationRuns';
import type { GenerationProfileVersionAttributes } from '../model/generation/GenerationProfiles';
import type { GenerationEncryptedEnvelope } from './GenerationCryptoService';
import { envelopeFromArtifact } from './GenerationRunService';
import { buildEvidenceAliases } from './GenerationSchemaService';
import { requireService } from './generation/require-service';

type PersistenceLike = Pick<import('./GenerationPersistenceService').Services.GenerationPersistenceService, 'transitionRun'>;
interface CryptoLike {
  decrypt<T>(brandId: string, runId: string, envelope: GenerationEncryptedEnvelope): Promise<T>;
  encrypt(brandId: string, runId: string, payload: unknown): Promise<GenerationEncryptedEnvelope>;
}
interface KnowledgeLike { retrieve(brandId: string, versions: string[], tags: string[], limits: { maxChunks: number; maxBytes: number }): Promise<GenerationEvidence[]>; }
interface SchemaLike {
  buildProviderSchema(
    definition: GenerationProfileVersionAttributes['definition'],
    evidence?: GenerationEvidence[],
    evidenceAliases?: import('../model/generation').GenerationEvidenceAlias[],
  ): Record<string, unknown>;
  validateCandidate(input: Record<string, unknown>): import('@researchdatabox/sails-ng-common').GenerationCandidatePatch;
}
interface PromptLike { build(input: Record<string, unknown>): import('../model/generation').GenerationProviderRequest; }
interface RegistryLike { get(id: string): GenerationProviderAdapter; }
interface ResolverLike { resolve(ref: string): Promise<string>; }

type QueueJob = { attrs?: { data?: { brandId?: string; runId?: string; attemptCount?: number } }; data?: { brandId?: string; runId?: string; attemptCount?: number } };

export namespace Services {
  export class GenerationWorkerService extends services.Core.Service {
    protected override _exportedMethods = ['executeQueuedRun'];

    public async executeQueuedRun(job: QueueJob): Promise<void> {
      const data = job?.attrs?.data ?? job?.data ?? {};
      const brandId = String(data.brandId ?? '');
      const runId = String(data.runId ?? '');
      if (!brandId || !runId) return;
      const persistence = requireService<PersistenceLike>('generationpersistenceservice', ['transitionRun']);
      let state: 'running' | 'validating' = 'running';
      let claimedAttempt: number | undefined;
      try {
        const current = await runStore().run({ id: runId, brandId });
        if (data.attemptCount !== undefined && data.attemptCount !== current?.attemptCount) return;
        if (current?.status === 'cancelRequested') {
          await persistence.transitionRun(brandId, runId, 'cancelRequested', 'cancelled', { phase: current.phase }, current.attemptCount);
          return;
        }
        if (!current || current.status !== 'queued') return;
        const run = await persistence.transitionRun(brandId, runId, 'queued', 'running', {
          phase: 'provider', startedAt: new Date().toISOString(), lastHeartbeatAt: new Date().toISOString(),
        }, current.attemptCount);
        claimedAttempt = run.attemptCount;
        await this.reauthorize(run);
        const profile = await profileStore().version(brandId, run.profileVersionId);
        const deployment = await models().deployment(brandId, run.modelDeploymentId);
        if (!profile || !deployment) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned generation configuration is unavailable');
        const connection = await models().connection(brandId, deployment.connectionId, true);
        if (!connection) throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation connection is unavailable');
        const artifact = await runStore().artifact({ brandId, runId });
        if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation artifact expired');
        const crypto = requireService<CryptoLike>('generationcryptoservice', ['encrypt', 'decrypt']);
        const payload = await crypto.decrypt<GenerationArtifactPayload & { questions?: unknown[] }>(brandId, runId, envelopeFromArtifact(artifact));
        if (!payload.frozenInput) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Frozen generation context is unavailable');
        if (!run.inputDigest || canonicalHash(payload.frozenInput) !== run.inputDigest) {
          throw new GenerationError('GENERATION_INVALID_STATE', 'Frozen generation context does not match the accepted input');
        }
        const tags = [...new Set(profile.definition.targetFields.flatMap((field) => field.knowledgeTags ?? []))];
        const knowledgeService = requireService<KnowledgeLike>('generationknowledgeservice', ['retrieve']);
        const knowledge = await knowledgeService.retrieve(brandId, run.knowledgeCollectionVersionIds, tags, {
          maxChunks: profile.definition.contextLimits.maxKnowledgeChunks,
          maxBytes: Math.max(0, profile.definition.contextLimits.totalBytes - Buffer.byteLength(JSON.stringify(payload.frozenInput), 'utf8')),
        });
        const evidence = [...payload.frozenInput.sourceEvidence, ...knowledge];
        const evidenceAliases = buildEvidenceAliases(evidence);
        const schemaService = requireService<SchemaLike>('generationschemaservice', ['buildProviderSchema', 'validateCandidate']);
        const responseSchema = schemaService.buildProviderSchema(profile.definition, evidence, evidenceAliases);
        const resolver = requireService<ResolverLike>('generationsecretresolverservice', ['resolve']);
        const secret = connection.secretRef ? await resolver.resolve(connection.secretRef) : undefined;
        const deploymentConfig: GenerationDeploymentConfig = {
          modelId: deployment.modelId, parameters: deployment.parameters ?? undefined, routingPolicy: deployment.routingPolicy ?? undefined,
          requiredCapabilities: deployment.requiredCapabilities,
        };
        const promptService = requireService<PromptLike>('generationpromptservice', ['build']);
        const providerRequest = promptService.build({
          brandId: run.brandId, correlationId: runId, definition: profile.definition, frozenInput: payload.frozenInput, knowledge,
          evidenceAliases, responseSchema,
          connection: { endpoint: connection.endpoint, timeoutMs: connection.timeoutMs, nonSecretHeaders: connection.nonSecretHeaders ?? undefined },
          deployment: deploymentConfig,
        });
        const registry = requireService<RegistryLike>('generationproviderregistryservice', ['get']);
        const adapter = registry.get(connection.adapterId);
        const capabilities = await adapter.getCapabilities(deploymentConfig);
        if (!capabilities.structuredOutput || !capabilities.nonStreaming || !capabilities.textInput) {
          throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation deployment lacks required capabilities');
        }
        const abortController = new AbortController();
        const response = await adapter.invoke({
          ...providerRequest, connection: { ...providerRequest.connection, secret },
        }, abortController.signal);
        const afterProvider = await runStore().run({ id: runId, brandId });
        if (!afterProvider || afterProvider.attemptCount !== claimedAttempt) return;
        if (afterProvider.status === 'cancelRequested') {
          await persistence.transitionRun(brandId, runId, 'cancelRequested', 'cancelled', { phase: 'provider' }, claimedAttempt);
          return;
        }
        if (afterProvider.status !== 'running') return;
        await persistence.transitionRun(brandId, runId, 'running', 'validating', { phase: 'validation', lastHeartbeatAt: new Date().toISOString() }, claimedAttempt);
        state = 'validating';
        const candidate = schemaService.validateCandidate({
          runId, rawContent: response.content, definition: profile.definition, evidence, evidenceAliases,
          baseTargetDigest: payload.frozenInput.baseTargetDigest,
          maxResponseBytes: sails.config.generation.provider.maxResponseBytes,
        });
        const envelope = await crypto.encrypt(brandId, runId, {
          ...payload, knowledge, providerRequest, rawResponse: response.content, candidate,
        } satisfies GenerationArtifactPayload & { questions?: unknown[] });
        const saved = await runStore().replace(artifact, {
          ...envelope,
          contentKinds: ['frozenInput', 'knowledge', 'providerRequest', 'rawResponse', 'candidate', 'completionValues', ...(payload.documents?.length ? ['documents'] : [])],
        });
        if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation artifact changed concurrently');
        await persistence.transitionRun(brandId, runId, 'validating', 'completed', {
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
      } catch (error) {
        // A losing delivery must never settle the run owned by the winning worker.
        if (claimedAttempt === undefined) return;
        const safe = asGenerationError(error);
        const current = await runStore().run({ id: runId, brandId });
        if (!current || current.attemptCount !== claimedAttempt) return;
        if (current.status === 'cancelRequested') {
          await persistence.transitionRun(brandId, runId, 'cancelRequested', 'cancelled', { phase: current.phase }, claimedAttempt);
          return;
        }
        if (current && (current.status === 'running' || current.status === 'validating')) {
          await persistence.transitionRun(brandId, runId, current.status, 'failed', {
            phase: state === 'running' ? 'provider' : 'validation', errorCode: safe.code,
            errorSummary: safe.message.slice(0, 300), retryable: safe.retryable,
          }, claimedAttempt);
        }
      }
    }

    private async reauthorize(run: GenerationRunAttributes): Promise<void> {
      await authorizeRun(run);
    }
  }
}
