import type { PersistenceOwner } from '../owner.js';
import { persistenceCollections, persistenceCollectionIndexes } from '../prisma/catalog.js';
import { persistenceOperation } from '../runtime.js';
import type { PersistenceIndexInspection } from '../indexes.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { identityFields } from './fields.js';

/** No new unique indexes or collation policy. Catalog inspection preserves every existing index unchanged. */
export async function inspectIdentityPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const url = postgresqlRepositoryUrl(app, 'identity');
  if (url) {
    const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
    return inspectPostgresqlModelIndexes(
      app,
      url,
      [...Object.keys(identityFields), 'role_users__user_roles'].map(collection => ({ collection }))
    );
  }
  return persistenceOperation(app, async () => {
    const collections = await persistenceCollections(app);
    const reports: PersistenceIndexInspection[] = [];
    for (const collection of [...Object.keys(identityFields), 'role_users__user_roles']) {
      // Empty new databases need no DDL: first model insert creates the normal ObjectId index.
      const exists = collections.some(row => row.name === collection);
      const indexes = exists ? await persistenceCollectionIndexes(app, 'mongodb', collection) : [];
      reports.push({
        datastore: 'mongodb',
        collection,
        name: '_id_',
        index: !exists || indexes.some(index => index.name === '_id_' && index.key._id === 1) ? 'ready' : 'conflicting',
      });
    }
    return reports;
  });
}
export const ensureIdentityPersistenceIndexes = inspectIdentityPersistence;
