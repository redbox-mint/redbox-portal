import type { GenerationRunRepository } from './GenerationRunRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<GenerationRunRepository>('generation-run', async app => {
  const { inspectGenerationRunPersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectGenerationRunPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaGenerationRunRepository } =
    require('./PrismaGenerationRunRepository') as typeof import('./PrismaGenerationRunRepository');
  const repository: GenerationRunRepository = prismaGenerationRunRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb'),
    () => app.config.generation.enabled
  );
  return repository;
});

export const initializeGenerationRunPersistence = group.initialize;
export const getGenerationRunRepository = group.get;
