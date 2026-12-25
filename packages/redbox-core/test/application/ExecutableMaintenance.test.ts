import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import { createAgendaJobs } from '../../src/config/agendaQueueJobs';
import { deploymentSchema } from '../../src/configuration/deployment';
import { runIndexMaintenance } from '../../src/maintenance/indexes';
import * as maintenance from '../../src/persistence/maintenance';
import { selectedAgendaMongoOptions } from '../../src/queues/indexes';

describe('executable maintenance backend selection', () => {
  let directory: string;

  const bundled = '@researchdatabox/sails-hook-redbox-storage-mongo';
  async function install(name: string, backend?: string, omit?: string) {
    const installed = join(directory, 'node_modules', name);
    await mkdir(installed, { recursive: true });
    await writeFile(join(directory, 'package.json'), JSON.stringify({ dependencies: { [name]: '1.0.0' } }));
    await writeFile(
      join(installed, 'package.json'),
      JSON.stringify({
        name,
        exports: { './extension': './extension.cjs' },
        redbox: { extension: './extension' },
      })
    );
    await writeFile(
      join(installed, 'extension.cjs'),
      `
      exports.registerRedboxExtension = () => ({
        apiVersion: 1, modules: [{ name: 'storage', create() { throw Error('offline'); } }],
        jobs: { custom: ${JSON.stringify({ fnName: 'configured.job', backend })} }
      });
      ${omit === 'inspect' ? '' : 'exports.inspectPrismaStagedStorage = async () => [];'}
      ${omit === 'ensure' ? '' : 'exports.ensurePrismaStagedStorageIndexes = async () => [];'}
    `
    );
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'maintenance-selection-'));
  });
  afterEach(async () => {
    sinon.restore();
    await rm(directory, { recursive: true, force: true });
  });

  it('keeps inspect read-only when the caller changes mode during discovery', async () => {
    await install(bundled);
    const prepare = sinon
      .stub(maintenance, 'prepareSelectedPersistenceIndexes')
      .resolves({ mode: 'inspect', groups: [], ready: true });
    const options = { appPath: directory, mode: 'inspect' as 'inspect' | 'ensure', env: {} };
    const pending = runIndexMaintenance(options);
    options.mode = 'ensure';
    await pending;
    assert.equal(prepare.callCount, 1);
    assert.equal(prepare.firstCall.args[1], 'inspect');
  });

  it('keeps the requested ensure database and files during discovery', async () => {
    await install(bundled);
    const prepare = sinon
      .stub(maintenance, 'prepareSelectedPersistenceIndexes')
      .resolves({ mode: 'ensure', groups: [], ready: true });
    const files = { application: join(directory, 'requested.cjs') };
    await writeFile(files.application, "module.exports = { storage: { keyPrefix: 'requested' } }");
    const env = { REDBOX_MONGODB_URL: 'mongodb://127.0.0.1:1/requested' };
    const pending = runIndexMaintenance({ appPath: directory, mode: 'ensure', files, env });
    files.application = join(directory, 'other.cjs');
    env.REDBOX_MONGODB_URL = 'mongodb://127.0.0.1:1/other';
    await pending;
    const config = deploymentSchema.parse(prepare.firstCall.args[0].config);
    assert.equal(config.storage.keyPrefix, 'requested');
    assert.equal(config.datastores.mongodb.url, 'mongodb://127.0.0.1:1/requested');
  });

  for (const field of ['inherited mode', 'mode', 'application', 'REDBOX_MONGODB_URL']) {
    it(`rejects unsafe request properties without evaluating them (${field})`, async () => {
      await install(bundled);
      const prepare = sinon.stub(maintenance, 'prepareSelectedPersistenceIndexes');
      const options = { appPath: directory, mode: 'ensure' as const, files: {}, env: {} };
      let reads = 0;
      if (field === 'inherited mode') {
        Reflect.deleteProperty(options, 'mode');
        Object.setPrototypeOf(options, { mode: 'ensure' });
      } else {
        const target = field === 'mode' ? options : field === 'application' ? options.files : options.env;
        Object.defineProperty(target, field, {
          get() {
            reads++;
            throw new Error('private-value');
          },
        });
      }
      await assert.rejects(runIndexMaintenance(options), /^Error: Index maintenance failed\./);
      assert.equal(reads, 0);
      assert.equal(prepare.callCount, 0);
    });
  }

  for (const mode of ['inspect', 'ensure'] as const) {
    for (const selection of ['sqs-only', 'mongo-override', 'empty-mongo', 'empty-sqs', 'implicit-mongo']) {
      it(`${mode} selects Agenda Mongo only when required (${selection})`, async () => {
        const implicit = selection === 'implicit-mongo';
        const backend = selection === 'empty-mongo' ? 'mongodb' : 'sqs';
        const empty = selection.startsWith('empty');
        const mongo = implicit || selection === 'mongo-override' || selection === 'empty-mongo';
        // Empty deployment maps merge with built-ins. Check the zero-job selector separately.
        if (empty) {
          const options = { backend } as const;
          assert.deepEqual(selectedAgendaMongoOptions({ options, jobs: {} }), mongo ? options : undefined);
        }
        if (implicit)
          assert.deepEqual(selectedAgendaMongoOptions({ jobs: { custom: { fnName: 'configured.job' } } }), {});
        await install(bundled, selection === 'mongo-override' ? 'mongodb' : undefined);
        const jobs =
          implicit || backend === 'mongodb'
            ? {}
            : Object.fromEntries(Object.keys(createAgendaJobs()).map(name => [name, { backend: 'sqs' }]));
        const files = {
          application: join(directory, 'app.cjs'),
          environment: join(directory, 'env.cjs'),
          local: join(directory, 'local.cjs'),
        };
        for (const [layer, file] of Object.entries(files)) {
          const config = { agendaQueue: { jobs: layer === 'application' ? jobs : {}, options: { collection: layer } } };
          await writeFile(file, 'module.exports = ' + JSON.stringify(config));
        }
        const prepare = sinon
          .stub(maintenance, 'prepareSelectedPersistenceIndexes')
          .resolves({ mode, groups: [], ready: true });
        const result = await runIndexMaintenance({
          appPath: directory,
          mode,
          files,
          env: implicit ? {} : { sails__agendaQueue_options_backend: backend },
        });
        assert.equal(prepare.callCount, 1);
        const [owner, actualMode, scopes] = prepare.firstCall.args;
        assert.equal(actualMode, mode);
        const { agendaQueue } = deploymentSchema.parse(owner.config);
        assert.equal(agendaQueue.options?.collection, 'local');
        assert.equal(agendaQueue.options?.backend, implicit ? 'mongodb' : backend);
        assert.ok(agendaQueue.jobs.custom);
        assert.deepEqual(scopes?.agenda, mongo ? agendaQueue.options : undefined);
        assert.equal(result.persistence.pools, 0);
      });
    }
  }

  for (const scenario of ['replacement', 'inspect', 'ensure', 'backend', 'mode', 'service', 'callback']) {
    it(`rejects invalid maintenance selection before preparation (${scenario})`, async () => {
      await install(scenario === 'replacement' ? 'custom-storage' : bundled, undefined, scenario);
      const prepare = sinon.stub(maintenance, 'prepareSelectedPersistenceIndexes');
      const application = join(directory, 'config.cjs');
      await writeFile(
        application,
        'module.exports = ' +
          (scenario === 'service'
            ? "{ storage: { serviceName: 'private-value' } }"
            : scenario === 'callback'
              ? '{ agendaQueue: { jobs: { custom: { options: { backoff: () => null } } } } }'
              : '{}')
      );
      await assert.rejects(
        runIndexMaintenance({
          appPath: directory,
          files: { application },
          mode: scenario === 'mode' ? ('unsupported' as 'inspect') : 'inspect',
          env: scenario === 'backend' ? { REDBOX_AGENDA_BACKEND: 'private-value' } : {},
        }),
        error => error instanceof Error && !error.message.includes('private-value')
      );
      assert.equal(prepare.callCount, 0);
    });
  }
});
