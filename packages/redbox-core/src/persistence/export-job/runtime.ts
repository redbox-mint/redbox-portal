import type { ExportJobRepository } from './ExportJobRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<ExportJobRepository, import('../owner').PersistenceOwner>('export-job', async app => {
  const { inspectExportJobPersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectExportJobPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaExportJobRepository } =
    require('./PrismaExportJobRepository') as typeof import('./PrismaExportJobRepository');
  const repository: ExportJobRepository = prismaExportJobRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb')
  );
  return repository;
});

export const initializeOwnedExportJobPersistence = group.initializeOwned;
export const initializeExportJobPersistence = group.initialize;
export const getExportJobRepository = group.get;
