import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import {
  createPortalHost,
  createPortalFastifyApplication,
  createPortalFastifyHost,
} from '../../../src/application/portal';
import { prepareSelectedPersistenceIndexes } from '../../../src/persistence/maintenance';
import { selectedAgendaMongoOptions } from '../../../src/queues/indexes';
import { initializeOwnedBrandingPersistence, getBrandingRepository } from '../../../src/persistence/branding/runtime';
import { initializeOwnedIdentityPersistence, getIdentityRepositories } from '../../../src/persistence/identity/runtime';
import { initializeOwnedReferencePersistence, getReferenceRepositories } from '../../../src/persistence/reference/runtime';
import { HttpIdentity } from '../../../src/http/express/identity';
import { BrandingModel } from '../../../src/model/storage/BrandingModel';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes';
import { pilotSolrPort } from '../mongoFixture';
import { coreRouteName, type ApiRouteSource } from '../../../src/http/fastify/routes';
import type { ResolvedPortalInstallation } from '../../../src/application/portal/installation';
import { addDataStreamsRoute, updateMetaRoute } from '../../../src/api-routes/groups/records';
import { deletedRecordSessionListRoute } from '../../../src/api-routes/groups/deleted-records';
import { progressOperationRoutes, progressSocketGrantRoute } from '../../../src/http/progressRoutes';
import { brandingUploadRoutes, resumableUploadRoutes } from '../../../src/http/uploadRoutes';
import { datastreamReadRoutes } from '../../../src/http/datastreamRoutes';
import { assertOwnedHttpClosed } from './ownedCleanup';
import { queryExplorerRoutes, recordGraphqlRoutes, recordSchemaReadRoutes } from '../../../src/http/readRoutes';
import { mutationDeclarations } from '../../../src/http/mutationRoutes';
import { integrationDeclarations } from '../../../src/http/integrationRoutes';
import { identityAdministrationDeclarations } from '../../../src/http/identityRoutes';
import { initializeOwnedPersistence, cleanupPersistence, persistenceStatus } from '../../../src/persistence/runtime';
import type { PoliciesConfig } from '../../../src/config/policies.config';
import { requestContext } from '../../../src/http/context';
import { authenticationRoutes } from '../../../src/http/authenticationRoutes';
import { brandingDeliveryRoutes, dynamicAssetRoutes, fontDeliveryRoute } from '../../../src/http/assetRoutes';
import { pageRoutes } from '../../../src/http/pageRoutes';
import { emailTemplateRoutes } from '../../../src/http/express/emailTemplates';
import { savedGridRoutes } from '../../../src/http/express/savedGrids';
import { emailTemplatePageController } from '../../../src/http/controllers/BrowserControllers';
import { savedGridController } from '../../../src/http/controllers/EditorControllers';
import { resolveEffectivePolicies } from '../../../src/http/policyConfiguration';
import { pageRootRoute } from '../../../src/http/express/pages';
import { requestPathname } from '../../../src/http/fastify/router';

