import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import type { GenerationRepository } from './GenerationRepository.js';

const group = definePersistenceGroup<GenerationRepository>('generation', async app => {
  const { inspectGenerationPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectGenerationPersistence(app)).forEach(requirePersistenceIndex);
  const url = postgresqlRepositoryUrl(app, 'generation');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlGenerationRepository } = await import('./PostgresqlGenerationRepository.js');
    return postgresqlGenerationRepository(await postgresqlPrismaDatabase(app, url));
  }
  const { prismaGenerationRepository } = await import('./PrismaGenerationRepository.js');
  return prismaGenerationRepository(await prismaDatabase(app, 'mongodb'));
});

export const initializeGenerationPersistence = group.initialize;
export const getGenerationRepository = group.get;
