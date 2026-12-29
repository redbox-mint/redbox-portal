import type { RenditionJobRepository } from './RenditionJobRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<RenditionJobRepository, import('../owner').PersistenceOwner>('rendition-job', async app => {
  const { inspectRenditionJobPersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectRenditionJobPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaRenditionJobRepository } =
    require('./PrismaRenditionJobRepository') as typeof import('./PrismaRenditionJobRepository');
  const repository: RenditionJobRepository = prismaRenditionJobRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb')
  );
  return repository;
});

export const initializeRenditionJobPersistence = group.initialize;
export const getRenditionJobRepository = group.get;

export const initializeOwnedRenditionJobPersistence = group.initializeOwned;
