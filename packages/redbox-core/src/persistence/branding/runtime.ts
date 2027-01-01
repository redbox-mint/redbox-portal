import type { BrandingRepository } from './BrandingRepository.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import { prismaDatabase } from '../runtime.js';

const group = definePersistenceGroup<BrandingRepository>('branding', async app => {
  const { inspectBrandingPersistence } = await import('./preflight.js');
  const { requirePersistenceIndex } = await import('../indexes.js');
  (await inspectBrandingPersistence(app)).forEach(requirePersistenceIndex);
  const { prismaBrandingRepository, brandingRepository } = await import('./PrismaBrandingRepository.js');
  const { postgresqlRepositoryUrl } = await import('../prisma/postgresqlSelection.js');
  const url = postgresqlRepositoryUrl(app, 'branding');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { postgresqlBrandingDocuments } = await import('./PostgresqlBrandingDocuments.js');
    const documents = postgresqlBrandingDocuments(await postgresqlPrismaDatabase(app, url));
    return brandingRepository(documents.documents, app, documents.migrateSidebar);
  }
  const repository: BrandingRepository = prismaBrandingRepository(
    await prismaDatabase(app, 'mongodb'),
    await prismaDatabase(app, 'redboxStorage'),
    app
  );
  return repository;
});

export const initializeBrandingPersistence = group.initialize;
export const getBrandingRepository = group.get;
