import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import connectionString = require('mongodb-connection-string-url');
import { harvestRuns } from '../../src/config/harvestRuns.config.js';
import { cleanupPersistence, initializePersistence } from '../../src/persistence/runtime.js';
import { ensureHarvestPersistenceIndexes, inspectHarvestPersistence } from '../../src/persistence/harvest/preflight.js';
import { initializeHarvestPersistence, getHarvestRepositories } from '../../src/persistence/harvest/runtime.js';

const mongo = process.env.HARVEST_MONGO_TEST_URL;
const postgres = process.env.REDBOX_PRISMA_POSTGRESQL_TEST_URL;
for (const adapter of ['mongodb', 'postgresql']) {
  const url = adapter === 'mongodb' ? mongo : postgres;
  (url ? describe : describe.skip)(`Harvest history retention (${adapter})`, function () {
    this.timeout(30_000);
    it('protects submissions, keeps summaries and prunes only expired details in retryable batches', async () => {
      const connection = adapter === 'mongodb' ? new connectionString.default(url!) : new URL(url!);
      if (adapter === 'mongodb') connection.pathname = '/redbox_harvest_retention_test';
      else assert.equal(connection.pathname, '/redbox_prisma_test');
      const app = {
        config: {
          datastores: {
            [adapter]: { url: connection.toString(), ...(adapter === 'postgresql' ? { groups: ['harvest'] } : {}) },
          },
        },
        log: { warn() {} },
      };
      try {
        await initializePersistence(app);
        if (adapter === 'mongodb') {
          await ensureHarvestPersistenceIndexes(app);
          await ensureHarvestPersistenceIndexes(app);
          const reports = await inspectHarvestPersistence(app);
          assert.equal(reports.length, 16);
          assert(reports.every(report => report.index === 'ready'));
        }
        await initializeHarvestPersistence(app);
        const { history, runs, chunks, events } = getHarvestRepositories(app);
        const config = { ...harvestRuns.retention, batchSize: 1 };
        const now = new Date('1901-10-01T00:00:00.000Z');
        const ago = (days: number) => new Date(now.getTime() - days * 86400000).toISOString();
        const brandId = randomUUID();
        const identity = { brandId, recordType: 'data', sourceRunId: randomUUID() };
        const run = await runs.createRun({
          ...identity,
          sourceName: 'unit',
          startedAt: ago(401),
          completedAt: ago(400),
          status: 'completed_with_errors',
        });
        const runId = run.id!;
        const scope = { runId, brandId };
        try {
          const chunk = await chunks.createAttempt({
            ...identity,
            runId,
            contentHash: 'ok',
            status: 'processed',
            failed: 0,
            submittedAt: ago(100),
          });
          await chunks.createAttempt({
            ...identity,
            runId,
            contentHash: 'fail',
            status: 'processed',
            failed: 1,
            submittedAt: ago(100),
          });
          await events.appendEvents(
            [
              ['created', 91],
              ['updated', 90],
              ['failed', 365],
              ['failed', 366],
            ].map(([outcome, days], i) => ({
              ...identity,
              runId,
              chunkId: chunk.id,
              harvestId: String(i),
              outcome,
              createdAt: ago(Number(days)),
            }))
          );
          const prune = (dryRun = false, heartbeat?: () => Promise<unknown>) =>
            history.prune(config, { dryRun }, heartbeat, now);
          assert.equal(await history.adjustSubmissions(run, 1, ago(110)), true);
          assert.equal((await prune()).runs, 0);
          assert.equal(await history.adjustSubmissions(run, -1, ago(110)), true);
          const preview = await prune(true);
          assert.deepEqual([preview.runs, preview.events, preview.chunks], [1, 2, 1]);
          assert.equal(await events.countEvents(scope), 4);
          assert.equal((await runs.findRun({ id: runId }))?.historyRetention ?? null, null);
          let touches = 0;
          await assert.rejects(
            prune(false, async () => {
              if (++touches === 2) throw new Error('lease lost');
            }),
            /lease lost/
          );
          assert.equal(await events.countEvents(scope), 3);
          assert.equal(await history.adjustSubmissions(run, 1, now.toISOString()), false);
          const retry = await prune();
          assert.deepEqual([retry.runs, retry.events, retry.chunks], [1, 1, 1]);
          assert.equal((await prune()).runs, 0);
          assert.equal((await chunks.listForRun(runId, brandId, 10)).length, 1);
          const future = await history.prune(config, {}, undefined, new Date('1903-10-01T00:00:00.000Z'));
          assert.equal(future.events, 2);
          assert.equal((await runs.findRun({ id: runId }))?.historyRetention?.complete, true);
        } finally {
          await events.removeForRun(runId);
          await chunks.removeForRun(runId);
          await runs.removeRun(runId);
        }
      } finally {
        await cleanupPersistence(app);
      }
    });
  });
}