// Use the Express mounts as the independent authority for operations and guard order.
function checkEditorSelection(plan: ResolvedPortalInstallation): string[] {
  assert.equal(emailTemplateRoutes.length, 17);
  assert.equal(savedGridRoutes.length, 7);
  const names: string[] = [];
  for (const { sources, factory, required, email } of [
    {
      sources: emailTemplateRoutes,
      factory: emailTemplatePageController,
      required: ['nocache', 'brandingandportal', 'browseractor', 'emailtemplateadmin', 'checkauth'],
      email: true,
    },
    {
      sources: savedGridRoutes,
      factory: savedGridController,
      required: ['nocache', 'brandingandportal', 'browseractor', 'gridadmin', 'namedquerymutationcsrf', 'checkauth'],
      email: false,
    },
  ]) {
    const controllers = plan.controllerPlan.controllers.filter(entry => entry.declaration.name === factory.name);
    assert.equal(controllers.length, 1, factory.name);
    const [controller] = controllers;
    assert(controller);
    assert.equal(controller.provider, 'core', factory.name);
    assert.strictEqual(controller.declaration, factory, factory.name);
    assert.equal(plan.bindings.filter(binding => binding.factory === factory).length, 1, factory.name);
    const actions = sources.map(source => source.action);
    assert.deepEqual([...controller.declaration.actions].sort(), [...actions, ...(email ? ['page'] : [])].sort());

    for (const source of sources) {
      const name = coreRouteName(source.method, source.path);
      names.push(name);
      const selected = plan.routePlan.routes.filter(route => route.declaration.name === name);
      assert.equal(selected.length, 1, name);
      const [route] = selected;
      assert(route);
      assert.equal(route.provider, '@researchdatabox/redbox-core', name);
      assert(!route.replaced && !route.aliasOf, name);
      assert.equal(source.controller, factory.name, name);
      assert.deepEqual(route.declaration, { ...source, name, access: { kind: 'policies', names: required } }, name);
      const configured = resolveEffectivePolicies(source, plan.policyConfiguration);
      assert.deepEqual(route.effectivePolicies, [
        ...required,
        ...configured.filter(policy => policy === false || !required.includes(policy)),
      ], name);
      // Grid mutations enforce CSRF inside namedquerymutationcsrf. Email writes add a separate guard.
      assert.equal(route.effectiveCsrf, email && source.method !== 'get' ? 'protect' : 'none', name);
      const bindings = plan.routePlan.bindings.filter(binding => binding.route === route);
      const expected = ['action:' + source.method.toUpperCase()];
      if (source.method === 'get') expected.push('implicit-head:HEAD');
      assert.deepEqual(bindings.map(binding => binding.kind + ':' + binding.method).sort(), expected, name);
    }
  }
  assert.equal(new Set(names).size, 24);
  return names;
}

function checkSelection(plan: ResolvedPortalInstallation, declarations: readonly ApiRouteSource[], pages: boolean) {
  assert(declarations.length > 0);
  const { routes, bindings } = plan.routePlan;
  const names = declarations.map(row => coreRouteName(row.method, row.path));
  assert.equal(Boolean(plan.pages), pages);
  assert.equal(Boolean(plan.pageDeclaration), pages);
  assert.equal(Boolean(plan.editors), pages);
  if (pages) {
    // Browser precedence can reorder selected APIs. Check the complete set and the executable bindings.
    const browser = [
      ...pageRoutes, ...authenticationRoutes, ...brandingDeliveryRoutes, fontDeliveryRoute,
      ...dynamicAssetRoutes, pageRootRoute,
    ];
    const expected = [...names, ...checkEditorSelection(plan)];
    for (const source of browser) {
      const name = coreRouteName(source.method, source.path);
      expected.push(name);
      const selected = routes.filter(route => route.declaration.name === name);
      assert.equal(selected.length, 1, name);
      const route = selected[0]!;
      assert(bindings.some(binding => binding.route === route && binding.kind === 'action'), name);
      if (!route.replaced) {
        assert.equal(route.declaration.method, source.method, name);
        assert.equal(route.declaration.path, source.path, name);
        if ('controller' in source) assert.equal(route.declaration.controller, source.controller, name);
        if ('action' in source) assert.equal(route.declaration.action, source.action, name);
      }
    }
    assert.deepEqual([...plan.scope.included].sort(), expected.sort());
  } else assert.deepEqual(plan.scope.included, names);
  for (const name of names) {
    const selected = routes.filter(route => route.declaration.name === name);
    assert.equal(selected.length, 1, name);
    const route = selected[0]!;
    assert(bindings.some(binding => binding.route === route && binding.kind === 'action'), name);
    if (!route.replaced) {
      const registration = plan.routeRegistrations.find(entry => entry.declaration.name === name);
      assert(registration, name);
      const source = declarations.find(row => coreRouteName(row.method, row.path) === name);
      assert(source, name);
      assert.strictEqual(registration.allSource ?? registration.declaration.api, source, name);
      assert.equal(route.declaration.controller, source.controller, name);
      assert.equal(route.declaration.action, source.action, name);
      assert.deepEqual(route.effectivePolicies, registration.effectivePolicies, name);
      assert.equal(route.effectiveCsrf, registration.effectiveCsrf, name);
    }
  }
  const targets = {
    uploads: [addDataStreamsRoute],
    downloads: datastreamReadRoutes,
    brandingUploads: brandingUploadRoutes,
    resumableUploads: resumableUploadRoutes,
    progress: [...progressOperationRoutes, progressSocketGrantRoute],
    metadataUpdates: [updateMetaRoute],
    guardedReads: [deletedRecordSessionListRoute, ...queryExplorerRoutes, ...recordGraphqlRoutes],
    schemaReads: recordSchemaReadRoutes,
    identities: identityAdministrationDeclarations,
    integrations: integrationDeclarations,
    mutations: mutationDeclarations.filter(row =>
      row.controller !== updateMetaRoute.controller || row.action !== updateMetaRoute.action),
  } satisfies Record<keyof typeof plan.httpOwners, readonly { controller: string; action: string }[]>;
  assert.deepEqual(Object.keys(plan.httpOwners).sort(), Object.keys(targets).sort());
  for (const [key, rows] of Object.entries(targets)) {
    const expected = routes.filter(route => !route.effectivePolicies.includes(false) &&
      // Attachment GET and TUS ALL share doAttachment.
      (key !== 'downloads' || route.declaration.method !== 'all') &&
      (key !== 'resumableUploads' || route.declaration.method === 'all') &&
      rows.some(row => row.controller === route.declaration.controller && row.action === route.declaration.action));
    const actual = Object.entries(plan.httpOwners).find(([name]) => name === key)?.[1];
    assert(actual);
    assert.equal(actual.length, expected.length, key);
    for (const route of expected) assert(actual.includes(route), key);
  }
}

