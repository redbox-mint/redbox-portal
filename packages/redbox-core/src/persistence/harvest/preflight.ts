import { persistenceIndexPreflight } from '../indexPreflight';
import type { PersistenceIndex } from '../indexes';
import { harvestFields } from './physical';

import { HARVEST_RUN_INDEXES, HARVEST_CHUNK_INDEXES, HARVEST_EVENT_INDEXES } from '../../utilities/HarvestRunIndexes';

export const harvestIndexes: readonly PersistenceIndex[] = Object.entries({
  harvestrun: HARVEST_RUN_INDEXES,
  harvestrunchunk: HARVEST_CHUNK_INDEXES,
  harvestrecordevent: HARVEST_EVENT_INDEXES,
}).flatMap(([collection, definitions]) => definitions.map(({ key, unique }): PersistenceIndex => {
  const keys = Object.fromEntries(Object.entries(key)) as PersistenceIndex['keys'];
  return { datastore: 'mongodb', collection, keys, name: Object.entries(keys).flat().join('_'), ...(unique ? { unique } : {}) };
}));
const preflight = persistenceIndexPreflight({
  collections: { mongodb: Object.keys(harvestFields) },
  indexes: harvestIndexes,
});
export const inspectHarvestPersistence = preflight.inspect;
export const ensureHarvestPersistenceIndexes = preflight.ensure;
