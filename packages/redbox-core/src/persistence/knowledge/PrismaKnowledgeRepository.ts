import { ObjectId, type Db } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import { canonicalHash, GenerationError } from '../../model/generation';
import { normalizeStableEntity } from '../../model/generation/generation-model-helpers';
import type {
  KnowledgeCollectionAttributes as Collection,
  KnowledgeCollectionVersionAttributes as Version,
  KnowledgeDocumentAttributes as Document,
  KnowledgeChunkAttributes as Chunk,
} from '../../model/generation/Knowledge';
import type { KnowledgeRepository } from './KnowledgeRepository';

type Stored<T> = Omit<T, 'id'> & { _id: ObjectId };
type Draft = Stored<Version> & { publicationClaim?: string | null };
const now = () => new Date().toISOString();
function stamp() {
  const createdAt = now();
  return { createdAt, updatedAt: createdAt };
}
function decode<T extends { _id: ObjectId }>({ _id, ...fields }: T) {
  return { ...fields, id: _id.toHexString() };
}
function invalid(message: string): never {
  throw new GenerationError('GENERATION_PROFILE_INVALID', message);
}
function conflict(): never {
  throw new GenerationError('GENERATION_INVALID_STATE', 'Knowledge version changed or requires recovery');
}
function required(...values: string[]) {
  if (values.some(v => typeof v !== 'string' || !v.trim())) invalid('Knowledge fields must be non-empty strings');
}
function id(value: string) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/.test(value)) invalid('Invalid knowledge ID');
  return new ObjectId(value);
}
function optional(value?: string) {
  if (value !== undefined && typeof value !== 'string') invalid('Invalid knowledge text field');
  return value ?? '';
}

