import { stubModule } from '../support/native-module-stubs.js';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sinon from 'sinon';
import { runIndexMaintenance } from '../../src/maintenance/indexes.js';
import * as maintenance from '../../src/persistence/maintenance.js';
import { persistenceStatus } from '../../src/persistence/runtime.js';
import { deploymentSchema, portalDefaults } from '../../src/configuration/index.js';
import { loadPortalConfiguration } from '../../src/configuration/portal.js';
import { selectedAgendaMongoOptions, selectedAgendaPostgresqlOptions } from '../../src/queues/indexes.js';

describe('standalone maintenance configuration selection', () => {
  it('uses no MongoDB queue when all bundled recurring jobs select PostgreSQL', async () => {
    const postgresUrl = 'postgresql://localhost/redbox';
    const jobs = {
      'Figshare-Dispatch': { backend: 'postgresql' },
      'Figshare-Vocabulary-Schedules': { backend: 'postgresql' },
      'BrandingTypefaceService-ReconcileAssets': { backend: 'postgresql' },
      'HarvestRunService-PruneHistory': { backend: 'postgresql' },
      'ExportService-Maintenance': { backend: 'postgresql' },
      'RecordsService-DispatchSavedRevisionHooks': { backend: 'postgresql' },
    };
    const config = await loadPortalConfiguration({
      env: {
        REDBOX_AGENDA_BACKEND: 'postgresql',
        REDBOX_AGENDA_POSTGRESQL_URL: postgresUrl,
        REDBOX_SESSION_SECRET: 'local-maintenance-configuration-test-secret',
      },
      extensions: { providers: [{ name: 'deployment', declaration: { config: { agendaQueue: { jobs } } } }] },
    });
    assert.equal(selectedAgendaMongoOptions(config.agendaQueue), undefined);
    assert.equal(selectedAgendaPostgresqlOptions(config.agendaQueue)?.postgresUrl, postgresUrl);
  });

  for (const backend of ['mongodb', 'postgresql', 'sqs']) {
    it(`keeps workflows offline and retains portal jobs with default backend ${backend}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'sr-maintenance-config-'));
      const boundary = new Error('Observed index preparation boundary');
      const inspect = stubModule(maintenance, 'prepareSelectedPersistenceIndexes').rejects(boundary);
      try {
        const name = '@researchdatabox/sails-hook-redbox-storage-mongo';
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
        const fail = () => { throw Error('Maintenance executed business work'); };
        exports.registerRedboxExtension = () => ({ apiVersion: 2,
          modules: [{ name: 'storage', create: fail }],
          migrations: [{ name: 'must-not-migrate', run: fail }],
          bootstrap: [{ name: 'must-not-bootstrap', run: fail }],
          workflows: { institutionRecord: { draft: { form: 'institution-form' } } },
          forms: { 'institution-form': { name: 'institution-form' } },
          jobs: { maintenanceProbe: { fnName: 'unbound', schedule: { method: 'now' } } },
          config: { workflow: { otherRecord: {} }, custom: { example: true } }
        });
        exports.inspectPrismaStagedStorage = exports.ensurePrismaStagedStorageIndexes = async () => [];
      `
        );
        const postgresUrl = 'postgresql://localhost/redbox';
        const env = {
          REDBOX_AGENDA_BACKEND: backend,
          ...(backend === 'postgresql'
            ? {
                REDBOX_AGENDA_POSTGRESQL_URL: postgresUrl,
                REDBOX_SESSION_ADAPTER: 'postgresql',
                REDBOX_SESSION_POSTGRESQL_URL: postgresUrl,
                REDBOX_SESSION_SECRET: 'local-maintenance-configuration-test-secret',
              }
            : {}),
        };
        await assert.rejects(
          runIndexMaintenance({ appPath: directory, mode: 'inspect', env }),
          error => error === boundary
        );
        assert.equal(inspect.callCount, 1);
        const owner = inspect.firstCall.args[0];
        assert.equal(Object.hasOwn(owner.config, 'workflow'), false);
        assert.equal(Object.hasOwn(owner.config, 'custom'), false);
        const config = deploymentSchema.parse(owner.config);
        const portalJobs = deploymentSchema.shape.agendaQueue.parse(portalDefaults().values.agendaQueue).jobs;
        assert.deepEqual(config.agendaQueue.jobs, {
          ...portalJobs,
          maintenanceProbe: { fnName: 'unbound', schedule: { method: 'now' } },
        });
        assert.equal(config.agendaQueue.options.backend, backend);
        if (backend === 'postgresql') {
          assert.equal(inspect.firstCall.args[2]?.agendaPostgresql?.postgresUrl, postgresUrl);
          assert.equal(inspect.firstCall.args[2]?.session?.postgresUrl, postgresUrl);
        }
        assert.ok(
          selectedAgendaMongoOptions(config.agendaQueue),
          'Built-in Mongo jobs require Agenda indexes even with default SQS'
        );
        assert.equal(persistenceStatus(owner).pools, 0);
      } finally {
        inspect.restore();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});
