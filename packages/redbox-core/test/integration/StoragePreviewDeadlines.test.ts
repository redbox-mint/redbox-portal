import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cleanupPersistence } from '../../src/persistence/runtime.js';
import { postgresqlDatabase } from '../../src/persistence/postgresqlRuntime.js';
import { executeNamedQuery } from '../../src/persistence/reference/NamedQueryExecution.js';
import { postgresqlRecords } from '../../src/persistence/storage/postgresqlRecords.js';
import { initializeStoragePersistence } from '../../src/persistence/storage/runtime.js';

const url = process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL;
describe('PostgreSQL record preview deadlines', function () {
  this.timeout(15000);
  const app = {
    config: { datastores: { postgresql: { url, groups: ['record', 'counter', 'attachment'] } } },
    log: { warn() {} },
  };
  const tenant = randomUUID();
  const request = { target: 'record', tenant, expression: {}, start: 0, rows: 1, select: ['redboxOid'] };

  before(async function () {
    if (!url) this.skip();
    assert.equal(new URL(url).pathname, '/redbox_prisma_test');
    await initializeStoragePersistence(app);
  });
  after(async () => cleanupPersistence(app));

  it('preserves tenant scoping, totals and pages and checks the budget again after counting', async () => {
    const sql = (await postgresqlRecords(app))!;
    const redboxOid = randomUUID();
    await sql.identity.insertOne({ redboxOid });
    try {
      await sql.active.insertOne({ redboxOid, metaMetadata: { brandId: tenant } });
      const ordinary = await executeNamedQuery(app, request);
      assert.equal(ordinary.total, 1);
      assert.equal(ordinary.records[0].redboxOid, redboxOid);
      const previewBudget = { remaining: () => 3000 };
      assert.deepEqual(await executeNamedQuery(app, { ...request, previewBudget }), ordinary);
      assert.deepEqual(await executeNamedQuery(app, { ...request, tenant: randomUUID(), previewBudget }), {
        total: 0,
        records: [],
      });
      // Entry, then the count transaction's timeout setting and dispatch.
      let checks = 0;
      await assert.rejects(
        executeNamedQuery(app, { ...request, previewBudget: { remaining: () => (++checks <= 3 ? 3000 : 0) } }),
        { code: 'PREVIEW_TIMEOUT', status: 408 }
      );
    } finally {
      await sql.active.deleteOne({ redboxOid });
      await sql.identity.deleteOne({ redboxOid });
    }
  });

  it('cancels blocked count and list statements and restores the pooled connection on rollback', async () => {
    const pool = postgresqlDatabase(app, url);
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query("SET LOCAL idle_in_transaction_session_timeout = '5s'");
      await blocker.query('LOCK TABLE redbox.record IN ACCESS EXCLUSIVE MODE NOWAIT');
      const settings = () => pool.query('SHOW statement_timeout').then(result => result.rows);
      const original = await settings();
      for (const count of [true, false]) {
        await assert.rejects(executeNamedQuery(app, { ...request, previewBudget: { remaining: () => 100 } }, count), {
          code: 'PREVIEW_TIMEOUT',
          status: 408,
        });
        assert.deepEqual(await settings(), original);
      }
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    assert.equal((await executeNamedQuery(app, request)).total, 0);
  });
});
