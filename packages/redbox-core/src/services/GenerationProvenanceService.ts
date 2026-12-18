import { getGenerationProvenanceRepository as provenanceStore } from '../persistence/generation-provenance/runtime';
import type { ReceiptField } from '../persistence/generation-provenance/GenerationProvenanceRepository';
import { getGenerationRunRepository as runStore } from '../persistence/generation-run/runtime';
import { getGenerationProfileRepository as profileStore } from '../persistence/generation-profile/runtime';
import { randomUUID } from 'node:crypto';
import { authorizeRun } from './generation/authorize-run';
import type {
  GenerationCommitRequest,
  GenerationCommitResult,
  GenerationFieldProvenanceView,
  GenerationProvenanceResponse,
} from '@researchdatabox/sails-ng-common';
import { Services as services } from '../CoreService';
import type { BrandingModel, UserModel } from '../model';
import { canonicalHash, GenerationActorContext, GenerationArtifactPayload, GenerationError, getJsonPointer } from '../model/generation';
import type { GenerationRunAttributes } from '../model/generation/GenerationRuns';
import type { GenerationFieldProvenanceAttributes } from '../model/generation/GenerationProvenance';
import type { GenerationEncryptedEnvelope } from './GenerationCryptoService';
import { envelopeFromArtifact } from './GenerationRunService';
import { requireService } from './generation/require-service';

type RecordLike = { redboxOid?: string; metadata?: Record<string, unknown>; metaMetadata?: Record<string, unknown> };
interface RecordsLike {
  getMeta(oid: string): Promise<RecordLike>;
  hasViewAccess(brand: BrandingModel, user: UserModel, roles: unknown[], record: RecordLike): boolean;
  hasEditAccess(brand: BrandingModel, user: UserModel, roles: unknown[], record: RecordLike): boolean;
}
interface CryptoLike {
  decrypt<T>(brandId: string, runId: string, envelope: GenerationEncryptedEnvelope): Promise<T>;
  encrypt(brandId: string, runId: string, payload: unknown): Promise<GenerationEncryptedEnvelope>;
}

// The review and storage timestamps may advance independently of the original receipt.
function immutableReceipt(row: ReceiptField) {
  const { brandId, runId, profileFieldId, targetRecordOid, metadataPointer, generatedValueHash,
    candidateDigest, evidenceRefs, rationale, groundingState, generatedAt, committedAt } = row;
  return canonicalHash({ brandId, runId, profileFieldId, targetRecordOid, metadataPointer, generatedValueHash,
    candidateDigest, evidenceRefs, rationale, groundingState, generatedAt, committedAt,
    reviewReasonCode: row.reviewReasonCode ?? '' });
}

export namespace Services {
  export class GenerationProvenanceService extends services.Core.Service {
    protected override _exportedMethods = ['commit', 'getForRecord', 'review'];

