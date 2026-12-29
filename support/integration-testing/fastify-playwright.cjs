'use strict';

// Acceptance-only bootstrap for the tested image, before FM-042 switches the
// executable. All dispatch, policies and lifecycle belong to production core.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const pino = require('pino');
const root = path.resolve(__dirname, '../..');
const dist = path.dirname(require.resolve('@researchdatabox/redbox-core'));
const core = name => require(path.join(dist, name));
const { createPortalFastifyApplication, createPortalFastifyHost } = require('@researchdatabox/redbox-core/portal');
const { coreRouteName } = core('http/fastify/routes');
const mcpProvider = '@researchdatabox/redbox-mcp';
const coreProvider = '@researchdatabox/redbox-core';

// Use a fresh discovery root for each process. Never rewrite the image's
// package manifests or extension entries (including after a container restart).
async function prepareInstallation() {
  const appPath = await fs.mkdtemp(path.join(root, '.tmp/browser-installation-'));
  await fs.copyFile(path.join(root, 'package.json'), path.join(appPath, 'package.json'));
  await fs.mkdir(path.join(appPath, '.tmp'));
  for (const name of ['views', 'assets', '.tmp/public', 'bootstrap-data', 'language-defaults']) {
    await fs.symlink(path.join(root, name), path.join(appPath, name), 'dir');
  }
  const adapted = [];
  // All other providers, including MCP, resolve unchanged from the image's
  // ancestor node_modules. Core alone discovers and invokes their registrations.
  for (const name of ['redbox-hook-dev', '@researchdatabox/sails-hook-redbox-storage-mongo']) {
    const originalEntry = require.resolve(name + '/extension');
    const entryUrl = JSON.stringify(pathToFileURL(originalEntry).href);
    const registration = `export async function registerRedboxExtensionV2() {
      const declaration = await original.registerRedboxExtension();
      if (declaration.apiVersion !== 1 ||
          ['handlers', 'routes', 'middleware', 'integrations', 'controllers', 'hooks', 'fallbacks']
            .some(key => key in declaration)) throw new Error('Expected a data-only API1 provider');
      return { ...declaration, apiVersion: 2 };
    }`;
    const directory = path.join(appPath, 'node_modules', name);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({
      name, version: '0.0.0', redbox: { extension: './extension' },
      exports: { './extension': './extension.mjs' },
    }));
    await fs.writeFile(path.join(directory, 'extension.mjs'),
      'import * as original from ' + entryUrl + ';\nexport * from ' + entryUrl + ';\n' + registration + '\n');
    adapted.push({ name, originalEntry });
  }
  await fs.writeFile(path.join(root, '.tmp/playwright/logs/fastify-extension-fixtures.json'), JSON.stringify(adapted, null, 2));
  return appPath;
}

// Independent of both MCP registration functions. Check exact declared and
// selected targets, including every public method and both browser actions.
const mcpTargets = [
  ['mcpSetup', 'get', '/:branding/:portal/admin/mcp', 'setup'],
  ['mcpStatus', 'get', '/:branding/:portal/admin/mcp/status', 'status'],
  ['mcpResource_post', 'post', '/:branding/mcp', 'resource'],
  ['mcpResource_options', 'options', '/:branding/mcp', 'resource'],
  ['mcpResource_head', 'head', '/:branding/mcp', 'resource'],
  ['mcpResource_get', 'get', '/:branding/mcp', 'resource'],
  ['mcpResource_put', 'put', '/:branding/mcp', 'resource'],
  ['mcpResource_patch', 'patch', '/:branding/mcp', 'resource'],
  ['mcpResource_delete', 'delete', '/:branding/mcp', 'resource'],
  ['mcpMetadata_get', 'get', '/.well-known/oauth-protected-resource/:branding/mcp', 'resource'],
  ['mcpMetadata_options', 'options', '/.well-known/oauth-protected-resource/:branding/mcp', 'resource'],
];

function target({ provider, declaration: { name, method, path, controller, action } }) {
  return { provider, name, method, path, controller, action };
}

