import { PostgresBackend, PostgresJobRepository } from '@agendajs/postgres-backend';
import type { JobParameters } from 'agenda';
import type { AgendaQueueOptions } from '../config/agendaQueue.config.js';
import { PersistenceError, safePersistenceFailure } from '../persistence/errors.js';
import { isPostgresqlUrl } from '../persistence/postgresqlConfiguration.js';

function postgresBackend(options: AgendaQueueOptions, ensureSchema: boolean, warn: (message: string) => void) {
  if (!isPostgresqlUrl(options.postgresUrl))
    throw new PersistenceError('configuration', 'Configure agendaQueue.options.postgresUrl for PostgreSQL jobs.');
  const url = new URL(options.postgresUrl);
  // The Agenda SDK quotes a bare identifier for its jobs table.
  url.searchParams.set('options', [url.searchParams.get('options'), '-c search_path=public'].filter(Boolean).join(' '));
  const backend = new PostgresBackend({
    poolConfig: {
      connectionString: url.href,
      connectionTimeoutMillis: options.connectionTimeoutMs ?? 30_000,
    },
    ensureSchema,
  });
  const { repository } = backend;
  if (!(repository instanceof PostgresJobRepository))
    throw new PersistenceError('configuration', 'The Agenda PostgreSQL repository is unavailable.');
  repository.getPool().on('error', () => warn('An idle Agenda PostgreSQL connection failed.'));
  return { backend, repository };
}

