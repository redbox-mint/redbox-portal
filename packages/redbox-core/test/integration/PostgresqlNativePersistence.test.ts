import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ApplicationRuntime } from '../../src/application/index.js';
import { loadPortalConfiguration } from '../../src/configuration/portal.js';
import { FastifyHost } from '../../src/http/fastify/FastifyHost.js';
import { prepareNativeSessions } from '../../src/http/fastify/session.js';
import { cleanupPersistence, initializePersistence, persistenceStatus } from '../../src/persistence/runtime.js';
import { prepareSessionIndexes } from '../../src/persistence/sessions/indexes.js';
import { AgendaQueue } from '../../src/queues/AgendaQueue.js';
import { createPostgresqlAgenda, prepareAgendaPostgresqlIndexes } from '../../src/queues/postgresql.js';

const postgresUrl = process.env.REDBOX_POSTGRESQL_TEST_URL;
const log = { warn() {}, verbose() {}, error() {}, info() {} };

describe('PostgreSQL sessions and Agenda', function () {
  this.timeout(15_000);

  before(function () {
    if (!postgresUrl) this.skip();
    assert.equal(new URL(postgresUrl!).pathname, '/redbox_postgresql_test');
  });

  it('loads independent session and Agenda PostgreSQL settings from the environment', async () => {
    const config = await loadPortalConfiguration({
      env: {
        REDBOX_SESSION_SECRET: 'long-enough-postgresql-session-test-secret',
        REDBOX_SESSION_ADAPTER: 'postgresql',
        REDBOX_SESSION_POSTGRESQL_URL: postgresUrl,
        REDBOX_AGENDA_BACKEND: 'postgresql',
        REDBOX_AGENDA_POSTGRESQL_URL: postgresUrl,
      },
    });
    assert.equal(config.redboxSession.adapter, 'postgresql');
    assert.equal(config.redboxSession.postgresUrl, postgresUrl);
    assert.equal(config.agendaQueue.options.backend, 'postgresql');
    assert.equal(config.agendaQueue.options.postgresUrl, postgresUrl);
  });

  it('persists Fastify sessions across host restarts and revokes a destroyed session', async () => {
    const firstOwner = { config: {}, log };
    const session = {
      adapter: 'postgresql' as const,
      postgresUrl: postgresUrl!,
      secret: 'long-enough-postgresql-session-test-secret',
      cookie: { secure: false },
    };
    const host = (owner: typeof firstOwner) =>
      new FastifyHost(new ApplicationRuntime(owner), {
        hostname: '127.0.0.1',
        port: 0,
        owner,
        prepare: async app => {
          await prepareNativeSessions(app, owner, session);
          app.get('/write', async req => {
            req.session.set('value', 'persisted');
            return { ok: true };
          });
          app.get('/read', async req => ({ value: req.session.get('value') ?? null }));
          app.get('/destroy', async req => {
            await req.session.destroy();
            return { ok: true };
          });
        },
      });
    const first = host(firstOwner);
    const second = host({ config: {}, log });
    try {
      await initializePersistence(firstOwner);
      assert((await prepareSessionIndexes(firstOwner, session, 'ensure')).every(index => index.index === 'ready'));
      await first.initialize();
      await first.activate();
      const response = await fetch(`http://127.0.0.1:${first.address()!.port}/write`);
      assert.equal(response.status, 200);
      const cookie = response.headers.get('set-cookie')!.split(';', 1)[0];
      assert(cookie);
      assert.equal(persistenceStatus(firstOwner).pools, 0);
      await first.stop();
      await second.initialize();
      await second.activate();
      const send = (path: string) =>
        fetch(`http://127.0.0.1:${second.address()!.port}${path}`, { headers: { cookie } });
      assert.deepEqual(await (await send('/read')).json(), { value: 'persisted' });
      assert.equal((await send('/destroy')).status, 200);
      assert.deepEqual(await (await send('/read')).json(), { value: null });
    } finally {
      await second.stop();
      await first.stop();
    }
  });

  it('runs and archives jobs through the PostgreSQL-backed queue', async () => {
    const options = {
      backend: 'postgresql' as const,
      postgresUrl: postgresUrl!,
      processEvery: '0.1 seconds',
      defaultLockLifetime: 1000,
    };
    assert((await prepareAgendaPostgresqlIndexes(options, 'ensure')).every(index => index.index === 'ready'));
    const owner = { config: {}, log };
    const processed = Promise.withResolvers<unknown>();
    const name = 'postgres-job-' + randomUUID();
    const queue = new AgendaQueue({
      owner,
      config: { options, jobs: { [name]: { fnName: 'run' } } },
      log,
      handler: () => async job => {
        assert.deepEqual(job.attrs.data, { value: 42 });
        processed.resolve(job.attrs._id);
      },
    });
    const agenda = createPostgresqlAgenda(options);
    const { backend, repository } = agenda;
    await initializePersistence(owner);
    try {
      await backend.connect();
      await queue.initialize();
      await queue.activate();
      const job = await queue.now(name, { value: 42 });
      assert.equal(await processed.promise, job.attrs._id);
      await queue.close();
      await agenda.archive(new Date(0));
      const archived = await repository
        .getPool()
        .query('SELECT job FROM public.agenda_jobs_history WHERE id = $1', [job.attrs._id]);
      assert.equal(archived.rows[0]?.job?.name, name);
    } finally {
      await queue.close();
      await backend.disconnect();
      await cleanupPersistence(owner);
    }
  });

  it('coalesces concurrent PostgreSQL deliveries while permitting a successor after start', async () => {
    const options = { backend: 'postgresql' as const, postgresUrl: postgresUrl! };
    assert((await prepareAgendaPostgresqlIndexes(options, 'ensure')).every(index => index.index === 'ready'));
    const owner = { config: {}, log };
    const name = 'pending-' + randomUUID();
    const queue = new AgendaQueue({
      owner,
      config: { options, jobs: { [name]: { fnName: 'sync' } } },
      log,
      handler: () => async () => {},
    });
    const { backend, repository } = createPostgresqlAgenda(options);
    await initializePersistence(owner);
    try {
      await backend.connect();
      await queue.initialize();
      await queue.activate();
      const pool = repository.getPool();
      const pending = async () =>
        (
          await pool.query(
            'SELECT data, next_run_at FROM public.agenda_jobs WHERE name=$1 AND next_run_at IS NOT NULL',
            [name]
          )
        ).rows;
      const deadline = Date.now() + 60000;
      const request = (i: number) =>
        queue.scheduleUnique(name, new Date(deadline + i * 1000), { generation: i }, 'one');
      await Promise.all(Array.from({ length: 12 }, (_, i) => request(i)));
      const first = await pending();
      assert.equal(first.length, 1);
      assert.equal(first[0].next_run_at.getTime(), deadline);
      await request(-1);
      await request(3);
      const updated = await pending();
      assert.deepEqual(updated[0].data, first[0].data);
      assert.equal(updated[0].next_run_at.getTime(), deadline - 1000);
      await pool.query('UPDATE public.agenda_jobs SET next_run_at=NULL WHERE name=$1', [name]);
      await request(4);
      const successor = await pending();
      assert.equal(successor.length, 1);
      assert.equal(successor[0].data.generation, 4);
    } finally {
      await queue.close();
      await backend.disconnect();
      await cleanupPersistence(owner);
    }
  });

  it('fences final saves and releases after a newer worker acquires an expired claim', async () => {
    const options = { postgresUrl: postgresUrl! };
    assert((await prepareAgendaPostgresqlIndexes(options, 'ensure')).every(index => index.index === 'ready'));
    const agenda = createPostgresqlAgenda(options);
    const { backend, repository } = agenda;
    try {
      await backend.connect();
      const now = new Date();
      const job = await repository.saveJob(
        { name: 'postgres-claim-' + randomUUID(), nextRunAt: now, type: 'normal', priority: 0, data: {} },
        undefined
      );
      const expired = new Date(now.getTime() - 10_000);
      const first = await repository.getNextJobToRun(job.name, now, expired, expired, { lastModifiedBy: 'first' });
      const second = await repository.getNextJobToRun(job.name, now, now, now, { lastModifiedBy: 'second' });
      assert(first && second);
      await assert.rejects(repository.saveJobState(first, { lastModifiedBy: 'first' }), {
        name: 'AgendaClaimLostError',
      });
      await agenda.release(first);
      assert.equal((await repository.getJobById(String(job._id)))?.lastModifiedBy, 'second');
      assert((await repository.getJobById(String(job._id)))?.lockedAt);
      await agenda.release(second);
      assert.equal((await repository.getJobById(String(job._id)))?.lockedAt, undefined);
      await repository.removeJobs({ name: job.name });
    } finally {
      await backend.disconnect();
    }
  });
});
