import type { GenerationOwner } from './generation/require-service';
import { changeDocuments, type DocumentChange } from './generation/documentChanges';
import { reserveLaunch, runView, checkRunLimits } from './generation/launch';
import { envelopeFromArtifact } from './generation/Crypto';
import { expireAbandonedRuns } from './generation/expireAbandonedRuns';
import { randomUUID } from 'node:crypto';
import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { authorizeRun } from './generation/authorize-run';
import type {
  GenerationCommitRequest,
  GenerationLaunchResult,
  GenerationQuestion,
  GenerationRunView,
} from '@researchdatabox/sails-ng-common';
import { Services as services } from '../CoreService';
import type { BrandingModel, UserModel } from '../model';
import {
  canonicalHash,
  GenerationActorContext,
  GenerationArtifactPayload,
  GenerationError,
  GenerationFrozenInput,
} from '../model/generation';
import type { GenerationBindingAttributes, GenerationProfileVersionAttributes } from '../model/generation/GenerationProfiles';
import type { GenerationRunAttributes } from '../model/generation/GenerationRuns';
import type { AuthorizedGenerationLaunch } from './GenerationBindingService';
import type { GenerationEncryptedEnvelope } from './GenerationCryptoService';
import { requireService } from './generation/require-service';
import { createGenerationDocumentExtractor } from './generation/document-extractor';

interface BindingLike {
  authorizeLaunch(input: Record<string, unknown>): Promise<AuthorizedGenerationLaunch>;
  buildTargetUrl(binding: GenerationBindingAttributes, actor: GenerationActorContext, runId: string): string;
  buildCompletionValues(
    binding: GenerationBindingAttributes,
    sourceMetadata: Record<string, unknown>,
  ): import('@researchdatabox/sails-ng-common').GenerationRuntimeInitialValue[];
}
interface CryptoLike {
  encrypt(brandId: string, runId: string, payload: unknown): Promise<GenerationEncryptedEnvelope>;
  decrypt<T>(brandId: string, runId: string, envelope: GenerationEncryptedEnvelope): Promise<T>;
}
interface ContextLike {
  buildQuestionDefaults(definition: GenerationProfileVersionAttributes['definition'], sources: Record<string, unknown>): Array<{ id: string; value: unknown }>;
  prepare(input: Record<string, unknown>): Promise<GenerationFrozenInput>;
}
type PersistenceLike = Pick<import('./GenerationPersistenceService').Services.GenerationPersistenceService, 'transitionRun'>;
interface QueueLike { now(name: string, data: unknown): Promise<{ attrs?: { _id?: unknown; id?: unknown } }>; }
interface ProvenanceLike { commit(actor: GenerationActorContext, user: UserModel, brand: BrandingModel, runId: string, request: GenerationCommitRequest): Promise<unknown>; }


export namespace Services {
  export class GenerationRunService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

    protected override _exportedMethods = ['launch', 'getForActor', 'addDocument', 'removeDocument', 'execute', 'requestCancel', 'commit', 'expireAbandonedRuns'];

    public async launch(input: {
      actor: GenerationActorContext;
      brand: BrandingModel;
      user: UserModel;
      bindingKey: string;
      sourceOid?: string;
    }): Promise<GenerationLaunchResult> {
      const bindingService = requireService<BindingLike>(this.owner,
        'generationbindingservice',
        ['authorizeLaunch', 'buildTargetUrl', 'buildCompletionValues'],
      );
      const authorized = await bindingService.authorizeLaunch(input);
      const workflow = this.owner.config.workflow[authorized.binding.targetRecordType];
      const starting = workflow && Object.values(workflow).find(stage => stage.starting);
      const targetFormName = authorized.binding.targetFormName || starting?.config.form;
      if (!targetFormName) {
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation target form is unavailable');
      }
      return reserveLaunch(input, authorized, targetFormName, {
        config: this.owner.config.generation, runs: () => runStore(this.owner.persistence),
        crypto: () => requireService<CryptoLike>(this.owner, 'generationcryptoservice', ['encrypt', 'decrypt']),
        defaults: (...args) => requireService<ContextLike>(this.owner, 'generationcontextservice', ['buildQuestionDefaults', 'prepare']).buildQuestionDefaults(...args),
        completion: (...args) => bindingService.buildCompletionValues(...args),
        url: (...args) => bindingService.buildTargetUrl(...args),
      });
    }

