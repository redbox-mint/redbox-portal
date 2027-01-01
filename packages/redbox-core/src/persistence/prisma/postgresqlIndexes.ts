import type { PersistenceOwner } from '../owner.js';
import type { PersistenceIndexInspection } from '../indexes.js';
import { postgresqlDatabase } from '../postgresqlRuntime.js';
import { initializePersistence, persistenceOperation } from '../runtime.js';
import { PersistenceError, safePersistenceFailure } from '../errors.js';
import type { PostgresqlRepositoryGroup } from './postgresqlSelection.js';

export async function inspectPostgresqlModelIndexes(
  app: PersistenceOwner,
  url: string,
  models: readonly { collection: string; key?: string }[],
  unique: readonly { collection: string; name: string; keys: Record<string, number>; partialFilter?: unknown }[] = []
): Promise<PersistenceIndexInspection[]> {
  await initializePersistence(app);
  return persistenceOperation(app, async () => {
    try {
      const rows = await postgresqlDatabase(app, url).query<{
        model: string;
        primary_key: boolean;
        unique_keys: string[];
      }>(
        `SELECT t.relname AS model,
          bool_or(i.indisprimary AND a.attname = '_id') IS TRUE AS primary_key,
          array_agg(a.attname::text) FILTER (WHERE i.indisunique AND i.indnullsnotdistinct) AS unique_keys
         FROM pg_catalog.pg_class t
         JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_catalog.pg_index i ON i.indrelid = t.oid
           AND i.indisvalid AND i.indpred IS NULL AND i.indnkeyatts = 1
         LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
         WHERE n.nspname = 'redbox' AND t.relname = ANY($1) AND t.relkind IN ('r', 'p')
         GROUP BY t.relname`,
        [models.map(model => model.collection)]
      );
      const constraints = unique.length
        ? (
            await postgresqlDatabase(app, url).query<{
              collection: string;
              name: string;
              columns: string[];
              nulls_not_distinct: boolean;
              predicate: string | null;
            }>(
              `SELECT t.relname AS collection, idx.relname AS name, i.indnullsnotdistinct AS nulls_not_distinct,
              pg_get_expr(i.indpred, i.indrelid) AS predicate,
              ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS k(num, ord)
                JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.num
                WHERE k.ord <= i.indnkeyatts ORDER BY k.ord) AS columns
             FROM pg_index i
             JOIN pg_class t ON t.oid = i.indrelid
             JOIN pg_class idx ON idx.oid = i.indexrelid
             WHERE t.relnamespace = to_regnamespace('redbox') AND i.indisvalid AND i.indisunique
               AND t.relname = ANY($1)`,
              [unique.map(index => index.collection)]
            )
          ).rows
        : [];
      const primary: PersistenceIndexInspection[] = models.map(({ collection, key }) => {
        const table = rows.rows.find(row => row.model === collection);
        return {
          datastore: 'postgresql',
          collection: 'redbox.' + collection,
          name: key ?? '_id',
          index: !table
            ? 'missing'
            : table.primary_key && (!key || table.unique_keys?.includes(key))
              ? 'ready'
              : 'conflicting',
        };
      });
      return [
        ...primary,
        ...unique.map((index): PersistenceIndexInspection => {
          const name = index.collection + '_' + index.name;
          const expected = Object.keys(index.keys);
          const stored = constraints.find(row => row.collection === index.collection && row.name === name);
          const expectedPredicate = index.partialFilter
            ? '((' +
              expected.map(key => (/^[a-z_]+$/.test(key) ? key : '"' + key + '"') + ' IS NOT NULL').join(') AND (') +
              '))'
            : null;
          return {
            datastore: 'postgresql',
            collection: 'redbox.' + index.collection,
            name,
            index: !stored
              ? 'missing'
              : JSON.stringify(stored.columns) === JSON.stringify(expected) &&
                  stored.predicate === expectedPredicate &&
                  (expectedPredicate !== null || stored.nulls_not_distinct)
                ? 'ready'
                : 'conflicting',
          };
        }),
      ];
    } catch {
      throw new PersistenceError('index-inspection', 'Cannot inspect PostgreSQL model constraints.');
    }
  });
}

const tables = {
  cache: { table: 'redbox.cacheentry', name: 'cacheentry_name_key' },
  migration: { table: 'redbox.migration', name: 'migration_name_key' },
};

export async function inspectPostgresqlNameIndex(
  app: PersistenceOwner,
  url: string,
  group: Extract<PostgresqlRepositoryGroup, 'cache' | 'migration'>,
  ensure: boolean
): Promise<PersistenceIndexInspection> {
  const { table, name } = tables[group];
  try {
    await initializePersistence(app);
    return await persistenceOperation(app, async () => {
      const pool = postgresqlDatabase(app, url);
      const inspect = () =>
        pool.query<{ present: boolean; compatible: boolean | null }>(
          `SELECT target.oid IS NOT NULL AS present, CASE WHEN idx.oid IS NULL THEN NULL ELSE COALESCE((
           i.indisvalid AND i.indisunique AND i.indpred IS NULL AND i.indnkeyatts = 1
           AND pg_get_indexdef(i.indexrelid, 1, true) = 'name'
         ), false) END AS compatible
         FROM (SELECT to_regclass($1) AS oid) AS target
         LEFT JOIN pg_class idx ON idx.relname = $2 AND idx.relnamespace = to_regnamespace('redbox')
         LEFT JOIN pg_index i ON i.indexrelid = idx.oid AND i.indrelid = target.oid`,
          [table, name]
        );
      let [row] = (await inspect()).rows;
      if (ensure && !row?.present)
        throw new PersistenceError(
          'missing-table',
          'Initialize the PostgreSQL Prisma contract before preparing indexes.'
        );
      let duplicateKeyGroups = 0;
      if (row?.present && row.compatible !== true) {
        // Table and index identifiers come exclusively from the static declaration above.
        const result = await pool.query<{ count: string }>(
          `SELECT count(*) FROM (SELECT name FROM ${table} GROUP BY name HAVING count(*) > 1) duplicates`
        );
        duplicateKeyGroups = Number(result.rows[0]?.count ?? 0);
        if (ensure && !duplicateKeyGroups && row.compatible === null) {
          await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${table} (name)`);
          [row] = (await inspect()).rows;
        }
      }
      return {
        datastore: 'postgresql',
        collection: table,
        name,
        duplicateKeyGroups,
        index: row?.compatible === true ? 'ready' : row?.compatible === false ? 'conflicting' : 'missing',
      };
    });
  } catch (error) {
    throw safePersistenceFailure(error);
  }
}
