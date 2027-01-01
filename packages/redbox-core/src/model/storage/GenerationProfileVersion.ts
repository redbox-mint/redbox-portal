import type { GenerationProfileDefinitionV1 } from '../generation/index.js';
export interface GenerationProfileVersionAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  profileId: string;
  version: number;
  status: string;
  schemaVersion: number;
  definition: GenerationProfileDefinitionV1;
  contentHash: string;
  createdBy: string;
  publishedBy?: string;
  publishedAt?: string;
  retiredBy?: string;
  retiredAt?: string;
}