const byName = (a, b) => a.name.localeCompare(b.name);

// Partition the independent FM-002 inventory before comparing it with the
// compiled declarations. The two metadata pilots retain FM-019 attribution.
function browserInventory(inventory) {
  const native = inventory.routes.filter(row => row.nativeBinding);
  const namesFor = tasks => native.filter(row => tasks.includes(row.nativeBinding.migratedBy))
    .map(row => row.name).sort();
  const migrated = namesFor(['FM-019', 'FM-023', 'FM-024', 'FM-025', 'FM-026', 'FM-027']);
  const pageNames = namesFor(['FM-030', 'FM-031']);
  const additions = namesFor(['FM-033', 'FM-034', 'FM-035']);
  assert.equal(migrated.length, 335);
  assert.equal(pageNames.length, 90);
  assert.equal(additions.length, 24);
  const all = [...migrated, ...pageNames, ...additions].sort();
  assert.equal(new Set(all).size, 449, 'Duplicate or overlapping native targets');
  assert.deepEqual(native.map(row => row.name).sort(), all, 'Unexpected native inventory group');

  function family(source, task, count) {
    const rows = inventory.routes.filter(row => row.source.export === source);
    assert.equal(rows.length, count, source);
    return rows.map(row => {
      const { method, path, controller, action } = row.original;
      const binding = row.nativeBinding;
      assert.equal(row.provider, coreProvider, row.name);
      assert.equal(row.name, coreRouteName(method, path), row.name);
      assert.equal(row.ownerTask, task, row.name);
      assert.equal(binding?.migratedBy, task, row.name);
      assert.equal(binding.count, 1, row.name);
      assert.equal(binding.factory, controller, row.name);
      assert.equal(binding.action, action, row.name);
      assert.equal(binding.declaration.export, task === 'FM-034' ? 'uploadDeclarations' : source, row.name);
      return target({ provider: row.provider, declaration: { ...row.original, name: row.name } });
    }).sort(byName);
  }
  const expectedOwners = {
    downloads: family('datastreamReadRoutes', 'FM-033', 6),
    uploads: family('datastreamWriteRoutes', 'FM-034', 1),
    brandingUploads: family('brandingUploadRoutes', 'FM-034', 6),
    resumableUploads: family('resumableUploadRoutes', 'FM-034', 4),
    progress: [
      ...family('progressOperationRoutes', 'FM-035', 6),
      ...family('progressSocketGrantRoute', 'FM-035', 1),
    ].sort(byName),
  };
  assert.deepEqual(Object.values(expectedOwners).flat().map(row => row.name).sort(), additions,
    'F6 native names and source families disagree');
  return { migrated, pageNames, expectedOwners };
}

