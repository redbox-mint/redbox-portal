import type { PersistenceOwner } from '../owner.js';
import { requirePersistenceIndex } from '../indexes.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { persistenceIndexPreflight } from '../indexPreflight.js';
import type { PersistenceIndex } from '../indexes.js';
import { siemFields } from './physical.js';

export const siemIndexes: readonly PersistenceIndex[] = [
  {
    datastore: 'mongodb',
    collection: 'securityevent',
    name: 'eventId_1',
    keys: {
      eventId: 1,
    },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'securityevent',
    name: 'brandId_1_deliveryState_1_nextEligibleAt_1_occurredAt_1',
    keys: {
      brandId: 1,
      deliveryState: 1,
      nextEligibleAt: 1,
      occurredAt: 1,
    },
  },
  {
    datastore: 'mongodb',
    collection: 'securityevent',
    name: 'brandId_1_occurredAt_-1',
    keys: {
      brandId: 1,
      occurredAt: -1,
    },
  },
  {
    datastore: 'mongodb',
    collection: 'securityevent',
    name: 'brandId_1_deliveryState_1_leaseExpiresAt_1',
    keys: {
      brandId: 1,
      deliveryState: 1,
      leaseExpiresAt: 1,
    },
  },
  {
    datastore: 'mongodb',
    collection: 'securityevent',
    name: 'brandId_1_deliveryState_1_terminalAt_1',
    keys: {
      brandId: 1,
      deliveryState: 1,
      terminalAt: 1,
    },
  },
  {
    datastore: 'mongodb',
    collection: 'securityevent',
    name: 'brandId_1_deliveryState_1_updatedAt_1',
    keys: {
      brandId: 1,
      deliveryState: 1,
      updatedAt: 1,
    },
  },
  {
    datastore: 'mongodb',
    collection: 'siemdeliveryattempt',
    name: 'eventId_1_destinationId_1',
    keys: {
      eventId: 1,
      destinationId: 1,
    },
  },
  {
    datastore: 'mongodb',
    collection: 'siemdeliveryattempt',
    name: 'brandId_1_startedAt_-1',
    keys: {
      brandId: 1,
      startedAt: -1,
    },
  },
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: Object.keys(siemFields) },
  indexes: siemIndexes,
});
async function inspect(app: PersistenceOwner, mode: 'inspect' | 'ensure') {
  const url = postgresqlRepositoryUrl(app, 'siem');
  if (!url) return preflight[mode](app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const reports = await inspectPostgresqlModelIndexes(
    app,
    url,
    Object.keys(siemFields).map(collection => ({ collection })),
    siemIndexes.filter(index => index.unique)
  );
  if (mode === 'ensure') reports.forEach(requirePersistenceIndex);
  return reports;
}
export const inspectSiemPersistence = (app: PersistenceOwner) => inspect(app, 'inspect');
export const ensureSiemPersistenceIndexes = (app: PersistenceOwner) => inspect(app, 'ensure');
