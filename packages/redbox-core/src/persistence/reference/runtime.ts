import type { ReferenceRepositories } from './ReferenceRepositories.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';

const group = definePersistenceGroup<ReferenceRepositories>('reference', async app => {
  const { inspectReferencePersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectReferencePersistence(app)).forEach(requirePersistenceIndex);
  const { prismaReferenceRepositories, referenceRepositories } = await import('./PrismaReferenceRepositories.js');
  const { postgresqlRepositoryUrl } = await import('../prisma/postgresqlSelection.js');
  const url = postgresqlRepositoryUrl(app, 'reference');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlReferenceDocuments } = await import('./PostgresqlReferenceDocuments.js');
    return referenceRepositories(postgresqlReferenceDocuments(await postgresqlPrismaDatabase(app, url)).documents);
  }
  const repositories: ReferenceRepositories = prismaReferenceRepositories(await prismaDatabase(app, 'mongodb'));
  return repositories;
});

export const initializeReferencePersistence = group.initialize;
export const getReferenceRepositories = group.get;