async function verifyInstallation(installation, migratedNames, { pageNames, expectedOwners }, additions) {
  const providers = installation.providers.filter(provider => provider.name === mcpProvider);
  const declared = providers.flatMap(provider =>
    (provider.declaration.routes ?? []).map(declaration => target({ provider: provider.name, declaration })));
  const selected = installation.routePlan.routes.filter(route =>
    route.provider === mcpProvider || mcpTargets.some(([name]) => name === route.declaration.name)).map(target);
  const coreNames = installation.routePlan.routes.filter(route => route.provider === coreProvider)
    .map(route => route.declaration.name);
  const owners = Object.fromEntries(Object.keys(expectedOwners).map(key =>
    [key, installation.httpOwners[key].map(target)]));
  const { uploads, progress } = owners;
  const f6Declared = additions.map(route => target({
    provider: coreProvider, declaration: { ...route, name: coreRouteName(route.method, route.path) },
  })).sort(byName);
  const f6Names = new Set(f6Declared.map(route => route.name));
  const f6Selected = installation.routePlan.routes.filter(route => f6Names.has(route.declaration.name)).map(target);
  const f6Bindings = installation.routePlan.bindings.filter(binding => f6Names.has(binding.route.declaration.name))
    .map(binding => ({
      ...target(binding.route), verb: binding.method, url: binding.path.url, kind: binding.kind,
    }));
  const observed = {
    providers: providers.map(({ name, root, declaration }) => ({ name, root, apiVersion: declaration.apiVersion })),
    declared, selected, ...owners, pages: !!installation.pages, coreNames,
    migratedNames, pageNames, f6Declared, f6Selected, f6Bindings,
  };
  await fs.writeFile(path.join(root, '.tmp/playwright/logs/fastify-browser-scope.json'), JSON.stringify(observed, null, 2));
  assert.equal(providers.length, 1, 'Expected exactly one installed MCP provider');
  assert.equal(providers[0].declaration.apiVersion, 2);
  assert.equal(await fs.realpath(providers[0].root), await fs.realpath(path.join(root, 'node_modules', mcpProvider)));
  for (const routes of [declared, selected]) {
    assert.equal(routes.length, mcpTargets.length, 'Unexpected MCP route count');
    for (const [name, method, path, action] of mcpTargets) {
      assert.deepEqual(routes.filter(route => route.name === name),
        [{ provider: mcpProvider, name, method, path, controller: 'McpController', action }], name);
    }
  }
  assert.equal(pageNames.length, 90);
  assert.equal(f6Declared.length, 24);
  assert.deepEqual(f6Declared, Object.values(expectedOwners).flat().sort(byName), 'F6 inventory drift');
  assert.deepEqual([...f6Selected].sort(byName), f6Declared, 'F6 selected targets');
  for (const [key, rows] of Object.entries(owners))
    assert.deepEqual([...rows].sort(byName), expectedOwners[key], 'Wrong native owners for ' + key);
  const expectedCore = [...migratedNames, ...pageNames, ...f6Names].sort();
  assert.equal(new Set(expectedCore).size, 449);
  assert.deepEqual([...coreNames].sort(), expectedCore, 'Browser core scope drift');
  for (const route of f6Declared)
    assert(f6Bindings.some(row => row.name === route.name && row.kind === 'action' &&
      (route.method === 'all' || row.verb === route.method.toUpperCase())), 'Missing action ' + route.name);
  // Attachment GET and TUS share the controller and action. Verify the
  // winning declaration for each verb, including HEAD on the resource.
  for (const prefix of ['record', 'companion/record']) {
    for (const suffix of ['', '/:attachId']) {
      const path = '/:branding/:portal/' + prefix + '/:oid/attach' + suffix;
      for (const verb of ['POST', 'PATCH', 'HEAD', 'GET']) {
        const method = verb === 'GET' && suffix ? 'get' : 'all';
        const matches = installation.routePlan.bindings.filter(binding =>
          binding.method === verb && binding.route.declaration.path === path);
        assert.equal(matches.length, 1, verb + ' ' + path);
        assert.equal(matches[0].kind, 'action');
        assert.equal(matches[0].route.declaration.name, coreRouteName(method, path), verb + ' ' + path);
      }
    }
  }
  const names = new Set(coreNames);
  for (const name of migratedNames) assert(names.has(name), 'Missing FM-028 owner ' + name);
  assert(installation.pages, 'Missing page owner');
  for (const { method, path } of core('http/pageRoutes').pageRoutes)
    assert(names.has(coreRouteName(method, path)), 'Missing page ' + path);
  for (const [owners, method, path] of [
    [uploads, 'post', '/:branding/:portal/api/records/datastreams/:oid'],
    [progress, 'post', '/:branding/:portal/asynch/socket-token'],
  ]) {
    assert(owners.some(route => route.provider === coreProvider && route.method === method &&
      route.path === path && route.name === coreRouteName(method, path)), 'Missing native owner ' + path);
  }
  return f6Bindings.filter(row => row.kind === 'action');
}