export function prismaKnowledgeRepository(client: CorePrismaClient, db: Db): KnowledgeRepository {
  const collections = db.collection<Stored<Collection>>('knowledgecollection');
  const versions = db.collection<Draft>('knowledgecollectionversion');
  const documents = db.collection<Stored<Document>>('knowledgedocument');
  const chunks = db.collection<Stored<Chunk>>('knowledgechunk');
  // Keep nested JSON, absent fields and BSON null distinct. Conditional writes
  // use the same managed database for their atomic matched counts and post-images.
  async function read<T extends Collection | Version | Document | Chunk>(
    name: 'knowledgecollection' | 'knowledgecollectionversion' | 'knowledgedocument' | 'knowledgechunk',
    brandId: string,
    match: object
  ) {
    required(brandId);
    const plan = client.raw
      .collection(name)
      .aggregate<Stored<T>>([{ $match: { ...match, brandId } }])
      .build();
    return (await (await client.runtime()).query(plan).toArray()).map(decode<Stored<T>>);
  }
  async function collection(brandId: string, collectionId: string) {
    const [row] = await read<Collection>('knowledgecollection', brandId, { _id: id(collectionId) });
    if (!row) invalid('Knowledge collection was not found');
    return row;
  }
  // A late publisher or replay must not roll either pointer back. Re-read on
  // a lost CAS, including when repairing an interrupted pointer write.
  async function advance(target: Version, field: 'latestVersionId' | 'publishedVersionId', actor: string) {
    const { brandId, collectionId } = target;
    for (let attempt = 0; attempt < 8; attempt++) {
      const saved = await collection(brandId, collectionId);
      const previous = saved[field];
      if (previous === target.id) return;
      // An explicit selection supersedes every publisher from the previous
      // selection, including a higher numbered version replayed after rollback.
      if (field === 'publishedVersionId' && previous && saved.selectionId !== target.selectionId) return;
      if (previous) {
        const [current] = await read<Version>('knowledgecollectionversion', brandId, {
          _id: id(previous),
          collectionId,
        });
        if (!current || (field === 'publishedVersionId' && current.status !== 'published')) conflict();
        if (current.version >= target.version) return;
      }
      const result = await collections.updateOne(
        {
          _id: id(collectionId),
          brandId,
          [field]: previous ?? null,
          ...(field === 'publishedVersionId' ? { selectionId: saved.selectionId ?? null } : {}),
        },
        { $set: { [field]: target.id, updatedBy: actor, updatedAt: now() } }
      );
      if (result.matchedCount) return;
    }
    conflict();
  }
  async function pointTo(target: Version, actor: string, selection?: Collection) {
    if (!selection) return advance(target, 'publishedVersionId', actor);
    const { brandId, collectionId } = target;
    if (selection.brandId !== brandId || selection.id !== collectionId) conflict();
    if (selection.publishedVersionId) id(selection.publishedVersionId);
    if (selection.selectionId) id(selection.selectionId);
    // Do not retry with a newly observed pointer. The token also fences ABA
    // when two intervening selections restore the same physical version.
    const result = await collections.updateOne(
      {
        _id: id(collectionId),
        brandId,
        publishedVersionId: selection.publishedVersionId ?? null,
        selectionId: selection.selectionId ?? null,
      },
      {
        $set: {
          publishedVersionId: target.id,
          selectionId: new ObjectId().toHexString(),
          updatedBy: actor,
          updatedAt: now(),
        },
      }
    );
    if (!result.matchedCount) conflict();
  }
  return {
    async createCollection(brandId, { key, name, description }, actor) {
      required(brandId, key, name, actor);
      const row = {
        _id: new ObjectId(),
        brandId,
        key,
        name,
        nameLower: '',
        description: optional(description),
        enabled: true,
        latestVersionId: '',
        publishedVersionId: '',
        createdBy: actor,
        updatedBy: actor,
        ...stamp(),
      };
      normalizeStableEntity(row, error => {
        if (error) throw error;
      });
      await collections.insertOne(row);
      return decode(row);
    },
    collections(brandId, keys) {
      if (keys) required(...keys);
      return read<Collection>('knowledgecollection', brandId, keys ? { key: { $in: keys } } : { enabled: true });
    },
    async createVersion(brandId, collectionId, manifest, actor, retrievalStrategy) {
      required(actor, retrievalStrategy);
      await collection(brandId, collectionId);
      if (!manifest || typeof manifest !== 'object') invalid('Knowledge manifest is required');
      const saved = await read<Version>('knowledgecollectionversion', brandId, { collectionId });
      const hash = canonicalHash(manifest);
      let draft = saved.find(
        v => v.status === 'draft' && v.retrievalStrategy === retrievalStrategy && canonicalHash(v.manifest) === hash
      );
      if (!draft) {
        const version = Math.max(0, ...saved.map(v => Number(v.version))) + 1;
        if (!Number.isSafeInteger(version) || version < 1) invalid('Invalid knowledge version');
        const row = {
          _id: new ObjectId(),
          brandId,
          collectionId,
          version,
          status: 'draft',
          manifest,
          retrievalStrategy,
          contentHash: canonicalHash({ manifest, version }),
          createdBy: actor,
          publishedAt: '',
          publishedBy: '',
          retiredAt: '',
          retiredBy: '',
          ...stamp(),
        };
        await versions.insertOne(row);
        draft = decode(row);
      }
      await advance(draft, 'latestVersionId', actor);
      return draft;
    },
    published(brandId, ids, collectionId) {
      if (collectionId !== undefined) id(collectionId);
      return read<Version>('knowledgecollectionversion', brandId, {
        _id: { $in: ids.map(id) },
        status: 'published',
        ...(collectionId ? { collectionId } : {}),
      });
    },
    publishedForCollection(brandId, collectionId) {
      id(collectionId);
      return read<Version>('knowledgecollectionversion', brandId, { collectionId, status: 'published' });
    },
    documents(brandId, ids) {
      ids.forEach(id);
      return read<Document>('knowledgedocument', brandId, { collectionVersionId: { $in: ids } });
    },
    chunks(brandId, ids) {
      ids.forEach(id);
      return read<Chunk>('knowledgechunk', brandId, { collectionVersionId: { $in: ids } });
    },
    async publish(brandId, versionId, prepared, actor, selection) {
      required(actor);
      const _id = id(versionId);
      const [version] = await read<Version>('knowledgecollectionversion', brandId, { _id });
      if (!version || !['draft', 'published'].includes(version.status)) conflict();
      const { collectionId, manifest, retrievalStrategy } = version;
      required(retrievalStrategy, version.contentHash);
      const parent = await collection(brandId, collectionId);
      if (
        selection &&
        (selection.id !== collectionId ||
          selection.brandId !== brandId ||
          selection.publishedVersionId !== parent.publishedVersionId ||
          selection.selectionId !== parent.selectionId)
      )
        conflict();
      const contentHash = canonicalHash({ manifest, documents: prepared.map(p => p.input) });
      if (version.status === 'published' && version.contentHash !== contentHash) conflict();
      const [same] = await read<Version>('knowledgecollectionversion', brandId, {
        collectionId,
        status: 'published',
        contentHash,
      });
      if (same) {
        if (same.retrievalStrategy !== retrievalStrategy) conflict();
        await pointTo(same, actor, selection);
        return same;
      }
      const scope = { brandId, collectionVersionId: versionId };
      const rows = prepared.map(({ input, chunks: pieces }, index) => {
        const {
          documentKey,
          title,
          authority,
          classification,
          content,
          tags,
          ordinal = index,
          mediaType = 'text/markdown',
        } = input;
        required(documentKey, title, authority, classification, content, mediaType);
        if (!Number.isFinite(ordinal)) invalid('Invalid knowledge ordinal');
        const document = {
          _id: new ObjectId(),
          ...scope,
          documentKey,
          title,
          authority,
          classification,
          content,
          ordinal,
          mediaType,
          effectiveFrom: optional(input.effectiveFrom),
          effectiveTo: optional(input.effectiveTo),
          owner: optional(input.owner),
          sourceUri: optional(input.sourceUri),
          tags: tags ?? null,
          contentHash: canonicalHash(content),
          ...stamp(),
        };
        const parts = pieces.map(({ chunkKey, ordinal, heading, content, contentHash, tags, retrievalMetadata }) => ({
          _id: new ObjectId(),
          ...scope,
          documentId: document._id.toHexString(),
          chunkKey,
          ordinal,
          heading: heading ?? '',
          content,
          contentHash,
          tags: tags ?? null,
          retrievalMetadata: retrievalMetadata ?? null,
          ...stamp(),
        }));
        return { document, parts };
      });
      const fence = {
        _id,
        brandId,
        collectionId,
        status: 'draft',
        contentHash: version.contentHash,
        retrievalStrategy,
      };
      const publicationClaim = new ObjectId().toHexString();
      const owner = { ...fence, publicationClaim };
      const reservation = await versions.updateOne(
        { ...fence, publicationClaim: null },
        { $set: { publicationClaim, updatedAt: now() } }
      );
      if (!reservation.matchedCount) conflict();
      let result: Draft | null;
      try {
        // Legacy drafts can contain unowned children. Never adopt or remove them.
        if ((await documents.findOne(scope)) || (await chunks.findOne(scope))) conflict();
        for (const { document, parts } of rows) {
          await documents.insertOne(document);
          for (const part of parts) await chunks.insertOne(part);
        }
        result = await versions.findOneAndUpdate(
          owner,
          {
            $set: {
              status: 'published',
              ...(parent.selectionId ? { selectionId: parent.selectionId } : {}),
              contentHash,
              publishedBy: actor,
              publishedAt: now(),
              updatedAt: now(),
            },
            $unset: { publicationClaim: '' },
          },
          { returnDocument: 'after', includeResultMetadata: false }
        );
        if (!result) conflict();
      } catch (error) {
        // Fence even an ambiguous final write before deleting only our own IDs.
        // An interrupted cleanup retains exclusive ownership for offline recovery.
        const cleanup = 'cleanup:' + publicationClaim;
        if ((await versions.updateOne(owner, { $set: { publicationClaim: cleanup } })).matchedCount) {
          await chunks.deleteMany({ ...scope, _id: { $in: rows.flatMap(r => r.parts.map(p => p._id)) } });
          await documents.deleteMany({ ...scope, _id: { $in: rows.map(r => r.document._id) } });
          await versions.updateOne({ ...fence, publicationClaim: cleanup }, { $unset: { publicationClaim: '' } });
        }
        throw error;
      }
      const published = decode(result);
      await pointTo(published, actor, selection);
      return published;
    },
  };
}
