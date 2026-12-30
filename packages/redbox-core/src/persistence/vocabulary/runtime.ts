import type { VocabularyRepositories } from './VocabularyRepositories.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';

const group = definePersistenceGroup<VocabularyRepositories>('vocabulary', async app => {
  const { inspectVocabularyPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectVocabularyPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaVocabularyRepositories, vocabularyRepositories } = await import('./PrismaVocabularyRepositories.js');
  const { findVocabularyBrand } = await import('./BrandingLookup.js');
  const findBrand = (name: string) => findVocabularyBrand(app, name);
  const { postgresqlRepositoryUrl } = await import('../prisma/postgresqlSelection.js');
  const url = postgresqlRepositoryUrl(app, 'vocabulary');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlVocabularyDocuments } = await import('./PostgresqlVocabularyDocuments.js');
    return vocabularyRepositories(
      postgresqlVocabularyDocuments(await postgresqlPrismaDatabase(app, url)).documents,
      findBrand
    );
  }
  return prismaVocabularyRepositories(await prismaDatabase(app, 'mongodb'), findBrand);
});

export const initializeVocabularyPersistence = group.initialize;
export const getVocabularyRepositories = group.get;
