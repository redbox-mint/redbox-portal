import type { KnowledgeRepository } from '../../persistence/knowledge/KnowledgeRepository';
import { GenerationError, type GenerationEvidence } from '../../model/generation';

export const AUTHORITY_ORDER: Record<string, number> = {
  binding: 0,
  institutionPolicy: 1,
  approvedGuidance: 2,
  funderGuidance: 3,
  example: 4,
};

export async function retrieve(
  store: () => KnowledgeRepository,
  brandId: string,
  versionIds: string[],
  tags: string[],
  limits: { maxChunks: number; maxBytes: number },
  at = new Date(),
  maxChunkBytes = Infinity,
): Promise<GenerationEvidence[]> {
  if (!versionIds.length || !tags.length) return [];
  const versions = await store().published(brandId, versionIds);
  if (versions.length !== new Set(versionIds).size) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Pinned knowledge version is unavailable');
  const documents = await store().documents(brandId, versionIds);
  const activeDocuments = documents.filter((document) =>
    (!document.effectiveFrom || Date.parse(document.effectiveFrom) <= at.getTime()) &&
    (!document.effectiveTo || Date.parse(document.effectiveTo) >= at.getTime()));
  const documentById = new Map(activeDocuments.map((document) => [document.id, document]));
  const chunks = await store().chunks(brandId, versionIds);
  const tagSet = new Set(tags);
  const ordered = chunks
    .filter((chunk) => documentById.get(chunk.documentId)?.collectionVersionId === chunk.collectionVersionId && (chunk.tags ?? []).some((tag) => tagSet.has(tag)))
    .sort((a, b) => {
      const aDoc = documentById.get(a.documentId)!;
      const bDoc = documentById.get(b.documentId)!;
      return (AUTHORITY_ORDER[aDoc.authority] - AUTHORITY_ORDER[bDoc.authority]) ||
        (aDoc.ordinal - bDoc.ordinal) || (a.ordinal - b.ordinal) || a.chunkKey.localeCompare(b.chunkKey);
    });
  const result: GenerationEvidence[] = [];
  let bytes = 0;
  for (const chunk of ordered) {
    const chunkBytes = Buffer.byteLength(chunk.content, 'utf8');
    if (chunkBytes > maxChunkBytes) throw new GenerationError('GENERATION_PROFILE_INVALID', 'Knowledge chunk exceeds limits');
    if (result.length >= limits.maxChunks || bytes + chunkBytes > limits.maxBytes) break;
    const document = documentById.get(chunk.documentId)!;
    result.push({
      id: `knowledge:${chunk.collectionVersionId}:${chunk.chunkKey}`,
      label: `${document.title}${chunk.heading ? ` — ${chunk.heading}` : ''}`,
      kind: 'knowledge', content: chunk.content, contentHash: chunk.contentHash,
      authority: document.authority, tags: chunk.tags ?? undefined,
    });
    bytes += chunkBytes;
  }
  return result;
}
