import { randomUUID } from 'node:crypto';
import type { PersistenceOwner } from '@researchdatabox/redbox-core/dist/persistence/owner';
import type { MigrationInputs } from '@researchdatabox/redbox-core/application';
import { runApplicationMigrations, type ApplicationMigration } from '@researchdatabox/redbox-core/application';
import assert from 'node:assert/strict';
import { getMigrationLedgerRepository } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { DASHBOARD_CONFIGURATION_MIGRATION_NAME } from '@researchdatabox/redbox-core/dist/dashboards/DashboardConfig';

const { current } = require('../../helpers/portalFixture.cjs') as {
  current(): { owner: PersistenceOwner; log: MigrationInputs<PersistenceOwner>['log'] };
};

describe('Migration ledger in the loaded portal', function () {
  it('asserts the selected adapter and dashboard migration history before serving dashboards', async () => {
    const repository = getMigrationLedgerRepository(current().owner);
    assert.equal(
      repository.constructor.name,
      'PrismaMigrationLedgerRepository'
    );
    assert.equal(await repository.isExecuted(DASHBOARD_CONFIGURATION_MIGRATION_NAME), true);
  });

  it('does not replay logged bodies and resumes failed pending bodies after inspecting history', async () => {
    const repository = getMigrationLedgerRepository(current().owner);
    const prefix = `20990101T000000-p2-portal-${randomUUID()}-`;
    const calls: string[] = [];
    const { owner, log } = current();
    const run = (selected: ApplicationMigration<PersistenceOwner>[]) =>
      runApplicationMigrations(selected, { ledger: repository, context: owner, log });
    const migrations = [
      {
        name: `${prefix}02`,
        source: 'test',
        up: async () => {
          calls.push('02');
        },
      },
      {
        name: `${prefix}01`,
        source: 'test',
        up: async () => {
          calls.push('01');
        },
      },
    ];
    try {
      assert.equal((await repository.executedNames()).includes(`${prefix}01`), false);
      assert.deepEqual(calls, []);
      assert.equal(await repository.isExecuted(`${prefix}01`), false);
      await run(migrations);
      assert.deepEqual(calls, ['01', '02']);
      await run(
        migrations.map(entry => ({
          ...entry,
          up: async () => {
            throw Error('logged body replayed');
          },
        }))
      );
      const failure = Error('injected portal body failure');
      await assert.rejects(
        run([
          {
            name: `${prefix}03`,
            up: async () => {
              throw failure;
            },
          },
        ]),
        (error: unknown) => (error as Error).cause === failure
      );
      assert.equal(await repository.isExecuted(`${prefix}03`), false);
      await run([
        {
          name: `${prefix}03`,
          up: async () => {
            calls.push('03');
          },
        },
      ]);
      assert.deepEqual(calls, ['01', '02', '03']);
    } finally {
      for (const suffix of ['01', '02', '03']) await repository.removeExecution(prefix + suffix);
    }
  });

  it('does not replay logged bodies and resumes failures after read-only inspection', async () => {
    const ledger = getMigrationLedgerRepository(current().owner);
    const prefix = `20990101T000000-application-${randomUUID()}-`;
    const calls: string[] = [];
    const failure = new Error('injected application body failure');
    let fail = true;
    const migrations: ApplicationMigration<PersistenceOwner>[] = ['03', '02', '01'].map(suffix => ({
      name: prefix + suffix,
      source: 'test',
      up: async params => {
        assert.equal(params?.context, current().owner);
        calls.push(suffix);
        if (suffix === '03' && fail) throw failure;
      },
    }));
    const run = () => runApplicationMigrations(migrations, { ledger, context: current().owner, log: current().log });
    const history = async () => (await ledger.executedNames()).filter(name => name.startsWith(prefix)).sort();

    assert.deepEqual(await history(), []);
    try {
      for (const { name } of migrations) assert.equal(await ledger.isExecuted(name), false);
      assert.deepEqual(await history(), []);
      assert.deepEqual(calls, []);
      await assert.rejects(run(), (error: unknown) => error instanceof Error && error.cause === failure);
      assert.deepEqual(calls, ['01', '02', '03']);
      assert.deepEqual(await history(), [prefix + '01', prefix + '02']);
      assert.equal(await ledger.isExecuted(prefix + '03'), false);

      fail = false;
      await run();
      assert.deepEqual(await history(), [prefix + '01', prefix + '02', prefix + '03']);
      await run();
      assert.deepEqual(calls, ['01', '02', '03', '03']);
    } finally {
      for (const { name } of migrations) await ledger.removeExecution(name);
    }
  });

  it('runs mandatory migrations once even when REDBOX_SKIP_MIGRATIONS is true', async () => {
    const { owner, log } = current();
    const ledger = getMigrationLedgerRepository(owner);
    const name = `20990101T000000-mandatory-${randomUUID()}`;
    let calls = 0;
    const run = () => runApplicationMigrations(
      [{ name, source: 'test', up: async () => { calls += 1; } }],
      { ledger, context: owner, log }
    );
    const entries = async () => (await ledger.executedNames()).filter(entry => entry === name);

    assert.equal(await ledger.isExecuted(name), false);
    const previous = process.env.REDBOX_SKIP_MIGRATIONS;
    try {
      process.env.REDBOX_SKIP_MIGRATIONS = 'true';
      await run();
      assert.equal(calls, 1);
      assert.deepEqual(await entries(), [name]);
      await run();
      assert.equal(calls, 1);
      assert.deepEqual(await entries(), [name]);
    } finally {
      if (previous === undefined) delete process.env.REDBOX_SKIP_MIGRATIONS;
      else process.env.REDBOX_SKIP_MIGRATIONS = previous;
      await ledger.removeExecution(name);
    }
  });
});
