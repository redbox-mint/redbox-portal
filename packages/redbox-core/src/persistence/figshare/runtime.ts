import type { PersistenceOwner } from '../owner.js';
import type { FigshareSyncRepository } from './FigshareSyncRepository.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';

export async function figsharePersistenceAdapter(app: PersistenceOwner): Promise<FigshareSyncRepository> {
  const url = postgresqlRepositoryUrl(app, 'figshare');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlFigshareRepository } = await import('./PostgresqlFigshareRepository.js');
    return postgresqlFigshareRepository(await postgresqlPrismaDatabase(app, url));
  }
  const { prismaFigshareRepository } = await import('./PrismaFigshareRepository.js');
  return prismaFigshareRepository(await prismaDatabase(app, 'mongodb'));
}
const group = definePersistenceGroup<FigshareSyncRepository>('figshare', async app => {
  const { inspectFigsharePersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectFigsharePersistence(app)).forEach(requirePersistenceIndex);
  const repository = await figsharePersistenceAdapter(app);
  await repository.assertReady();
  return repository;
});

export const initializeFigsharePersistence = group.initialize;
export const getFigshareSyncRepository = group.get;
