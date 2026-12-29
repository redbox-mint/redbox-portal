import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fastify from 'fastify';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { createPortalFastifyApplication } from '../../../src/application/portal/application';
import { StaticOwnershipTable } from '../../../src/http/fastify/staticOwnership';
import { coreRouteName } from '../../../src/http/fastify/routes';
import { resumableUploadRoutes } from '../../../src/http/express/resumableUploads';
import { progressSocketHttpOwners } from '../../../src/http/express/progressSockets';
import { persistenceStatus } from '../../../src/persistence/runtime';
import { getMetaRoute } from '../../../src/api-routes/groups/records';

describe('complete production static ownership declarations', function () {
  this.timeout(30000);
  for (const rootContext of ['', '/portal'])
    it(`constructs every owner with Companion, TUS, sockets, OIDC and AAF present (${rootContext || '/'})`, async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'fm032-ownership-'));
      let portal: Awaited<ReturnType<typeof createPortalFastifyApplication>> | undefined;
      try {
        const extension = path.join(directory, 'node_modules/ownership-storage');
        await mkdir(extension, { recursive: true });
        await writeFile(
          path.join(directory, 'package.json'),
          JSON.stringify({ dependencies: { 'ownership-storage': '1.0.0' } })
        );
        await writeFile(
          path.join(extension, 'package.json'),
          JSON.stringify({ main: 'index.cjs', redbox: { extension: '.' } })
        );
        await writeFile(
          path.join(extension, 'index.cjs'),
          `const storage = require(${JSON.stringify(require.resolve('@researchdatabox/sails-hook-redbox-storage-mongo/extension'))});
exports.inspectPrismaStagedStorage = storage.inspectPrismaStagedStorage;
exports.ensurePrismaStagedStorageIndexes = storage.ensurePrismaStagedStorageIndexes;
exports.registerRedboxExtension = () => ({...storage.registerRedboxExtension(), apiVersion: 2});`
        );
        const config = path.join(directory, 'config.cjs');
        await writeFile(
          config,
          'module.exports=' +
            JSON.stringify({
              server: { rootContext },
              brandingConfigurationDefaults: { auth: { active: ['local', 'aaf', 'oidc'] } },
              redboxSession: { secret: 'fm032-offline-ownership-secret-at-least-32-characters' },
              companion: {
                enabled: true,
                secret: 'fm032-offline-companion-secret-at-least-32-characters',
                providerOptions: { drive: { key: 'synthetic-key', secret: 'synthetic-secret' } },
                uploadUrls: ['https://portal.example.invalid/uploads'],
              },
            })
        );
        portal = await createPortalFastifyApplication({
          appPath: directory,
          log: nothingLogger,
          files: { application: config },
          env: {},
          argv: [],
          http: { declarations: [getMetaRoute], progress: true, pages: {}, actions: undefined, portals: ['rdmp'] },
        });
        const { ownership, routePlan } = portal.installation;
        const table = new StaticOwnershipTable(
          ownership.declarations,
          ownership.configuration,
          rootContext,
          routePlan,
          []
        );
        const paths = new Set(ownership.declarations.map(owner => owner.route.path));
        for (const optional of [
          '/user/login_oidc',
          '/user/begin_oidc',
          '/user/login_aaf',
          '/companion',
          '/companion/*companionPath',
          '/companion/*transportPath',
          ...resumableUploadRoutes.map(route => route.path),
          ...progressSocketHttpOwners('https://portal.example.invalid').map(owner => owner.route.path),
        ])
          assert(paths.has(optional), `Optional owner is missing: ${optional}`);
        assert(portal.installation.raw, 'Raw uploads/progress/Companion are selected');
        assert.equal(portal.config.companion.enabled, true);
        assert.deepEqual(portal.config.brandingConfigurationDefaults.auth.active, ['local', 'aaf', 'oidc']);
        const names = new Set(table.snapshot().map(row => row.name));
        for (const { route } of ownership.declarations)
          assert(names.has(coreRouteName(route.method, route.path)), `${route.method} ${route.path}`);
        const app = fastify();
        try {
          const selections: ReturnType<typeof table.select>[] = [];
          const select = async (method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS', url: string) => {
            const response = await app.inject({ method, url });
            assert.equal(response.statusCode, 204, url);
            const owners = selections.shift();
            assert(owners, url);
            return owners;
          };
          app.addHook('onRequest', async (request, reply) => {
            selections.push(table.select(request));
            return reply.code(204).send();
          });
          app.all('/*', async () => assert.fail('Selection hook did not run'));
          for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
            for (const tail of ['', '/', '/drive/list', '/api/transfer']) {
              const selected = await select(method, rootContext + '/companion' + tail);
              assert(selected.some(owner => owner.binding.route.declaration.path.startsWith('/companion')));
            }
            const siblings = await select(method, rootContext + '/companion-other/health');
            assert(!siblings.some(owner => owner.binding.route.declaration.path.startsWith('/companion')));
          }
          for (const prefix of ['record', 'companion/record']) {
            const url = rootContext + '/default/rdmp/' + prefix + '/record-id/attach/attachment-id';
            for (const method of ['GET', 'HEAD'] as const) {
              const matches = (await select(method, url)).filter(owner => owner.binding.route.declaration.action === 'doAttachment');
              assert.deepEqual(matches.map(owner => owner.binding.route.declaration.method), ['get', 'all']);
              assert.deepEqual(matches.map(owner => owner.fallsThrough), [method === 'HEAD', false]);
            }
          }
        } finally {
          await app.close();
        }
        assert.equal(persistenceStatus(portal.owner).pools, 0, 'Offline construction acquires no database pools');
      } finally {
        try {
          await portal?.application.stop();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    });
});
