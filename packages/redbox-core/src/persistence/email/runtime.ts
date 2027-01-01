import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import type { EmailStore } from './EmailStore.js';

const group = definePersistenceGroup<EmailStore>('emailTemplates', async app => {
  const { inspectEmailPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectEmailPersistence(app)).forEach(requirePersistenceIndex);
  const url = postgresqlRepositoryUrl(app, 'emailTemplates');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlEmailStore } = await import('./PostgresqlEmailStore.js');
    return postgresqlEmailStore(await postgresqlPrismaDatabase(app, url));
  }
  const { prismaEmailStore } = await import('./PrismaEmailStore.js');
  return prismaEmailStore(await prismaDatabase(app, 'mongodb'));
});

export const initializeEmailPersistence = group.initialize;
export const getEmailStore = group.get;
