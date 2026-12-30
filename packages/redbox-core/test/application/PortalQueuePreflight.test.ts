import { stubModule } from '../support/native-module-stubs.js';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { createPortalFastifyApplication } from '../../src/application/portal/application.js';
import * as maintenance from '../../src/persistence/maintenance.js';
import { persistenceStatus } from '../../src/persistence/runtime.js';
import { agendaQueueDefaultJobs } from '../../src/config/agendaQueueJobs.js';

import { getMetaRoute } from '../../src/api-routes/groups/records.js';

async function createPreflightPortal(directory: string, application?: string) {
  const installed = join(directory, 'node_modules/test-storage');
  await mkdir(installed, { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ dependencies: { 'test-storage': '1.0.0' } }));
  await writeFile(join(installed, 'package.json'), JSON.stringify({ main: 'index.cjs', redbox: { extension: '.' } }));
  await writeFile(
    join(installed, 'index.cjs'),
    `
    exports.registerRedboxExtension = () => ({ apiVersion: 2, modules: [{ name: 'storage', create() { throw Error('Must not initialize'); } }] });
    exports.inspectPrismaStagedStorage = exports.ensurePrismaStagedStorageIndexes = async () => [];
  `
  );
  return createPortalFastifyApplication({
    appPath: directory,
    http: { declarations: [getMetaRoute] },
    log: nothingLogger,
    files: application ? { application } : undefined,
    env: { REDBOX_SESSION_SECRET: 'queue-preflight-secret-at-least-32-characters' },
  });
}

describe('production queue index preflight', () => {
  it('blocks record definition bootstrap and delivery startup when a SIEM index is missing', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sr-siem-preflight-'));
    const sandbox = sinon.createSandbox();
    try {
      const portal = await createPreflightPortal(directory);
      const inspect = stubModule(maintenance, 'prepareSelectedPersistenceIndexes', sandbox).resolves({
        mode: 'inspect',
        ready: false,
        groups: [{ group: 'siem', collection: 'securityevent', name: 'eventId_1', index: 'missing' }],
      });
      const recordTypes = sandbox.spy(portal.data.reference.types, 'get');
      const workers = sandbox.spy(portal.providers.siem, 'get');
      await assert.rejects(portal.application.initialize(), /Persistence indexes are not ready/);
      sinon.assert.calledOnceWithMatch(inspect, portal.owner, 'inspect');
      sinon.assert.notCalled(recordTypes);
      sinon.assert.notCalled(workers);
      await portal.application.stop();
    } finally {
      sandbox.restore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  for (const mongoOverride of [false, true]) {
    it(`selects only effective backends before initializing modules (Mongo override: ${mongoOverride})`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'sr-queue-preflight-'));
      const boundary = new Error('Observed startup preflight boundary');
      const inspect = stubModule(maintenance, 'prepareSelectedPersistenceIndexes').rejects(boundary);
      try {
        const application = join(directory, 'application.cjs');
        await writeFile(
          application,
          'module.exports=' +
            JSON.stringify({
              agendaQueue: {
                options: {
                  backend: 'sqs',
                  db: 'mongodb://unselected.invalid/jobs',
                  sqs: { queueUrl: 'https://sqs.example.invalid/jobs' },
                },
                jobs: {
                  ...Object.fromEntries(Object.keys(agendaQueueDefaultJobs).map(name => [name, { backend: 'sqs' }])),
                  ...(mongoOverride ? { extra: { fnName: 'solrsearchservice.solrDelete', backend: 'mongodb' } } : {}),
                },
              },
            })
        );
        const portal = await createPreflightPortal(directory, application);
        await assert.rejects(portal.application.initialize(), error => error === boundary);
        assert.equal(inspect.callCount, 1);
        assert.deepEqual(
          inspect.firstCall.args[2]?.agenda,
          mongoOverride ? portal.config.agendaQueue.options : undefined
        );
        await portal.application.stop();
        assert.equal(persistenceStatus(portal.owner).pools, 0);
      } finally {
        inspect.restore();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
});