export async function prepareAgendaPostgresqlIndexes(options: AgendaQueueOptions, mode: 'inspect' | 'ensure') {
  const { backend, repository } = postgresBackend(options, mode === 'ensure', () => {});
  try {
    await repository.connect();
    const pool = repository.getPool();
    if (mode === 'ensure') {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.agenda_jobs_history (
          id uuid PRIMARY KEY,
          last_finished_at timestamptz NOT NULL,
          job jsonb NOT NULL
        );
        CREATE INDEX IF NOT EXISTS agenda_jobs_history_finished_idx
          ON public.agenda_jobs_history (last_finished_at);
        CREATE UNIQUE INDEX IF NOT EXISTS agenda_pending_delivery
          ON public.agenda_jobs (name, (data->>'deliveryKey'))
          WHERE next_run_at IS NOT NULL AND jsonb_typeof(data->'deliveryKey') = 'string'
      `);
    }
    const indexes = await pool.query<{ name: string; compatible: boolean }>(`
      SELECT c.relname AS name, (i.indisvalid AND (
        c.relname <> 'agenda_jobs_single_job_idx' OR (
          i.indisunique AND i.indnkeyatts = 1 AND pg_get_indexdef(i.indexrelid, 1, true) = 'name'
          AND pg_get_expr(i.indpred, i.indrelid) = '((type)::text = ''single''::text)'
        )
      ) AND (c.relname <> 'agenda_pending_delivery' OR (
          i.indrelid = to_regclass('public.agenda_jobs') AND i.indisunique AND i.indnkeyatts = 2
          AND pg_get_indexdef(i.indexrelid, 1, true) = 'name'
          AND pg_get_indexdef(i.indexrelid, 2, true) = '(data ->> ''deliveryKey''::text)'
          AND pg_get_expr(i.indpred, i.indrelid) =
            '((next_run_at IS NOT NULL) AND (jsonb_typeof((data -> ''deliveryKey''::text)) = ''string''::text))'
      ))) AS compatible
        FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
       WHERE i.indrelid IN (
         to_regclass('public.agenda_jobs'), to_regclass('public.agenda_jobs_history')
       )
    `);
    const existing = new Map(indexes.rows.map(row => [row.name, row.compatible]));
    return [
      'agenda_jobs_find_and_lock_idx',
      'agenda_jobs_single_job_idx',
      'agenda_jobs_locked_at_idx',
      'agenda_jobs_next_run_at_idx',
      'agenda_jobs_history_finished_idx',
      'agenda_pending_delivery',
    ].map(name => ({
      collection: name === 'agenda_jobs_history_finished_idx' ? 'agenda_jobs_history' : 'agenda_jobs',
      name,
      index: !existing.has(name)
        ? ('missing' as const)
        : existing.get(name)
          ? ('ready' as const)
          : ('conflicting' as const),
    }));
  } catch (error) {
    throw safePersistenceFailure(error);
  } finally {
    await backend.disconnect();
  }
}

/** Agenda 6.2.6 acquires with an owner but writes and unlocks by ID alone. */
export function createPostgresqlAgenda(options: AgendaQueueOptions, warn: (message: string) => void = () => {}) {
  const { backend, repository } = postgresBackend(options, false, warn);
  const connect = backend.connect.bind(backend);
  backend.connect = async () => {
    try {
      await connect();
    } catch (error) {
      throw safePersistenceFailure(error);
    }
  };
  const disconnect = backend.disconnect.bind(backend);
  const close = async () => {
    await backend.notificationChannel?.disconnect();
    await disconnect();
  };
  let closing: Promise<void> | undefined;
  backend.disconnect = () =>
    (closing ??= close().catch(error => {
      closing = undefined;
      throw error;
    }));
  const pool = () => repository.getPool();
  const lostClaim = () =>
    Object.assign(new Error('AgendaQueue PostgreSQL claim is no longer owned.'), {
      name: 'AgendaClaimLostError',
    });
  const saveJob = repository.saveJob.bind(repository);
  repository.saveJobState = async (claim, saveOptions) => {
    const result = await pool().query(
      `UPDATE public.agenda_jobs
          SET locked_at = $4, next_run_at = $5, last_run_at = $6, progress = $7,
              fail_reason = $8, fail_count = $9, failed_at = $10, last_finished_at = $11
        WHERE id = $1 AND name = $2 AND last_modified_by = $3 AND locked_at IS NOT NULL`,
      [
        String(claim._id),
        claim.name,
        saveOptions?.lastModifiedBy,
        claim.lockedAt,
        claim.nextRunAt,
        claim.lastRunAt,
        claim.progress,
        claim.failReason,
        claim.failCount,
        claim.failedAt,
        claim.lastFinishedAt,
      ]
    );
    if (result.rowCount !== 1) throw lostClaim();
  };
  repository.saveJob = async (claim, saveOptions) => {
    const owner = saveOptions?.lastModifiedBy;
    if (!owner?.startsWith('redbox-claim-')) {
      if (claim.lastModifiedBy?.startsWith('redbox-claim-')) throw lostClaim();
      return saveJob(claim, saveOptions);
    }
    const result = await pool().query<{ next_run_at: Date | null; debounce_started_at: Date | null }>(
      `UPDATE public.agenda_jobs
          SET priority = $4, next_run_at = $5, type = $6, repeat_timezone = $7,
              repeat_interval = $8, data = $9, repeat_at = $10, disabled = $11,
              fork = $12, start_date = $13, end_date = $14, skip_days = $15
        WHERE id = $1 AND name = $2 AND last_modified_by = $3 AND locked_at IS NOT NULL
        RETURNING next_run_at, debounce_started_at`,
      [
        String(claim._id),
        claim.name,
        owner,
        claim.priority ?? 0,
        claim.nextRunAt,
        claim.type ?? 'normal',
        claim.repeatTimezone,
        claim.repeatInterval,
        JSON.stringify(claim.data ?? {}),
        claim.repeatAt,
        claim.disabled ?? false,
        claim.fork ?? false,
        claim.startDate,
        claim.endDate,
        claim.skipDays === undefined ? null : JSON.stringify(claim.skipDays),
      ]
    );
    const [row] = result.rows;
    if (!row) throw lostClaim();
    return { ...claim, nextRunAt: row.next_run_at, debounceStartedAt: row.debounce_started_at ?? undefined };
  };
  return {
    backend,
    repository,
    async release(claim: JobParameters) {
      await pool().query(
        `UPDATE public.agenda_jobs SET next_run_at = COALESCE(next_run_at, now()), locked_at = NULL
          WHERE id = $1 AND name = $2 AND last_modified_by = $3 AND locked_at IS NOT NULL`,
        [String(claim._id), claim.name, claim.lastModifiedBy]
      );
    },
    async scheduleUnique(name: string, nextRunAt: Date, data: unknown, priority: number) {
      // Conflict resolution changes only the date, never the payload or an active lock.
      await pool().query(
        `INSERT INTO public.agenda_jobs (name, next_run_at, data, priority) VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (name, (data->>'deliveryKey'))
           WHERE next_run_at IS NOT NULL AND jsonb_typeof(data->'deliveryKey') = 'string'
         DO UPDATE SET next_run_at = LEAST(agenda_jobs.next_run_at, EXCLUDED.next_run_at)`,
        [name, nextRunAt, JSON.stringify(data), priority]
      );
    },
    async archive(historyCutoff: Date) {
      await pool().query(`
        WITH completed AS (
          DELETE FROM public.agenda_jobs
           WHERE next_run_at IS NULL AND locked_at IS NULL AND disabled IS NOT TRUE AND last_finished_at IS NOT NULL
           RETURNING *
        )
        INSERT INTO public.agenda_jobs_history (id, last_finished_at, job)
        SELECT id, last_finished_at, to_jsonb(completed) FROM completed
        ON CONFLICT (id) DO UPDATE SET last_finished_at = EXCLUDED.last_finished_at, job = EXCLUDED.job
      `);
      await pool().query('DELETE FROM public.agenda_jobs_history WHERE last_finished_at < $1', [historyCutoff]);
    },
  };
}
