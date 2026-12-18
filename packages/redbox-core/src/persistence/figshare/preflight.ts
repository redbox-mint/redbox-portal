import { bindingDuplicate, blockedBinding, conflictMessage, unindexed, usable } from './bindings';
import { bindingKeys } from '../../services/figshare-v2/binding-identity';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel';
import { PersistenceError } from '../errors';
import { prismaCommand } from '../prisma/documents';
import { prismaModelFilter } from '../prisma/modelFilter';
import {
  MongoAndExpr,
  MongoExprFilter,
  MongoAggOperator as Op,
  MongoAggFieldRef as Ref,
  MongoAggLiteral as Lit,
} from '@prisma/orm-mongo/query-ast';
import { mongoDatabase, persistenceOperation, prismaDatabase } from '../runtime';
import type { PersistenceOwner } from '../owner';
import type { PersistenceIndex } from '../indexes';

import { persistenceIndexPreflight } from '../indexPreflight';

export const figshareIndexes: readonly PersistenceIndex[] = [
  {
    datastore: 'mongodb',
    collection: 'figsharesync',
    name: 'brandId_1_binding.articleId_1_oid_1',
    keys: { brandId: 1, 'binding.articleId': 1, oid: 1 },
    partialFilter: { 'binding.articleId': { $exists: true } },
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
  {
    datastore: 'mongodb',
    collection: 'figsharesync',
    name: 'namespaceKey_1_articleKey_1',
    keys: { namespaceKey: 1, articleKey: 1 },
    unique: true,
    partialFilter: { namespaceKey: { $type: 'string' }, articleKey: { $type: 'string' } },
  },
  {
    datastore: 'mongodb',
    collection: 'figsharesync',
    name: 'oid_1_namespaceKey_1',
    keys: { oid: 1, namespaceKey: 1 },
    partialFilter: unindexed,
  },
];
const preflight = persistenceIndexPreflight({
  collections: { mongodb: ['figsharesync'] },
  indexes: figshareIndexes,
  audit: async (app, reports) => {
    // The qualified binding protocol stores scalar strings. Mongo partial
    // $type predicates also match arrays; refuse those shapes instead of
    // presenting an incorrect scalar duplicate audit or creating multikey DDL.
    const client = await prismaDatabase(app, 'mongodb');
    for (const [namespace, articleId, name] of [
      ['namespace', 'articleId', 'namespace_1_articleId_1'],
      ['namespaceKey', 'articleKey', 'namespaceKey_1_articleKey_1'],
    ]) {
      const multikey = await prismaCommand<{ total: number } | undefined>(
        client,
        client.query
          .from('figsharesync')
          .match(
            MongoAndExpr.of([
              prismaModelFilter({ [articleId]: { $type: 'string' }, [namespace]: { $type: 'string' } }),
              MongoExprFilter.of(
                Op.of(
                  '$or',
                  [articleId, namespace].map(field => Op.of('$eq', [Op.of('$type', Ref.of(field)), Lit.of('array')]))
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
            { $match: { [articleId]: { $type: 'string' }, [namespace]: { $type: 'string' } } },
            { $group: { _id: { namespace: '$' + namespace, articleId: '$' + articleId }, count: { $sum: 1 } } },
            { $match: { count: { $gt: 1 } } },
            { $count: 'groups' },
          ])
          .build()
      );
      reports.find(report => report.name === name)!.duplicateKeyGroups = partial?.groups ?? 0;
    }
  },
});

function reportBindingConflict(log: PersistenceOwner['log']) {
  if ('error' in log && typeof log.error === 'function') log.error(conflictMessage);
  else log.warn(conflictMessage);
}

// Maintenance runs with writers paused. The driver must retain historical BSON numeric types.
async function indexExistingBindings(app: PersistenceOwner, inspectOnly: boolean) {
  const collection = (await mongoDatabase(app, 'mongodb')).collection<FigshareSyncModel>('figsharesync');
  try {
    const cursor = collection.find(unindexed, {
      projection: { oid: 1, revision: 1, namespace: 1, articleId: 1, 'binding.namespace': 1, 'binding.articleId': 1 },
      promoteLongs: false,
      hint: { oid: 1, namespaceKey: 1 },
    });
    for await (const row of cursor) {
      const keys = bindingKeys(row);
      const filter = { ...unindexed, _id: row._id, revision: row.revision };
      if (!keys.namespaceKey && !keys.bindingConflict) continue;
      if (inspectOnly) return true;
      try {
        const fields = keys.bindingConflict ? { ...keys, ...blockedBinding() } : keys;
        const result = await collection.updateOne(filter, { $set: fields, $inc: { revision: 1 } });
        if (result.modifiedCount && keys.bindingConflict) reportBindingConflict(app.log);
      } catch (error) {
        if (!bindingDuplicate(error) || !keys.namespaceKey || !keys.articleKey) throw error;
        // Keep the incumbent key reserved. Neither historical binding may run until reconciled.
        const { namespaceKey, articleKey } = keys;
        const block = { $set: { namespaceKey, ...blockedBinding(true) }, $inc: { revision: 1 } };
        await collection.updateOne({ namespaceKey, articleKey, ...usable }, block);
        await collection.updateOne(filter, block);
        reportBindingConflict(app.log);
      }
    }
    return false;
  } catch {
    throw new PersistenceError(
      'figshare-maintenance',
      'Cannot verify Figshare binding keys. Inspect stored bindings before retrying maintenance.'
    );
  }
}

export async function inspectFigsharePersistence(app: PersistenceOwner) {
  const reports = await preflight.inspect(app);
  const pending = reports.find(report => report.name === 'oid_1_namespaceKey_1')!;
  if (pending.index === 'ready' && (await persistenceOperation(app, () => indexExistingBindings(app, true)))) {
    // Index creation can finish before the binding backfill. Keep startup blocked,
    // but let deployment ensure resume work that needs no index conflict resolution.
    pending.index = 'missing';
  }
  return reports;
}

export async function ensureFigsharePersistenceIndexes(app: PersistenceOwner) {
  const reports = await preflight.ensure(app);
  await persistenceOperation(app, () => indexExistingBindings(app, false));
  if (await persistenceOperation(app, () => indexExistingBindings(app, true)))
    throw new PersistenceError(
      'figshare-maintenance',
      'Figshare bindings changed during maintenance. Stop writers and inspect again.'
    );
  return reports;
}
