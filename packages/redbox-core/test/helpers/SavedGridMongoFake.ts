import { ObjectId } from 'mongodb';
import sinon from 'sinon';
import type { Db } from 'mongodb';
import type { CorePrismaClient } from '../../src/persistence/prisma/client';
import { prismaSavedGridRepository } from '../../src/persistence/saved-grid/PrismaSavedGridRepository';

export type SavedGridDocument = Omit<
  import('../../src/persistence/saved-grid/SavedGridRepository').StoredGrid,
  'id'
> & { _id: ObjectId };

type Plan = [{ $match: object }, { $sort: object }?, { $limit: number }?];

/** Execute the adapter's aggregate predicates against each service fixture. */
export function stubSavedGrids(collection: {
  insertOne?(row: SavedGridDocument): Promise<void>;
  deleteOne?(criteria: object): Promise<{ deletedCount: number }>;
  find(criteria: object): { sort(): { limit(value: number): { toArray(): Promise<unknown[]> } } };
}) {
  const client = {
    orm: {
      savedgrid: {
        create: ({ _id, ...row }: Omit<SavedGridDocument, '_id'> & { _id: string }) =>
          collection.insertOne!({ ...row, _id: new ObjectId(_id) }),
        where: (criteria: object) => ({ delete: async () => (await collection.deleteOne!(criteria)).deletedCount }),
      },
    },
    raw: { collection: () => ({ aggregate: (plan: Plan) => ({ build: () => plan }) }) },
    runtime: async () => ({
      query: (plan: Plan) =>
        collection
          .find(plan[0].$match)
          .sort()
          .limit(plan[2]?.$limit ?? Infinity),
    }),
  };
  const repo = prismaSavedGridRepository(
    client as unknown as CorePrismaClient,
    { collection: () => collection } as unknown as Db
  );
  return sinon.stub(require('../../src/persistence/saved-grid/runtime'), 'getSavedGridRepository').returns(repo);
}
