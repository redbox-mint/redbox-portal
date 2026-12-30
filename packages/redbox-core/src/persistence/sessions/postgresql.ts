import type { SessionDocument, SessionRecords } from '../../http/fastify/session.js';
import type { PersistenceOwner } from '../owner.js';
import { postgresqlDatabase } from '../postgresqlRuntime.js';
import { persistenceOperation } from '../runtime.js';
import { safePersistenceFailure } from '../errors.js';

export function postgresqlSessionRecords(owner: PersistenceOwner, url: unknown): SessionRecords {
  const pool = postgresqlDatabase(owner, url);
  let nextCleanup = 0;
  return {
    async read(id, version, now) {
      const { rows } = await pool.query<Omit<SessionDocument, 'lastModified'> & { lastModified: Date | null }>(
        `SELECT _id, version, generation, expires, session, last_modified AS "lastModified"
           FROM redbox.session WHERE _id = $1 AND version = $2 AND expires > $3`,
        [id, version, now]
      );
      const [row] = rows;
      if (!row) return null;
      const { lastModified, ...document } = row;
      return { ...document, ...(lastModified ? { lastModified } : {}) };
    },
    async insert(document) {
      const { _id, version, generation, expires, session, lastModified } = document;
      await pool.query(
        `INSERT INTO redbox.session (_id, version, generation, expires, session, last_modified)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [_id, version, generation, expires, session, lastModified]
      );
      const now = Date.now();
      if (now < nextCleanup) return;
      nextCleanup = now + 60_000;
      // PostgreSQL has no TTL indexes. Keep opportunistic cleanup bounded and
      // leave the already-persisted session usable if cleanup fails.
      try {
        const { rowCount } = await pool.query(`
          WITH expired AS (
            SELECT _id FROM redbox.session WHERE expires <= now()
            ORDER BY expires LIMIT 1000 FOR UPDATE SKIP LOCKED
          )
          DELETE FROM redbox.session USING expired WHERE redbox.session._id = expired._id
        `);
        if (rowCount === 1000) nextCleanup = now;
      } catch {
        owner.log.warn('Could not remove expired PostgreSQL sessions.');
      }
    },
    async putRouteForm({ _id, version, generation, expires, session }) {
      const result = await pool.query(
        `INSERT INTO redbox.session (_id, version, generation, expires, session)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (_id) DO UPDATE SET expires = EXCLUDED.expires, session = EXCLUDED.session
         WHERE redbox.session.version = EXCLUDED.version AND redbox.session.generation = EXCLUDED.generation`,
        [_id, version, generation, expires, session]
      );
      if (result.rowCount !== 1) throw new Error('Could not persist route form.');
    },
    async patch(id, version, generation, values) {
      const result = await pool.query(
        `UPDATE redbox.session SET generation = COALESCE($4, generation), expires = COALESCE($5, expires),
                session = COALESCE($6, session), last_modified = COALESCE($7, last_modified)
          WHERE _id = $1 AND version = $2 AND generation = $3`,
        [id, version, generation, values.generation, values.expires, values.session, values.lastModified]
      );
      return result.rowCount === 1;
    },
    async destroy(id, version) {
      await pool.query('DELETE FROM redbox.session WHERE _id = $1 AND version = $2', [id, version]);
    },
  };
}

export async function preparePostgresqlSessionIndexes(
  owner: PersistenceOwner,
  url: unknown,
  mode: 'inspect' | 'ensure'
) {
  try {
    return await persistenceOperation(owner, async () => {
      const pool = postgresqlDatabase(owner, url);
      const inspect = () =>
        pool.query<{ compatible: boolean }>(`
        SELECT (i.indisvalid AND NOT i.indisunique AND i.indpred IS NULL
                AND i.indnkeyatts = 1 AND pg_get_indexdef(i.indexrelid, 1, true) = 'expires'
                AND a.amname = 'btree' AND EXISTS (
                  SELECT 1 FROM pg_catalog.pg_index primary_key
                   WHERE primary_key.indrelid = i.indrelid AND primary_key.indisprimary
                     AND primary_key.indisvalid AND primary_key.indnkeyatts = 1
                     AND pg_get_indexdef(primary_key.indexrelid, 1, true) = '_id'
                )) AS compatible
          FROM pg_catalog.pg_index i
          JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
          JOIN pg_catalog.pg_am a ON a.oid = c.relam
         WHERE i.indrelid = to_regclass('redbox.session')
           AND c.relname = 'session_expires_idx'
      `);
      let result = await inspect();
      if (!result.rows.length && mode === 'ensure') {
        await pool.query(`
          CREATE SCHEMA IF NOT EXISTS redbox;
          CREATE TABLE IF NOT EXISTS redbox.session (
            _id text PRIMARY KEY,
            version integer NOT NULL,
            generation text NOT NULL,
            expires timestamptz NOT NULL,
            session text NOT NULL,
            last_modified timestamptz
          );
          CREATE INDEX IF NOT EXISTS session_expires_idx ON redbox.session (expires)
        `);
        result = await inspect();
      }
      const [row] = result.rows;
      return [
        {
          collection: 'redbox.session',
          name: 'session_expires_idx',
          index:
            row === undefined ? ('missing' as const) : row.compatible ? ('ready' as const) : ('conflicting' as const),
        },
      ];
    });
  } catch (error) {
    throw safePersistenceFailure(error);
  }
}
