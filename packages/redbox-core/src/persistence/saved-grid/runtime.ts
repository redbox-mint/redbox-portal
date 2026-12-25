import { definePersistenceGroup } from '../groupRuntime';
import { mongoDatabase, prismaDatabase } from '../runtime';
import type { SavedGridRepository } from './SavedGridRepository';

const group = definePersistenceGroup<SavedGridRepository, import('../owner').PersistenceOwner>('saved-grid', async app => {
  const { savedGridPreflight } = require('./preflight') as typeof import('./preflight');
  await savedGridPreflight.inspect(app);
  const { prismaSavedGridRepository } =
    require('./PrismaSavedGridRepository') as typeof import('./PrismaSavedGridRepository');
  return prismaSavedGridRepository(await prismaDatabase(app, 'mongodb'), await mongoDatabase(app, 'mongodb'));
});

export const initializeOwnedSavedGridPersistence = group.initializeOwned;
export const initializeSavedGridPersistence = group.initialize;
export const getSavedGridRepository = group.get;
