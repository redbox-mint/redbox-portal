export interface KnowledgeChunkAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  collectionVersionId: string;
  documentId: string;
  chunkKey: string;
  ordinal: number;
  heading?: string;
  content: string;
  contentHash: string;
  tags?: string[] | null;
  retrievalMetadata?: Record<string, unknown> | null;
}

export interface KnowledgeCollectionAttributes {
  selectionId?: string | null;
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
  publishedVersionId?: string | null;
  createdBy: string;
  updatedBy: string;
}

export interface KnowledgeCollectionVersionAttributes {
  selectionId?: string | null;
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

export interface KnowledgeDocumentAttributes {
  id: string;
  createdAt?: string;
  updatedAt?: string;
  brandId: string;
  collectionVersionId: string;
  documentKey: string;
  title: string;
  authority: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  owner?: string;
  classification: string;
  sourceUri?: string;
  mediaType: string;
  content: string;
  contentHash: string;
  tags?: string[] | null;
  ordinal: number;
}
