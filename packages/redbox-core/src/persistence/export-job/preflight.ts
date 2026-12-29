import type { PersistenceIndex } from '../indexes';
import { persistenceIndexPreflight } from '../indexPreflight';

const indexes: readonly PersistenceIndex[] = [
  { datastore: 'mongodb', collection: 'exportjob', name: 'jobId_1', keys: { jobId: 1 }, unique: true },
  {
    datastore: 'mongodb',
    collection: 'exportjob',
    name: 'brandId_1_portal_1_requestedByUserId_1_createdAt_-1',
    keys: { brandId: 1, portal: 1, requestedByUserId: 1, createdAt: -1 },
  },
  {
    datastore: 'mongodb',
    collection: 'exportjob',
    name: 'status_1_heartbeatAt_1',
    keys: { status: 1, heartbeatAt: 1 },
  },
  { datastore: 'mongodb', collection: 'exportjob', name: 'status_1_expiresAt_1', keys: { status: 1, expiresAt: 1 } },
  {
    datastore: 'mongodb',
    collection: 'exportjob',
    name: 'status_1_createdAt_1_enqueuedAt_1',
    keys: { status: 1, createdAt: 1, enqueuedAt: 1 },
  },
  { datastore: 'mongodb', collection: 'exportjob', name: 'status_1_enqueuedAt_1', keys: { status: 1, enqueuedAt: 1 } },
  {
    datastore: 'mongodb',
    collection: 'exportjob',
    name: 'diskName_1_objectKey_1',
    keys: { diskName: 1, objectKey: 1 },
  },
];
const preflight = persistenceIndexPreflight({ collections: { mongodb: ['exportjob'] }, indexes });
export const inspectExportJobPersistence = preflight.inspect;
export const ensureExportJobPersistenceIndexes = preflight.ensure;
