import type { EmailRepository } from './EmailRepository';
import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';

const group = definePersistenceGroup<EmailRepository>('email', async app => {
  const { inspectEmailPersistence } = require('./preflight') as typeof import('./preflight');
  const { requirePersistenceIndex } = require('../indexes') as typeof import('../indexes');
  (await inspectEmailPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaEmailRepository } = require('./PrismaEmailRepository') as typeof import('./PrismaEmailRepository');
  const repository: EmailRepository = prismaEmailRepository(
    await prismaDatabase(app, 'mongodb'),
    await mongoDatabase(app, 'mongodb')
  );
  return repository;
});

export const initializeEmailPersistence = group.initialize;
export const getEmailRepository = group.get;
