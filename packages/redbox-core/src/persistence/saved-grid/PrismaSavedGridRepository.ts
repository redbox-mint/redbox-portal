import { ObjectId, type Db } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client';
import type { SavedGridRepository, StoredGrid } from './SavedGridRepository';

type Document = Omit<StoredGrid, 'id'> & { _id: ObjectId };
function decode({ _id, ...row }: Document): StoredGrid {
  return { ...row, id: _id.toHexString() };
}

export function prismaSavedGridRepository(client: CorePrismaClient, db: Db): SavedGridRepository {
  const grids = client.orm.savedgrid;
  // Physical aggregates retain absent legacy metadata and arbitrary variable keys.
  async function rows(match: Record<string, unknown>, limit?: number) {
    const plan = client.raw
      .collection('savedgrid')
      .aggregate<Document>([{ $match: match }, ...(limit ? [{ $sort: { _id: 1 } }, { $limit: limit }] : [])])
      .build();
    return (await (await client.runtime()).query(plan).toArray()).map(decode);
  }

  return {
    async read(scope, id) {
      return (await rows({ ...scope, _id: new ObjectId(id) }, 1))[0] ?? null;
    },
    sources(scope, ids) {
      return rows({ ...scope, _id: { $in: ids.map(id => new ObjectId(id)) } });
    },
    list(scope, after, { q, mode }) {
      const escaped = q?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

      return rows(
        {
          ...scope,
          ...(after ? { _id: { $gt: new ObjectId(after) } } : {}),
          ...(mode
            ? mode === 'visual'
              ? { 'definition.mode': { $ne: 'graphql' } }
              : { 'definition.mode': 'graphql' }
            : {}),
          ...(escaped
            ? {
                $or: [
                  { 'definition.name': { $regex: escaped, $options: 'i' } },
                  { 'definition.recordType': { $regex: escaped, $options: 'i' } },
                ],
              }
            : {}),
        },
        101
      );
    },
    async create(row) {
      const id = new ObjectId().toHexString();
      const { updatedBy, ...values } = row;
      await grids.create({ ...values, _id: id, ...(updatedBy ? { updatedBy: { ...updatedBy } } : {}) });
      return { ...row, id };
    },
    async update(scope, id, revision, changes) {
      // Model results fill absent optional fields with null. Return the physical
      // post-image atomically, including legacy metadata, on the same managed pool.
      const result = await db
        .collection<Document>('savedgrid')
        .findOneAndUpdate(
          { ...scope, _id: new ObjectId(id), revision },
          { $set: { ...changes, revision: revision + 1 } },
          { returnDocument: 'after', includeResultMetadata: false }
        );
      return result && decode(result);
    },
    async remove(scope, id, revision) {
      return Boolean(await grids.where({ ...scope, _id: id, revision }).delete());
    },
  };
}
