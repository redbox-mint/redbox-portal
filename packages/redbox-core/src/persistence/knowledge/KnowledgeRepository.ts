import type {
  KnowledgeCollectionAttributes as Collection,
  KnowledgeCollectionVersionAttributes as Version,
  KnowledgeDocumentAttributes as Document,
  KnowledgeChunkAttributes as Chunk,
} from '../../model/generation/Knowledge';

export interface PreparedDocument {
  input: Pick<Document, 'documentKey' | 'title' | 'authority' | 'classification' | 'content'> &
    Partial<Pick<Document, 'mediaType' | 'ordinal' | 'tags' | 'owner' | 'sourceUri' | 'effectiveFrom' | 'effectiveTo'>>;
  chunks: Omit<Chunk, 'id' | 'brandId' | 'collectionVersionId' | 'documentId'>[];
}
export interface KnowledgeRepository {
  createCollection(
    brandId: string,
    input: Pick<Collection, 'key' | 'name' | 'description'>,
    actor: string
  ): Promise<Collection>;
  collections(brandId: string, keys?: string[]): Promise<Collection[]>;
  createVersion(
    brandId: string,
    collectionId: string,
    manifest: Version['manifest'],
    actor: string,
    strategy: string
  ): Promise<Version>;
  published(brandId: string, ids: string[], collectionId?: string): Promise<Version[]>;
  publishedForCollection(brandId: string, collectionId: string): Promise<Version[]>;
  publish(
    brandId: string,
    id: string,
    prepared: PreparedDocument[],
    actor: string,
    selection?: Collection
  ): Promise<Version>;
  documents(brandId: string, ids: string[]): Promise<Document[]>;
  chunks(brandId: string, ids: string[]): Promise<Chunk[]>;
}
