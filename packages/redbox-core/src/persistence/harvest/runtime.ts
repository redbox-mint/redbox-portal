import type { HarvestRepositories } from './HarvestRepositories.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';

const group = definePersistenceGroup<HarvestRepositories>('harvest', async app => {
  const { inspectHarvestPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectHarvestPersistence(app)).forEach(requirePersistenceIndex);
  const { postgresqlRepositoryUrl } = await import('../prisma/postgresqlSelection.js');
  const url = postgresqlRepositoryUrl(app, 'harvest');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlHarvestRepositories } = await import('./PostgresqlHarvestRepositories.js');
    return postgresqlHarvestRepositories(await postgresqlPrismaDatabase(app, url));
  }
  const { prismaHarvestRepositories } = await import('./PrismaHarvestRepositories.js');
  const repositories: HarvestRepositories = prismaHarvestRepositories(await prismaDatabase(app, 'mongodb'));
  return repositories;
});

export const initializeHarvestPersistence = group.initialize;
export const getHarvestRepositories = group.get;
