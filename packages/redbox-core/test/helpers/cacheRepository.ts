import { stubModule } from '../support/native-module-stubs.js';
import sinon from 'sinon';
import * as runtime from '../../src/persistence/cache/runtime.js';
import type { CacheEntryRepository } from '../../src/persistence/cache/CacheEntryRepository.js';

/** Service tests replace the ReDBox seam, never a Waterline query builder. */
export function stubCacheEntryRepository() {
  const repository = {
    findByName: sinon.stub().resolves(null),
    create: sinon.stub().resolves(),
    updateByName: sinon.stub().resolves(),
    deleteById: sinon.stub().resolves(),
  } satisfies CacheEntryRepository;
  stubModule(runtime, 'getCacheEntryRepository').returns(repository);
  return repository;
}
