import type { GenerationModelRepository } from './GenerationModelRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<GenerationModelRepository, import('../owner').PersistenceOwner>('generation-model', async app => {
  const { inspectGenerationModelPersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectGenerationModelPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaGenerationModelRepository } =
    require('./PrismaGenerationModelRepository') as typeof import('./PrismaGenerationModelRepository');
  const repository: GenerationModelRepository = prismaGenerationModelRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb')
  );
  return repository;
});

export const initializeGenerationModelPersistence = group.initialize;
export const getGenerationModelRepository = group.get;
export const initializeOwnedGenerationModelPersistence = group.initializeOwned;