    public async getForActor(actor: GenerationActorContext, runId: string): Promise<GenerationRunView> {
      const run = await this.findActorRun(actor, runId);
      await this.assertSourceAccess(actor, run);
      return runView(actor, runId, run, {
        config: this.owner.config.generation, runs: () => runStore(this.owner.persistence),
        crypto: () => requireService<CryptoLike>(this.owner, 'generationcryptoservice', ['encrypt', 'decrypt']),
        profile: () => profileStore(this.owner.persistence).version(actor.brandId, run.profileVersionId),
      });
    }

    public async addDocument(actor: GenerationActorContext, runId: string, filename: string, bytes: Buffer): Promise<GenerationRunView> {
      return this.changeDocuments(actor, runId, { upload: { filename, bytes } });
    }

    public async removeDocument(actor: GenerationActorContext, runId: string, documentId: string): Promise<GenerationRunView> {
      return this.changeDocuments(actor, runId, { remove: documentId });
    }

    private async changeDocuments(actor: GenerationActorContext, runId: string, change: DocumentChange): Promise<GenerationRunView> {
      const run = await this.findActorRun(actor, runId);
      await this.assertSourceAccess(actor, run);
      return changeDocuments(run, change, {
        runs: () => runStore(this.owner.persistence),
        profile: () => profileStore(this.owner.persistence).version(actor.brandId, run.profileVersionId),
        crypto: () => requireService<CryptoLike>(this.owner, 'generationcryptoservice', ['encrypt', 'decrypt']),
        maxFiles: () => this.owner.config.generation.documents.maxFiles,
        extract: createGenerationDocumentExtractor(() => this.owner.config.generation.documents),
        view: () => this.getForActor(actor, runId),
      });
    }

