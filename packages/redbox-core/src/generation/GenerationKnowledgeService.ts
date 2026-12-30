import type { GenerationDependencies } from './dependencies.js';
import { canonicalHash, GenerationError, type GenerationEvidence } from '../model/generation/index.js';
import type { KnowledgeCollectionAttributes } from '../model/storage/KnowledgeCollection.js';
import type { KnowledgeCollectionVersionAttributes } from '../model/storage/KnowledgeCollectionVersion.js';
import type { KnowledgeChunkAttributes } from '../model/storage/KnowledgeChunk.js';

const AUTHORITY_ORDER: Record<string, number> = {
  binding: 0,
  institutionPolicy: 1,
  approvedGuidance: 2,
  funderGuidance: 3,
  example: 4,
};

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

export class GenerationKnowledgeService {
  constructor(private readonly input: Pick<GenerationDependencies, 'config' | 'repository'>) {}

  public async createCollection(
    brandId: string,
    input: { key: string; name: string; description?: string },
    actorId: string
  ): Promise<KnowledgeCollectionAttributes> {
    return this.input.repository.KnowledgeCollection.create({
      ...input,
      brandId,
      nameLower: input.name.trim().toLowerCase(),
      enabled: true,
      createdBy: actorId,
      updatedBy: actorId,
    });
  }

  public async createVersion(
    brandId: string,
    collectionId: string,
    manifest: Record<string, unknown>,
    actorId: string,
    retrievalStrategy = 'tagged'
  ): Promise<KnowledgeCollectionVersionAttributes> {
    const collection = await this.input.repository.KnowledgeCollection.findOne({ id: collectionId, brandId });
    if (!collection) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge collection was not found');
    const versions = await this.input.repository.KnowledgeCollectionVersion.find({ brandId, collectionId });
    const manifestHash = canonicalHash(manifest);
    const retryDraft = versions.find(
      item =>
        item.status === 'draft' &&
        canonicalHash(item.manifest) === manifestHash &&
        item.retrievalStrategy === retrievalStrategy
    );
    if (retryDraft) return retryDraft;
    const version = Math.max(0, ...versions.map(item => Number(item.version))) + 1;
    const created = await this.input.repository.KnowledgeCollectionVersion.create({
      brandId,
      collectionId,
      version,
      status: 'draft',
      manifest,
      retrievalStrategy,
      contentHash: manifestHash,
      createdBy: actorId,
    });
    await this.input.repository.KnowledgeCollection.updateOne(
      { id: collectionId, brandId },
      { latestVersionId: created.id, updatedBy: actorId }
    );
    return created;
  }

