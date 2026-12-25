import sinon from 'sinon';
import type { PersistenceOwner } from '../../src/persistence/owner';
import * as runtime from '../../src/persistence/cache/runtime';
import type { CacheEntryRepository } from '../../src/persistence/cache/CacheEntryRepository';

/** Service tests replace the ReDBox seam, never a Waterline query builder. */
function createCacheStub() {
  return {
    expirePreviews: sinon.stub().resolves(),
    consumePartyTicket: sinon.stub().resolves(false),
    releaseSourceClaim: sinon.stub().resolves(),
    findByName: sinon.stub().resolves(null),
    create: sinon.stub().resolves(),
    updateByName: sinon.stub().resolves(),
    deleteById: sinon.stub().resolves(),
  } satisfies CacheEntryRepository;
}

export function stubCacheEntryRepository() {
  const repository = createCacheStub();
  sinon.stub(runtime, 'getCacheEntryRepository').returns(repository);
  return repository;
}

export function stubOwnedCacheEntryRepository(owner: PersistenceOwner) {
  const repository = createCacheStub();
  sinon.stub(runtime, 'getCacheEntryRepository').callsFake(current => {
    if (current !== owner) throw new Error('Unexpected cache repository owner');
    return repository;
  });
  return repository;
}
