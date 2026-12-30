import { configText } from '../forms/config-text.js';
import type { GenerationDependencies } from './dependencies.js';
import { randomUUID } from 'node:crypto';
import { authorizeRun } from './authorize-run.js';
import type {
  GenerationCommitRequest,
  GenerationCommitResult,
  GenerationFieldProvenanceView,
  GenerationProvenanceResponse,
} from '@researchdatabox/sails-ng-common';
import type { BrandingModel, UserModel } from '../model/index.js';
import {
  canonicalHash,
  type GenerationActorContext,
  type GenerationArtifactPayload,
  GenerationError,
  getJsonPointer,
} from '../model/generation/index.js';
import type { GenerationRunAttributes } from '../model/storage/GenerationRun.js';
import type { GenerationFieldProvenanceAttributes } from '../model/storage/GenerationFieldProvenance.js';
import { envelopeFromArtifact } from './GenerationRunService.js';

const sameIds = (left: string[], right: string[]) =>
  left.length === right.length && left.every(id => right.includes(id));

export class GenerationProvenanceService {
  constructor(
    private readonly input: Pick<
      GenerationDependencies,
      'branding' | 'config' | 'crypto' | 'records' | 'repository' | 'user'
    >
  ) {}

  public async commit(
    actor: GenerationActorContext,
    user: UserModel,
    brand: BrandingModel,
    runId: string,
    request: GenerationCommitRequest
  ): Promise<GenerationCommitResult> {
    if (
      !Array.isArray(request.appliedFieldIds) ||
      request.appliedFieldIds.some(id => typeof id !== 'string') ||
      new Set(request.appliedFieldIds).size !== request.appliedFieldIds.length ||
      !Array.isArray(request.reviewedFieldIds) ||
      request.reviewedFieldIds.some(id => typeof id !== 'string') ||
      new Set(request.reviewedFieldIds).size !== request.reviewedFieldIds.length
    ) {
      throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation field receipt is invalid');
    }
    const run = await this.input.repository.GenerationRun.findOne({
      id: runId,
      brandId: actor.brandId,
      initiatedByUserId: actor.userId,
    });
    if (!run) throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation run was not found');
    if (
      (run.commitAppliedFieldIds && !sameIds(run.commitAppliedFieldIds, request.appliedFieldIds)) ||
      (run.commitReviewedFieldIds && !sameIds(run.commitReviewedFieldIds, request.reviewedFieldIds))
    ) {
      throw new GenerationError(
        'GENERATION_COMMIT_INVALID',
        'Generation field receipt does not match its prior commit'
      );
    }
    if (run.status === 'committed') {
      if (
        !run.commitAppliedFieldIds ||
        run.targetDescriptor.targetOid !== request.targetOid ||
        run.candidateDigest !== request.candidateDigest
      ) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation receipt does not match its prior commit');
      }
      await this.cleanupArtifact(run);
      const count = await this.input.repository.GenerationFieldProvenance.count({ brandId: actor.brandId, runId });
      return { runId, targetOid: request.targetOid, committed: true, provenanceCount: count };
    }
    if (
      !['completed', 'committing'].includes(run.status) ||
      run.candidateDigest !== request.candidateDigest ||
      (run.targetDescriptor.targetOid && run.targetDescriptor.targetOid !== request.targetOid)
    ) {
      throw new GenerationError(
        'GENERATION_COMMIT_INVALID',
        'Generation receipt is not ready or its digest is invalid'
      );
    }
    const records = this.input.records;
    const record = await records.getMeta(request.targetOid);
    await authorizeRun(this.input, run);
    if (
      !record ||
      String(record.metaMetadata?.brandId ?? '') !== actor.brandId ||
      String(record.metaMetadata?.type ?? '') !== run.targetDescriptor.recordType ||
      String(record.metaMetadata?.createdBy ?? '') !== actor.username ||
      !records.hasEditAccess(brand, user, user.roles, record)
    ) {
      throw new GenerationError('GENERATION_COMMIT_INVALID', 'Saved generation target is not available');
    }
    const binding = await this.input.repository.GenerationBinding.findOne({
      id: run.bindingId,
      brandId: actor.brandId,
    });
    if (
      !binding ||
      (run.sourceRefs.length > 0 &&
        getJsonPointer(record.metadata ?? {}, configText(binding.sourceRelationship?.metadataPointer, '')) !==
          run.sourceRefs[0]?.oid)
    ) {
      throw new GenerationError(
        'GENERATION_COMMIT_INVALID',
        'Saved generation target is not linked to the authorised source'
      );
    }
    const artifact = await this.input.repository.GenerationRunArtifact.findOne({ brandId: actor.brandId, runId });
    if (!artifact)
      throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation candidate expired before provenance commit');
    const crypto = this.input.crypto;
    const payload = await crypto.decrypt<GenerationArtifactPayload>(
      actor.brandId,
      runId,
      envelopeFromArtifact(artifact)
    );
    if (!payload.candidate || payload.candidate.candidateDigest !== request.candidateDigest) {
      throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation candidate receipt is invalid');
    }
    const candidateDigest = canonicalHash(
      payload.candidate.items.map(({ fieldId, value, valueHash }) => ({ fieldId, value, valueHash }))
    );
    if (
      candidateDigest !== payload.candidate.candidateDigest ||
      payload.candidate.items.some(item => canonicalHash(item.value) !== item.valueHash)
    ) {
      throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation candidate hashes are invalid');
    }
    const candidateIds = new Set(payload.candidate.items.map(item => item.fieldId));
    if (request.appliedFieldIds.some(id => !candidateIds.has(id))) {
      throw new GenerationError('GENERATION_COMMIT_INVALID', 'Applied generation fields are invalid');
    }
    const appliedIds = new Set(request.appliedFieldIds);
    const appliedItems = payload.candidate.items.filter(item => appliedIds.has(item.fieldId));
    const validReviewIds = new Set(appliedItems.filter(item => item.reviewRequired).map(item => item.fieldId));
    if (request.reviewedFieldIds.some(id => !validReviewIds.has(id))) {
      throw new GenerationError('GENERATION_COMMIT_INVALID', 'Reviewed generation fields are invalid');
    }
    const now = new Date().toISOString();
    if (run.status === 'committing' && run.commitLeaseExpiresAt && run.commitLeaseExpiresAt > now) {
      throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit is already in progress', true);
    }
    const token = randomUUID();
    const owner = { id: runId, brandId: actor.brandId, status: 'committing', commitToken: token };
    const claimed = await this.input.repository.GenerationRun.updateOne(
      {
        id: runId,
        brandId: actor.brandId,
        status: run.status,
        commitToken: run.commitToken ?? null,
        commitLeaseExpiresAt: run.commitLeaseExpiresAt ?? null,
      },
      {
        status: 'committing',
        phase: 'saveCommit',
        commitToken: token,
        commitLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        commitStartedAt: run.commitStartedAt || now,
        commitReviewedFieldIds: run.commitReviewedFieldIds ?? request.reviewedFieldIds,
        commitAppliedFieldIds: run.commitAppliedFieldIds ?? request.appliedFieldIds,
        targetDescriptor: { ...run.targetDescriptor, targetOid: request.targetOid },
      }
    );
    if (!claimed) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit changed concurrently', true);
    try {
      for (const item of appliedItems) {
        const renewed = await this.input.repository.GenerationRun.updateOne(owner, {
          commitLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        if (!renewed)
          throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit ownership changed', true);
        const reviewed = claimed.commitReviewedFieldIds?.includes(item.fieldId) ?? false;
        const values = {
          brandId: actor.brandId,
          runId,
          targetRecordOid: request.targetOid,
          profileFieldId: item.fieldId,
          metadataPointer: item.metadataPointer,
          generatedValueHash: item.valueHash,
          candidateDigest: payload.candidate.candidateDigest,
          evidenceRefs: item.evidence.map(evidence => ({
            id: evidence.id,
            label: evidence.label,
            kind: evidence.kind,
          })),
          rationale: item.rationale.slice(0, 500),
          groundingState: item.groundingState,
          reviewRequired: item.reviewRequired && !reviewed,
          reviewReasonCode: item.reviewReasonCode,
          reviewedBy: reviewed ? actor.userId : undefined,
          reviewedAt: reviewed ? claimed.commitStartedAt : undefined,
          generatedAt: run.completedAt ?? claimed.commitStartedAt,
          committedAt: claimed.commitStartedAt,
        };
        // Immutable upserts are safe even if a slow database write outlives its lease.
        // Retries must not overwrite a human review made after a partial commit.
        const criteria = { brandId: actor.brandId, runId, profileFieldId: item.fieldId };
        let existing = await this.input.repository.GenerationFieldProvenance.findOne(criteria);
        if (!existing) {
          try {
            await this.input.repository.GenerationFieldProvenance.create(values);
          } catch (error) {
            existing = await this.input.repository.GenerationFieldProvenance.findOne(criteria);
            if (!existing) throw error; // Unique index may have admitted the replacement owner.
          }
        }
        if (
          existing &&
          (existing.targetRecordOid !== request.targetOid || existing.candidateDigest !== request.candidateDigest)
        ) {
          throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation provenance conflicts with its receipt');
        }
      }
      const committed = await this.input.repository.GenerationRun.updateOne(owner, {
        status: 'committed',
        committedAt: new Date().toISOString(),
      });
      if (!committed)
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit ownership changed', true);
      await this.cleanupArtifact(committed);
      return { runId, targetOid: request.targetOid, committed: true, provenanceCount: appliedItems.length };
    } catch (error) {
      // Only this owner can release its claim. The pinned receipt survives retry.
      await this.input.repository.GenerationRun.updateOne(owner, { status: 'completed', phase: 'population' });
      throw error;
    }
  }

  private async cleanupArtifact(run: GenerationRunAttributes): Promise<void> {
    const artifact = await this.input.repository.GenerationRunArtifact.findOne({ brandId: run.brandId, runId: run.id });
    if (!artifact) return;
    const criteria = { id: artifact.id, brandId: run.brandId, runId: run.id, ciphertext: artifact.ciphertext };
    const expiresAt = new Date(
      Date.parse(run.committedAt ?? '') + Math.min(run.diagnosticRetentionDays, 30) * 86_400_000
    );
    if (
      run.diagnosticRetentionDays === 0 ||
      !Number.isFinite(expiresAt.getTime()) ||
      expiresAt.getTime() <= Date.now()
    ) {
      await this.input.repository.GenerationRunArtifact.destroy(criteria);
      return;
    }
    if (artifact.contentKinds.length === 1 && artifact.contentKinds[0] === 'candidate') return;
    const crypto = this.input.crypto;
    const payload = await crypto.decrypt<GenerationArtifactPayload>(
      run.brandId,
      run.id,
      envelopeFromArtifact(artifact)
    );
    const diagnostic = await crypto.encrypt(run.brandId, run.id, { candidate: payload.candidate });
    const updated = await this.input.repository.GenerationRunArtifact.updateOne(criteria, {
      ...diagnostic,
      expiresAt: expiresAt.toISOString(),
      contentKinds: ['candidate'],
    });
    if (!updated) {
      const current = await this.input.repository.GenerationRunArtifact.findOne({
        brandId: run.brandId,
        runId: run.id,
      });
      if (current && !(current.contentKinds.length === 1 && current.contentKinds[0] === 'candidate')) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation artifact cleanup changed concurrently', true);
      }
    }
  }

