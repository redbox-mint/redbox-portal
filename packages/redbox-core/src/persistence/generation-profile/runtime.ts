import type { GenerationProfileRepository } from './GenerationProfileRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<GenerationProfileRepository, import('../owner').PersistenceOwner>('generation-profile', async app => {
  const { inspectGenerationProfilePersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectGenerationProfilePersistence(app)).forEach(requirePersistenceIndex);
  const { prismaGenerationProfileRepository } =
    require('./PrismaGenerationProfileRepository') as typeof import('./PrismaGenerationProfileRepository');
  const repository: GenerationProfileRepository = prismaGenerationProfileRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb')
  );
  return repository;
});

export const initializeGenerationProfilePersistence = group.initialize;
export const getGenerationProfileRepository = group.get;
export const initializeOwnedGenerationProfilePersistence = group.initializeOwned;