    public async commit(
      actor: GenerationActorContext,
      user: UserModel,
      brand: BrandingModel,
      runId: string,
      request: GenerationCommitRequest,
    ): Promise<GenerationCommitResult> {
      if (typeof request.targetOid !== 'string' || !request.targetOid.trim() || !Array.isArray(request.appliedFieldIds) || request.appliedFieldIds.some(id => typeof id !== 'string') ||
        new Set(request.appliedFieldIds).size !== request.appliedFieldIds.length ||
        !Array.isArray(request.reviewedFieldIds) || request.reviewedFieldIds.some(id => typeof id !== 'string') ||
        new Set(request.reviewedFieldIds).size !== request.reviewedFieldIds.length) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation field receipt is invalid');
      }
      const run = await runStore().run({ id: runId, brandId: actor.brandId, initiatedByUserId: actor.userId });
      if (!run) throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation run was not found');
      const sameIds = (left: string[], right: string[]) => left.length === right.length && left.every(id => right.includes(id));
      if ((run.commitAppliedFieldIds && !sameIds(run.commitAppliedFieldIds, request.appliedFieldIds)) ||
        (run.commitReviewedFieldIds && !sameIds(run.commitReviewedFieldIds, request.reviewedFieldIds))) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation field receipt does not match its prior commit');
      }
      if (run.status === 'committed') {
        if (!run.commitAppliedFieldIds || run.targetDescriptor.targetOid !== request.targetOid || run.candidateDigest !== request.candidateDigest) {
          throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation receipt does not match its prior commit');
        }
        const fields = await provenanceStore().forRun(actor.brandId, runId);
        if (!sameIds(request.appliedFieldIds, fields.map(field => field.profileFieldId)) ||
          fields.some(field => field.targetRecordOid !== request.targetOid || field.candidateDigest !== request.candidateDigest)) {
          throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation provenance conflicts with its receipt');
        }
        await this.cleanupArtifact(run);
        const count = fields.length;
        return { runId, targetOid: request.targetOid, committed: true, provenanceCount: count };
      }
      if (!['completed', 'committing'].includes(run.status) || run.candidateDigest !== request.candidateDigest ||
        (run.targetDescriptor.targetOid && run.targetDescriptor.targetOid !== request.targetOid)) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation receipt is not ready or its digest is invalid');
      }
      const records = requireService<RecordsLike>('recordsservice', ['getMeta', 'hasViewAccess', 'hasEditAccess']);
      const record = await records.getMeta(request.targetOid);
      await authorizeRun(run);
      if (!record || (record.redboxOid !== undefined && record.redboxOid !== request.targetOid) || record.metaMetadata?.brandId !== actor.brandId ||
        String(record.metaMetadata?.type ?? '') !== run.targetDescriptor.recordType ||
        String(record.metaMetadata?.createdBy ?? '') !== actor.username ||
        !records.hasEditAccess(brand, user, user.roles, record)) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Saved generation target is not available');
      }
      const binding = await profileStore().binding(actor.brandId, run.bindingId);
      if (!binding || (run.sourceRefs.length > 0 && getJsonPointer(record.metadata ?? {}, String(binding.sourceRelationship?.metadataPointer ?? '')) !== run.sourceRefs[0]?.oid)) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Saved generation target is not linked to the authorised source');
      }
      const artifact = await runStore().artifact({ brandId: actor.brandId, runId });
      if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation candidate expired before provenance commit');
      const crypto = requireService<CryptoLike>('generationcryptoservice', ['encrypt', 'decrypt']);
      const payload = await crypto.decrypt<GenerationArtifactPayload>(actor.brandId, runId, envelopeFromArtifact(artifact));
      if (!payload.candidate || (payload.candidate.runId !== undefined && payload.candidate.runId !== runId) ||
        payload.candidate.candidateDigest !== request.candidateDigest) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation candidate receipt is invalid');
      }
      const candidateDigest = canonicalHash(payload.candidate.items.map(({ fieldId, value, valueHash }) => ({ fieldId, value, valueHash })));
      if (candidateDigest !== payload.candidate.candidateDigest ||
        payload.candidate.items.some((item) => canonicalHash(item.value) !== item.valueHash)) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation candidate hashes are invalid');
      }
      const candidateIds = new Set(payload.candidate.items.map(item => item.fieldId));
      if (candidateIds.size !== payload.candidate.items.length || request.appliedFieldIds.some(id => !candidateIds.has(id))) {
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
      const owner = { id: runId, brandId: actor.brandId, attemptCount: run.attemptCount, commitToken: token };
      const claimed = await runStore().claim(run, {
        commitToken: token,
        commitLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        commitStartedAt: run.commitStartedAt || now,
        commitReviewedFieldIds: run.commitReviewedFieldIds ?? request.reviewedFieldIds,
        commitAppliedFieldIds: run.commitAppliedFieldIds ?? request.appliedFieldIds,
      }, request.targetOid);
      if (!claimed?.commitStartedAt) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit changed concurrently', true);
      try {
        const prior = await provenanceStore().forRun(actor.brandId, runId);
        if (prior.some(field => !appliedIds.has(field.profileFieldId))) {
          throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation provenance conflicts with its receipt');
        }
        for (const item of appliedItems) {
          const renewed = await runStore().renew(owner, new Date(Date.now() + 60_000).toISOString());
          if (!renewed) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit ownership changed', true);
          const reviewed = claimed.commitReviewedFieldIds?.includes(item.fieldId) ?? false;
          const values = {
            brandId: actor.brandId, runId, targetRecordOid: request.targetOid,
            profileFieldId: item.fieldId, metadataPointer: item.metadataPointer,
            generatedValueHash: item.valueHash, candidateDigest: payload.candidate.candidateDigest,
            evidenceRefs: item.evidence.map((evidence) => ({ id: evidence.id, label: evidence.label, kind: evidence.kind })),
            rationale: item.rationale.slice(0, 500), groundingState: item.groundingState,
            reviewRequired: item.reviewRequired && !reviewed, reviewReasonCode: item.reviewReasonCode,
            reviewedBy: reviewed ? actor.userId : undefined, reviewedAt: reviewed ? claimed.commitStartedAt : undefined,
            generatedAt: run.completedAt ?? claimed.commitStartedAt, committedAt: claimed.commitStartedAt,
          };
          const stored = await provenanceStore().insertOnce(values);
          if (immutableReceipt(stored) !== immutableReceipt(values)) {
            throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation provenance conflicts with its receipt');
          }
        }
        const committed = await runStore().finish(owner, new Date().toISOString());
        if (!committed) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit ownership changed', true);
        await this.cleanupArtifact(committed);
        return { runId, targetOid: request.targetOid, committed: true, provenanceCount: appliedItems.length };
      } catch (error) {
        // Only this owner can release its claim. The pinned receipt survives retry.
        await runStore().finish(owner);
        throw error;
      }
    }

    private async cleanupArtifact(run: GenerationRunAttributes): Promise<void> {
      const artifact = await runStore().artifact({ brandId: run.brandId, runId: run.id });
      if (!artifact) return;
      const criteria = { id: artifact.id, brandId: run.brandId, runId: run.id, ciphertext: artifact.ciphertext };
      const expiresAt = new Date(Date.parse(run.committedAt ?? '') + Math.min(run.diagnosticRetentionDays, 30) * 86_400_000);
      if (run.diagnosticRetentionDays === 0 || !Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        await runStore().remove(criteria);
        return;
      }
      if (artifact.contentKinds.length === 1 && artifact.contentKinds[0] === 'candidate') return;
      const crypto = requireService<CryptoLike>('generationcryptoservice', ['encrypt', 'decrypt']);
      const payload = await crypto.decrypt<GenerationArtifactPayload>(run.brandId, run.id, envelopeFromArtifact(artifact));
      const diagnostic = await crypto.encrypt(run.brandId, run.id, { candidate: payload.candidate });
      const updated = await runStore().replace(criteria, {
        ...diagnostic, expiresAt: expiresAt.toISOString(), contentKinds: ['candidate'],
      });
      if (!updated) {
        const current = await runStore().artifact({ brandId: run.brandId, runId: run.id });
        if (current && !(current.contentKinds.length === 1 && current.contentKinds[0] === 'candidate')) {
          throw new GenerationError('GENERATION_INVALID_STATE', 'Generation artifact cleanup changed concurrently', true);
        }
      }
    }

    public async getForRecord(
      actor: GenerationActorContext,
      user: UserModel,
      brand: BrandingModel,
      targetOid: string,
    ): Promise<GenerationProvenanceResponse> {
      const records = requireService<RecordsLike>('recordsservice', ['getMeta', 'hasViewAccess', 'hasEditAccess']);
      const record = await records.getMeta(targetOid);
      if (!record || (record.redboxOid !== undefined && record.redboxOid !== targetOid) || record.metaMetadata?.brandId !== actor.brandId || !records.hasViewAccess(brand, user, user.roles, record)) {
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Record provenance is not available');
      }
      const rows = await provenanceStore().forRecord(actor.brandId, targetOid);
      const fields = rows.map(row => this.toFieldView(row, record.metadata ?? {}));
      return { recordOid: targetOid, fields };
    }

    private toFieldView(row: GenerationFieldProvenanceAttributes, metadata: Record<string, unknown>): GenerationFieldProvenanceView {
      const current = getJsonPointer(metadata, row.metadataPointer);
      const displayState = current === undefined || current === null || current === ''
        ? 'removed' as const
        : canonicalHash(current) === row.generatedValueHash ? 'generated' as const : 'edited' as const;
      return {
        id: row.id, runId: row.runId, profileFieldId: row.profileFieldId, metadataPointer: row.metadataPointer,
        displayState, groundingState: row.groundingState, reviewRequired: row.reviewRequired,
        reviewReasonCode: row.reviewReasonCode ?? undefined, reviewedAt: row.reviewedAt ?? undefined, rationale: row.rationale,
        evidence: row.evidenceRefs.map((item) => ({
          id: String(item.id ?? ''), label: String(item.label ?? ''),
          kind: item.kind === 'knowledge' ? 'knowledge' as const : 'source' as const,
        })),
        generatedAt: row.generatedAt, committedAt: row.committedAt,
      };
    }

    public async review(
      actor: GenerationActorContext,
      user: UserModel,
      brand: BrandingModel,
      provenanceId: string,
    ): Promise<GenerationFieldProvenanceView> {
      const provenance = await provenanceStore().field(actor.brandId, provenanceId);
      if (!provenance) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance was not found');
      const records = requireService<RecordsLike>('recordsservice', ['getMeta', 'hasViewAccess', 'hasEditAccess']);
      const record = await records.getMeta(provenance.targetRecordOid);
      if (!record || record.metaMetadata?.brandId !== actor.brandId ||
        (record.redboxOid !== undefined && record.redboxOid !== provenance.targetRecordOid) ||
        !records.hasEditAccess(brand, user, user.roles, record)) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance cannot be reviewed');
      const updated = await provenanceStore().review(provenance, actor.userId);
      if (!updated) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance changed concurrently');
      return this.toFieldView(updated, record.metadata ?? {});
    }
  }
}
