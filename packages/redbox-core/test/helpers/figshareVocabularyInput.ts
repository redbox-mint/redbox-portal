import type { CacheEntryRecord, CacheEntryRepository } from '../../src/persistence/cache/CacheEntryRepository.js';
import { DuplicateCacheEntryError } from '../../src/persistence/cache/errors.js';
import { getVocabularyRepositories } from '../../src/persistence/vocabulary/runtime.js';
import { createDomainFixture } from '../services/testHelper.js';

/** Local explicit inputs for vocabulary repository behavior scenarios. */
export function figshareVocabularyInput(environment = createDomainFixture()) {
  const entries = new Map<string, CacheEntryRecord>();
  let sequence = 0;
  const cache: CacheEntryRepository = {
    async create(entry) {
      if (entries.has(entry.name)) throw new DuplicateCacheEntryError(undefined);
      entries.set(entry.name, { ...entry, id: String(++sequence) });
    },
    async findByName(name) {
      return entries.get(name) ?? null;
    },
    async deleteById(id) {
      for (const [name, entry] of entries) if (entry.id === id) entries.delete(name);
    },
    async updateByName() {
      throw new Error('Claims must never overwrite another worker');
    },
  };
  return {
    repository: getVocabularyRepositories(),
    cache,
    get log() {
      return environment.log;
    },
    brandName: (id: string) => environment.collaborators.brandingservice?.getBrandById?.(id)?.name ?? id,
    defaultBrandId: () => String(environment.collaborators.brandingservice?.getDefault?.()?.id ?? 'default'),
    configuration: (name: string) => environment.configuration?.(name) ?? null,
    appConfiguration: (name: string) => environment.collaborators.appconfigservice?.getAppConfigurationForBrand?.(name),
    get bootstrapDataPath() {
      return environment.config.bootstrap?.bootstrapDataPath;
    },
    get bootstrapFigshareImports() {
      return environment.config.vocab?.bootstrapFigshareImports;
    },
  };
}
