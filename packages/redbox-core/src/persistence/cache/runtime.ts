import type { PersistenceOwner } from '../owner.js';
import { cleanupPersistence, prismaDatabase } from '../runtime.js';
import { definePersistenceGroup } from '../groupRuntime.js';
import type { CacheEntryRepository, PartyImportClaims } from './CacheEntryRepository.js';
import { safePersistenceFailure } from './errors.js';
import { inspectCachePersistence, requireCacheIndex } from './preflight.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';

const group = definePersistenceGroup<CacheEntryRepository & PartyImportClaims>('cache', async app => {
  requireCacheIndex(await inspectCachePersistence(app));
  const url = postgresqlRepositoryUrl(app, 'cache');
  if (url) {
    const { postgresqlPrismaDatabase } = await import('../postgresqlRuntime.js');
    const { PostgresqlCacheEntryRepository } = await import('./PostgresqlCacheEntryRepository.js');
    return new PostgresqlCacheEntryRepository(await postgresqlPrismaDatabase(app, url));
  }
  const client = await prismaDatabase(app, 'mongodb');
  const { PrismaCacheEntryRepository } = await import('./PrismaCacheEntryRepository.js');
  return new PrismaCacheEntryRepository(client);
});

export async function initializeCachePersistence(app: PersistenceOwner): Promise<void> {
  try {
    await group.initialize(app);
  } catch (error) {
    throw safePersistenceFailure(error);
  }
}
export const getCacheEntryRepository: (owner?: PersistenceOwner) => CacheEntryRepository = group.get;
export const getPartyImportStore = group.get;

/** Cache borrows the shared runtime, so its public cleanup uses the same drain/close boundary. */
export const cleanupCachePersistence = cleanupPersistence;