export const referenceOrigin = 'https://portal.example.invalid';
/** Real production application, resolved installation and host. Only disposable
 * configuration and persisted data are supplied by this fixture. */
export async function referenceProductionFixture(
  nativeHost: boolean,
  policyConfiguration?: PoliciesConfig,
  beforePrepare?: () => () => void,
  scope?: {
    readonly declarations: readonly ApiRouteSource[];
    readonly referenceForms?: { beforeActivation(url: string): Promise<void> };
    readonly configuration?: Record<string, unknown>;
    readonly env?: Record<string, string>;
    readonly sessionCookie?: Record<string, unknown>;
    readonly rootContext?: string;
    readonly log?: typeof nothingLogger;
    readonly pages?: import('../../../src/application/portal/pageHttpPlan').PortalPageOptions;
    /** Write installed artifacts/configuration only, before production discovery. */
    readonly artifacts?: (directory: string, providerDirectory: string) => Promise<void>;
    /** Installed API2 provider hooks; no alternate host/controller composition. */
    readonly hooksModule?: string;
    readonly httpBindings?: import('../../../src/application/portal/installation').PortalFastifySelection['bindings'];
    readonly actions?: Readonly<Record<string, import('../../../src/http/actions/configuredActions').ConfiguredAction>>;
    readonly bindings?: import('../../../src/application/portal/application').PortalApplicationOptions['bindings'];
  }
) {
  assert(
    process.env.HTTP_PILOT_TEST_MONGO_URL && process.env.HTTP_READ_SOLR_PORT,
    'Disposable Mongo and Solr required'
  );
  const solrPort = pilotSolrPort();
  const declarations = scope?.declarations ?? referenceReadDeclarations;
  for (const key of ['datastores', 'redboxSession'])
    assert(!Object.hasOwn(scope?.configuration ?? {}, key), 'Fixture owns ' + key);
  const uri = new URL(process.env.HTTP_PILOT_TEST_MONGO_URL);
  assert(uri.protocol === 'mongodb:' && uri.hostname === '127.0.0.1' && uri.port === '27028' &&
    uri.pathname === '/sr_p4_http' && !uri.search && !uri.username && !uri.password && !uri.hash,
    'Expected the isolated HTTP Mongo provider');
  uri.pathname = `/fm023_${randomUUID()}`;
  const client = new MongoClient(uri.href);
  const directory = await mkdtemp(path.join(tmpdir(), 'fm023-production-'));
  let connected = false;
  let stop: (() => Promise<void>) | undefined;
  async function cleanup() {
    try {
      await stop?.();
    } finally {
      try {
        if (connected) await client.db().dropDatabase();
      } finally {
        try {
          await client.close();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    }
  }
  try {
    await client.connect();
    assert.equal(client.db().databaseName, uri.pathname.slice(1));
    connected = true;
    assert.match((await client.db().admin().command({ buildInfo: 1 })).version, /^9\./);
    await mkdir(path.join(directory, 'locales', 'en'), { recursive: true });
    await writeFile(
      path.join(directory, 'locales', 'en', 'translation.json'),
      JSON.stringify({ greeting: 'Hello', nested: { key: 'Nested' } })
    );
    await writeFile(
      path.join(directory, 'package.json'),
      JSON.stringify({ name: 'fm023-consumer', version: '1.0.0', dependencies: { 'fm023-storage': '1.0.0' } })
    );
    const providerDirectory = path.join(directory, 'node_modules', 'fm023-storage');
    await mkdir(providerDirectory, { recursive: true });
    await writeFile(
      path.join(providerDirectory, 'package.json'),
      JSON.stringify({
        name: 'fm023-storage',
        version: '1.0.0',
        main: 'index.cjs',
        redbox: { extension: './index.cjs' },
      })
    );
    const storageEntry = require.resolve('@researchdatabox/sails-hook-redbox-storage-mongo/extension');
    // The same real storage module/migrations/preflight as G2; this fixture's
    // installed provider declares the appropriate extension API version only.
    await writeFile(
      path.join(providerDirectory, 'index.cjs'),
      'const storage=require(' +
        JSON.stringify(storageEntry) +
        ');\nexports.inspectPrismaStagedStorage=storage.inspectPrismaStagedStorage; exports.ensurePrismaStagedStorageIndexes=storage.ensurePrismaStagedStorageIndexes;\nexports.registerRedboxExtension=()=>({...storage.registerRedboxExtension(),apiVersion:' +
        (nativeHost ? '2' : '1') +
        (nativeHost && scope?.hooksModule
          ? ',hooks:require(' + JSON.stringify(scope.hooksModule) + ').replacementHooks'
          : '') +
        '});'
    );
    for (const name of ['views', 'assets', '.tmp/public']) await mkdir(path.join(directory, name), { recursive: true });
    if (scope?.pages)
      await cp(path.resolve(__dirname, '../../../../../views'), path.join(directory, 'views'), { recursive: true });
    await scope?.artifacts?.(directory, providerDirectory);
    const configFile = path.join(directory, 'config.cjs');
    await writeFile(
      configFile,
      'module.exports=' +
        JSON.stringify({
          server: {
            rootContext: scope?.rootContext ?? '/portal',
            hostname: '127.0.0.1',
            port: 0,
            trustProxy: true,
            stopDeadlineMs: 30000,
            publicUrl: referenceOrigin,
          },
          datastores: { mongodb: { url: uri.href, maxPoolSize: 4 }, redboxStorage: { url: uri.href, maxPoolSize: 4 } },
          redboxSession: {
            name: 'fm023.sid',
            adapter: 'mongo',
            collection: 'referenceSessions',
            mongoUrl: uri.href,
            secret: 'fm023-root-secret-000000000000000000000001',
            cookie: { secure: false, httpOnly: true, sameSite: 'lax', ...scope?.sessionCookie },
          },
          companion: { enabled: false },
          storage: {
            disks: {
              staging: { driver: 'fs', config: { root: path.join(directory, 'staging') } },
              'figshare-staging': { driver: 'fs', config: { root: path.join(directory, 'figshare') } },
              primary: { driver: 'gridfs', config: { url: uri.href, bucketName: 'recordBytes' } },
            },
          },
          auth: {
            roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
            rules: [{ path: '/:branding/:portal(/*)', role: 'Admin', can_update: true }],
          },
          brandingConfigurationDefaults: {
            auth: {
              active: ['local'],
              local: {
                default: {
                  adminUser: 'pilot-admin',
                  adminPw: 'pilot-password',
                  email: 'synthetic@example.invalid',
                  token: 'pilot-api-token',
                },
              },
            },
          },
          solr: {
            cores: {
              default: {
                options: { host: '127.0.0.1', port: solrPort, core: 'redbox' },
              },
            },
            clientSleepTimeMillis: 0,
          },
          agendaQueue: { options: { processEvery: '0.05 seconds' } },
          bootstrap: { bootstrapDataPath: path.join(directory, 'bootstrap') },
          vocab: { bootstrapRvaImports: false, bootstrapFigshareImports: false },
          recordtype: { dataRecord: { packageType: 'dataRecord', searchable: true } },
          recordSchema: { enabled: true },
          record: {
            contextVariables: { requestHeader: { source: 'request', type: 'header', field: 'x-fixture-context' } },
          },
          ...scope?.configuration,
          dashboardview: {
            referenceView: {
              name: 'referenceView',
              titleLabelKey: 'Reference',
              dashboardType: 'dataRecord',
              sourceRecordType: 'dataRecord',
              steps: [
                { name: 'draft', sourceRecordType: 'dataRecord', fetchMode: 'workflowStage', workflowStage: 'draft' },
              ],
            },
          },
        })
    );
    const options = {
      appPath: directory,
      actions: scope?.actions,
      bindings: scope?.bindings,
      files: { application: configFile },
      env: scope?.env ?? {},
      argv: [],
      log: scope?.log ?? nothingLogger,
      localesDirectory: path.join(directory, 'locales'),
    };
    const portal = nativeHost
      ? await createPortalFastifyApplication({
          ...options,
          http: {
            declarations,
            progress: false,
            pages: scope?.pages,
            policyConfiguration,
            actions: scope?.actions,
            portals: ['rdmp'],
            bindings: scope?.httpBindings,
          },
        })
      : await createPortalHost({ ...options, ...scope?.pages, policyConfiguration, portals: ['rdmp'] });
    const { owner, data } = portal;
    stop = () => portal.application.stop();
    const { datastores, redboxSession, server } = portal.config;
    assert(datastores.mongodb.url === uri.href && datastores.redboxStorage.url === uri.href &&
      redboxSession.mongoUrl === uri.href && redboxSession.dbName === undefined &&
      redboxSession.collection === 'referenceSessions', 'Unexpected reference datastore');
    const selectedServer = scope?.configuration?.server;
    const hostname = selectedServer && typeof selectedServer === 'object' && 'hostname' in selectedServer
      ? selectedServer.hostname
      : '127.0.0.1';
    assert(hostname === '127.0.0.1' || (scope?.pages && hostname === '0.0.0.0'));
    assert.equal(server.hostname, hostname);
    assert.equal(server.rootContext, scope?.rootContext ?? '/portal');
    await prepareSelectedPersistenceIndexes(owner, 'ensure', {
      storage: portal.preflight,
      agenda: selectedAgendaMongoOptions(portal.config.agendaQueue),
      session: portal.config.redboxSession,
    });
    await initializeOwnedBrandingPersistence(owner);
    await initializeOwnedReferencePersistence(owner);
    const branding = getBrandingRepository(owner),
      refs = getReferenceRepositories(owner);
    const brand = await branding.createBrand({ name: 'default', id: '000000000000000000000011' });
    const otherBrand = await branding.createBrand({ name: 'other', id: '000000000000000000000012' });
    // The real portal must bind its own pending-access writer during startup.
    const seed = { config: owner.config, log: owner.log };
    initializeOwnedPersistence(seed);
    try {
      await initializeOwnedBrandingPersistence(seed);
      await initializeOwnedIdentityPersistence(seed);
      const identities = getIdentityRepositories(seed);
      const role = await identities.create('role', { id: '000000000000000000000013', name: 'Admin', branding: brand.id });
      const reader = await identities.create('role', {
        id: '000000000000000000000014',
        name: 'Researcher',
        branding: brand.id,
      });
      const foreignRole = await identities.create('role', {
        id: '000000000000000000000016',
        name: 'Admin',
        branding: otherBrand.id,
      });
      for (const [id, username, token, roles] of [
        ['000000000000000000000015', 'pilot-admin', 'pilot-api-token', [role.id]],
        ['000000000000000000000017', 'reader', 'reader-token', [reader.id]],
        ['000000000000000000000018', 'foreign', 'foreign-token', [foreignRole.id]],
      ] as const)
        await identities.create('user', {
          id,
          username,
          name: username,
          email: username + '@example.invalid',
          type: 'local',
          password: 'pilot-password',
          token: createHash('sha256').update(token).digest('base64'),
          roles: [...roles],
        });
    } finally {
      await cleanupPersistence(seed);
    }
    await refs.recordTypes.createDefinition({
      id: '000000000000000000000021',
      name: 'dataRecord',
      branding: brand.id,
      packageType: 'dataRecord',
      searchable: true,
    });
    await refs.workflows.createDefinition({
      id: '000000000000000000000022',
      name: 'draft',
      recordType: '000000000000000000000021',
      starting: true,
      hidden: false,
      config: { form: 'dataRecord', authorization: { editRoles: ['Admin'], transitionRoles: ['Admin'] } },
    });
    await refs.forms.createDefinition({
      id: '000000000000000000000023',
      name: 'dataRecord',
      branding: brand.id,
      configuration: {
        name: 'dataRecord',
        type: 'dataRecord',
        componentDefinitions: [
          {
            name: 'title',
            component: { class: 'SimpleInputComponent', config: { type: 'text' } },
            model: { class: 'SimpleInputModel', config: { defaultValue: 'Default title' } },
          },
        ],
      },
    });
    if (scope?.referenceForms) {
      await refs.workflows.createDefinition({
        id: '000000000000000000000024', name: 'review', recordType: '000000000000000000000021',
        starting: false, hidden: false,
        config: { form: 'reviewForm', authorization: { editRoles: ['Admin'], transitionRoles: ['Admin'] } },
      });
      await refs.forms.createDefinition({
        id: '000000000000000000000025', name: 'reviewForm', branding: brand.id,
        configuration: {
          name: 'reviewForm', type: 'dataRecord',
          componentDefinitions: [{
            name: 'rows', model: { class: 'RepeatableModel', config: {} },
            component: { class: 'RepeatableComponent', config: { elementTemplate: {
              name: '', model: { class: 'SimpleInputModel', config: {} },
              component: { class: 'SimpleInputComponent', config: { type: 'text' } },
            } } },
          }],
        },
      });
    }
    let host: Awaited<ReturnType<typeof createPortalFastifyHost>>['host'] |
      Awaited<ReturnType<typeof createPortalHost>>['host'];
    if ('installation' in portal) {
      checkSelection(portal.installation, declarations, !!scope?.pages);
      let identity: HttpIdentity | undefined;
      const plan = await createPortalFastifyHost(portal, {
        prepare: undefined,
        authentication: () => ({
          identity: (identity ??= new HttpIdentity(getIdentityRepositories(owner))),
          accounts: data.accounts.get(),
          config: scope?.pages
            ? data.reference.appConfigs.get().getAppConfigurationForBrand('default').auth ??
              portal.config.brandingConfigurationDefaults.auth
            : { active: ['local'] },
          brand: () => data.reference.branding.get().getBrand('default'),
        }),
        login: {
          credentialFields: ['username', 'password'],
          validContext: (b, p) => (b === 'default' || b === 'other') && p === 'rdmp',
          brandId: name => (name === 'other' ? otherBrand.id : brand.id),
          postLoginPath: (brand, selectedPortal) =>
            scope?.pages
              ? portal.config.server.rootContext +
                '/' +
                brand +
                '/' +
                selectedPortal +
                '/' +
                (
                  data.reference.appConfigs.get().getAppConfigurationForBrand(brand).auth?.local?.postLoginRedir ??
                  portal.config.brandingConfigurationDefaults.auth.local?.postLoginRedir ??
                  'home'
                ).replace(/^\//, '')
              : portal.config.server.rootContext + '/default/rdmp/home',
          audit: async (action, actor, request) => {
            const selected = action === 'login' && request.session.get('branding') === 'other' ? otherBrand : brand;
            await data.users.get().addUserAuditEvent({ ...actor }, action, { brandId: selected.id });
          },
          loginFailure: async () => {},
        },
        policies: {
          branding: { getBrand: (key, withRoles) => branding.getBrand(key, withRoles) },
          pathRules: data.reference.pathRules,
          defaultUnauthenticatedRole: row =>
            data.reference.roles.get().getDefUnathenticatedRole(Object.assign(new BrandingModel(), row)),
          emitRequestFailure: async (request, eventType, source) => {
            const context = requestContext(request);
            await portal.providers.security.get().emitSecurityEvent({
              brandId: context.brand.id,
              portalId: context.portal,
              eventType,
              source,
              category: 'authorization',
              requestContext: {
                method: request.method,
                path: (requestPathname(request.raw.url ?? '/') ?? '/').slice(portal.config.server.rootContext.length),
              },
            });
          },
        },
      });
      assert.strictEqual(plan.resolved, portal.installation);
      host = plan.host;
    } else host = portal.host;
    stop = async () => {
      try {
        await host.stop();
      } finally {
        await portal.application.stop();
      }
      if ('installation' in portal) {
        await assertOwnedHttpClosed(host, owner);
        const multipart = portal.installation.raw?.multipart;
        if (multipart) {
          for (const key of ['pending', 'cleanup']) {
            const entries: unknown = Reflect.get(multipart, key);
            assert(entries instanceof Set && entries.size === 0, key);
          }
        }
      }
      assert.equal(persistenceStatus(owner).pools, 0);
    };
    const restore = beforePrepare?.();
    try {
      await host.initialize();
    } finally {
      restore?.();
    }
    if (scope?.referenceForms) {
      const listening = host.address();
      assert(listening && listening.port > 0);
      await scope.referenceForms.beforeActivation('http://127.0.0.1:' + listening.port + server.rootContext);
    }
    await host.activate();
    const address = host.address();
    assert(address && address.port > 0);
    if (server.port) assert.equal(address.port, server.port);
    await data.storage().create(
      Object.assign(new BrandingModel(), brand),
      {
        redboxOid: 'reference-record',
        revision: 1,
        metadata: { title: 'Reference' },
        metaMetadata: { brandId: brand.id, type: 'dataRecord', form: 'dataRecord', workflow: { stage: 'draft' } },
        authorization: { view: ['pilot-admin'], edit: ['pilot-admin'], viewRoles: [], editRoles: [] },
      },
      'dataRecord'
    );
    // A foreign record is a real persisted object, not a fixture authorization response.
    await data.storage().create(
      Object.assign(new BrandingModel(), otherBrand),
      {
        redboxOid: 'foreign-record',
        revision: 1,
        metadata: {},
        metaMetadata: { brandId: otherBrand.id, type: 'dataRecord' },
        authorization: { view: ['pilot-admin'], edit: ['pilot-admin'] },
      },
      'dataRecord'
    );
    return {
      portal,
      host,
      owner,
      client,
      data,
      brand,
      otherBrand,
      url: 'http://127.0.0.1:' + address.port + server.rootContext,
      close: cleanup,
    };
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Reference fixture startup and cleanup failed');
    }
    throw error;
  }
}
