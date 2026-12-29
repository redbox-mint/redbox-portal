import type { GenerationGroundingState } from '@researchdatabox/sails-ng-common';

export const MAX_GENERATION_FIELD_EVIDENCE = 50;

export interface GenerationFieldProvenanceAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  runId: string;
  targetRecordOid: string;
  profileFieldId: string;
  metadataPointer: string;
  generatedValueHash: string;
  candidateDigest: string;
  evidenceRefs: Array<Record<string, unknown>>;
  rationale: string;
  groundingState: GenerationGroundingState;
  reviewRequired: boolean;
  reviewReasonCode?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  generatedAt: string;
  committedAt: string;
}
