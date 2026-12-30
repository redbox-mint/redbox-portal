import { stubModule } from '../support/native-module-stubs.js';
import { sourceDirectory } from '../support/source-paths.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import sinon from 'sinon';
import { runPortalCli } from '../../src/application/portal/index.js';
import * as defaults from '../../src/application/portal/defaults.js';
import type { AgendaQueueConfig } from '../../src/config/agendaQueue.config.js';
import * as maintenance from '../../src/persistence/maintenance.js';
import * as persistence from '../../src/persistence/runtime.js';
import { pinoLoggerDestinations } from '../../src/utilities/PinoLoggerUtils.js';

const appPath = path.resolve(sourceDirectory(import.meta.dirname), '../../../..');

describe('portal CLI modes', () => {
  for (const argv of [
    ['--initialize-only', '--maintenance=indexes:inspect'],
    ['--maintenance=indexes:inspect', '--maintenance=indexes:ensure'],
    ['--initialize-only', '--initialize-only'],
  ]) {
    it(`rejects multiple mode flags (${argv.join(' ')})`, () => {
      assert.throws(() => runPortalCli({ appPath, argv }), /Select one maintenance operation/);
    });
  }

  it('rejects an unknown maintenance operation', () => {
    assert.throws(
      () => runPortalCli({ appPath, argv: ['--maintenance=indexes:drop'] }),
      /Use --maintenance=indexes:inspect, --maintenance=indexes:ensure or --initialize-only/
    );
  });

  it('initializes and stops the application without creating an HTTP host', async () => {
    const sandbox = sinon.createSandbox();
    try {
      sandbox.stub(process, 'chdir');
      const initialize = sandbox.stub().resolves();
      const stop = sandbox.stub().resolves();
      const createApplication = stubModule(defaults, 'createDefaultPortalApplication', sandbox).resolves({
        application: { initialize, stop },
        config: { logging: { level: 'info' } },
      } as never);
      const createHost = stubModule(defaults, 'createDefaultPortalHost', sandbox);
      const indexMaintenance = stubModule(maintenance, 'prepareSelectedPersistenceIndexes', sandbox);
      await runPortalCli({
        appPath,
        argv: ['--initialize-only', '--config', 'fixture.cjs'],
        env: { NODE_ENV: 'production' },
      });
      const [options] = createApplication.firstCall.args;
      assert.deepEqual(options.argv, ['--config', 'fixture.cjs']);
      assert.equal(options.environment, 'production');
      assert.equal(options.includeDevDependencies, false);
      sinon.assert.calledOnce(initialize);
      sinon.assert.calledOnce(stop);
      sinon.assert.callOrder(initialize, stop);
      sinon.assert.notCalled(createHost);
      sinon.assert.notCalled(indexMaintenance);
    } finally {
      sandbox.restore();
    }
  });
});

describe('executable maintenance backend selection', () => {
  for (const mode of ['inspect', 'ensure'] as const) {
    for (const selection of [
      'sqs-only',
      'mongo-override',
      'empty-mongo',
      'empty-sqs',
      'implicit-mongo',
      'postgresql',
    ]) {
      it(`${mode} selects Agenda Mongo only when required (${selection})`, async () => {
        const agendaQueue: AgendaQueueConfig = {
          options: {
            backend: selection === 'empty-mongo' ? 'mongodb' : 'sqs',
            db: 'mongodb://unselected.invalid/jobs',
          },
          jobs: selection.startsWith('empty')
            ? {}
            : { custom: { fnName: 'configured.job', backend: selection === 'mongo-override' ? 'mongodb' : 'sqs' } },
        };
        if (selection === 'postgresql') {
          agendaQueue.options = { backend: 'postgresql', postgresUrl: 'postgresql://localhost/redbox' };
          agendaQueue.jobs = { custom: { fnName: 'configured.job' } };
        }
        if (selection === 'implicit-mongo') {
          delete agendaQueue.options;
          agendaQueue.jobs = { custom: { fnName: 'configured.job' } };
        }
        const guide = readFileSync(path.join(appPath, 'support/wiki/Persistence-Index-Preparation.md'), 'utf8');
        assert.ok(guide.includes(`--entrypoint node rbportal-mount app.mjs --maintenance=indexes:${mode}`));

        const owner = {};
        const preflight = {};
        const session = {};
        const report = { ready: selection !== 'implicit-mongo' };
        const status = {};
        const sandbox = sinon.createSandbox();
        const originalExitCode = process.exitCode;
        try {
          sandbox.stub(process, 'chdir');
          const stdout = sandbox.stub(process.stdout, 'write').returns(true);
          const destination = sandbox.spy(pino, 'destination');
          const createApplication = stubModule(defaults, 'createDefaultPortalApplication', sandbox).resolves({
            config: { logging: { level: 'info' }, agendaQueue, redboxSession: session },
            owner,
            preflight,
          } as never);
          const createHost = stubModule(defaults, 'createDefaultPortalHost', sandbox);
          const prepare = stubModule(maintenance, 'prepareSelectedPersistenceIndexes', sandbox).resolves(
            report as never
          );
          const cleanup = stubModule(persistence, 'cleanupPersistence', sandbox).resolves();
          stubModule(persistence, 'persistenceStatus', sandbox).returns(status as never);

          await runPortalCli({
            appPath,
            argv: [`--maintenance=indexes:${mode}`],
            env: {
              REDBOX_APPLICATION_CONFIG: 'application.cjs',
              REDBOX_ENVIRONMENT_CONFIG: 'environment.cjs',
              REDBOX_LOCAL_CONFIG: 'local.cjs',
              REDBOX_ADMIN_PASSWORD: 'maintenance-test-password',
              REDBOX_ADMIN_TOKEN: 'maintenance-test-token',
            },
          });

          const [options] = createApplication.firstCall.args;
          assert.deepEqual(options.files, {
            application: 'application.cjs',
            environment: 'environment.cjs',
            local: 'local.cjs',
          });
          assert.deepEqual(options.env, {
            REDBOX_ADMIN_PASSWORD: 'maintenance-test-password',
            REDBOX_ADMIN_TOKEN: 'maintenance-test-token',
          });
          assert.deepEqual(pinoLoggerDestinations(options.log), [destination.firstCall.returnValue]);
          sinon.assert.notCalled(createHost);
          sinon.assert.calledOnceWithExactly(prepare, owner as Parameters<typeof prepare>[0], mode, {
            storage: preflight as NonNullable<Parameters<typeof prepare>[2]>['storage'],
            agenda:
              selection === 'implicit-mongo'
                ? {}
                : selection === 'mongo-override' || selection === 'empty-mongo'
                  ? agendaQueue.options
                  : undefined,
            ...(selection === 'postgresql' ? { agendaPostgresql: agendaQueue.options } : {}),
            session,
          });
          sinon.assert.calledOnceWithExactly(cleanup, owner as Parameters<typeof cleanup>[0]);
          assert(prepare.firstCall.calledBefore(stdout.firstCall));
          assert(stdout.firstCall.calledBefore(cleanup.firstCall));
          assert(cleanup.firstCall.calledBefore(stdout.secondCall));
          assert.deepEqual(
            stdout.args,
            [report, { persistence: status }].map(value => [JSON.stringify(value) + '\n'])
          );
          assert.equal(process.exitCode, report.ready ? 0 : 2);
        } finally {
          process.exitCode = originalExitCode;
          sandbox.restore();
        }
      });
    }
  }
});
