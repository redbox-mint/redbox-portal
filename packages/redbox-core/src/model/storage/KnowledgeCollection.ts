export interface KnowledgeCollectionAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  key: string;
  name: string;
  nameLower: string;
  description?: string;
  enabled: boolean;
  latestVersionId?: string;
  publishedVersionId?: string;
  createdBy: string;
  updatedBy: string;
}
