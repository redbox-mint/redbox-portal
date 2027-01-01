import { persistenceIndexPreflight } from '../indexPreflight.js';
import { requirePersistenceIndex, type PersistenceIndex } from '../indexes.js';
import { configurationFields } from './physical.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';

export const configurationIndexes: readonly PersistenceIndex[] = [
  {
    datastore: 'mongodb',
    collection: 'dashboardconfiguration',
    name: 'branding_1',
    keys: { branding: 1 },
    unique: true,
  },
  { datastore: 'mongodb', collection: 'i18nbundle', name: 'i18nbundle_uid_unique', keys: { uid: 1 }, unique: true },
  {
    datastore: 'mongodb',
    collection: 'i18ntranslation',
    name: 'i18ntranslation_uid_unique',
    keys: { uid: 1 },
    unique: true,
  },
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: Object.keys(configurationFields) },
  indexes: configurationIndexes,
});
export async function inspectConfigurationPersistence(app: PersistenceOwner) {
  const url = postgresqlRepositoryUrl(app, 'configuration');
  if (!url) return preflight.inspect(app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  return inspectPostgresqlModelIndexes(app, url, [
    { collection: 'appconfig' },
    { collection: 'appconfigsecretlocks' },
    { collection: 'dashboardconfiguration', key: 'branding' },
    { collection: 'i18nbundle', key: 'uid' },
    { collection: 'i18ntranslation', key: 'uid' },
  ]);
}

export async function ensureConfigurationPersistenceIndexes(app: PersistenceOwner) {
  if (!postgresqlRepositoryUrl(app, 'configuration')) return preflight.ensure(app);
  const reports = await inspectConfigurationPersistence(app);
  reports.forEach(requirePersistenceIndex);
  return reports;
}
