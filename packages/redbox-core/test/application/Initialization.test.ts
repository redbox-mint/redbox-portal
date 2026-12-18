import assert from 'node:assert/strict';
import type {
  MigrationExecution,
  MigrationLedgerRepository,
} from '../../src/persistence/migration/MigrationLedgerRepository';
import { ApplicationRuntime, runApplicationMigrations } from '../../src/application';

const owner = () => ({ config: {}, log: { warn() {} } });
describe('fixed initialization stages', () => {
  it('awaits persistence, modules, lexical runner stage, core, hooks and post-bootstrap once before activation', async () => {
    const order: string[] = [];
    const step = (name: string) => async () => {
      order.push(name);
    };
    const app = new ApplicationRuntime(
      owner(),
      [
        {
          name: 'storage',
          create: () => ({ initialize: step('storage'), activate: step('activate'), close: step('close') }),
        },
      ],
      {
        preparePersistence: step('indexes'),
        migrations: step('migrations'),
        coreBootstrap: [
          { name: 'contributors', requires: ['storage'], run: step('contributors') },
          { name: 'recordtypes-schema', requires: ['storage'], run: step('recordtypes-schema') },
        ],
        extensionBootstrap: [{ name: 'hook', run: step('hook') }],
        postBootstrap: [{ name: 'dashboard-targets', run: step('dashboard-targets') }],
      }
    );
    const init = app.initialize();
    assert.equal(app.initialize(), init);
    await init;
    assert.equal(app.status().ready, false);
    assert.deepEqual(order, [
      'indexes',
      'storage',
      'migrations',
      'contributors',
      'recordtypes-schema',
      'hook',
      'dashboard-targets',
    ]);
    await app.activate();
    await app.stop();
    assert.deepEqual(order.slice(-2), ['activate', 'close']);
  });
  it('cleans partial acquisition after each failing stage, reports the stage, and never starts later work', async () => {
    for (const failing of ['persistence', 'module', 'migrations', 'core', 'hook', 'post']) {
      const events: string[] = [];
      const fail = Error(failing);
      const step = (name: string) => async () => {
        events.push(name);
        if (name === failing) throw fail;
      };
      const app = new ApplicationRuntime(
        owner(),
        [
          {
            name: 'module',
            create: () => ({ initialize: step('module'), activate: step('activate'), close: step('close') }),
          },
        ],
        {
          preparePersistence: step('persistence'),
          migrations: step('migrations'),
          coreBootstrap: [{ name: 'core', run: step('core') }],
          extensionBootstrap: [{ name: 'hook', run: step('hook') }],
          postBootstrap: [{ name: 'post', run: step('post') }],
        }
      );
      await assert.rejects(app.initialize(), error => error === fail);
      assert.equal(app.status().ready, false);
      assert.equal(app.status().cleanupPending, false);
      assert(app.status().failure?.stage ?? app.status().failure?.module);
      assert(!events.includes('activate'));
      if (failing !== 'persistence') assert.equal(events.at(-1), 'close');
      await assert.rejects(app.activate());
    }
  });
  it('rejects missing schema/contributor/dashboard prerequisites offline', () => {
    assert.throws(
      () =>
        new ApplicationRuntime(owner(), [], {
          postBootstrap: [
            {
              name: 'schema',
              requires: ['storage'],
              run: async () => {
                throw Error('unreachable');
              },
            },
          ],
        }),
      /unavailable module/
    );
  });
});

describe('application migration preflight', () => {
  it('rejects the whole set before reading history or executing a body', async () => {
    const calls: string[] = [];
    const ledger: MigrationLedgerRepository = {
      async executedNames() {
        calls.push('history');
        return [];
      },
      async recordExecution() {
        calls.push('record');
      },
      async isExecuted() {
        calls.push('lookup');
        return false;
      },
      async removeExecution() {
        calls.push('remove');
      },
    };
    for (const invalid of ['beta', '', null, undefined, 42, {}, false]) {
      const migrations = ['alpha', 'beta', 'other'].map((name, index) => ({
        name,
        source: 'file-' + index,
        up: async () => {
          calls.push(name);
        },
      }));
      // Exercise untyped callers of the compiled JavaScript entry point.
      Reflect.set(migrations[2], 'name', invalid);
      await assert.rejects(
        runApplicationMigrations(migrations, { ledger, context: {}, log: console }),
        invalid === 'beta' ? /Duplicate migration name/ : /nonempty string name/
      );
      assert.deepEqual(calls, []);
    }
  });

  it('preserves exact historical names, lexical order and their original sources on replay', async () => {
    const rows: MigrationExecution[] = [];
    const bodies: string[] = [];
    const ledger: MigrationLedgerRepository = {
      async executedNames() {
        return rows.map(row => row.name);
      },
      async recordExecution(row) {
        rows.push(row);
      },
      async isExecuted(name) {
        return rows.some(row => row.name === name);
      },
      async removeExecution() {
        assert.fail('unexpected rollback');
      },
    };
    const names = ['beta', 'Alpha.js', ' beta ', 'alpha.js'];
    const migrations = names.map((name, index) => ({
      name,
      source: 'file-' + index,
      up: async () => {
        bodies.push(name);
      },
    }));
    const input = { ledger, context: {}, log: console };
    await runApplicationMigrations(migrations, input);
    await runApplicationMigrations(migrations, input);
    assert.deepEqual(bodies, [' beta ', 'Alpha.js', 'alpha.js', 'beta']);
    assert.deepEqual(
      rows.map(row => [row.name, row.source]),
      [
        [' beta ', 'file-2'],
        ['Alpha.js', 'file-1'],
        ['alpha.js', 'file-3'],
        ['beta', 'file-0'],
      ]
    );
    assert.deepEqual(
      migrations.map(migration => migration.name),
      names
    );
  });
});
