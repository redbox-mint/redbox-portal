import type { ProgressRepositories } from './ProgressRepositories.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';

const group = definePersistenceGroup<ProgressRepositories>('progress', async app => {
  const { inspectProgressPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectProgressPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaProgressRepositories, progressRepositories } = await import('./PrismaProgressRepositories.js');
  const { postgresqlRepositoryUrl } = await import('../prisma/postgresqlSelection.js');
  const url = postgresqlRepositoryUrl(app, 'progress');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlProgressDocuments } = await import('./PostgresqlProgressDocuments.js');
    return progressRepositories(postgresqlProgressDocuments(await postgresqlPrismaDatabase(app, url)).documents);
  }
  const repositories: ProgressRepositories = prismaProgressRepositories(await prismaDatabase(app, 'mongodb'));
  return repositories;
});

export const initializeProgressPersistence = group.initialize;
export const getProgressRepositories = group.get;
