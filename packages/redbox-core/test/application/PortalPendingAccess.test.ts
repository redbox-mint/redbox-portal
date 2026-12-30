import { stubModule } from '../support/native-module-stubs.js';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sinon from 'sinon';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { createPortalFastifyApplication } from '../../src/application/portal/application.js';
import * as maintenance from '../../src/persistence/maintenance.js';
import * as exportPersistence from '../../src/persistence/exports/runtime.js';
import * as identity from '../../src/persistence/identity/runtime.js';
import type { IdentityPersistenceInput } from '../../src/persistence/identity/runtime.js';

import { getMetaRoute } from '../../src/api-routes/groups/records.js';

const require = createRequire(import.meta.url);

describe('production pending record access binding', () => {
  afterEach(() => sinon.restore());
  it('binds persistence user writes to the owned invitation mutation and propagates failures', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'sr-pending-access-'));
    try {
      const installed = join(directory, 'node_modules/test-storage');
      await mkdir(installed, { recursive: true });
      await writeFile(join(directory, 'package.json'), JSON.stringify({ dependencies: { 'test-storage': '1.0.0' } }));
      await writeFile(
        join(installed, 'package.json'),
        JSON.stringify({ main: 'index.cjs', redbox: { extension: '.' } })
      );
      await writeFile(
        join(installed, 'index.cjs'),
        `
        exports.registerRedboxExtension = () => ({ apiVersion: 2, modules: [{ name: 'storage', create() { throw Error('Must not initialize'); } }] });
        exports.inspectPrismaStagedStorage = exports.ensurePrismaStagedStorageIndexes = async () => [];
      `
      );
      stubModule(maintenance, 'prepareSelectedPersistenceIndexes').resolves({ ready: true } as any);
      for (const group of [
        'cache',
        'migration',
        'reference',
        'configuration',
        'progress',
        'harvest',
        'email',
        'siem',
        'figshare',
      ]) {
        const module = require(`../../src/persistence/${group}/runtime`);
        stubModule(module, `initialize${group[0].toUpperCase() + group.slice(1)}Persistence`).resolves();
      }
      stubModule(exportPersistence, 'initializeExportPersistence').resolves();
      const boundary = new Error('identity binding observed');
      let binding: IdentityPersistenceInput | undefined;
      stubModule(identity, 'initializeIdentityPersistence').callsFake(async (_owner, input) => {
        binding = input;
        throw boundary;
      });
      const portal = await createPortalFastifyApplication({
        appPath: directory,
        http: { declarations: [getMetaRoute] },
        log: nothingLogger,
        env: { REDBOX_SESSION_SECRET: 'pending-access-secret-at-least-32-characters' },
      });
      const assign = sinon.stub().resolves(2);
      sinon.stub(portal.data.users, 'get').returns({ findAndAssignAccessToRecords: assign } as any);
      await assert.rejects(portal.application.initialize(), error => error === boundary);
      assert.ok(binding, 'production startup must supply identity persistence effects');
      assert.equal(await binding.assignPendingAccess({ email: 'invited@example.invalid', id: 'user-id' }), 2);
      assert.deepEqual(assign.firstCall.args, ['invited@example.invalid', 'user-id']);
      const failure = new Error('invitation mutation failed');
      assign.rejects(failure);
      await assert.rejects(
        binding.assignPendingAccess({ email: 'invited@example.invalid', id: 'user-id' }),
        error => error === failure
      );
      await portal.application.stop();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
