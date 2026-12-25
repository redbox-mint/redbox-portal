import { AUTHORITY_ORDER, retrieve } from './retrieve';
import type { KnowledgeRepository } from '../../persistence/knowledge/KnowledgeRepository';
import { canonicalHash, GenerationError, GenerationEvidence } from '../../model/generation';
import type { KnowledgeCollectionAttributes, KnowledgeCollectionVersionAttributes, KnowledgeChunkAttributes } from '../../model/generation/Knowledge';

export interface GenerationKnowledgeDocumentInput {
  documentKey: string;
  title: string;
  authority: keyof typeof AUTHORITY_ORDER;
  effectiveFrom?: string;
  effectiveTo?: string;
  owner?: string;
  classification: string;
  sourceUri?: string;
  mediaType?: 'text/plain' | 'text/markdown';
  content: string;
  tags?: string[];
  ordinal?: number;
}

export class GenerationKnowledge {
  constructor(private readonly store: () => KnowledgeRepository, private readonly limit: () => number) {}

  public async createCollection(
    brandId: string,
    input: { key: string; name: string; description?: string },
    actorId: string,
  ): Promise<KnowledgeCollectionAttributes> {
    return this.store().createCollection(brandId, input, actorId);
  }

  public async createVersion(
    brandId: string,
    collectionId: string,
    manifest: Record<string, unknown>,
    actorId: string,
    retrievalStrategy = 'tagged',
  ): Promise<KnowledgeCollectionVersionAttributes> {
    return this.store().createVersion(brandId, collectionId, manifest, actorId, retrievalStrategy);
  }

  public chunkDocument(document: GenerationKnowledgeDocumentInput, maxChunkBytes: number): Array<Omit<KnowledgeChunkAttributes, 'id' | 'brandId' | 'collectionVersionId' | 'documentId'>> {
    if (!['text/plain', 'text/markdown'].includes(document.mediaType ?? 'text/markdown')) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Only plain text and Markdown knowledge are supported');
    }
    if (!document.content.trim() || !Number.isSafeInteger(maxChunkBytes) || maxChunkBytes <= 0) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge content and a positive chunk bound are required');
    }
    const blocks = document.content.replace(/\r\n/g, '\n').split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
    const chunks: string[] = [];
    let current = '';
    for (const block of blocks) {
      if (Buffer.byteLength(block, 'utf8') > maxChunkBytes) {
        if (current) { chunks.push(current); current = ''; }
        let piece = '';
        let pieceBytes = 0;
        for (const character of block) {
          const bytes = Buffer.byteLength(character, 'utf8');
          if (bytes > maxChunkBytes) {
            throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge chunk bound cannot hold a Unicode character');
          }
          if (pieceBytes + bytes > maxChunkBytes) {
            chunks.push(piece); piece = ''; pieceBytes = 0;
          }
          piece += character; pieceBytes += bytes;
        }
        current = piece;
      } else if (!current || Buffer.byteLength(`${current}\n\n${block}`, 'utf8') <= maxChunkBytes) {
        current = current ? `${current}\n\n${block}` : block;
      } else {
        chunks.push(current);
        current = block;
      }
    }
    if (current) chunks.push(current);
    return chunks.map((content, ordinal) => {
      const heading = content.split('\n').find((line) => /^#{1,6}\s/.test(line))?.replace(/^#{1,6}\s+/, '');
      return {
        chunkKey: `${document.documentKey}:${String(ordinal + 1).padStart(3, '0')}`,
        ordinal,
        heading,
        content,
        contentHash: canonicalHash(content),
        tags: [...new Set(document.tags ?? [])].sort(),
      };
    });
  }

  public async publish(
    brandId: string,
    versionId: string,
    documents: GenerationKnowledgeDocumentInput[],
    actorId: string,
    selection?: KnowledgeCollectionAttributes,
  ): Promise<KnowledgeCollectionVersionAttributes> {
    const prepared = this.prepare(documents);
    return this.store().publish(brandId, versionId, prepared, actorId, selection);
  }

  public prepare(documents: GenerationKnowledgeDocumentInput[]) {
    const documentKeys = documents.map((document) => document.documentKey);
    if (new Set(documentKeys).size !== documentKeys.length) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge document keys must be unique');
    // Validate and chunk the complete input before creating durable rows.
    return structuredClone(documents).map((input) => {
      if (!Object.hasOwn(AUTHORITY_ORDER, input.authority)) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge authority is invalid');
      if (input.effectiveFrom && input.effectiveTo && Date.parse(input.effectiveFrom) > Date.parse(input.effectiveTo)) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge effective date range is invalid');
      }
      return { input, chunks: this.chunkDocument(input, this.limit()) };
    });
  }

  public async retrieve(
    brandId: string,
    versionIds: string[],
    tags: string[],
    limits: { maxChunks: number; maxBytes: number },
    at = new Date(),
  ): Promise<GenerationEvidence[]> {
    return retrieve(this.store, brandId, versionIds, tags, limits, at);
  }
}
