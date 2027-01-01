import { randomUUID } from 'node:crypto';
import type { CacheEntryRepository } from './CacheEntryRepository.js';
import { DuplicateCacheEntryError } from './errors.js';

/**
 * Both providers enforce unique cache names. Claims have no lease timeout since
 * a slow worker must retain exclusion. After a crash an operator should confirm
 * that the worker has stopped before removing its claim.
 */
export async function withCacheClaim<T>(
  cache: CacheEntryRepository,
  name: string,
  brandId: string,
  work: () => Promise<T>
): Promise<T> {
  const owner = randomUUID();
  await cache.create({ name, ts_added: Math.floor(Date.now() / 1000), data: { owner, brandId } });
  // The cache create contract returns no row. Capture the immutable ID before
  // starting work so cleanup can never delete a replacement claim by name.
  const claim = await cache.findByName(name);
  if (!claim || !claim.data || typeof claim.data !== 'object' || !('owner' in claim.data) || claim.data.owner !== owner)
    throw new DuplicateCacheEntryError(undefined);
  try {
    return await work();
  } finally {
    await cache.deleteById(claim.id);
  }
}
