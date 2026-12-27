import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { availablePort } from './authenticationFixture';
import { brunoProviders, collection, runApiBruno } from './apiBruno';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { createPortalFastifyApplication, createPortalFastifyHost } from '../../../src/application/portal';
import { prepareSelectedPersistenceIndexes } from '../../../src/persistence/maintenance';
import { selectedAgendaMongoOptions } from '../../../src/queues/indexes';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime';
import { getBrandingRepository } from '../../../src/persistence/branding/runtime';
import { HttpIdentity } from '../../../src/http/express/identity';
import { requestContext } from '../../../src/http/context';
import { persistenceStatus } from '../../../src/persistence/runtime';
import type { ApiRouteSource } from '../../../src/http/fastify/routes';

const root = path.resolve(__dirname, '../../../../..');
const { migratedDeclarations }: { migratedDeclarations: readonly ApiRouteSource[] } = require(
  path.join(root, 'support/specs/fastify-migration/evidence/reconcile-FM-028.cjs')
);

describe('FM-028 existing complete P3 Bruno API profiles on Fastify', function () {
  this.timeout(900000);
  it('runs reference, identity, mutation, schema and query profiles through the ordinary production modules', async () => {
    const { mongo, solrPort } = brunoProviders();
    const port = await availablePort();
    const publicUrl = 'http://127.0.0.1:' + port;
    const uri = new URL(mongo);
    uri.pathname = '/fm028_bruno_' + randomUUID();
    const client = new MongoClient(uri.href, { directConnection: true });
    const directory = await mkdtemp(path.join(tmpdir(), 'fm028-bruno-'));
    let owned = false;
    let stop: (() => Promise<void>) | undefined;
    try {
      await client.connect();
      assert.match((await client.db().admin().command({ buildInfo: 1 })).version, /^9\./);
      assert.equal(
        await client
          .db()
          .collections()
          .then(rows => rows.length),
        0,
        'Disposable empty database required'
      );
      owned = true;
      const providers = ['@researchdatabox/sails-hook-redbox-storage-mongo', 'redbox-hook-dev'];
      await writeFile(
        path.join(directory, 'package.json'),
        JSON.stringify({
          name: 'fm028-bruno',
          version: '1.0.0',
          dependencies: Object.fromEntries(providers.map(name => [name, '1.0.0'])),
        })
      );
      for (const name of providers) {
        const location = path.join(directory, 'node_modules', name);
        await mkdir(location, { recursive: true });
        await writeFile(
          path.join(location, 'package.json'),
          JSON.stringify({
            name,
            version: '1.0.0',
            main: 'index.cjs',
            redbox: { extension: './index.cjs' },
          })
        );
        // Only the fixture registration envelope changes version. All actual
        // domains, forms, workflows and configuration still come from the package.
        // This is not bundled-hook migration/release qualification (FM-038).
        await writeFile(
          path.join(location, 'index.cjs'),
          'const original=require(' +
            JSON.stringify(require.resolve(name + '/extension')) +
            ');\n' +
            'Object.assign(exports,original);\n' +
            'exports.inspectPrismaStagedStorage=original.inspectPrismaStagedStorage;\n' +
            'exports.ensurePrismaStagedStorageIndexes=original.ensurePrismaStagedStorageIndexes;\n' +
            'exports.registerRedboxExtension=()=>({...original.registerRedboxExtension(),apiVersion:2});\n'
        );
      }
      for (const name of ['views', 'assets']) await symlink(path.join(root, name), path.join(directory, name));
      const lookup: { recordGraphql: object; vocab: { queries: object } } = JSON.parse(
        await readFile(path.join(root, 'test/resources/config/named-query-lookups.json'), 'utf8')
      );
      const config = path.join(directory, 'config.cjs');
      await writeFile(
        config,
        'module.exports=' +
          JSON.stringify({
            server: {
              hostname: '127.0.0.1',
              port,
              rootContext: '',
              publicUrl,
              trustProxy: false,
              stopDeadlineMs: 30000,
            },
            datastores: {
              mongodb: { url: uri.href, maxPoolSize: 4 },
              redboxStorage: { url: uri.href, maxPoolSize: 4 },
            },
            agendaQueue: { options: { db: uri.href, processEvery: '0.05 seconds' } },
            redboxSession: {
              mongoUrl: uri.href,
              cookie: { secure: false },
              secret: 'fm028-bruno-synthetic-secret-000000000000000000001',
            },
            storage: {
              disks: Object.fromEntries(
                ['staging', 'primary', 'figshare-staging'].map(name => [
                  name,
                  { driver: 'fs', config: { root: path.join(directory, name) } },
                ])
              ),
            },
            brandingConfigurationDefaults: {
              auth: {
                active: ['local'],
                local: {
                  default: {
                    adminUser: 'admin',
                    adminPw: 'rbadmin',
                    email: 'admin@redboxresearchdata.com.au',
                    token: 'fm028-api-token',
                  },
                },
              },
            },
            bootstrap: { bootstrapDataPath: path.join(root, 'bootstrap-data') },
            recordGraphql: lookup.recordGraphql,
            vocab: { queries: lookup.vocab.queries, bootstrapRvaImports: false, bootstrapFigshareImports: false },
            companion: { enabled: false },
            i18n: { next: { init: { debug: false } } },
            recordSchema: { enabled: true, unknownProperties: 'allow' },
            recordValidation: { mode: 'shadow' },
            recordtype: { dataPublication: { recordValidation: { mode: 'enforce' } } },
            solr: {
              clientSleepTimeMillis: 0,
              cores: {
                default: {
                  options: {
                    host: '127.0.0.1',
                    port: solrPort,
                    core: 'redbox',
                  },
                },
              },
            },
          })
      );
      const portal = await createPortalFastifyApplication({
        appPath: directory,
        log: nothingLogger,
        files: { application: config },
        env: {},
        argv: [],
        localesDirectory: path.join(root, 'language-defaults'),
        http: { actions: undefined, declarations: migratedDeclarations, portals: ['rdmp'] },
      });
      stop = () => portal.application.stop();
      const { datastores, redboxSession } = portal.config;
      assert(datastores.mongodb.url === uri.href && datastores.redboxStorage.url === uri.href, 'Unexpected Bruno datastore');
      assert(redboxSession.mongoUrl === uri.href && redboxSession.dbName === undefined, 'Unexpected Bruno session store');
      await prepareSelectedPersistenceIndexes(portal.owner, 'ensure', {
        storage: portal.preflight,
        agenda: selectedAgendaMongoOptions(portal.config.agendaQueue),
        session: portal.config.redboxSession,
      });
      const brand = () => portal.data.reference.branding.get().getBrand('default');
      const { host } = await createPortalFastifyHost(portal, {
        prepare: undefined,
        authentication: () => ({
          identity: new HttpIdentity(getIdentityRepositories(portal.owner)),
          accounts: portal.data.accounts.get(),
          config: { active: ['local'] },
          brand,
        }),
        login: {
          credentialFields: ['username', 'password'],
          validContext: (b, p) => b === 'default' && p === 'rdmp',
          brandId: () => brand().id,
          postLoginPath: () => '/default/rdmp/home',
          audit: async (action, actor) => {
            await portal.data.users.get().addUserAuditEvent({ ...actor }, action, { brandId: brand().id });
          },
          loginFailure: async () => {},
        },
        policies: {
          branding: {
            getBrand: (key, withRoles) => getBrandingRepository(portal.owner).getBrand(key, withRoles),
          },
          pathRules: portal.data.reference.pathRules,
          defaultUnauthenticatedRole: () => undefined,
          emitRequestFailure: async (request, eventType, source) => {
            const context = requestContext(request);
            await portal.providers.security.get().emitSecurityEvent({
              brandId: context.brand.id,
              portalId: context.portal,
              eventType,
              source,
              category: 'authorization',
              requestContext: { method: request.method, path: request.url.split('?')[0] },
            });
          },
        },
      });
      stop = () => host.stop();
      await host.initialize();
      await host.activate();
      assert.equal(host.address()?.port, port);
      const selected: string[] = [];
      const folders = [
        '1 - Record Management',
        '2 - User Management',
        '4 - Form Management',
        '5 - Record Type Management',
        '6 - Administration',
        '7 - App Config',
        '9 - Harvesting',
        '10 - Translation',
        '12 - Dashboard Config',
        '13 - Named Query',
        '14 - Report Config',
        '15 - Record Schemas',
        '15 - SIEM',
        '16 - Record Schema Writes',
      ];
      for (const folder of folders) {
        const prefix = '1 - REST API/' + folder;
        for (const name of await readdir(path.join(collection, prefix))) {
          if (!name.endsWith('.bru')) continue;
          // The three P5 attachment operations are outside the combined G3 selection.
          if (folder === '1 - Record Management' && [
            'Add attachment to Datarecord.bru',
            'Get Attachment for Datarecord.bru',
            'List Attachments for Datarecord.bru',
          ].includes(name)) continue;
          selected.push(prefix + '/' + name);
        }
      }
      await runApiBruno('P3-API', publicUrl, selected);
      await host.stop();
      stop = undefined;
      assert.equal(persistenceStatus(portal.owner).pools, 0);
    } finally {
      try {
        await stop?.();
      } finally {
        try {
          if (owned) await client.db().dropDatabase();
        } finally {
          try {
            await client.close();
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        }
      }
    }
  });
});
