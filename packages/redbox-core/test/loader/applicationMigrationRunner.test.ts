import { expect } from 'chai';
import * as sinon from 'sinon';
import { createSinonStubLogger } from '../logger.test';
import type {
  MigrationExecution,
  MigrationLedgerRepository,
} from '../../src/persistence/migration/MigrationLedgerRepository';
import {
  runApplicationMigrations,
  toRunnableMigrations,
  type ApplicationMigration,
} from '../../src/application/migrations';

describe('mandatory application migration runner', function () {
  let log: ReturnType<typeof createSinonStubLogger>;
  let ledger: MigrationLedgerRepository;
  let created: MigrationExecution[];
  let executedNames: string[];
  const runPendingMigrations = (migrations: ApplicationMigration[]) =>
    runApplicationMigrations(migrations, { ledger, context: {}, appVersion: '1.2.3', log });

  beforeEach(function () {
    log = createSinonStubLogger(sinon);
    created = [];
    executedNames = [];
    ledger = {
      executedNames: async () => executedNames,
      isExecuted: async name => executedNames.includes(name),
      recordExecution: async values => {
        created.push(values);
      },
      removeExecution: async () => {
        throw new Error('Unexpected rollback');
      },
    };
  });

  it('should no-op for an empty migration list', async function () {
    await runPendingMigrations([]);
    expect(log.info.called).to.equal(false);
  });

  it('should execute pending migrations in lexical name order and log each success', async function () {
    const callOrder: string[] = [];
    const migrations: ApplicationMigration[] = [
      {
        name: '2026.06.08T10.00.00-second',
        source: 'hook',
        up: sinon.stub().callsFake(async () => callOrder.push('second')),
      },
      {
        name: '2026.06.08T09.00.00-first',
        source: 'app',
        up: sinon.stub().callsFake(async () => callOrder.push('first')),
      },
    ];

    await runPendingMigrations(migrations);

    expect(callOrder).to.deep.equal(['first', 'second']);
    expect(created.map(row => row.name)).to.deep.equal(['2026.06.08T09.00.00-first', '2026.06.08T10.00.00-second']);
    for (const { name } of created) expect(log.info.calledWithMatch({ event: 'migrated', name })).to.equal(true);
    expect(created[0].source).to.equal('app');
    expect(created[0].appVersion).to.equal('1.2.3');
    expect(created[0].ranAt).to.be.a('number');
    expect(created[0].durationMs).to.be.a('number');
    expect(created[0].executedBy).to.be.a('string').and.have.length.greaterThan(0);
  });

  it('should send Umzug progress logs to the supplied application logger', async function () {
    const consoleInfo = sinon.stub(console, 'info');
    try {
      await runPendingMigrations([{ name: '2026.06.08T09.00.00-first', up: sinon.stub().resolves() }]);
    } finally {
      consoleInfo.restore();
    }

    expect(log.info.calledWithMatch({ event: 'migrated' })).to.equal(true);
    expect(consoleInfo.called).to.equal(false);
  });

  it('should log the pending migration names before executing', async function () {
    executedNames = ['2026.06.08T09.00.00-first'];

    await runPendingMigrations([
      { name: '2026.06.08T09.00.00-first', up: sinon.stub().resolves() },
      {
        name: '2026.06.08T10.00.00-second',
        up: async () => {
          expect(log.info.calledWithMatch('Data migrations: 1 pending: 2026.06.08T10.00.00-second')).to.equal(true);
        },
      },
    ]);
    expect(created.map(row => row.name)).to.deep.equal(['2026.06.08T10.00.00-second']);
  });

  it('does not let the obsolete skip variable bypass mandatory migrations', async function () {
    const originalValue = process.env.REDBOX_SKIP_MIGRATIONS;
    process.env.REDBOX_SKIP_MIGRATIONS = 'true';
    try {
      const up = sinon.stub().resolves();

      await runPendingMigrations([{ name: '2026.06.08T09.00.00-first', up }]);

      expect(up.calledOnce).to.equal(true);
      expect(created.map(row => row.name)).to.deep.equal(['2026.06.08T09.00.00-first']);
      expect(log.warn.called).to.equal(false);
    } finally {
      if (originalValue === undefined) {
        delete process.env.REDBOX_SKIP_MIGRATIONS;
      } else {
        process.env.REDBOX_SKIP_MIGRATIONS = originalValue;
      }
    }
  });

  it('should skip already executed migrations', async function () {
    executedNames = ['2026.06.08T09.00.00-first'];
    const first = sinon.stub().resolves();
    const second = sinon.stub().resolves();

    await runPendingMigrations([
      { name: '2026.06.08T09.00.00-first', up: first },
      { name: '2026.06.08T10.00.00-second', up: second },
    ]);

    expect(first.called).to.equal(false);
    expect(second.calledOnce).to.equal(true);
    expect(created.map(row => row.name)).to.deep.equal(['2026.06.08T10.00.00-second']);
  });

  it('should halt on first migration failure', async function () {
    const failure = new Error('migration failed');
    const first = sinon.stub().rejects(failure);
    const second = sinon.stub().resolves();

    let caughtError: unknown;
    try {
      await runPendingMigrations([
        { name: '2026.06.08T09.00.00-first', up: first },
        { name: '2026.06.08T10.00.00-second', up: second },
      ]);
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).to.have.property('cause', failure);
    expect(second.called).to.equal(false);
    expect(created).to.deep.equal([]);
  });

  it('should forward an optional down handler to Umzug for manual rollbacks', async function () {
    const down = sinon.stub().resolves();
    const [runnable] = toRunnableMigrations([{ name: '2026.06.08T09.00.00-first', up: sinon.stub().resolves(), down }]);

    expect(runnable.name).to.equal('2026.06.08T09.00.00-first');
    expect(runnable.down).to.equal(down);

    await runnable.down!({ name: runnable.name, path: undefined, context: {} });
    expect(down.calledOnce).to.equal(true);
  });

  it('should leave down undefined when a migration omits it', async function () {
    const [runnable] = toRunnableMigrations([{ name: '2026.06.08T09.00.00-first', up: sinon.stub().resolves() }]);

    expect(runnable.down).to.equal(undefined);
  });

  it('should tolerate executed migration names missing from the current migration list', async function () {
    executedNames = ['2026.06.08T08.00.00-removed'];
    const pending = sinon.stub().resolves();

    await runPendingMigrations([{ name: '2026.06.08T09.00.00-pending', up: pending }]);

    expect(pending.calledOnce).to.equal(true);
    expect(created.map(row => row.name)).to.deep.equal(['2026.06.08T09.00.00-pending']);
  });
});