    public async execute(input: {
      actor: GenerationActorContext;
      brand: BrandingModel;
      user: UserModel;
      runId: string;
      answers: Array<{ id: string; value: unknown }>;
      targetForm: { recordType: string; formName?: string; mode: 'create' };
      targetDraft: Record<string, unknown>;
      sourceOid?: string | null;
      documentIds?: string[];
      documentsReviewed?: boolean;
      documentNotes?: string;
    }): Promise<GenerationRunView> {
      const run = await this.findActorRun(input.actor, input.runId);
      if (['completed', 'committing', 'committed'].includes(run.status)) {
        throw new GenerationError('GENERATION_ALREADY_COMPLETED', 'Generation already completed for this creation intent');
      }
      if (run.status !== 'draft' && !(run.status === 'failed' && run.retryable)) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation cannot be executed in its current state');
      }
      if (run.status === 'failed' && run.attemptCount >= this.owner.config.generation.provider.maxRetries + 1) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation retry limit has been reached');
      }
      return this.withSubmission(input.actor, run, true, async token => {
        if (run.targetDescriptor.recordType !== input.targetForm.recordType || run.targetDescriptor.formName !== input.targetForm.formName) {
          throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation target does not match this creation intent');
        }
        const profile = await profileStore(this.owner.persistence).version(input.actor.brandId, run.profileVersionId);
        if (!profile) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned generation profile is unavailable');
        await this.assertSourceAccess(input.actor, run);
        const artifact = await runStore(this.owner.persistence).artifact({ brandId: input.actor.brandId, runId: run.id });
        if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
        const crypto = requireService<CryptoLike>(this.owner, 'generationcryptoservice', ['encrypt', 'decrypt']);
        const existing = await crypto.decrypt<GenerationArtifactPayload & { questions?: GenerationQuestion[] }>(input.actor.brandId, run.id, envelopeFromArtifact(artifact));
        if (input.sourceOid !== undefined && input.sourceOid !== (run.sourceRefs[0]?.oid ?? null)) {
          if (input.sourceOid !== null && (typeof input.sourceOid !== 'string' || !input.sourceOid.trim())) {
            throw new GenerationError('GENERATION_REQUEST_INVALID', 'Source selection is invalid');
          }
          const binding = await profileStore(this.owner.persistence).binding(input.actor.brandId, run.bindingId);
          if (!binding) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation binding is unavailable');
          const bindings = requireService<BindingLike>(this.owner, 'generationbindingservice', ['authorizeLaunch', 'buildCompletionValues']);
          const selected = await bindings.authorizeLaunch({
            actor: input.actor, brand: input.brand, user: input.user, bindingKey: binding.key,
            ...(input.sourceOid ? { sourceOid: input.sourceOid } : {}),
          });
          if (selected.profileVersion.id !== run.profileVersionId) {
            throw new GenerationError('GENERATION_INVALID_STATE', 'The generation profile changed; start a new run');
          }
          run.sourceRefs = input.sourceOid ? [{
            slotId: String(binding.sourceRelationship?.sourceSlotId ?? ''), recordType: String(binding.sourceRecordType), oid: input.sourceOid,
          }] : [];
          existing.completionValues = bindings.buildCompletionValues(binding, selected.source?.metadata ?? {});
        }
        const documentIds = input.documentIds ?? [];
        if (!Array.isArray(documentIds) || documentIds.some((id) => typeof id !== 'string') || new Set(documentIds).size !== documentIds.length) {
          throw new GenerationError('GENERATION_REQUEST_INVALID', 'Document selection is invalid');
        }
        const documents = documentIds.map((id) => {
          const document = existing.documents?.find((candidate) => candidate.id === id);
          if (!document) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Document is unavailable for this run');
          return document;
        });
        if (documents.length && input.documentsReviewed !== true) {
          throw new GenerationError('GENERATION_DOCUMENT_REVIEW_REQUIRED', 'Review document context before generating');
        }
        const context = requireService<ContextLike>(this.owner, 'generationcontextservice', ['buildQuestionDefaults', 'prepare']);
        const frozenInput = await context.prepare({
          actor: input.actor, brand: input.brand, user: input.user, sourceRefs: run.sourceRefs,
          definition: profile.definition, answers: input.answers, targetForm: input.targetForm, targetDraft: input.targetDraft,
          documents, documentNotes: input.documentNotes,
        });
        const envelope = await crypto.encrypt(input.actor.brandId, run.id, { ...existing, frozenInput });
        // Check ownership after taking the snapshot. Even if this lease expires
        // during the write, ciphertext CAS cannot replace a later submission.
        if (!await runStore(this.owner.persistence).ownsSubmission(run, token)) {
          throw new GenerationError('GENERATION_INVALID_STATE', 'Generation submission ownership changed');
        }
        const saved = await runStore(this.owner.persistence).replace(artifact, {
          ...envelope, contentKinds: ['questionDefaults', 'frozenInput', 'completionValues', ...(documents.length ? ['documents'] : [])],
        }, token);
        if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation context changed concurrently');
        const persistence = requireService<PersistenceLike>(this.owner, 'generationpersistenceservice', ['transitionRun']);
        const attemptCount = run.attemptCount + 1;
        await persistence.transitionRun(input.actor.brandId, run.id, run.status, 'queued', {
          phase: 'context', attemptCount, retryable: false, admissionPending: false, errorCode: '', errorSummary: '',
          inputDigest: canonicalHash(frozenInput), queuedAt: new Date().toISOString(),
          sourceRefs: run.sourceRefs.map((sourceRef) => {
            const source = frozenInput.sources.find((candidate) => candidate.slotId === sourceRef.slotId && candidate.oid === sourceRef.oid);
            return source ? { ...sourceRef, payloadHash: canonicalHash(source.values) } : sourceRef;
          }),
          targetDescriptor: { ...run.targetDescriptor, initialTargetHash: frozenInput.baseTargetDigest },
        }, run.attemptCount, token);
        try {
          const queue = requireService<QueueLike>(this.owner, 'agendaqueueservice', ['now']);
          const job = await queue.now(this.owner.config.generation.queue.executeJobName, { brandId: input.actor.brandId, runId: run.id, attemptCount });
          const queueJobId = String(job?.attrs?._id ?? job?.attrs?.id ?? '');
          if (queueJobId) await runStore(this.owner.persistence).acknowledge({ id: run.id, brandId: input.actor.brandId, attemptCount }, queueJobId);
        } catch {
          await persistence.transitionRun(input.actor.brandId, run.id, 'queued', 'failed', {
            phase: 'context', retryable: true, errorCode: 'GENERATION_PROVIDER_UNAVAILABLE', errorSummary: 'Generation could not be queued',
          }, attemptCount);
        }
        return this.getForActor(input.actor, run.id);
      });
    }

    public async requestCancel(actor: GenerationActorContext, runId: string): Promise<GenerationRunView> {
      const run = await this.findActorRun(actor, runId);
      if (run.status === 'cancelled') {
        // A previous caller may have stopped between the two standalone writes.
        await runStore(this.owner.persistence).revokeCancelled(run);
        return this.getForActor(actor, runId);
      }
      const persistence = requireService<PersistenceLike>(this.owner, 'generationpersistenceservice', ['transitionRun']);
      if (run.status === 'draft') {
        await persistence.transitionRun(actor.brandId, runId, 'draft', 'cancelled', { cancelRequestedAt: new Date().toISOString() }, run.attemptCount);
      } else if (run.status === 'queued' || run.status === 'running' || run.status === 'validating') {
        await persistence.transitionRun(actor.brandId, runId, run.status, 'cancelRequested', { cancelRequestedAt: new Date().toISOString() }, run.attemptCount);
      }
      return this.getForActor(actor, runId);
    }

    public async commit(actor: GenerationActorContext, user: UserModel, brand: BrandingModel, runId: string, request: GenerationCommitRequest): Promise<unknown> {
      const provenance = requireService<ProvenanceLike>(this.owner, 'generationprovenanceservice', ['commit']);
      return provenance.commit(actor, user, brand, runId, request);
    }

    public async expireAbandonedRuns(): Promise<void> {
      await expireAbandonedRuns(runStore(this.owner.persistence));
    }

    private async findActorRun(actor: GenerationActorContext, runId: string): Promise<GenerationRunAttributes> {
      const run = await runStore(this.owner.persistence).run({ id: runId, brandId: actor.brandId, initiatedByUserId: actor.userId });
      if (!run) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation run was not found');
      return run;
    }

    private async assertSourceAccess(_actor: GenerationActorContext, run: GenerationRunAttributes): Promise<void> {
      await authorizeRun(this.owner, run);
    }

    private async withSubmission<T>(
      actor: GenerationActorContext, run: GenerationRunAttributes, executing: boolean, action: (token: string) => Promise<T>,
    ): Promise<T> {
      const token = randomUUID();
      const store = runStore(this.owner.persistence);
      if (!(Date.parse(run.artifactExpiresAt) > Date.now())) {
        throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
      }
      if (!await store.reserve(run, token, executing)) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation input is already changing or unavailable');
      }
      try {
        if (executing && run.status === 'failed') await this.assertLimits(actor, false);
        return await action(token);
      } finally {
        // Queue acceptance clears the lease atomically. A delayed finally must
        // never release another submitter, even on the same failed attempt.
        await store.release(run, token);
      }
    }

    private async assertLimits(actor: GenerationActorContext, daily = true): Promise<void> {
      return checkRunLimits(() => runStore(this.owner.persistence), this.owner.config.generation, actor, daily);
    }
  }
}

export { envelopeFromArtifact };
