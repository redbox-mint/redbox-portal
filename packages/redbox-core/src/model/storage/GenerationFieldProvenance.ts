import type { GenerationGroundingState } from '@researchdatabox/sails-ng-common';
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
  reviewReasonCode?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  generatedAt: string;
  committedAt: string;
}
