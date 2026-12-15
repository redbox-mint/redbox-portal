import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sinon from 'sinon';
import { runIndexMaintenance } from '../../src/maintenance/indexes';
import * as maintenance from '../../src/persistence/maintenance';
import {
  initializeOwnedPersistence,
  registerPersistenceResource,
  persistenceStatus,
} from '../../src/persistence/runtime';
import { deploymentSchema, portalDefaults } from '../../src/configuration';
import { selectedAgendaMongoOptions } from '../../src/queues/indexes';

describe('standalone maintenance configuration selection', () => {
  for (const backend of ['mongodb', 'sqs']) {
    it(`keeps workflows offline and retains portal jobs with default backend ${backend}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'sr-maintenance-config-'));
      const boundary = new Error('private provider details');
      let closed = 0;
      const inspect = sinon.stub(maintenance, 'prepareSelectedPersistenceIndexes').callsFake(async (...args) => {
        initializeOwnedPersistence(args[0]);
        registerPersistenceResource(args[0], 'probe', {
          async close() {
            closed++;
          },
        });
        throw boundary;
      });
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
        exports.registerRedboxExtension = () => ({ apiVersion: 1,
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
        await assert.rejects(
          runIndexMaintenance({ appPath: directory, mode: 'inspect', env: { REDBOX_AGENDA_BACKEND: backend } }),
          /Index maintenance failed/
        );
        assert.equal(inspect.callCount, 1);
        assert.equal(closed, 1);
        const owner = inspect.firstCall.args[0];
        assert.equal(Object.hasOwn(owner.config, 'workflow'), false);
        assert.equal(Object.hasOwn(owner.config, 'custom'), false);
        const config = deploymentSchema.parse(owner.config);
        const portalJobs = deploymentSchema.shape.agendaQueue.parse(portalDefaults().values.agendaQueue).jobs;
        const jobs = config.agendaQueue.jobs;
        for (const name of ['RecordsService-RecoverRecordAudit', 'RecordsService-ReconcilePostCommitSave']) {
          const backoff = jobs[name].options!.backoff!;
          const expected = portalJobs[name].options!.backoff!;
          for (const attempt of [1, 4, 5, 100]) {
            for (const reason of ['Error', 'PermanentAuditWriteError']) {
              const context = {
                attempt,
                error: Object.assign(new Error(), { name: reason }),
                jobName: name,
                jobData: {},
              };
              assert.equal(backoff(context), expected(context));
            }
          }
          portalJobs[name].options!.backoff = backoff;
        }
        assert.deepEqual(jobs, {
          ...portalJobs,
          maintenanceProbe: { fnName: 'unbound', schedule: { method: 'now' } },
        });
        assert.equal(config.agendaQueue.options.backend, backend);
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
