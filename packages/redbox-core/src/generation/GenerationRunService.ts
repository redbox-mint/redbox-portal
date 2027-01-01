import { configText } from '../forms/config-text.js';
import type { GenerationDependencies } from './dependencies.js';
import { authorizeRun } from './authorize-run.js';
import type {
  GenerationCommitRequest,
  GenerationCommitResult,
  GenerationLaunchResult,
  GenerationQuestion,
  GenerationRunView,
  GenerationDocument,
} from '@researchdatabox/sails-ng-common';
import type { BrandingModel, UserModel } from '../model/index.js';
import {
  canonicalHash,
  type GenerationActorContext,
  type GenerationArtifactPayload,
  GenerationError,
} from '../model/generation/index.js';
import type { GenerationProfileVersionAttributes } from '../model/storage/GenerationProfileVersion.js';
import type { GenerationRunAttributes } from '../model/storage/GenerationRun.js';
import type { GenerationRunArtifactAttributes } from '../model/storage/GenerationRunArtifact.js';
import type { GenerationEncryptedEnvelope } from './GenerationCryptoService.js';
import { extractGenerationDocument } from './document-extractor.js';

function envelopeFromArtifact(artifact: GenerationRunArtifactAttributes): GenerationEncryptedEnvelope {
  return {
    payloadVersion: 1,
    encryptionKeyId: artifact.encryptionKeyId,
    iv: artifact.iv,
    authTag: artifact.authTag,
    ciphertext: artifact.ciphertext,
  };
}

export class GenerationRunService {
  constructor(
    private readonly input: Pick<
      GenerationDependencies,
      | 'bindings'
      | 'branding'
      | 'config'
      | 'context'
      | 'crypto'
      | 'persistence'
      | 'provenance'
      | 'queue'
      | 'records'
      | 'repository'
      | 'user'
    >
  ) {}

