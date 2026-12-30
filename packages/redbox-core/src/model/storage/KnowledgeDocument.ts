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
  tags?: string[];
  ordinal: number;
}
