import type { PersistenceOwner } from '../owner.js';
import { requirePersistenceIndex } from '../indexes.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { PersistenceError } from '../errors.js';
import { prismaCommand } from '../prisma/documents.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import {
  MongoAndExpr,
  MongoExprFilter,
  MongoAggOperator as Op,
  MongoAggFieldRef as Ref,
  MongoAggLiteral as Lit,
} from '@prisma/orm-mongo/query-ast';
import { prismaDatabase } from '../runtime.js';
import type { PersistenceIndex } from '../indexes.js';

import { persistenceIndexPreflight } from '../indexPreflight.js';

export const figshareIndexes: readonly PersistenceIndex[] = [
  {
    datastore: 'mongodb',
    collection: 'figsharesync',
    name: 'namespaceKey_1_articleKey_1',
    keys: { namespaceKey: 1, articleKey: 1 },
    unique: true,
    partialFilter: { namespaceKey: { $type: 'string' }, articleKey: { $type: 'string' } },
  },
  { datastore: 'mongodb', collection: 'figsharesync', name: 'brandId_1_oid_1', keys: { brandId: 1, oid: 1 } },
  {
    datastore: 'mongodb',
    collection: 'figshareadminpreview',
    name: 'expiresAt_1',
    keys: { expiresAt: 1 },
    expireAfterSeconds: 0,
    partialFilter: { state: 'ready' },
  },
  {
    datastore: 'mongodb',
    collection: 'figshareadminpreview',
    name: 'claimedAt_1',
    keys: { claimedAt: 1 },
    expireAfterSeconds: 86400,
    partialFilter: { state: 'applying' },
  },
  {
    datastore: 'mongodb',
    collection: 'figshareadminpreview',
    name: 'retainUntil_1',
    keys: { retainUntil: 1 },
    expireAfterSeconds: 0,
    partialFilter: { state: { $in: ['applied', 'rejected', 'cancelled', 'expired'] } },
  },

  {
    datastore: 'mongodb',
    collection: 'figsharesync',
    name: 'oid_1',
    keys: {
      oid: 1,
    },
    unique: true,
  },
  {
    datastore: 'mongodb',
    collection: 'figsharesync',
    name: 'namespace_1_articleId_1',
    keys: {
      namespace: 1,
      articleId: 1,
    },
    unique: true,
    partialFilter: {
      articleId: {
        $type: 'string',
      },
      namespace: {
        $type: 'string',
      },
    },
  },
  {
    datastore: 'mongodb',
    collection: 'figsharesync',
    name: 'nextActionAt_1_dispatchUntil_1',
    keys: {
      nextActionAt: 1,
      dispatchUntil: 1,
    },
  },
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['figsharesync', 'figshareadminpreview'] },
  indexes: figshareIndexes,
  audit: async (app, reports) => {
    // The qualified binding protocol stores scalar strings. Mongo partial
    // $type predicates also match arrays; refuse those shapes instead of
    // presenting an incorrect scalar duplicate audit or creating multikey DDL.
    const client = await prismaDatabase(app, 'mongodb');
    const multikey = await prismaCommand<{ total: number } | undefined>(
      client,
      client.query
        .from('figsharesync')
        .match(
          MongoAndExpr.of([
            prismaModelFilter({ articleId: { $type: 'string' }, namespace: { $type: 'string' } }),
            MongoExprFilter.of(
              Op.of(
                '$or',
                ['articleId', 'namespace'].map(field => Op.of('$eq', [Op.of('$type', Ref.of(field)), Lit.of('array')]))
              )
            ),
          ])
        )
        .limit(1)
        .count('total')
        .build()
    );
    if (multikey?.total)
      throw new PersistenceError(
        'model-mapping',
        'Figshare binding index contains unsupported array keys. Review the stored data and migrate institution extensions before startup; inventory the native values; npm run persistence:indexes -- --inspect never repairs them.'
      );

    // Partial-index grouping is outside model CRUD; audited Prisma raw duplicate inspection only.
    const partial = await prismaCommand<{ groups: number } | undefined>(
      client,
      client.raw
        .collection('figsharesync')
        .aggregate<{ groups: number }>([
          { $match: { articleId: { $type: 'string' }, namespace: { $type: 'string' } } },
          { $group: { _id: { namespace: '$namespace', articleId: '$articleId' }, count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $count: 'groups' },
        ])
        .build()
    );
    reports.find(report => report.name === 'namespace_1_articleId_1')!.duplicateKeyGroups = partial?.groups ?? 0;
  },
});
async function inspect(app: PersistenceOwner, mode: 'inspect' | 'ensure') {
  const url = postgresqlRepositoryUrl(app, 'figshare');
  if (!url) return preflight[mode](app);
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const reports = await inspectPostgresqlModelIndexes(
    app,
    url,
    ['figsharesync', 'figshareadminpreview'].map(collection => ({ collection })),
    figshareIndexes.filter(index => index.unique)
  );
  if (mode === 'ensure') reports.forEach(requirePersistenceIndex);
  return reports;
}
export const inspectFigsharePersistence = (app: PersistenceOwner) => inspect(app, 'inspect');
export async function ensureFigsharePersistenceIndexes(app: PersistenceOwner) {
  const reports = await inspect(app, 'ensure');
  // Canonicalise only in the explicit stopped-writer upgrade. Startup and inspect remain read-only.
  const { figsharePersistenceAdapter } = await import('./runtime.js');
  const repository = await figsharePersistenceAdapter(app);
  await repository.indexBindings();
  await repository.assertReady();
  return reports;
}
