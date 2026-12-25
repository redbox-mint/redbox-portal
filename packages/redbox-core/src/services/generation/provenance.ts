import type { GenerationCandidatePatchItem, GenerationCommitRequest, GenerationFieldProvenanceView } from '@researchdatabox/sails-ng-common';
import type { ReceiptField } from '../../persistence/generation-provenance/GenerationProvenanceRepository';
import { canonicalHash, GenerationError, getJsonPointer, type GenerationActorContext, type GenerationArtifactPayload } from '../../model/generation';
import type { GenerationRunAttributes } from '../../model/generation/GenerationRuns';
import type { GenerationFieldProvenanceAttributes } from '../../model/generation/GenerationProvenance';

// The review and storage timestamps may advance independently of the original receipt.
export function immutableReceipt(row: ReceiptField) {
  const { brandId, runId, profileFieldId, targetRecordOid, metadataPointer, generatedValueHash,
    candidateDigest, evidenceRefs, rationale, groundingState, generatedAt, committedAt } = row;
  return canonicalHash({ brandId, runId, profileFieldId, targetRecordOid, metadataPointer, generatedValueHash,
    candidateDigest, evidenceRefs, rationale, groundingState, generatedAt, committedAt,
    reviewReasonCode: row.reviewReasonCode ?? '' });
}

export function appliedFields(runId: string, request: GenerationCommitRequest, payload: GenerationArtifactPayload) {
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
  return { appliedIds, appliedItems };
}

export function receiptField(actor: GenerationActorContext, run: GenerationRunAttributes, claimed: GenerationRunAttributes,
  request: GenerationCommitRequest, item: GenerationCandidatePatchItem): ReceiptField {
  if (!claimed.commitStartedAt) throw new GenerationError('GENERATION_INVALID_STATE', 'Missing receipt time');
  const reviewed = claimed.commitReviewedFieldIds?.includes(item.fieldId) ?? false;
  return {
    brandId: actor.brandId, runId: run.id, targetRecordOid: request.targetOid,
    profileFieldId: item.fieldId, metadataPointer: item.metadataPointer,
    generatedValueHash: item.valueHash, candidateDigest: request.candidateDigest,
    evidenceRefs: item.evidence.map((evidence) => ({ id: evidence.id, label: evidence.label, kind: evidence.kind })),
    rationale: item.rationale.slice(0, 500), groundingState: item.groundingState,
    reviewRequired: item.reviewRequired && !reviewed, reviewReasonCode: item.reviewReasonCode,
    reviewedBy: reviewed ? actor.userId : undefined, reviewedAt: reviewed ? claimed.commitStartedAt : undefined,
    generatedAt: run.completedAt ?? claimed.commitStartedAt, committedAt: claimed.commitStartedAt,
  };
}

export function toFieldView(row: GenerationFieldProvenanceAttributes, metadata: Record<string, unknown>): GenerationFieldProvenanceView {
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
