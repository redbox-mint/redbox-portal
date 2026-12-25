import type { GenerationOwner } from './generation/require-service';
import { getGenerationProvenanceRepository as provenanceStore } from '../persistence/generation-provenance/runtime';
import { appliedFields, immutableReceipt, receiptField, toFieldView } from './generation/provenance';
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
import { GenerationActorContext, GenerationArtifactPayload, GenerationError, getJsonPointer } from '../model/generation';
import type { GenerationRunAttributes } from '../model/generation/GenerationRuns';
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

export namespace Services {
  export class GenerationProvenanceService extends services.Core.Service {
    constructor(private readonly owner: GenerationOwner) { super(owner.log); }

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
      const run = await runStore(this.owner.persistence).run({ id: runId, brandId: actor.brandId, initiatedByUserId: actor.userId });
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
        const fields = await provenanceStore(this.owner.persistence).forRun(actor.brandId, runId);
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
      const records = requireService<RecordsLike>(this.owner, 'recordsservice', ['getMeta', 'hasViewAccess', 'hasEditAccess']);
      const record = await records.getMeta(request.targetOid);
      await authorizeRun(this.owner, run);
      if (!record || (record.redboxOid !== undefined && record.redboxOid !== request.targetOid) || record.metaMetadata?.brandId !== actor.brandId ||
        String(record.metaMetadata?.type ?? '') !== run.targetDescriptor.recordType ||
        String(record.metaMetadata?.createdBy ?? '') !== actor.username ||
        !records.hasEditAccess(brand, user, user.roles, record)) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Saved generation target is not available');
      }
      const binding = await profileStore(this.owner.persistence).binding(actor.brandId, run.bindingId);
      if (!binding || (run.sourceRefs.length > 0 && getJsonPointer(record.metadata ?? {}, String(binding.sourceRelationship?.metadataPointer ?? '')) !== run.sourceRefs[0]?.oid)) {
        throw new GenerationError('GENERATION_COMMIT_INVALID', 'Saved generation target is not linked to the authorised source');
      }
      const artifact = await runStore(this.owner.persistence).artifact({ brandId: actor.brandId, runId });
      if (!artifact || !(Date.parse(artifact.expiresAt) > Date.now()) || !(Date.parse(run.artifactExpiresAt) > Date.now())) throw new GenerationError('GENERATION_ARTIFACT_EXPIRED', 'Generation candidate expired before provenance commit');
      const crypto = requireService<CryptoLike>(this.owner, 'generationcryptoservice', ['encrypt', 'decrypt']);
      const payload = await crypto.decrypt<GenerationArtifactPayload>(actor.brandId, runId, envelopeFromArtifact(artifact));
      const { appliedIds, appliedItems } = appliedFields(runId, request, payload);
      const now = new Date().toISOString();
      if (run.status === 'committing' && run.commitLeaseExpiresAt && run.commitLeaseExpiresAt > now) {
        throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit is already in progress', true);
      }
      const token = randomUUID();
      const owner = { id: runId, brandId: actor.brandId, attemptCount: run.attemptCount, commitToken: token };
      const claimed = await runStore(this.owner.persistence).claim(run, {
        commitToken: token,
        commitLeaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        commitStartedAt: run.commitStartedAt || now,
        commitReviewedFieldIds: run.commitReviewedFieldIds ?? request.reviewedFieldIds,
        commitAppliedFieldIds: run.commitAppliedFieldIds ?? request.appliedFieldIds,
      }, request.targetOid);
      if (!claimed?.commitStartedAt) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit changed concurrently', true);
      try {
        const prior = await provenanceStore(this.owner.persistence).forRun(actor.brandId, runId);
        if (prior.some(field => !appliedIds.has(field.profileFieldId))) {
          throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation provenance conflicts with its receipt');
        }
        for (const item of appliedItems) {
          const renewed = await runStore(this.owner.persistence).renew(owner, new Date(Date.now() + 60_000).toISOString());
          if (!renewed) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit ownership changed', true);
          const values = receiptField(actor, run, claimed, request, item);
          const stored = await provenanceStore(this.owner.persistence).insertOnce(values);
          if (immutableReceipt(stored) !== immutableReceipt(values)) {
            throw new GenerationError('GENERATION_COMMIT_INVALID', 'Generation provenance conflicts with its receipt');
          }
        }
        const committed = await runStore(this.owner.persistence).finish(owner, new Date().toISOString());
        if (!committed) throw new GenerationError('GENERATION_INVALID_STATE', 'Generation commit ownership changed', true);
        await this.cleanupArtifact(committed);
        return { runId, targetOid: request.targetOid, committed: true, provenanceCount: appliedItems.length };
      } catch (error) {
        // Only this owner can release its claim. The pinned receipt survives retry.
        await runStore(this.owner.persistence).finish(owner);
        throw error;
      }
    }

    private async cleanupArtifact(run: GenerationRunAttributes): Promise<void> {
      const artifact = await runStore(this.owner.persistence).artifact({ brandId: run.brandId, runId: run.id });
      if (!artifact) return;
      const criteria = { id: artifact.id, brandId: run.brandId, runId: run.id, ciphertext: artifact.ciphertext };
      const expiresAt = new Date(Date.parse(run.committedAt ?? '') + Math.min(run.diagnosticRetentionDays, 30) * 86_400_000);
      if (run.diagnosticRetentionDays === 0 || !Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        await runStore(this.owner.persistence).remove(criteria);
        return;
      }
      if (artifact.contentKinds.length === 1 && artifact.contentKinds[0] === 'candidate') return;
      const crypto = requireService<CryptoLike>(this.owner, 'generationcryptoservice', ['encrypt', 'decrypt']);
      const payload = await crypto.decrypt<GenerationArtifactPayload>(run.brandId, run.id, envelopeFromArtifact(artifact));
      const diagnostic = await crypto.encrypt(run.brandId, run.id, { candidate: payload.candidate });
      const updated = await runStore(this.owner.persistence).replace(criteria, {
        ...diagnostic, expiresAt: expiresAt.toISOString(), contentKinds: ['candidate'],
      });
      if (!updated) {
        const current = await runStore(this.owner.persistence).artifact({ brandId: run.brandId, runId: run.id });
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
      const records = requireService<RecordsLike>(this.owner, 'recordsservice', ['getMeta', 'hasViewAccess', 'hasEditAccess']);
      const record = await records.getMeta(targetOid);
      if (!record || (record.redboxOid !== undefined && record.redboxOid !== targetOid) || record.metaMetadata?.brandId !== actor.brandId || !records.hasViewAccess(brand, user, user.roles, record)) {
        throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Record provenance is not available');
      }
      const rows = await provenanceStore(this.owner.persistence).forRecord(actor.brandId, targetOid);
      const fields = rows.map(row => toFieldView(row, record.metadata ?? {}));
      return { recordOid: targetOid, fields };
    }

    public async review(
      actor: GenerationActorContext,
      user: UserModel,
      brand: BrandingModel,
      provenanceId: string,
    ): Promise<GenerationFieldProvenanceView> {
      const provenance = await provenanceStore(this.owner.persistence).field(actor.brandId, provenanceId);
      if (!provenance) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance was not found');
      const records = requireService<RecordsLike>(this.owner, 'recordsservice', ['getMeta', 'hasViewAccess', 'hasEditAccess']);
      const record = await records.getMeta(provenance.targetRecordOid);
      if (!record || record.metaMetadata?.brandId !== actor.brandId ||
        (record.redboxOid !== undefined && record.redboxOid !== provenance.targetRecordOid) ||
        !records.hasEditAccess(brand, user, user.roles, record)) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance cannot be reviewed');
      const updated = await provenanceStore(this.owner.persistence).review(provenance, actor.userId);
      if (!updated) throw new GenerationError('GENERATION_TARGET_FORBIDDEN', 'Generation provenance changed concurrently');
      return toFieldView(updated, record.metadata ?? {});
    }
  }
}