async function main() {
  assert.equal(process.env.NODE_ENV, 'integrationtest');
  assert.equal(process.env.RBPORTAL_PLAYWRIGHT_MODE, 'image');
  assert.equal(process.env.RBPORTAL_PLAYWRIGHT_HOST, 'fastify');
  assert.equal(process.env.RBPORTAL_PLAYWRIGHT_SCENARIOS, 'true');
  assert.equal(process.env.RBPORTAL_MCP_ENABLED, 'true');
  const appPath = await prepareInstallation();
  const logger = pino({ level: 'info' }, pino.destination({ dest: 1, sync: true }));
  const log = Object.fromEntries(
    ['info', 'warn', 'error', 'fatal', 'debug', 'trace'].map(level => [level, (...args) => logger[level](...args)])
  );
  Object.assign(log, { verbose: log.debug, silly: log.trace, crit: log.fatal, log: log.info, blank() {}, silent() {} });
  const { REDBOX_APPLICATION_CONFIG, REDBOX_ENVIRONMENT_CONFIG, REDBOX_LOCAL_CONFIG, ...env } = process.env;
  // Mirror reconcile-FM-028.cjs using the compiled image modules. Do not
  // import its source-only ts-node bootstrap or deduplicate missing coverage.
  const migrated = [
    ...core('http/referenceRoutes').referenceReadDeclarations,
    ...core('http/readRoutes').recordQueryReadDeclarations,
    ...core('http/identityRoutes').identityAdministrationDeclarations,
    ...core('http/mutationRoutes').mutationDeclarations,
    ...core('http/integrationRoutes').integrationDeclarations,
    core('api-routes/groups/records').getMetaRoute,
  ];
  const inventory = browserInventory(require('../specs/fastify-migration/evidence/FM-002.inventory.json'));
  const expected = inventory.migrated;
  const migratedNames = migrated.map(route => coreRouteName(route.method, route.path)).sort();
  assert.equal(expected.length, 335);
  assert.equal(new Set(expected).size, expected.length);
  assert.deepEqual(migratedNames, expected, 'FM-028 declaration inventory drift');
  const { progressOperationRoutes, progressSocketGrantRoute } = core('http/progressRoutes');
  const additions = [
    ...core('http/datastreamRoutes').datastreamReadRoutes,
    ...core('http/uploadRoutes').uploadDeclarations,
    ...progressOperationRoutes,
    progressSocketGrantRoute,
  ];
  const declarations = [...migrated, ...additions];
  assert.equal(declarations.length, 359);
  assert.equal(new Set(declarations.map(row => coreRouteName(row.method, row.path))).size, 359);
  let portal, host;
  try {
    portal = await createPortalFastifyApplication({
      appPath,
      log,
      env,
      argv: [],
      environment: 'integrationtest',
      includeDevDependencies: true,
      localesDirectory: path.join(root, 'language-defaults'),
      files: {
        application: REDBOX_APPLICATION_CONFIG,
        environment: REDBOX_ENVIRONMENT_CONFIG,
        local: REDBOX_LOCAL_CONFIG,
      },
      http: { actions: undefined, declarations, pages: {}, progress: true, portals: ['rdmp'] },
    });
    const { data, providers, config, owner } = portal;
    const actions = await verifyInstallation(portal.installation, migratedNames, inventory, additions);
    assert.equal(config.server.publicUrl, process.env.REDBOX_PUBLIC_URL);
    const ref = data.reference;
    const rootContext = config.server.rootContext;
    const { HttpIdentity } = core('http/express/identity');
    const { getIdentityRepositories } = core('persistence/identity/runtime');
    const { getBrandingRepository } = core('persistence/branding/runtime');
    const { BrandingModel } = core('model/storage/BrandingModel');
    const { requestContext } = require('@researchdatabox/redbox-core/http');
    const { requestPathname } = core('http/fastify/router');
    const brandForRequest = request => {
      const name =
        typeof request.params.branding === 'string'
          ? request.params.branding
          : (request.session.branding ?? config.auth.defaultBrand);
      const brand = ref.branding.get().getBrand(name);
      if (!brand) throw new Error('Authentication brand is unavailable.');
      return brand;
    };
    const defaultAuth = () =>
      ref.appConfigs.get().getAppConfigurationForBrand(ref.branding.get().getDefault().name).auth ??
      config.brandingConfigurationDefaults.auth;
    let identity;
    const plan = await createPortalFastifyHost(portal, {
      prepare: undefined,
      authentication: () => ({
        identity: (identity ??= new HttpIdentity(getIdentityRepositories(owner))),
        accounts: data.accounts.get(),
        config: defaultAuth(),
        brand: brandForRequest,
      }),
      login: {
        credentialFields: [
          config.brandingConfigurationDefaults.auth.local?.usernameField ?? 'username',
          config.brandingConfigurationDefaults.auth.local?.passwordField ?? 'password',
        ],
        validContext: (brand, selectedPortal) => !!ref.branding.get().getBrand(brand) && selectedPortal === 'rdmp',
        brandId: name => ref.branding.get().getBrand(name).id,
        postLoginPath: (brand, selectedPortal) =>
          rootContext +
          '/' +
          brand +
          '/' +
          selectedPortal +
          '/' +
          (
            ref.appConfigs.get().getAppConfigurationForBrand(brand).auth?.local?.postLoginRedir ??
            defaultAuth().local?.postLoginRedir ??
            'home'
          ).replace(/^\//, ''),
        audit: (action, actor, request) =>
          data.users.get().addUserAuditEvent({ ...actor }, action, { brandId: brandForRequest(request).id }),
        loginFailure: request => {
          const username = request.body?.[defaultAuth().local?.usernameField ?? 'username'];
          return providers.security.get().emitSecurityEvent({
            brandId: brandForRequest(request).id,
            portalId: String(
              request.params.portal ?? request.body?.portal ?? request.session.portal ?? config.auth.defaultPortal
            ),
            eventType: 'authentication.login.failure',
            category: 'authentication',
            source: 'Authentication',
            ...(typeof username === 'string' && username.length > 0 && username.length <= 4096
              ? { subject: { username } }
              : {}),
            requestContext: {
              method: request.method,
              path: (requestPathname(request.raw.url) ?? '/').slice(rootContext.length),
            },
          });
        },
      },
      policies: {
        // Resolve repositories lazily, after the owned application initializes.
        branding: { getBrand: (...args) => getBrandingRepository(owner).getBrand(...args) },
        pathRules: ref.pathRules,
        defaultUnauthenticatedRole: brand =>
          ref.roles.get().getDefUnathenticatedRole(Object.assign(new BrandingModel(), brand)),
        emitRequestFailure: (request, eventType, source) => {
          const context = requestContext(request);
          return providers.security.get().emitSecurityEvent({
            brandId: context.brand.id,
            portalId: context.portal,
            eventType,
            source,
            category: 'authorization',
            requestContext: {
              method: request.method,
              path: (requestPathname(request.raw.url) ?? '/').slice(rootContext.length),
            },
          });
        },
      },
    });
    host = plan.host;
    host.installSignalHandlers({
      onStopped: () => process.exit(0),
      onError: () => {
        log.error('Fastify acceptance shutdown failed; resources remain owned.');
        process.exitCode = 1;
      },
    });
    await host.initialize();
    await host.activate();
    const registrations = plan.resolved.registry.snapshot();
    await fs.writeFile(
      path.join(root, '.tmp/playwright/logs/fastify-registrations.json'),
      JSON.stringify(registrations, null, 2)
    );
    for (const { name, verb, url } of actions) {
      assert.deepEqual(registrations.filter(row => row.method === verb && row.path === url),
        [{ name, method: verb, path: url, kind: 'declarative' }], 'Activated route ' + verb + ' ' + url);
    }
    log.info({ address: host.address(), publicUrl: config.server.publicUrl }, 'Fastify acceptance host ready.');
  } catch (error) {
    log.error(
      { name: error?.name, message: error?.message, stack: error?.stack },
      'Fastify acceptance startup failed.'
    );
    await (host?.stop() ?? portal?.application.stop());
    throw error;
  }
}
main().catch(() => process.exit(1));