  public async launch(input: {
    actor: GenerationActorContext;
    brand: BrandingModel;
    user: UserModel;
    bindingKey: string;
    sourceOid?: string;
  }): Promise<GenerationLaunchResult> {
    const bindingService = this.input.bindings;
    const authorized = await bindingService.authorizeLaunch(input);
    const workflow = this.input.config.workflow[authorized.binding.targetRecordType];
    const starting = workflow && Object.values(workflow).find(stage => stage.starting);
    const targetFormName = authorized.binding.targetFormName ?? starting?.config.form;
    if (!targetFormName) {
      throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation target form is unavailable');
    }
    const expiresAt = new Date(
      Date.now() + this.input.config.generation.artifacts.operationalExpiryMinutes * 60_000
    ).toISOString();
    const run = await this.input.repository.GenerationRun.create({
      brandId: input.actor.brandId,
      bindingId: authorized.binding.id,
      profileVersionId: authorized.profileVersion.id,
      modelDeploymentId: authorized.profileVersion.definition.modelDeploymentId,
      knowledgeCollectionVersionIds: authorized.profileVersion.definition.knowledgeCollectionVersionIds,
      initiatedByUserId: input.actor.userId,
      initiatedByUsername: input.actor.username,
      sourceRefs: input.sourceOid
        ? [
            {
              slotId: configText(authorized.binding.sourceRelationship?.sourceSlotId, ''),
              recordType: String(authorized.binding.sourceRecordType),
              oid: input.sourceOid,
            },
          ]
        : [],
      targetDescriptor: {
        recordType: authorized.binding.targetRecordType,
        formName: targetFormName,
        mode: 'create',
      },
      status: 'draft',
      phase: 'context',
      attemptCount: 0,
      retryable: false,
      artifactExpiresAt: expiresAt,
      diagnosticRetentionDays: this.input.config.generation.artifacts.diagnosticRetentionDays,
    });
    // Reserve the draft before counting, so concurrent admissions see each other.
    try {
      await this.assertLimits(input.actor);
      const contextService = this.input.context;
      const defaults = contextService.buildQuestionDefaults(
        authorized.profileVersion.definition,
        authorized.source?.metadata ?? {}
      );
      const questions: GenerationQuestion[] = authorized.profileVersion.definition.questions.map(question => ({
        id: question.id,
        label: question.label,
        helpText: question.helpText,
        labelKey: question.labelKey,
        helpTextKey: question.helpTextKey,
        type: question.type,
        required: question.required,
        options: question.options,
        maxLength: question.maxLength,
        defaultValue: defaults.find(item => item.id === question.id)?.value as GenerationQuestion['defaultValue'],
      }));
      const completionValues = bindingService.buildCompletionValues(
        authorized.binding,
        authorized.source?.metadata ?? {}
      );
      const crypto = this.input.crypto;
      const envelope = await crypto.encrypt(input.actor.brandId, run.id, {
        questions,
        completionValues,
      } satisfies GenerationArtifactPayload & { questions: GenerationQuestion[] });
      await this.input.repository.GenerationRunArtifact.create({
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
      const abandoned = await this.input.repository.GenerationRun.destroyOne({
        id: run.id,
        brandId: input.actor.brandId,
        status: 'draft',
        attemptCount: 0,
      });
      if (abandoned)
        await this.input.repository.GenerationRunArtifact.destroyOne({ brandId: input.actor.brandId, runId: run.id });
      throw error;
    }
  }

  public async getForActor(actor: GenerationActorContext, runId: string): Promise<GenerationRunView> {
    const run = await this.findActorRun(actor, runId);
    await this.assertSourceAccess(actor, run);
    const artifact = await this.input.repository.GenerationRunArtifact.findOne({ brandId: actor.brandId, runId });
    let payload: (GenerationArtifactPayload & { questions?: GenerationQuestion[] }) | undefined;
    if (artifact && Date.parse(artifact.expiresAt) > Date.now()) {
      const crypto = this.input.crypto;
      payload = await crypto.decrypt(actor.brandId, runId, envelopeFromArtifact(artifact));
    }
    const result =
      run.status === 'completed' || run.status === 'committing' || run.status === 'committed'
        ? (payload?.candidate ?? null)
        : null;
    const profile = await this.input.repository.GenerationProfileVersion.findOne({
      id: run.profileVersionId,
      brandId: actor.brandId,
    });
    const retryable = run.retryable && run.attemptCount < this.input.config.generation.provider.maxRetries + 1;
    return {
      runId: run.id,
      status: run.status,
      phase: run.phase,
      attemptCount: run.attemptCount,
      retryable,
      purpose: profile?.definition.purpose,
      questions: payload?.questions ?? [],
      result,
      ...(result ? { completionValues: payload?.completionValues ?? [] } : {}),
      ...(run.errorCode
        ? {
            error: {
              code: run.errorCode,
              messageKey: `generation-error-${run.errorCode.toLowerCase().replaceAll('_', '-')}`,
              retryable,
            },
          }
        : {}),
      artifactExpiresAt: run.artifactExpiresAt,
      ...(profile?.definition.documentSources
        ? {
            documentPolicy: profile.definition.documentSources,
            documents: ['draft', 'failed'].includes(run.status) ? (payload?.documents ?? []) : [],
          }
        : {}),
    };
  }

  public async addDocument(
    actor: GenerationActorContext,
    runId: string,
    filename: string,
    bytes: Buffer
  ): Promise<GenerationRunView> {
    return this.changeDocuments(actor, runId, async (documents, profile) => {
      const policy = profile.definition.documentSources;
      if (!policy) throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Profile does not accept documents');
      if (documents.length >= Math.min(policy.maxFiles, this.input.config.generation.documents.maxFiles)) {
        throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Too many documents');
      }
      const document = await extractGenerationDocument(filename, bytes, policy, this.input.config.generation.documents);
      if (documents.some(existing => existing.contentHash === document.contentHash)) return documents;
      return [...documents, document];
    });
  }

  public async removeDocument(
    actor: GenerationActorContext,
    runId: string,
    documentId: string
  ): Promise<GenerationRunView> {
    return this.changeDocuments(actor, runId, async documents =>
      documents.filter(document => document.id !== documentId)
    );
  }

  private async changeDocuments(
    actor: GenerationActorContext,
    runId: string,
    update: (
      documents: GenerationDocument[],
      profile: GenerationProfileVersionAttributes
    ) => Promise<GenerationDocument[]>
  ): Promise<GenerationRunView> {
    const run = await this.findActorRun(actor, runId);
    await this.assertSourceAccess(actor, run);
    if (run.status !== 'draft' && !(run.status === 'failed' && run.retryable)) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Documents cannot be changed after execution');
    }
    const profile = await this.input.repository.GenerationProfileVersion.findOne({
      id: run.profileVersionId,
      brandId: actor.brandId,
    });
    if (!profile?.definition.documentSources)
      throw new GenerationError('GENERATION_DOCUMENT_INVALID', 'Profile does not accept documents');
    const artifact = await this.input.repository.GenerationRunArtifact.findOne({ brandId: actor.brandId, runId });
    if (!artifact || Date.parse(artifact.expiresAt) <= Date.now())
      throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
    const crypto = this.input.crypto;
    const payload = await crypto.decrypt<GenerationArtifactPayload>(
      actor.brandId,
      runId,
      envelopeFromArtifact(artifact)
    );
    const documents = await update(payload.documents ?? [], profile);
    if (Buffer.byteLength(JSON.stringify(documents), 'utf8') > profile.definition.contextLimits.totalBytes) {
      throw new GenerationError('GENERATION_DOCUMENT_LIMIT', 'Extracted documents exceed the context limit');
    }
    // Recheck after parsing and compare the encrypted snapshot to avoid overwriting concurrent changes.
    const current = await this.findActorRun(actor, runId);
    if (current.status !== run.status || current.attemptCount !== run.attemptCount) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Generation started while documents were changing');
    }
    const envelope = await crypto.encrypt(actor.brandId, runId, { ...payload, documents });
    const saved = await this.input.repository.GenerationRunArtifact.updateOne(
      { id: artifact.id, brandId: actor.brandId, ciphertext: artifact.ciphertext },
      {
        ...envelope,
        contentKinds: [...new Set([...artifact.contentKinds, 'documents'])],
      }
    );
    if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation context changed concurrently');
    return this.getForActor(actor, runId);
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
      throw new GenerationError(
        'GENERATION_ALREADY_COMPLETED',
        'Generation already completed for this creation intent'
      );
    }
    if (run.status !== 'draft' && !(run.status === 'failed' && run.retryable)) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Generation cannot be executed in its current state');
    }
    if (run.status === 'failed' && run.attemptCount >= this.input.config.generation.provider.maxRetries + 1) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Generation retry limit has been reached');
    }
    return this.withRetryAdmission(input.actor, run, async () => {
      if (
        run.targetDescriptor.recordType !== input.targetForm.recordType ||
        run.targetDescriptor.formName !== input.targetForm.formName
      ) {
        throw new GenerationError(
          'GENERATION_TARGET_FORBIDDEN',
          'Generation target does not match this creation intent'
        );
      }
      const profile = await this.input.repository.GenerationProfileVersion.findOne({
        id: run.profileVersionId,
        brandId: input.actor.brandId,
      });
      if (!profile) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned generation profile is unavailable');
      await this.assertSourceAccess(input.actor, run);
      const artifact = await this.input.repository.GenerationRunArtifact.findOne({
        brandId: input.actor.brandId,
        runId: run.id,
      });
      if (!artifact || Date.parse(artifact.expiresAt) <= Date.now())
        throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation context expired');
      const crypto = this.input.crypto;
      const existing = await crypto.decrypt<GenerationArtifactPayload & { questions?: GenerationQuestion[] }>(
        input.actor.brandId,
        run.id,
        envelopeFromArtifact(artifact)
      );
      if (input.sourceOid !== undefined && input.sourceOid !== (run.sourceRefs[0]?.oid ?? null)) {
        if (input.sourceOid !== null && (typeof input.sourceOid !== 'string' || !input.sourceOid.trim())) {
          throw new GenerationError('GENERATION_REQUEST_INVALID', 'Source selection is invalid');
        }
        const binding = await this.input.repository.GenerationBinding.findOne({
          id: run.bindingId,
          brandId: input.actor.brandId,
        });
        if (!binding) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation binding is unavailable');
        const bindings = this.input.bindings;
        const selected = await bindings.authorizeLaunch({
          actor: input.actor,
          brand: input.brand,
          user: input.user,
          bindingKey: binding.key,
          ...(input.sourceOid ? { sourceOid: input.sourceOid } : {}),
        });
        if (selected.profileVersion.id !== run.profileVersionId) {
          throw new GenerationError('GENERATION_INVALID_STATE', 'The generation profile changed; start a new run');
        }
        run.sourceRefs = input.sourceOid
          ? [
              {
                slotId: configText(binding.sourceRelationship?.sourceSlotId, ''),
                recordType: String(binding.sourceRecordType),
                oid: input.sourceOid,
              },
            ]
          : [];
        existing.completionValues = bindings.buildCompletionValues(binding, selected.source?.metadata ?? {});
      }
      const documentIds = input.documentIds ?? [];
      if (
        !Array.isArray(documentIds) ||
        documentIds.some(id => typeof id !== 'string') ||
        new Set(documentIds).size !== documentIds.length
      ) {
        throw new GenerationError('GENERATION_REQUEST_INVALID', 'Document selection is invalid');
      }
      const documents = documentIds.map(id => {
        const document = existing.documents?.find(candidate => candidate.id === id);
        if (!document) throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Document is unavailable for this run');
        return document;
      });
      if (documents.length && input.documentsReviewed !== true) {
        throw new GenerationError('GENERATION_DOCUMENT_REVIEW_REQUIRED', 'Review document context before generating');
      }
      const context = this.input.context;
      const frozenInput = await context.prepare({
        actor: input.actor,
        brand: input.brand,
        user: input.user,
        sourceRefs: run.sourceRefs,
        definition: profile.definition,
        answers: input.answers,
        targetForm: input.targetForm,
        targetDraft: input.targetDraft,
        documents,
        documentNotes: input.documentNotes,
      });
      const envelope = await crypto.encrypt(input.actor.brandId, run.id, { ...existing, frozenInput });
      const saved = await this.input.repository.GenerationRunArtifact.updateOne(
        { id: artifact.id, brandId: input.actor.brandId, runId: run.id, ciphertext: artifact.ciphertext },
        {
          ...envelope,
          contentKinds: [
            'questionDefaults',
            'frozenInput',
            'completionValues',
            ...(documents.length ? ['documents'] : []),
          ],
        }
      );
      if (!saved) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation context changed concurrently');
      const persistence = this.input.persistence;
      const attemptCount = run.attemptCount + 1;
      await persistence.transitionRun(
        input.actor.brandId,
        run.id,
        run.status,
        'queued',
        {
          phase: 'context',
          attemptCount,
          retryable: false,
          admissionPending: false,
          errorCode: '',
          errorSummary: '',
          inputDigest: canonicalHash(frozenInput),
          queuedAt: new Date().toISOString(),
          sourceRefs: run.sourceRefs.map(sourceRef => {
            const source = frozenInput.sources.find(
              candidate => candidate.slotId === sourceRef.slotId && candidate.oid === sourceRef.oid
            );
            return source ? { ...sourceRef, payloadHash: canonicalHash(source.values) } : sourceRef;
          }),
          targetDescriptor: { ...run.targetDescriptor, initialTargetHash: frozenInput.baseTargetDigest },
        },
        run.attemptCount
      );
      try {
        const queueJobId = await this.input.queue.now(this.input.config.generation.queue.executeJobName, {
          brandId: input.actor.brandId,
          runId: run.id,
        });
        if (queueJobId)
          await this.input.repository.GenerationRun.updateOne(
            { id: run.id, brandId: input.actor.brandId, status: 'queued' },
            { queueJobId }
          );
      } catch {
        await persistence.transitionRun(input.actor.brandId, run.id, 'queued', 'failed', {
          phase: 'context',
          retryable: true,
          errorCode: 'GENERATION_PROVIDER_UNAVAILABLE',
          errorSummary: 'Generation could not be queued',
        });
      }
      return this.getForActor(input.actor, run.id);
    });
  }

  public async requestCancel(actor: GenerationActorContext, runId: string): Promise<GenerationRunView> {
    const run = await this.findActorRun(actor, runId);
    if (run.status === 'cancelled') return this.getForActor(actor, runId);
    const persistence = this.input.persistence;
    if (run.status === 'draft') {
      await persistence.transitionRun(actor.brandId, runId, 'draft', 'cancelled', {
        cancelRequestedAt: new Date().toISOString(),
      });
    } else if (run.status === 'queued' || run.status === 'running' || run.status === 'validating') {
      await persistence.transitionRun(actor.brandId, runId, run.status, 'cancelRequested', {
        cancelRequestedAt: new Date().toISOString(),
      });
    }
    return this.getForActor(actor, runId);
  }

  public async commit(
    actor: GenerationActorContext,
    user: UserModel,
    brand: BrandingModel,
    runId: string,
    request: GenerationCommitRequest
  ): Promise<GenerationCommitResult> {
    const provenance = this.input.provenance;
    return provenance.commit(actor, user, brand, runId, request);
  }

  public async expireAbandonedRuns(): Promise<void> {
    const expiredAt = new Date().toISOString();
    const runs = await this.input.repository.GenerationRun.find({
      artifactExpiresAt: { '<=': expiredAt },
      status: {
        in: ['draft', 'queued', 'running', 'validating', 'cancelRequested', 'completed', 'committing', 'failed'],
      },
    });
    const persistence = this.input.persistence;
    for (const run of runs) {
      try {
        if (run.status === 'committing') {
          if (run.commitLeaseExpiresAt && !(Date.parse(run.commitLeaseExpiresAt) <= Date.parse(expiredAt))) continue;
          // The commit may renew or change ownership after this snapshot. Fence both
          // legal transitions by the exact observed lease, token, and attempt.
          const criteria = {
            id: run.id,
            brandId: run.brandId,
            attemptCount: run.attemptCount,
            artifactExpiresAt: { '<=': expiredAt },
            commitToken: run.commitToken ?? null,
            commitLeaseExpiresAt: run.commitLeaseExpiresAt ?? null,
          };
          const released = await this.input.repository.GenerationRun.updateOne(
            { ...criteria, status: 'committing' },
            { status: 'completed', retryable: false }
          );
          if (released) {
            await this.input.repository.GenerationRun.updateOne(
              { ...criteria, status: 'completed' },
              { status: 'expired', retryable: false }
            );
          }
          continue;
        }
        const interrupted = run.status === 'running' || run.status === 'validating';
        // A queue lock can expire during a live provider call. Only the existing
        // operational artifact deadline makes this work unusable and safe to settle.
        // Recheck expiry together with status and attempt so a newer run cannot be lost.
        const updated = await this.input.repository.GenerationRun.updateOne(
          {
            id: run.id,
            brandId: run.brandId,
            status: run.status,
            attemptCount: run.attemptCount,
            artifactExpiresAt: { '<=': expiredAt },
          },
          {
            status: interrupted ? 'failed' : run.status === 'cancelRequested' ? 'cancelled' : 'expired',
            retryable: false,
            admissionPending: false,
            ...(interrupted
              ? {
                  errorCode: 'GENERATION_ARTIFACT_EXPIRED',
                  errorSummary: 'Generation context expired',
                }
              : {}),
          }
        );
        // Keep the closed transition graph: active work first fails, then expires.
        if (updated && interrupted) {
          await persistence.transitionRun(run.brandId, run.id, 'failed', 'expired', {}, run.attemptCount);
        }
      } catch {
        /* another worker won */
      }
    }
    await this.input.repository.purgeExpiredArtifacts();
  }

  private async findActorRun(actor: GenerationActorContext, runId: string): Promise<GenerationRunAttributes> {
    const run = await this.input.repository.GenerationRun.findOne({
      id: runId,
      brandId: actor.brandId,
      initiatedByUserId: actor.userId,
    });
    if (!run) throw new GenerationError('GENERATION_ACTION_NOT_AVAILABLE', 'Generation run was not found');
    return run;
  }

  private async assertSourceAccess(_actor: GenerationActorContext, run: GenerationRunAttributes): Promise<void> {
    await authorizeRun(this.input, run);
  }

  private async withRetryAdmission<T>(
    actor: GenerationActorContext,
    run: GenerationRunAttributes,
    action: () => Promise<T>
  ): Promise<T> {
    if (run.status !== 'failed') return action();
    const criteria = {
      id: run.id,
      brandId: actor.brandId,
      status: 'failed',
      attemptCount: run.attemptCount,
    };
    if (run.admissionPending)
      throw new GenerationError('GENERATION_INVALID_STATE', 'Generation retry admission is already pending');
    const reserved = await this.input.repository.GenerationRun.updateOne(
      {
        ...criteria,
        admissionPending: run.admissionPending ?? null,
      },
      { admissionPending: true }
    );
    if (!reserved) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Generation retry admission changed concurrently');
    }
    try {
      await this.assertLimits(actor, false);
      return await action();
    } finally {
      await this.input.repository.GenerationRun.updateOne(
        { ...criteria, admissionPending: true },
        { admissionPending: false }
      );
    }
  }

  private async assertLimits(actor: GenerationActorContext, daily = true): Promise<void> {
    const active = {
      or: [
        { status: { in: ['draft', 'queued', 'running', 'validating', 'cancelRequested', 'completed', 'committing'] } },
        { status: 'failed', admissionPending: true },
      ],
    };
    const userActive = await this.input.repository.GenerationRun.count({
      brandId: actor.brandId,
      initiatedByUserId: actor.userId,
      ...active,
    });
    const brandActive = await this.input.repository.GenerationRun.count({ brandId: actor.brandId, ...active });
    if (
      userActive > this.input.config.generation.limits.perUserConcurrentRuns ||
      brandActive > this.input.config.generation.limits.perBrandConcurrentRuns
    ) {
      throw new GenerationError('GENERATION_RATE_LIMITED', 'Too many generation runs are active', true);
    }
    if (!daily) return;
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const userDaily = await this.input.repository.GenerationRun.count({
      brandId: actor.brandId,
      initiatedByUserId: actor.userId,
      createdAt: { '>=': startOfDay.toISOString() },
    });
    const brandDaily = await this.input.repository.GenerationRun.count({
      brandId: actor.brandId,
      createdAt: { '>=': startOfDay.toISOString() },
    });
    if (
      userDaily > this.input.config.generation.limits.perUserDailyRuns ||
      brandDaily > this.input.config.generation.limits.perBrandDailyRuns
    ) {
      throw new GenerationError('GENERATION_RATE_LIMITED', 'The daily generation limit has been reached', true);
    }
  }
}

export { envelopeFromArtifact };
