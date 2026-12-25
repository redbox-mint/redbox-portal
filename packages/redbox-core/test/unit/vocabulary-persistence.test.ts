import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import type { MongoQueryPlan } from '@prisma/orm-mongo/query-ast';
import { createCorePrismaClient, type CorePrismaClient } from '../../src/persistence/prisma/client';
import { prismaVocabularyRepositories } from '../../src/persistence/vocabulary/PrismaVocabularyRepositories';

// Keep the real query builder: the runtime returns only the database aggregate result.
function fixture(result: object[]) {
  const client = createCorePrismaClient(new MongoClient('mongodb://192.0.2.1/unit'), 'unit');
  const plans: MongoQueryPlan[] = [];
  const repositories = prismaVocabularyRepositories(
    {
      query: client.query,
      runtime: async () => ({
        query(plan: MongoQueryPlan) {
          plans.push(plan);
          return { toArray: async () => result };
        },
      }),
    } as unknown as CorePrismaClient,
    async () => null
  );
  return { repositories, plans };
}

describe('Vocabulary database counts', () => {
  it('returns the database total for every vocabulary collection without fetching model rows', async () => {
    const { repositories, plans } = fixture([{ total: 12345 }]);
    for (const count of [
      repositories.countVocabularies,
      repositories.countEntries,
      repositories.countSources,
      repositories.countCategories,
      repositories.countCrosswalks,
      repositories.countMappings,
      repositories.countRuns,
    ])
      assert.equal(await count({}), 12345);
    assert.equal(plans.length, 7);
    assert(plans.every(plan => plan.command.kind === 'aggregate'));
  });

  it('returns zero when the database count has no matching rows', async () => {
    const { repositories } = fixture([]);
    assert.equal(await repositories.countEntries({ vocabulary: '507f1f77bcf86cd799439011' }), 0);
  });
});

describe('Vocabulary entry lookup', () => {
  const id = 'abcdef0123456789abcdef01';
  const vocabulary = '507f1f77bcf86cd799439011';

  it('treats malformed parent IDs as misses before Prisma casts the filter', async () => {
    const { repositories } = fixture([]);
    for (const parent of ['not-a-valid-parent-id', '', 'z'.repeat(24)]) {
      assert.equal(await repositories.getEntry({ id: parent, vocabulary }), null);
    }
  });

  it('validates all criteria before returning a miss', async () => {
    const { repositories } = fixture([]);
    for (const lookup of [{ id: 42 as unknown as string }, { id: 'bad', vocabulary: false as unknown as string }]) {
      await assert.rejects(repositories.getEntry(lookup), { code: 'scalar-validation' });
    }
  });

  it('propagates query errors for valid IDs and for lookups without an ID', async () => {
    const failure = new Error('Entry query failed');
    const client = {
      orm: { vocabularyentry: { where: () => ({ first: async () => Promise.reject(failure) }) } },
    } as unknown as CorePrismaClient;
    const repositories = prismaVocabularyRepositories(client, async () => null);
    for (const lookup of [{ id }, { id: id.toUpperCase(), vocabulary }, { identifier: '0801' }, { notation: '0801' }]) {
      await assert.rejects(repositories.getEntry(lookup), error => error === failure);
    }
  });
});
