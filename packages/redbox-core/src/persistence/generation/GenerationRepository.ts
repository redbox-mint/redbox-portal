import type { GenerationBindingAttributes } from '../../model/storage/GenerationBinding.js';
import type { GenerationFieldProvenanceAttributes } from '../../model/storage/GenerationFieldProvenance.js';
import type { GenerationModelConnectionAttributes } from '../../model/storage/GenerationModelConnection.js';
import type { GenerationModelDeploymentAttributes } from '../../model/storage/GenerationModelDeployment.js';
import type { GenerationProfileAttributes } from '../../model/storage/GenerationProfile.js';
import type { GenerationProfileVersionAttributes } from '../../model/storage/GenerationProfileVersion.js';
import type { GenerationRunAttributes } from '../../model/storage/GenerationRun.js';
import type { GenerationRunArtifactAttributes } from '../../model/storage/GenerationRunArtifact.js';
import type { KnowledgeChunkAttributes } from '../../model/storage/KnowledgeChunk.js';
import type { KnowledgeCollectionAttributes } from '../../model/storage/KnowledgeCollection.js';
import type { KnowledgeCollectionVersionAttributes } from '../../model/storage/KnowledgeCollectionVersion.js';
import type { KnowledgeDocumentAttributes } from '../../model/storage/KnowledgeDocument.js';

export type GenerationValues = Record<string, unknown>;

export interface GenerationModel<T> {
  findOne(criteria: GenerationValues): Promise<T | null>;
  find(criteria: GenerationValues): Promise<T[]>;
  count(criteria: GenerationValues): Promise<number>;
  create(values: object): Promise<T>;
  updateOne(criteria: GenerationValues, changes: object): Promise<T | null>;
  destroyOne(criteria: GenerationValues): Promise<T | null>;
  destroy(criteria: GenerationValues): Promise<void>;
}

export interface GenerationRepository {
  GenerationBinding: GenerationModel<GenerationBindingAttributes>;
  GenerationFieldProvenance: GenerationModel<GenerationFieldProvenanceAttributes>;
  GenerationModelConnection: GenerationModel<GenerationModelConnectionAttributes>;
  GenerationModelDeployment: GenerationModel<GenerationModelDeploymentAttributes>;
  GenerationProfile: GenerationModel<GenerationProfileAttributes>;
  GenerationProfileVersion: GenerationModel<GenerationProfileVersionAttributes>;
  GenerationRun: GenerationModel<GenerationRunAttributes>;
  GenerationRunArtifact: GenerationModel<GenerationRunArtifactAttributes>;
  KnowledgeChunk: GenerationModel<KnowledgeChunkAttributes>;
  KnowledgeCollection: GenerationModel<KnowledgeCollectionAttributes>;
  KnowledgeCollectionVersion: GenerationModel<KnowledgeCollectionVersionAttributes>;
  KnowledgeDocument: GenerationModel<KnowledgeDocumentAttributes>;
  purgeExpiredArtifacts(): Promise<void>;
}
