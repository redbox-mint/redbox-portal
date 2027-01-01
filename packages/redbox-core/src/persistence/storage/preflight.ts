import { persistenceIndexPreflight } from '../indexPreflight.js';
import type { PersistenceIndex } from '../indexes.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { requirePersistenceIndex } from '../indexes.js';

export const attachmentIndexes: readonly PersistenceIndex[] = [
  { datastore: 'mongodb', collection: 'counter', name: 'name_1', keys: { name: 1 }, unique: true },
  {
    datastore: 'mongodb',
    collection: 'attachmentmetadata',
    name: 'storageKey_1',
    keys: { storageKey: 1 },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'attachmentmetadata',
    name: 'oid_1_fileId_1',
    keys: { oid: 1, fileId: 1 },
    unique: true,
  },
  { datastore: 'mongodb', collection: 'attachmentmetadata', name: 'oid_1', keys: { oid: 1 } },
  {
    datastore: 'mongodb',
    collection: 'attachmentaccessaudit',
    name: 'oid_1_accessedAt_-1',
    keys: { oid: 1, accessedAt: -1 },
  },
  {
    datastore: 'mongodb',
    collection: 'attachmentaccessaudit',
    name: 'storageKey_1_accessedAt_-1',
    keys: { storageKey: 1, accessedAt: -1 },
  },
  {
    datastore: 'mongodb',
    collection: 'attachmentaccessaudit',
    name: 'action_1_accessedAt_-1',
    keys: { action: 1, accessedAt: -1 },
  },
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['attachmentmetadata', 'attachmentaccessaudit', 'counter'] },
  indexes: attachmentIndexes,
});
const attachmentsOnly = persistenceIndexPreflight({
  collections: { mongodb: ['attachmentmetadata', 'attachmentaccessaudit'] },
  indexes: attachmentIndexes.filter(index => index.collection !== 'counter'),
});
const counterOnly = persistenceIndexPreflight({
  collections: { mongodb: ['counter'] },
  indexes: attachmentIndexes.filter(index => index.collection === 'counter'),
});

async function inspectStorage(app: PersistenceOwner, mode: 'inspect' | 'ensure') {
  const counterUrl = postgresqlRepositoryUrl(app, 'counter');
  const attachmentUrl = postgresqlRepositoryUrl(app, 'attachment');
  if (!counterUrl && !attachmentUrl) return preflight[mode](app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const counter = counterUrl
    ? await inspectPostgresqlModelIndexes(app, counterUrl, [{ collection: 'counter', key: 'name' }])
    : await counterOnly[mode](app);
  const attachments = attachmentUrl
    ? await inspectPostgresqlModelIndexes(
        app,
        attachmentUrl,
        [{ collection: 'attachmentmetadata' }, { collection: 'attachmentaccessaudit' }],
        attachmentIndexes.filter(index => index.unique && index.collection === 'attachmentmetadata')
      )
    : await attachmentsOnly[mode](app);
  const reports = [...counter, ...attachments];
  if (mode === 'ensure') reports.forEach(requirePersistenceIndex);
  return reports;
}
export const inspectStoragePersistence = (app: PersistenceOwner) => inspectStorage(app, 'inspect');
export const ensureStoragePersistenceIndexes = (app: PersistenceOwner) => inspectStorage(app, 'ensure');
