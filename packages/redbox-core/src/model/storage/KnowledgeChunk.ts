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
  tags?: string[];
  retrievalMetadata?: Record<string, unknown>;
}
