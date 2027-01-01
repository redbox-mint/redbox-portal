export interface KnowledgeCollectionVersionAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  collectionId: string;
  version: number;
  status: string;
  manifest: Record<string, unknown>;
  retrievalStrategy: string;
  contentHash: string;
  createdBy: string;
  publishedBy?: string;
  publishedAt?: string;
  retiredBy?: string;
  retiredAt?: string;
}
