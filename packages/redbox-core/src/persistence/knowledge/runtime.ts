import type { KnowledgeRepository } from './KnowledgeRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<KnowledgeRepository, import('../owner').PersistenceOwner>('knowledge', async app => {
  const { inspectKnowledgePersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectKnowledgePersistence(app)).forEach(requirePersistenceIndex);
  const { prismaKnowledgeRepository } =
    require('./PrismaKnowledgeRepository') as typeof import('./PrismaKnowledgeRepository');
  const repository: KnowledgeRepository = prismaKnowledgeRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb')
  );
  return repository;
});

export const initializeKnowledgePersistence = group.initialize;
export const getKnowledgeRepository = group.get;
export const initializeOwnedKnowledgePersistence = group.initializeOwned;