  public async getForRecord(
    actor: GenerationActorContext,
    user: UserModel,
    brand: BrandingModel,
    targetOid: string
  ): Promise<GenerationProvenanceResponse> {
    const records = this.input.records;
    const record = await records.getMeta(targetOid);
    if (
      !record ||
      String(record.metaMetadata?.brandId ?? '') !== actor.brandId ||
      !records.hasViewAccess(brand, user, user.roles, record)
    ) {
      throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Record provenance is not available');
    }
    const rows = await this.input.repository.GenerationFieldProvenance.find({
      brandId: actor.brandId,
      targetRecordOid: targetOid,
    });
    const fields = rows.map(row => this.toFieldView(row, record.metadata ?? {}));
    return { recordOid: targetOid, fields };
  }

  private toFieldView(
    row: GenerationFieldProvenanceAttributes,
    metadata: Record<string, unknown>
  ): GenerationFieldProvenanceView {
    const current = getJsonPointer(metadata, row.metadataPointer);
    const displayState =
      current === undefined || current === null || current === ''
        ? ('removed' as const)
        : canonicalHash(current) === row.generatedValueHash
          ? ('generated' as const)
          : ('edited' as const);
    return {
      id: row.id,
      runId: row.runId,
      profileFieldId: row.profileFieldId,
      metadataPointer: row.metadataPointer,
      displayState,
      groundingState: row.groundingState,
      reviewRequired: row.reviewRequired,
      reviewReasonCode: row.reviewReasonCode,
      reviewedAt: row.reviewedAt,
      rationale: row.rationale,
      evidence: row.evidenceRefs.map(item => ({
        id: configText(item.id, ''),
        label: configText(item.label, ''),
        kind: item.kind === 'knowledge' ? ('knowledge' as const) : ('source' as const),
      })),
      generatedAt: row.generatedAt,
      committedAt: row.committedAt,
    };
  }

  public async review(
    actor: GenerationActorContext,
    user: UserModel,
    brand: BrandingModel,
    provenanceId: string
  ): Promise<GenerationFieldProvenanceView> {
    const provenance = await this.input.repository.GenerationFieldProvenance.findOne({
      id: provenanceId,
      brandId: actor.brandId,
    });
    if (!provenance) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance was not found');
    const records = this.input.records;
    const record = await records.getMeta(provenance.targetRecordOid);
    if (
      !record ||
      record.metaMetadata?.brandId !== actor.brandId ||
      !records.hasEditAccess(brand, user, user.roles, record)
    )
      throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance cannot be reviewed');
    const updated = await this.input.repository.GenerationFieldProvenance.updateOne(
      { id: provenanceId, brandId: actor.brandId },
      {
        reviewRequired: false,
        reviewedBy: actor.userId,
        reviewedAt: new Date().toISOString(),
      }
    );
    if (!updated)
      throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance changed concurrently');
    return this.toFieldView(updated, record.metadata ?? {});
  }
}