  public chunkDocument(
    document: GenerationKnowledgeDocumentInput,
    maxChunkBytes: number
  ): Array<Omit<KnowledgeChunkAttributes, 'id' | 'brandId' | 'collectionVersionId' | 'documentId'>> {
    if (!['text/plain', 'text/markdown'].includes(document.mediaType ?? 'text/markdown')) {
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Only plain text and Markdown knowledge are supported');
    }
    if (!document.content.trim() || !Number.isSafeInteger(maxChunkBytes) || maxChunkBytes <= 0) {
      throw new GenerationError(
        'GENERATION_PROFILE_INVALID',
        'Knowledge content and a positive chunk bound are required'
      );
    }
    const blocks = document.content
      .replace(/\r\n/g, '\n')
      .split(/\n{2,}/)
      .map(block => block.trim())
      .filter(Boolean);
    const chunks: string[] = [];
    let current = '';
    for (const block of blocks) {
      if (Buffer.byteLength(block, 'utf8') > maxChunkBytes) {
        if (current) {
          chunks.push(current);
          current = '';
        }
        let piece = '';
        let pieceBytes = 0;
        for (const character of block) {
          const bytes = Buffer.byteLength(character, 'utf8');
          if (bytes > maxChunkBytes) {
            throw new GenerationError(
              'GENERATION_PROFILE_INVALID',
              'Knowledge chunk bound cannot hold a Unicode character'
            );
          }
          if (pieceBytes + bytes > maxChunkBytes) {
            chunks.push(piece);
            piece = '';
            pieceBytes = 0;
          }
          piece += character;
          pieceBytes += bytes;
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
      const heading = content
        .split('\n')
        .find(line => /^#{1,6}\s/.test(line))
        ?.replace(/^#{1,6}\s+/, '');
      return {
        chunkKey: `${document.documentKey}:${String(ordinal + 1).padStart(3, '0')}`,
        ordinal,
        heading,
        content,
        contentHash: canonicalHash(content),
        tags: [...new Set(document.tags ?? [])].toSorted(),
      };
    });
  }

  public async publish(
    brandId: string,
    versionId: string,
    documents: GenerationKnowledgeDocumentInput[],
    actorId: string
  ): Promise<KnowledgeCollectionVersionAttributes> {
    const version = await this.input.repository.KnowledgeCollectionVersion.findOne({ id: versionId, brandId });
    if (!version || !['draft', 'published'].includes(version.status))
      throw new GenerationError('GENERATION_INVALID_STATE', 'Only draft knowledge versions may be published');
    const documentKeys = documents.map(document => document.documentKey);
    if (new Set(documentKeys).size !== documentKeys.length)
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge document keys must be unique');
    // Validate and chunk the complete input before creating durable rows.
    const prepared = documents.map((input, index) => {
      if (!(input.authority in AUTHORITY_ORDER))
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge authority is invalid');
      if (input.effectiveFrom && input.effectiveTo && Date.parse(input.effectiveFrom) > Date.parse(input.effectiveTo)) {
        throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge effective date range is invalid');
      }
      return { input, index, chunks: this.chunkDocument(input, this.input.config.generation.context.maxChunkBytes) };
    });
    const contentHash = canonicalHash({ manifest: version.manifest, documents });
    const identical = await this.input.repository.KnowledgeCollectionVersion.findOne({
      brandId,
      collectionId: version.collectionId,
      status: 'published',
      contentHash,
      retrievalStrategy: version.retrievalStrategy,
    });
    if (identical) {
      // Publication may have succeeded before the collection pointer write failed.
      await this.input.repository.KnowledgeCollection.updateOne(
        { id: version.collectionId, brandId },
        { publishedVersionId: identical.id, updatedBy: actorId }
      );
      return identical;
    }
    if (version.status !== 'draft')
      throw new GenerationError('GENERATION_INVALID_STATE', 'Published knowledge content cannot be changed');
    const createdDocumentIds: string[] = [];
    const createdChunkIds: string[] = [];
    let published = false;
    try {
      for (const { input, index, chunks } of prepared) {
        const document = await this.input.repository.KnowledgeDocument.create({
          ...input,
          brandId,
          collectionVersionId: versionId,
          mediaType: input.mediaType ?? 'text/markdown',
          contentHash: canonicalHash(input.content),
          ordinal: input.ordinal ?? index,
        });
        createdDocumentIds.push(document.id);
        for (const chunk of chunks) {
          const created = await this.input.repository.KnowledgeChunk.create({
            ...chunk,
            brandId,
            collectionVersionId: versionId,
            documentId: document.id,
          });
          createdChunkIds.push(created.id);
        }
      }
      const result = await this.input.repository.KnowledgeCollectionVersion.updateOne(
        { id: versionId, brandId, status: 'draft' },
        {
          status: 'published',
          contentHash,
          publishedBy: actorId,
          publishedAt: new Date().toISOString(),
        }
      );
      if (!result) throw new GenerationError('GENERATION_INVALID_STATE', 'Knowledge version changed concurrently');
      published = true;
      await this.input.repository.KnowledgeCollection.updateOne(
        { id: version.collectionId, brandId },
        { publishedVersionId: versionId, updatedBy: actorId }
      );
      return result;
    } catch (error) {
      // A successful or concurrent publication owns its content permanently.
      // Otherwise remove only rows this call created, never the whole version.
      if (
        !published &&
        !(await this.input.repository.KnowledgeCollectionVersion.findOne({
          id: versionId,
          brandId,
          status: 'published',
        }))
      ) {
        for (const id of createdChunkIds)
          await this.input.repository.KnowledgeChunk.destroyOne({ id, brandId, collectionVersionId: versionId });
        for (const id of createdDocumentIds)
          await this.input.repository.KnowledgeDocument.destroyOne({ id, brandId, collectionVersionId: versionId });
      }
      throw error;
    }
  }

  public async retrieve(
    brandId: string,
    versionIds: string[],
    tags: string[],
    limits: { maxChunks: number; maxBytes: number },
    at = new Date()
  ): Promise<GenerationEvidence[]> {
    if (!versionIds.length || !tags.length) return [];
    const versions = await this.input.repository.KnowledgeCollectionVersion.find({
      id: { in: versionIds },
      brandId,
      status: 'published',
    });
    if (versions.length !== new Set(versionIds).size)
      throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned knowledge version is unavailable');
    const documents = await this.input.repository.KnowledgeDocument.find({
      brandId,
      collectionVersionId: { in: versionIds },
    });
    const activeDocuments = documents.filter(
      document =>
        (!document.effectiveFrom || Date.parse(document.effectiveFrom) <= at.getTime()) &&
        (!document.effectiveTo || Date.parse(document.effectiveTo) >= at.getTime())
    );
    const documentById = new Map(activeDocuments.map(document => [document.id, document]));
    const chunks = await this.input.repository.KnowledgeChunk.find({
      brandId,
      collectionVersionId: { in: versionIds },
    });
    const tagSet = new Set(tags);
    const ordered = chunks
      .filter(chunk => documentById.has(chunk.documentId) && (chunk.tags ?? []).some(tag => tagSet.has(tag)))
      .toSorted((a, b) => {
        const aDoc = documentById.get(a.documentId)!;
        const bDoc = documentById.get(b.documentId)!;
        return (
          AUTHORITY_ORDER[aDoc.authority] - AUTHORITY_ORDER[bDoc.authority] ||
          aDoc.ordinal - bDoc.ordinal ||
          a.ordinal - b.ordinal ||
          a.chunkKey.localeCompare(b.chunkKey)
        );
      });
    const result: GenerationEvidence[] = [];
    let bytes = 0;
    for (const chunk of ordered) {
      const chunkBytes = Buffer.byteLength(chunk.content, 'utf8');
      if (result.length >= limits.maxChunks || bytes + chunkBytes > limits.maxBytes) break;
      const document = documentById.get(chunk.documentId)!;
      result.push({
        id: `knowledge:${chunk.collectionVersionId}:${chunk.chunkKey}`,
        label: `${document.title}${chunk.heading ? ` — ${chunk.heading}` : ''}`,
        kind: 'knowledge',
        content: chunk.content,
        contentHash: chunk.contentHash,
        authority: document.authority,
        tags: chunk.tags,
      });
      bytes += chunkBytes;
    }
    return result;
  }
}
