import { randomUUID } from 'node:crypto';
import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { authorizeRun } from './generation/authorize-run';
import type {
  GenerationCommitRequest,
  GenerationLaunchResult,
  GenerationQuestion,
  GenerationRunView,
  GenerationDocument,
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
import type { GenerationRunAttributes, GenerationRunArtifactAttributes } from '../model/generation/GenerationRuns';
import type { AuthorizedGenerationLaunch } from './GenerationBindingService';
import type { GenerationEncryptedEnvelope } from './GenerationCryptoService';
import { requireService } from './generation/require-service';
import { extractGenerationDocument } from './generation/document-extractor';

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

function envelopeFromArtifact(artifact: GenerationRunArtifactAttributes): GenerationEncryptedEnvelope {
  if (artifact.payloadVersion !== 1) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Unsupported generation artifact version');
  return {
    payloadVersion: artifact.payloadVersion,
    encryptionKeyId: artifact.encryptionKeyId,
    iv: artifact.iv,
    authTag: artifact.authTag,
    ciphertext: artifact.ciphertext,
  };
}

export namespace Services {
  export class GenerationRunService extends services.Core.Service {
    protected override _exportedMethods = ['launch', 'getForActor', 'addDocument', 'removeDocument', 'execute', 'requestCancel', 'commit', 'expireAbandonedRuns'];

    public async launch(input: {
      actor: GenerationActorContext;
      brand: BrandingModel;
      user: UserModel;
      bindingKey: string;
      sourceOid?: string;
    }): Promise<GenerationLaunchResult> {
      const bindingService = requireService<BindingLike>(
        'generationbindingservice',
        ['authorizeLaunch', 'buildTargetUrl', 'buildCompletionValues'],
      );
      const authorized = await bindingService.authorizeLaunch(input);
      const workflow = sails.config.workflow[authorized.binding.targetRecordType];
      const starting = workflow && Object.values(workflow).find(stage => stage.starting);
      const targetFormName = authorized.binding.targetFormName || starting?.config.form;
      if (!targetFormName) {
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation target form is unavailable');
      }
      const expiresAt = new Date(Date.now() + sails.config.generation.artifacts.operationalExpiryMinutes * 60_000).toISOString();
      const run = await runStore().draft({
        brandId: input.actor.brandId,
        bindingId: authorized.binding.id,
        profileVersionId: authorized.profileVersion.id,
        modelDeploymentId: authorized.profileVersion.definition.modelDeploymentId,
        knowledgeCollectionVersionIds: authorized.profileVersion.definition.knowledgeCollectionVersionIds,
        initiatedByUserId: input.actor.userId,
        initiatedByUsername: input.actor.username,
        sourceRefs: input.sourceOid ? [{
          slotId: String(authorized.binding.sourceRelationship?.sourceSlotId ?? ''),
          recordType: String(authorized.binding.sourceRecordType),
          oid: input.sourceOid,
        }] : [],
        targetDescriptor: {
          recordType: authorized.binding.targetRecordType,
          formName: targetFormName,
          mode: 'create',
        },
        artifactExpiresAt: expiresAt,
        diagnosticRetentionDays: sails.config.generation.artifacts.diagnosticRetentionDays,
      });
      // Reserve the draft before counting, so concurrent admissions see each other.
      try {
        await this.assertLimits(input.actor);
        const contextService = requireService<ContextLike>('generationcontextservice', ['buildQuestionDefaults', 'prepare']);
        const defaults = contextService.buildQuestionDefaults(authorized.profileVersion.definition, authorized.source?.metadata ?? {});
        const questions: GenerationQuestion[] = authorized.profileVersion.definition.questions.map((question) => ({
          id: question.id, label: question.label, helpText: question.helpText,
          labelKey: question.labelKey, helpTextKey: question.helpTextKey, type: question.type,
          required: question.required, options: question.options, maxLength: question.maxLength,
          defaultValue: defaults.find((item) => item.id === question.id)?.value as GenerationQuestion['defaultValue'],
        }));
        const completionValues = bindingService.buildCompletionValues(
          authorized.binding,
          authorized.source?.metadata ?? {},
        );
        const crypto = requireService<CryptoLike>('generationcryptoservice', ['encrypt', 'decrypt']);
        const envelope = await crypto.encrypt(input.actor.brandId, run.id, {
          questions,
          completionValues,
        } satisfies GenerationArtifactPayload & { questions: GenerationQuestion[] });
        await runStore().createArtifact({
          brandId: input.actor.brandId,
          runId: run.id,
          expiresAt,
          ...envelope,
          contentKinds: ['questionDefaults', 'completionValues'],
        });
        return {
          runId: run.id,
          targetUrl: bindingService.buildTargetUrl({ ...authorized.binding, targetFormName }, input.actor, run.id),
        };
      } catch (error) {
        await runStore().abandon(run);
        throw error;
      }
    }

    public async getForActor(actor: GenerationActorContext, runId: string): Promise<GenerationRunView> {
      const run = await this.findActorRun(actor, runId);
      await this.assertSourceAccess(actor, run);
      const artifact = await runStore().artifact({ brandId: actor.brandId, runId });
      let payload: (GenerationArtifactPayload & { questions?: GenerationQuestion[] }) | undefined;
      if (artifact && Date.parse(artifact.expiresAt) > Date.now() &&
          (run.status === 'committed' || Date.parse(run.artifactExpiresAt) > Date.now())) {
        const crypto = requireService<CryptoLike>('generationcryptoservice', ['encrypt', 'decrypt']);
        payload = await crypto.decrypt(actor.brandId, runId, envelopeFromArtifact(artifact));
      }
      const result = run.status === 'completed' || run.status === 'committing' || run.status === 'committed'
        ? payload?.candidate ?? null : null;
      const profile = await profileStore().version(actor.brandId, run.profileVersionId);
      const retryable = run.retryable && run.attemptCount < sails.config.generation.provider.maxRetries + 1;
      return {
        runId: run.id, status: run.status, phase: run.phase, attemptCount: run.attemptCount,
        retryable, purpose: profile?.definition.purpose, questions: payload?.questions ?? [], result,
        ...(result ? { completionValues: payload?.completionValues ?? [] } : {}),
        ...(run.errorCode ? { error: { code: run.errorCode, messageKey: `generation-error-${run.errorCode.toLowerCase().replaceAll('_', '-')}`, retryable } } : {}),
        artifactExpiresAt: run.artifactExpiresAt,
        ...(profile?.definition.documentSources ? {
          documentPolicy: profile.definition.documentSources,
          documents: ['draft', 'failed'].includes(run.status) ? payload?.documents ?? [] : [],
        } : {}),
      };
    }

    public async addDocument(actor: GenerationActorContext, runId: string, filename: string, bytes: Buffer): Promise<GenerationRunView> {
      return this.changeDocuments(actor, runId, async (documents, profile) => {
        const policy = profile.definition.documentSources;
        if (!policy) throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Profile does not accept documents');
        if (documents.length >= Math.min(policy.maxFiles, sails.config.generation.documents.maxFiles)) {
          throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Too many documents');
        }
        const document = await extractGenerationDocument(filename, bytes, policy);
        if (documents.some((existing) => existing.contentHash === document.contentHash)) return documents;
        return [...documents, document];
      });
    }

    public async removeDocument(actor: GenerationActorContext, runId: string, documentId: string): Promise<GenerationRunView> {
      return this.changeDocuments(actor, runId, async (documents) => documents.filter((document) => document.id !== documentId));
    }

    private async changeDocuments(
      actor: GenerationActorContext,
      runId: string,
      update: (documents: GenerationDocument[], profile: GenerationProfileVersionAttributes) => Promise<GenerationDocument[]>,
    ): Promise<GenerationRunView> {
      const run = await this.findActorRun(actor, runId);
      await this.assertSourceAccess(actor, run);
      if (run.status !== 'draft' && !(run.status === 'failed' && run.retryable)) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Documents cannot be changed after execution');
      }
      return this.withSubmission(actor, run, false, async token => {
        const profile = await profileStore().version(actor.brandId, run.profileVersionId);
        if (!profile?.definition.documentSources) throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Profile does not accept documents');
        const artifact = await runStore().artifact({ brandId: actor.brandId, runId });
        if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
        const crypto = requireService<CryptoLike>('generationcryptoservice', ['encrypt', 'decrypt']);
        const payload = await crypto.decrypt<GenerationArtifactPayload>(actor.brandId, runId, envelopeFromArtifact(artifact));
        const documents = await update(payload.documents ?? [], profile);
        if (Buffer.byteLength(JSON.stringify(documents), 'utf8') > profile.definition.contextLimits.totalBytes) {
          throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Extracted documents exceed the context limit');
        }
        const envelope = await crypto.encrypt(actor.brandId, runId, { ...payload, documents });
        if (!await runStore().ownsSubmission(run, token)) {
          throw new GenerationError('GENERATION_INVALID_STATE', 'Generation started while documents were changing');
        }
        const saved = await runStore().replace(artifact, {
          ...envelope, contentKinds: [...new Set([...artifact.contentKinds, 'documents'])],
        }, token);
        if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation context changed concurrently');
        return this.getForActor(actor, runId);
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
      if (run.status === 'failed' && run.attemptCount >= sails.config.generation.provider.maxRetries + 1) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation retry limit has been reached');
      }
      return this.withSubmission(input.actor, run, true, async token => {
        if (run.targetDescriptor.recordType !== input.targetForm.recordType || run.targetDescriptor.formName !== input.targetForm.formName) {
          throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation target does not match this creation intent');
        }
        const profile = await profileStore().version(input.actor.brandId, run.profileVersionId);
        if (!profile) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned generation profile is unavailable');
        await this.assertSourceAccess(input.actor, run);
        const artifact = await runStore().artifact({ brandId: input.actor.brandId, runId: run.id });
        if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
        const crypto = requireService<CryptoLike>('generationcryptoservice', ['encrypt', 'decrypt']);
        const existing = await crypto.decrypt<GenerationArtifactPayload & { questions?: GenerationQuestion[] }>(input.actor.brandId, run.id, envelopeFromArtifact(artifact));
        if (input.sourceOid !== undefined && input.sourceOid !== (run.sourceRefs[0]?.oid ?? null)) {
          if (input.sourceOid !== null && (typeof input.sourceOid !== 'string' || !input.sourceOid.trim())) {
            throw new GenerationError('GENERATION_REQUEST_INVALID', 'Source selection is invalid');
          }
          const binding = await profileStore().binding(input.actor.brandId, run.bindingId);
          if (!binding) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation binding is unavailable');
          const bindings = requireService<BindingLike>('generationbindingservice', ['authorizeLaunch', 'buildCompletionValues']);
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
        const context = requireService<ContextLike>('generationcontextservice', ['buildQuestionDefaults', 'prepare']);
        const frozenInput = await context.prepare({
          actor: input.actor, brand: input.brand, user: input.user, sourceRefs: run.sourceRefs,
          definition: profile.definition, answers: input.answers, targetForm: input.targetForm, targetDraft: input.targetDraft,
          documents, documentNotes: input.documentNotes,
        });
        const envelope = await crypto.encrypt(input.actor.brandId, run.id, { ...existing, frozenInput });
        // Check ownership after taking the snapshot. Even if this lease expires
        // during the write, ciphertext CAS cannot replace a later submission.
        if (!await runStore().ownsSubmission(run, token)) {
          throw new GenerationError('GENERATION_INVALID_STATE', 'Generation submission ownership changed');
        }
        const saved = await runStore().replace(artifact, {
          ...envelope, contentKinds: ['questionDefaults', 'frozenInput', 'completionValues', ...(documents.length ? ['documents'] : [])],
        }, token);
        if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation context changed concurrently');
        const persistence = requireService<PersistenceLike>('generationpersistenceservice', ['transitionRun']);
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
          const queue = requireService<QueueLike>('agendaqueueservice', ['now']);
          const job = await queue.now(sails.config.generation.queue.executeJobName, { brandId: input.actor.brandId, runId: run.id, attemptCount });
          const queueJobId = String(job?.attrs?._id ?? job?.attrs?.id ?? '');
          if (queueJobId) await runStore().acknowledge({ id: run.id, brandId: input.actor.brandId, attemptCount }, queueJobId);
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
        await runStore().revokeCancelled(run);
        return this.getForActor(actor, runId);
      }
      const persistence = requireService<PersistenceLike>('generationpersistenceservice', ['transitionRun']);
      if (run.status === 'draft') {
        await persistence.transitionRun(actor.brandId, runId, 'draft', 'cancelled', { cancelRequestedAt: new Date().toISOString() }, run.attemptCount);
      } else if (run.status === 'queued' || run.status === 'running' || run.status === 'validating') {
        await persistence.transitionRun(actor.brandId, runId, run.status, 'cancelRequested', { cancelRequestedAt: new Date().toISOString() }, run.attemptCount);
      }
      return this.getForActor(actor, runId);
    }

    public async commit(actor: GenerationActorContext, user: UserModel, brand: BrandingModel, runId: string, request: GenerationCommitRequest): Promise<unknown> {
      const provenance = requireService<ProvenanceLike>('generationprovenanceservice', ['commit']);
      return provenance.commit(actor, user, brand, runId, request);
    }

    public async expireAbandonedRuns(): Promise<void> {
      const expiredAt = new Date().toISOString();
      for (const run of await runStore().expired(expiredAt)) {
        // Preserve the closed graph and the observed lease across both writes.
        if (run.status === 'committing') {
          if (run.commitLeaseExpiresAt && !(Date.parse(run.commitLeaseExpiresAt) <= Date.parse(expiredAt))) continue;
          const released = await runStore().settle(run, expiredAt, 'completed');
          if (released) await runStore().settle(released, expiredAt, 'expired');
        } else if (run.status === 'running' || run.status === 'validating') {
          const failed = await runStore().settle(run, expiredAt, 'failed');
          if (failed) await runStore().settle(failed, expiredAt, 'expired');
        } else {
          await runStore().settle(run, expiredAt, run.status === 'cancelRequested' ? 'cancelled' : 'expired');
        }
      }
    }

    private async findActorRun(actor: GenerationActorContext, runId: string): Promise<GenerationRunAttributes> {
      const run = await runStore().run({ id: runId, brandId: actor.brandId, initiatedByUserId: actor.userId });
      if (!run) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation run was not found');
      return run;
    }

    private async assertSourceAccess(_actor: GenerationActorContext, run: GenerationRunAttributes): Promise<void> {
      await authorizeRun(run);
    }

    private async withSubmission<T>(
      actor: GenerationActorContext, run: GenerationRunAttributes, executing: boolean, action: (token: string) => Promise<T>,
    ): Promise<T> {
      const token = randomUUID();
      const store = runStore();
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
      const userActive = await runStore().count(actor.brandId, actor.userId);
      const brandActive = await runStore().count(actor.brandId);
      if (userActive > sails.config.generation.limits.perUserConcurrentRuns || brandActive > sails.config.generation.limits.perBrandConcurrentRuns) {
        throw new GenerationError('GENERATION_RATE_LIMITED', 'Too many generation runs are active', true);
      }
      if (!daily) return;
      const startOfDay = new Date();
      startOfDay.setUTCHours(0, 0, 0, 0);
      const userDaily = await runStore().count(actor.brandId, actor.userId, startOfDay.toISOString());
      const brandDaily = await runStore().count(actor.brandId, undefined, startOfDay.toISOString());
      if (userDaily > sails.config.generation.limits.perUserDailyRuns || brandDaily > sails.config.generation.limits.perBrandDailyRuns) {
        throw new GenerationError('GENERATION_RATE_LIMITED', 'The daily generation limit has been reached', true);
      }
    }
  }
}

export { envelopeFromArtifact };
