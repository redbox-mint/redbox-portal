import type { GenerationDependencies } from './dependencies.js';
import { authorizeRun } from './authorize-run.js';
import {
  asGenerationError,
  type GenerationArtifactPayload,
  type GenerationDeploymentConfig,
  GenerationError,
} from '../model/generation/index.js';
import type { GenerationRunAttributes } from '../model/storage/GenerationRun.js';
import { envelopeFromArtifact } from './GenerationRunService.js';
import { buildEvidenceAliases } from './GenerationSchemaService.js';

type QueueJob = {
  attrs?: { data?: { brandId?: string; runId?: string } };
  data?: { brandId?: string; runId?: string };
};

export class GenerationWorkerService {
  constructor(
    private readonly input: Pick<
      GenerationDependencies,
      | 'branding'
      | 'config'
      | 'crypto'
      | 'knowledge'
      | 'persistence'
      | 'prompt'
      | 'records'
      | 'registry'
      | 'repository'
      | 'resolver'
      | 'schema'
      | 'user'
    >
  ) {}

  public async executeQueuedRun(job: QueueJob): Promise<void> {
    const data = job?.attrs?.data ?? job?.data ?? {};
    const brandId = String(data.brandId ?? '');
    const runId = String(data.runId ?? '');
    if (!brandId || !runId) return;
    const persistence = this.input.persistence;
    let state: 'running' | 'validating' = 'running';
    let claimedAttempt: number | undefined;
    try {
      const current = await this.input.repository.GenerationRun.findOne({ id: runId, brandId });
      if (current?.status === 'cancelRequested') {
        await persistence.transitionRun(
          brandId,
          runId,
          'cancelRequested',
          'cancelled',
          { phase: current.phase },
          current.attemptCount
        );
        return;
      }
      if (!current || current.status !== 'queued') return;
      const run = await persistence.transitionRun(
        brandId,
        runId,
        'queued',
        'running',
        {
          phase: 'provider',
          startedAt: new Date().toISOString(),
          lastHeartbeatAt: new Date().toISOString(),
        },
        current.attemptCount
      );
      claimedAttempt = run.attemptCount;
      await this.reauthorize(run);
      const profile = await this.input.repository.GenerationProfileVersion.findOne({
        id: run.profileVersionId,
        brandId,
      });
      const deployment = await this.input.repository.GenerationModelDeployment.findOne({
        id: run.modelDeploymentId,
        brandId,
      });
      if (!profile || !deployment)
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned generation configuration is unavailable');
      const connection = await this.input.repository.GenerationModelConnection.findOne({
        id: deployment.connectionId,
        brandId,
        enabled: true,
      });
      if (!connection)
        throw new GenerationError('GENERATION_DEPLOYMENT_INCOMPATIBLE', 'Generation connection is unavailable');
      const artifact = await this.input.repository.GenerationRunArtifact.findOne({ brandId, runId });
      if (!artifact || Date.parse(artifact.expiresAt) <= Date.now())
        throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation artifact expired');
      const crypto = this.input.crypto;
      const payload = await crypto.decrypt<GenerationArtifactPayload & { questions?: unknown[] }>(
        brandId,
        runId,
        envelopeFromArtifact(artifact)
      );
      if (!payload.frozenInput)
        throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Frozen generation context is unavailable');
      const tags = [...new Set(profile.definition.targetFields.flatMap(field => field.knowledgeTags ?? []))];
      const knowledgeService = this.input.knowledge;
      const knowledge = await knowledgeService.retrieve(brandId, run.knowledgeCollectionVersionIds, tags, {
        maxChunks: profile.definition.contextLimits.maxKnowledgeChunks,
        maxBytes: Math.max(
          0,
          profile.definition.contextLimits.totalBytes - Buffer.byteLength(JSON.stringify(payload.frozenInput), 'utf8')
        ),
      });
      const evidence = [...payload.frozenInput.sourceEvidence, ...knowledge];
      const evidenceAliases = buildEvidenceAliases(evidence);
      const schemaService = this.input.schema;
      const responseSchema = schemaService.buildProviderSchema(profile.definition, evidence, evidenceAliases);
      this.input.registry.checkOutbound(connection.adapterId, connection.endpoint);
      const resolver = this.input.resolver;
      const secret = connection.secretRef ? await resolver.resolve(connection.secretRef) : undefined;
      const deploymentConfig: GenerationDeploymentConfig = {
        modelId: deployment.modelId,
        parameters: deployment.parameters,
        routingPolicy: deployment.routingPolicy,
        requiredCapabilities: deployment.requiredCapabilities,
      };
      const promptService = this.input.prompt;
      const providerRequest = promptService.build({
        brandId: run.brandId,
        correlationId: runId,
        definition: profile.definition,
        frozenInput: payload.frozenInput,
        knowledge,
        evidenceAliases,
        responseSchema,
        connection: {
          endpoint: connection.endpoint,
          timeoutMs: Math.min(connection.timeoutMs, this.input.config.generation.provider.timeoutMs),
          nonSecretHeaders: connection.nonSecretHeaders,
        },
        deployment: deploymentConfig,
      });
      const registry = this.input.registry;
      const adapter = registry.get(connection.adapterId);
      const capabilities = await adapter.getCapabilities(deploymentConfig);
      if (!capabilities.structuredOutput || !capabilities.nonStreaming || !capabilities.textInput) {
        throw new GenerationError(
          'GENERATION_DEPLOYMENT_INCOMPATIBLE',
          'Generation deployment lacks required capabilities'
        );
      }
      const abortController = new AbortController();
      const response = await adapter.invoke(
        {
          ...providerRequest,
          connection: { ...providerRequest.connection, secret },
        },
        abortController.signal
      );
      const afterProvider = await this.input.repository.GenerationRun.findOne({ id: runId, brandId });
      if (!afterProvider || afterProvider.attemptCount !== claimedAttempt) return;
      if (afterProvider.status === 'cancelRequested') {
        await persistence.transitionRun(
          brandId,
          runId,
          'cancelRequested',
          'cancelled',
          { phase: 'provider' },
          claimedAttempt
        );
        return;
      }
      if (afterProvider.status !== 'running') return;
      await persistence.transitionRun(
        brandId,
        runId,
        'running',
        'validating',
        { phase: 'validation', lastHeartbeatAt: new Date().toISOString() },
        claimedAttempt
      );
      state = 'validating';
      const candidate = schemaService.validateCandidate({
        runId,
        rawContent: response.content,
        definition: profile.definition,
        evidence,
        evidenceAliases,
        baseTargetDigest: payload.frozenInput.baseTargetDigest,
        maxResponseBytes: this.input.config.generation.provider.maxResponseBytes,
      });
      const envelope = await crypto.encrypt(brandId, runId, {
        ...payload,
        knowledge,
        providerRequest,
        rawResponse: response.content,
        candidate,
      } satisfies GenerationArtifactPayload & { questions?: unknown[] });
      const saved = await this.input.repository.GenerationRunArtifact.updateOne(
        { id: artifact.id, brandId, runId, ciphertext: artifact.ciphertext },
        {
          ...envelope,
          contentKinds: [
            'frozenInput',
            'knowledge',
            'providerRequest',
            'rawResponse',
            'candidate',
            'completionValues',
            ...(payload.documents?.length ? ['documents'] : []),
          ],
        }
      );
      if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation artifact changed concurrently');
      await persistence.transitionRun(
        brandId,
        runId,
        'validating',
        'completed',
        {
          phase: 'population',
          candidateDigest: candidate.candidateDigest,
          candidateSummary: {
            accepted: candidate.items.length,
            flagged: candidate.items.filter(item => item.reviewRequired).length,
          },
          requestedProvider: connection.adapterId,
          requestedModel: deployment.modelId,
          actualProvider: response.actualProvider,
          actualModel: response.actualModel,
          routerMetadata: response.routerMetadata,
          usage: response.usage,
          completedAt: new Date().toISOString(),
          retryable: false,
        },
        claimedAttempt
      );
    } catch (error) {
      // A losing delivery must never settle the run owned by the winning worker.
      if (claimedAttempt === undefined) return;
      const safe = asGenerationError(error);
      const current = await this.input.repository.GenerationRun.findOne({ id: runId, brandId });
      if (!current || current.attemptCount !== claimedAttempt) return;
      if (current.status === 'cancelRequested') {
        await persistence.transitionRun(
          brandId,
          runId,
          'cancelRequested',
          'cancelled',
          { phase: current.phase },
          claimedAttempt
        );
        return;
      }
      if (current && (current.status === 'running' || current.status === 'validating')) {
        await persistence.transitionRun(
          brandId,
          runId,
          current.status,
          'failed',
          {
            phase: state === 'running' ? 'provider' : 'validation',
            errorCode: safe.code,
            errorSummary: safe.message.slice(0, 300),
            retryable: safe.retryable,
          },
          claimedAttempt
        );
      }
    }
  }

  private async reauthorize(run: GenerationRunAttributes): Promise<void> {
    await authorizeRun(this.input, run);
  }
}
