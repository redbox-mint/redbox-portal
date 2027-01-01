import type { PersistenceOwner } from '../owner.js';
import { requirePersistenceIndex } from '../indexes.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { persistenceIndexPreflight } from '../indexPreflight.js';
import type { PersistenceIndex } from '../indexes.js';

export const exportIndexes: readonly PersistenceIndex[] = [
  { datastore: 'mongodb', collection: 'exportjob', name: 'jobId_1', keys: { jobId: 1 }, unique: true },
  {
    datastore: 'mongodb',
    collection: 'exportjob',
    name: 'brandId_1_portal_1_requestedByUserId_1_createdAt_-1_jobId_-1',
    keys: { brandId: 1, portal: 1, requestedByUserId: 1, createdAt: -1, jobId: -1 },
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
  {
    datastore: 'mongodb',
    collection: 'exportjob',
    name: 'status_1_cleanedAt_1_cleanupAfter_1',
    keys: { status: 1, cleanedAt: 1, cleanupAfter: 1 },
  },
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['exportjob'] },
  indexes: exportIndexes,
});
async function inspect(app: PersistenceOwner, mode: 'inspect' | 'ensure') {
  const url = postgresqlRepositoryUrl(app, 'exports');
  if (!url) return preflight[mode](app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const reports = await inspectPostgresqlModelIndexes(
    app,
    url,
    [{ collection: 'exportjob' }],
    exportIndexes.filter(index => index.unique)
  );
  if (mode === 'ensure') reports.forEach(requirePersistenceIndex);
  return reports;
}
export const inspectExportPersistence = (app: PersistenceOwner) => inspect(app, 'inspect');
export const ensureExportPersistenceIndexes = (app: PersistenceOwner) => inspect(app, 'ensure');
