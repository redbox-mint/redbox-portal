import type { ConfigurationRepositories } from './ConfigurationRepositories.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';

const group = definePersistenceGroup<ConfigurationRepositories>('configuration', async app => {
  const { inspectConfigurationPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectConfigurationPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaConfigurationRepositories, configurationRepositories } =
    await import('./PrismaConfigurationRepositories.js');
  const { postgresqlRepositoryUrl } = await import('../prisma/postgresqlSelection.js');
  const url = postgresqlRepositoryUrl(app, 'configuration');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlConfigurationDocuments, postgresqlSecretLeases } =
      await import('./PostgresqlConfigurationDocuments.js');
    const prisma = await postgresqlPrismaDatabase(app, url);
    return configurationRepositories(
      postgresqlConfigurationDocuments(prisma).documents,
      postgresqlSecretLeases(prisma)
    );
  }
  const repositories: ConfigurationRepositories = prismaConfigurationRepositories(await prismaDatabase(app, 'mongodb'));
  return repositories;
});

export const initializeConfigurationPersistence = group.initialize;
export const getConfigurationRepositories = group.get;
