import { persistenceIndexPreflight } from '../indexPreflight';
import type { PersistenceIndex } from '../indexes';
import { referenceFields, keyedReferences } from './physical';

// Preserve the original field order so deployed partial indexes are reusable.
const refreshKeys: Record<string, PersistenceIndex['keys']> = {
  recordtype: { branding: 1, name: 1 },
  workflowstep: { recordType: 1, name: 1 },
  form: { name: 1, branding: 1 },
};
export const referenceIndexes: readonly PersistenceIndex[] = [
  ...Object.entries(refreshKeys).map(([collection, keys]): PersistenceIndex => ({
    datastore: 'mongodb',
    collection,
    name: 'refresh_managed_definition',
    keys,
    unique: true,
    partialFilter: { refreshManaged: true },
  })),
  ...keyedReferences.map((collection): PersistenceIndex => ({
    datastore: 'mongodb',
    collection,
    name: `${collection}_key_unique`,
    keys: { key: 1 },
    unique: true,
  })),
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: Object.keys(referenceFields) },
  indexes: referenceIndexes,
});
export const inspectReferencePersistence = preflight.inspect;
export const ensureReferencePersistenceIndexes = preflight.ensure;
