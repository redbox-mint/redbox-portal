import type { GenerationProvenanceRepository } from './GenerationProvenanceRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<GenerationProvenanceRepository, import('../owner').PersistenceOwner>('generation-provenance', async app => {
  const { inspectGenerationProvenancePersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectGenerationProvenancePersistence(app)).forEach(requirePersistenceIndex);
  const { prismaGenerationProvenanceRepository } =
    require('./PrismaGenerationProvenanceRepository') as typeof import('./PrismaGenerationProvenanceRepository');
  const repository: GenerationProvenanceRepository = prismaGenerationProvenanceRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb')
  );
  return repository;
});

export const initializeGenerationProvenancePersistence = group.initialize;
export const getGenerationProvenanceRepository = group.get;
export const initializeOwnedGenerationProvenancePersistence = group.initializeOwned;
