import { persistenceIndexPreflight } from '../indexPreflight';

// Scope equality requires simple collation even though only the built-in _id index is needed.
export const savedGridPreflight = persistenceIndexPreflight({
  collections: { mongodb: ['savedgrid'] },
  indexes: [],
});
