import type { PersistenceOwner } from '../owner.js';
import type { PersistenceIndexInspection } from '../indexes.js';
import { postgresqlDatabase, postgresqlPrismaDatabase } from '../postgresqlRuntime.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';
import { persistenceOperation } from '../runtime.js';
import { PersistenceError } from '../errors.js';
import { postgresqlRecordDocuments } from './PostgresqlRecordDocuments.js';
import { INITIAL_RECORD_REVISION } from '../../RecordStorageConcurrency.js';
import { postgresqlAffectedRows } from '@researchdatabox/redbox-prisma-postgres';

const tables = ['record', 'deletedrecord', 'recordidentity'] as const;

export async function inspectPostgresqlRecords(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const url = postgresqlRepositoryUrl(app, 'record');
  if (!url) return [];
  const { inspectPostgresqlModelIndexes } = await import('../prisma/postgresqlIndexes.js');
  const jobs = await inspectPostgresqlModelIndexes(
    app,
    url,
    [{ collection: 'recordrenditionjob' }],
    [{ collection: 'recordrenditionjob', name: 'scope_key', keys: { brandId: 1, oid: 1, rendition: 1, revision: 1 } }]
  );
  return persistenceOperation(app, async () => {
    const pool = postgresqlDatabase(app, url);
    try {
      const relations = await pool.query<{
        table_name: string;
        primary_key: boolean;
        oid_unique: boolean;
        oid_foreign_key: boolean;
      }>(
        `SELECT t.relname AS table_name,
          bool_or(i.indisprimary AND a.attname = '_id') IS TRUE AS primary_key,
          bool_or(i.indisunique AND a.attname = 'redboxOid' AND a.attnotnull) IS TRUE AS oid_unique,
          EXISTS (
            SELECT FROM pg_catalog.pg_constraint fk
            JOIN pg_catalog.pg_attribute source ON source.attrelid = t.oid AND source.attname = 'redboxOid'
            JOIN pg_catalog.pg_attribute target ON target.attrelid = fk.confrelid AND target.attname = 'redboxOid'
            WHERE fk.conrelid = t.oid AND fk.confrelid = to_regclass('redbox.recordidentity')
              AND fk.contype = 'f' AND fk.convalidated
              AND fk.conkey = ARRAY[source.attnum] AND fk.confkey = ARRAY[target.attnum]
              AND fk.confdeltype = 'r' AND fk.confupdtype = 'r'
          ) AS oid_foreign_key
         FROM pg_catalog.pg_class t
         JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_catalog.pg_index i ON i.indrelid = t.oid
           AND i.indisvalid AND i.indpred IS NULL AND i.indnkeyatts = 1
         LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
         WHERE n.nspname = 'redbox' AND t.relname = ANY($1)
         GROUP BY t.oid, t.relname`,
        [[...tables]]
      );
      return jobs.concat(
        tables.flatMap(table => {
          const relation = relations.rows.find(row => row.table_name === table);
          return [
            { key: '_id', ready: relation?.primary_key },
            { key: 'redboxOid', ready: relation?.oid_unique },
            ...(table === 'recordidentity' ? [] : [{ key: 'redboxOid foreign key', ready: relation?.oid_foreign_key }]),
          ].map(({ key, ready }): PersistenceIndexInspection => ({
            datastore: 'postgresql',
            collection: 'redbox.' + table,
            name: key,
            index: ready ? 'ready' : relation ? 'conflicting' : 'missing',
          }));
        })
      );
    } catch {
      throw new PersistenceError('index-inspection', 'Cannot inspect PostgreSQL record constraints.');
    }
  });
}

export async function postgresqlRecords(app: PersistenceOwner) {
  const url = postgresqlRepositoryUrl(app, 'record');
  if (!url) return;
  const client = await postgresqlPrismaDatabase(app, url);
  return {
    active: postgresqlRecordDocuments(client, 'record'),
    deleted: postgresqlRecordDocuments(client, 'deletedrecord'),
    identity: postgresqlRecordDocuments(client, 'recordidentity'),
  };
}

export function postgresqlRecordRevisionBatches(app: PersistenceOwner, url: string) {
  return async (kind: 'active' | 'tombstone', batchSize: number) => {
    const tombstone = kind === 'tombstone';
    const table = tombstone ? 'redbox.deletedrecord' : 'redbox.record';
    const predicate = tombstone ? 'revision IS NULL OR "lifecycleState" IS NULL' : 'revision IS NULL';
    const tombstonePatch = tombstone ? ', "lifecycleState" = COALESCE(r."lifecycleState", \'deleted\')' : '';
    const client = await postgresqlPrismaDatabase(app, url);
    let updated = 0,
      batches = 0;
    for (;;) {
      const count = await postgresqlAffectedRows(
        client,
        'WITH pending AS (SELECT _id FROM ' +
          table +
          ' WHERE ' +
          predicate +
          ' ORDER BY _id LIMIT $1 FOR UPDATE) ' +
          'UPDATE ' +
          table +
          ' r SET revision = COALESCE(r.revision, $2)' +
          tombstonePatch +
          ' FROM pending WHERE r._id = pending._id',
        [batchSize, INITIAL_RECORD_REVISION]
      );
      if (!count) return { updated, batches };
      updated += count;
      batches++;
    }
  };
}
