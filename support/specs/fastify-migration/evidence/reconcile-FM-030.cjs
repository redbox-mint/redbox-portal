'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { METHODS } = require('node:http');
const path = require('node:path');
const previous = require('./reconcile-FM-028.cjs');
const inventory = require('./FM-002.inventory.json');
const root = path.resolve(__dirname, '../../../..');
const source = file => require(path.join(root, 'packages/redbox-core/src', file));
const { coreRouteName, expressRuntimePath, apiRouteRegistrations } = source('http/fastify/routes');
const { pageRoutes } = source('http/pageRoutes');
const { authenticationRoutes } = source('http/authenticationRoutes');
const { brandingDeliveryRoutes, fontDeliveryRoute, dynamicAssetRoutes } = source('http/assetRoutes');
const assetDeclarations = [...brandingDeliveryRoutes, fontDeliveryRoute, ...dynamicAssetRoutes];
const { pageRootRoute } = source('http/express/pages');
const { resolveEffectivePolicies } = source('http/policyConfiguration');
const { savedGridRoutes, emailTemplateRoutes, ownsEditorValidation } = source('application/portal/editorHttpPlan');
const { savedGridController } = source('http/controllers/EditorControllers');
const { emailTemplatePageController } = source('http/controllers/BrowserControllers');
const { datastreamReadRoutes } = source('http/datastreamRoutes');
const { progressOperationRoutes, progressSocketGrantRoute } = source('http/progressRoutes');
const migratedDeclarations = Object.freeze([
  ...previous.migratedDeclarations,
  ...datastreamReadRoutes.filter(route => !previous.migratedDeclarations.includes(route)),
  ...[...progressOperationRoutes, progressSocketGrantRoute].map(route => ({ ...route, responses: {} })),
]);
const editorRoutes = [...savedGridRoutes, ...emailTemplateRoutes];
const declarations = [...pageRoutes, ...authenticationRoutes, pageRootRoute, ...assetDeclarations, ...editorRoutes];

// Independent FM-010 crossings where native literal priority would otherwise
// defeat an earlier Express parameter. Only GET and its implicit HEAD overlap.
// Never infer allowed exclusions from the compiled matcher under review.
const overlaps = require('./FM-010.overlaps.json');
const branded = '/:branding/:portal';
const record = branded + '/record/';
const edit = [record + ':recordType/edit', 'edit'];
const crossings = new Map([
  ...['edit/:oid', 'view/:oid', 'view-orig/:oid', 'viewAudit/:oid', 'form/:name',
    'integrationStatus/:oid', 'metadata/:oid', 'default/:name', 'delete/:oid']
    .map(tail => [record + tail, [edit]]),
  [record + 'search/:type', [edit, [record + ':oid/permissions', 'permissions'],
    [record + ':oid/relatedRecords', 'relatedRecords']]],
  ['/fonts/branding/:branding/:sha256.woff2', [
    [branded + '/dashboard-view/:dashboardView', 'dashboard-view'],
    [branded + '/dashboard/:recordType', 'dashboard'],
    [branded + '/vocab/:vocabIdOrSlug', 'vocab'],
  ]],
]);

function expectedExclusions(installation) {
  const positions = new Map(installation.routePlan.routes.map((route, index) => [route.declaration.name, index]));
  const result = new Map();
  for (const [path, winners] of crossings) {
    const row = inventory.routes.find(item => item.path === path && ['get', 'all'].includes(item.method));
    assert(row && positions.has(row.name), 'Missing browser binding: ' + path);
    const literals = winners.map(([winner, literal]) => {
      const name = coreRouteName('get', winner);
      assert(overlaps.some(edge => edge.disposition === 'declared' && edge.winner === name && edge.over === row.name),
        'Missing reviewed crossing: ' + winner + ' before ' + path);
      assert(positions.get(name) < positions.get(row.name), 'Browser precedence drift: ' + winner);
      return { index: positions.get(name), literal };
    });
    // Alternation order follows the installation order of the reviewed winners.
    const choices = literals.sort((a, b) => a.index - b.index).map(({ literal }) =>
      literal.replace(/[a-z]/gi, ch => '[' + ch.toLowerCase() + ch.toUpperCase() + ']'));
    result.set(row.name, '(?!(?:' + choices.join('|') + ')$)');
  }
  return result;
}

// Spell out this inventory's alternatives, including both mounted root URLs.
// Sources and resolved bindings are checked separately so changing both cannot
// hide a lost optional segment, wildcard, literal suffix or parameter bound.
function expectedUrls(row, root, exclusion = '') {
  if (row.path === '/') return root ? [root + '/', root + '//'] : ['/'];
  const paths = row.path.endsWith('{/:oid}')
    ? [row.path.replace('{/:oid}', ''), row.path.replace('{/:oid}', '/:oid')] :
    row.path.endsWith('/datastream{*tail}')
      ? [row.path.replace('{*tail}', ''), row.path.replace('{*tail}', '*')] : [row.path];
  return paths.map(path => root + path.split('/').map((segment, index, segments) => {
    if (segment === '*key') return '*';
    if (!segment.startsWith(':')) return segment;
    const match = /^(:\w+)(\.css|\.json|\.woff2)?$/.exec(segment);
    assert(match, 'Unreviewed browser capture: ' + segment);
    const [, parameter, extension] = match;
    const suffix = extension ? '\\.' + extension.slice(1).replace(/[a-z]/g, ch => '[' + ch + ch.toUpperCase() + ']') : '';
    const constrained = row.path.startsWith('/fonts/') ? parameter === ':branding' : index === segments.length - 1;
    return parameter + '(' + (constrained ? exclusion : '') + '[\\s\\S]+' + suffix + ')';
  }).join('/')).sort();
}

function checkEditorFactories(installation) {
  assert(installation.editors, 'Missing editor boundary');
  for (const [factory, operations] of [[savedGridController, savedGridRoutes],
    [emailTemplatePageController, emailTemplateRoutes]]) {
    const actions = operations.map(route => route.action);
    if (factory === emailTemplatePageController) actions.push('page');
    assert.deepEqual([...factory.actions].sort(), actions.sort(), 'Editor actions: ' + factory.name);
    const controllers = installation.controllerPlan.controllers.filter(item => item.declaration.name === factory.name);
    const bindings = installation.bindings.filter(item => item.factory.name === factory.name);
    assert.equal(controllers.length, 1, 'Editor controller count: ' + factory.name);
    assert.equal(controllers[0].provider, 'core', 'Editor provider: ' + factory.name);
    assert.strictEqual(controllers[0].declaration, factory, 'Editor controller identity: ' + factory.name);
    assert.equal(bindings.length, 1, 'Editor binding count: ' + factory.name);
    assert.strictEqual(bindings[0].factory, factory, 'Editor binding identity: ' + factory.name);
  }
}

function checkEditorRoute(installation, row, route, original) {
  const grid = savedGridRoutes.includes(original);
  assert.equal(row.source.export, grid ? 'savedGridRoutes' : 'emailTemplateRoutes', row.name);
  assert.deepEqual(original, row.original, 'Editor source drift: ' + row.name);
  const required = grid
    ? ['nocache', 'brandingandportal', 'browseractor', 'gridadmin', 'namedquerymutationcsrf', 'checkauth']
    : ['nocache', 'brandingandportal', 'browseractor', 'emailtemplateadmin', 'checkauth'];
  const configured = resolveEffectivePolicies(original, installation.policyConfiguration);
  assert.deepEqual(route.declaration.access, { kind: 'policies', names: required }, 'Editor access: ' + row.name);
  assert.deepEqual(route.effectivePolicies,
    [...required, ...configured.filter(name => name === false || !required.includes(name))],
    'Editor policy order: ' + row.name);
  assert.equal(route.declaration.csrf, undefined, 'Unexpected editor CSRF flag: ' + row.name);
  assert.equal(row.csrf.effective, original.method === 'get' ? 'none' : 'protect', row.name);
  const csrf = grid ? 'none' : row.csrf.effective;
  assert.equal(row.nativeBinding.effectiveCsrf, csrf, row.name);
  assert.equal(route.effectiveCsrf, csrf, 'Editor CSRF adapter: ' + row.name);
  assert.equal(ownsEditorValidation(route, installation.controllerPlan.controllers),
    !route.effectivePolicies.includes(false), 'Editor validation ownership: ' + row.name);
}

const offlineApplication = () => previous.offlineApplication(migratedDeclarations, true);
function reconcile(installation, runtime) {
  assert.equal(inventory.routes.length, 450);
  assert.equal(declarations.length, 90);
  assert.equal(new Set(declarations.map(row => coreRouteName(row.method, row.path))).size, 90);
  checkEditorFactories(installation);
  const registrations = new Map(apiRouteRegistrations({
    declarations: migratedDeclarations, configuration: installation.policyConfiguration,
  }).map(entry => [entry.declaration.name, entry]));
  assert.equal(registrations.size, 359);
  const selected = inventory.routes.filter(row => row.nativeBinding);
  assert.equal(selected.length, 449);
  const names = selected.map(row => row.name).sort();
  assert.deepEqual([...installation.scope.included].sort(), names, 'Page installation scope drift');
  // Superset controllers must actually preserve every selected action, including
  // APIs whose own documentation and API-only factories are checked by FM-028.
  for (const row of selected) {
    const native = row.nativeBinding;
    const binding = native.browserCombined ?? native.combined;
    const file = binding.file;
    assert(/^packages\/redbox-core\/src\/http\/controllers\/[A-Za-z]+Controller[s]?\.ts$/.test(file), file);
    const factory = require(path.join(root, file))[binding.export];
    assert(factory && factory.name === binding.factory, row.name);
    assert.equal(factory.actions.filter(action => action === binding.action).length, 1, row.name);
    assert.equal(installation.controllerPlan.controllers.filter(item => item.declaration === factory).length, 1, row.name);
    assert.equal(installation.bindings.filter(item => item.factory === factory).length, 1, row.name);
    if (row.kind === 'api') {
      const matches = installation.routePlan.routes.filter(route => route.declaration.name === row.name);
      assert.equal(matches.length, 1, row.name);
      const [route] = matches;
      assert.equal(route.replaced, undefined, row.name);
      assert.equal(route.declaration.controller, factory.name, row.name);
      assert.equal(route.declaration.action, binding.action, row.name);
      const registration = registrations.get(row.name);
      assert.strictEqual(route.declaration.api, registration.declaration.api, row.name);
      assert.deepEqual(route.effectivePolicies, registration.effectivePolicies, row.name);
      assert.equal(route.effectiveCsrf, row.csrf.effective, row.name);
      assert(installation.routePlan.bindings.some(item => item.route === route && item.kind === 'action'), row.name);
    }
  }
  const exclusions = expectedExclusions(installation);
  const rows = inventory.routes
    .filter(row => row.kind !== 'api')
    .map(row => {
      const resolved = installation.routePlan.routes.filter(route => route.declaration.name === row.name);
      const base = {
        name: row.name,
        method: row.method,
        path: row.path,
        source: row.source,
        originalOwner: row.ownerTask,
      };
      if (!resolved.length) {
        if (row.source.export === 'csrfTokenRoute') {
          if (runtime)
            for (const method of ['GET', 'HEAD'])
              assert(runtime.some(route => route.path === '/portal' + row.path && route.method === method));
          return {
            ...base,
            classification: 'migrated',
            owner: 'FM-016',
            runtime: { kind: 'native session/CSRF owner', csrf: row.csrf.effective },
          };
        }
        assert.fail('Missing browser binding: ' + row.name);
      }
      assert.equal(resolved.length, 1, 'Duplicate browser binding: ' + row.name);
      const route = resolved[0];
      assert(row.nativeBinding, 'Unexpected browser selection: ' + row.name);
      assert.equal(route.provider, row.provider, row.name);
      assert.equal(route.declaration.method, row.method);
      assert.equal(expressRuntimePath(route.declaration.path), row.path);
      assert.equal(route.replaced, undefined, 'Undocumented override: ' + row.name);
      const original = declarations.find(item => coreRouteName(item.method, item.path) === row.name);
      if (original) {
        assert.equal(route.declaration.controller, original.controller ?? 'PageRootController');
        assert.equal(route.declaration.action, original.action ?? 'redirect');
        if (editorRoutes.includes(original)) {
          checkEditorRoute(installation, row, route, original);
        } else if (pageRoutes.includes(original)) {
          const mandatory = original.action === 'figshareSyncIndex'
            ? ['nocache', 'brandingandportal', 'figsharevisibility', 'browseractor', 'figshareadminsession', 'brandactor', 'checkauth']
            : [
                'nocache',
                'brandingandportal',
                'browseractor',
                ...(original.access === 'public' ? [] : ['browserauthenticated', 'brandactor']),
                'checkauth',
                ...(original.controller === 'EmailTemplateAdminController' ? ['emailtemplateadmin'] : []),
              ];
          assert.deepEqual(route.effectivePolicies, [
            ...new Set([...mandatory, ...resolveEffectivePolicies(original, installation.policyConfiguration)]),
          ]);
        } else if (assetDeclarations.includes(original)) {
          const mandatory =
            original === fontDeliveryRoute
              ? []
              : dynamicAssetRoutes.includes(original)
                ? [
                    'nocache',
                    'brandingandportal',
                    'browseractor',
                    ...(original.action === 'get' ? [] : ['browserauthenticated', 'brandactor']),
                    'checkauth',
                  ]
                : ['brandingandportal', 'browseractor', 'checkauth'];
          assert.deepEqual(
            route.effectivePolicies,
            original === fontDeliveryRoute
              ? []
              : [...new Set([...mandatory, ...resolveEffectivePolicies(original, installation.policyConfiguration)])]
          );
        } else assert.deepEqual(route.effectivePolicies, row.access.effectivePolicies);
      } else {
        const declaration = migratedDeclarations.find(
          item => coreRouteName(item.method, item.path) === row.name
        );
        assert(declaration, 'Missing executable browser-operation declaration: ' + row.name);
        assert.equal(route.declaration.controller, declaration.controller);
        assert.equal(route.declaration.action, declaration.action);
        assert.equal(route.declaration.api, declaration.method === 'all' ? undefined : declaration);
        assert.deepEqual(route.declaration.validation, declaration.method === 'all' ? declaration.request : undefined);
        assert.strictEqual(route.allSource ?? route.declaration.api, declaration, row.name);
        assert.deepEqual(route.effectivePolicies, registrations.get(row.name).effectivePolicies, row.name);
      }
      const tus = row.source.export === 'resumableUploadRoutes';
      if (tus) assert.equal(row.csrf.effective, 'apiProtect on ALL methods, including HEAD/OPTIONS');
      const expectedCsrf =
        tus ? 'apiProtect' :
        row.source.export === 'savedGridRoutes' ? 'none' :
        row.source.export === 'authenticationRoutes'
          ? row.action === 'localLogin' || (row.action === 'logout' && row.method === 'post')
            ? 'protect'
            : 'none'
          : row.csrf.effective;
      assert.equal(route.effectiveCsrf ?? 'none', expectedCsrf);
      const factory = installation.controllerPlan.controllers.filter(
        item => item.declaration.name === route.declaration.controller
      );
      assert.equal(factory.length, 1);
      assert(factory[0].declaration.actions.includes(route.declaration.action));
      assert.equal(installation.bindings.filter(item => item.factory === factory[0].declaration).length, 1);
      const bindings = installation.routePlan.bindings.filter(
        binding => binding.route === route && binding.kind !== 'automatic-options'
      );
      assert(
        bindings.some(binding => binding.kind === 'action'),
        'No resolved runtime binding: ' + row.name
      );
      const rootContext = installation.routing.rootContext ?? '';
      const aliases = expectedUrls(row, rootContext);
      assert.deepEqual(route.paths.map(path => path.url).sort(), aliases, 'Browser source alias drift: ' + row.name);
      const download = row.source.export === 'datastreamReadRoutes' && row.action === 'doAttachment';
      const split = tus && row.path.endsWith('/:attachId');
      if (download) {
        assert.equal(route.declaration.head?.kind, 'none', row.name);
        assert.equal(row.head.explicitTarget, coreRouteName('all', row.path), row.name);
      }
      const methods = download ? ['GET'] :
        row.method === 'all' ? METHODS.filter(method => !split || method !== 'GET') :
        row.replacementTargets.map(target => target.method.toUpperCase());
      assert.deepEqual([...new Set(bindings.map(binding => binding.method))].sort(), [...methods].sort(),
        'Browser method drift: ' + row.name);
      for (const method of methods) {
        const concrete = bindings.filter(binding => binding.method === method);
        if (tus || download) assert(concrete.every(binding => binding.kind === 'action'), row.name);
        const exclusion = ['GET', 'HEAD'].includes(method) ? exclusions.get(row.name) : undefined;
        const expected = exclusion ? expectedUrls(row, rootContext, exclusion) : aliases;
        assert.equal(concrete.length, aliases.length, 'Missing browser method: ' + row.name + ' ' + method);
        assert.deepEqual(concrete.map(binding => binding.path.url).sort(), expected,
          'Browser path alias drift: ' + row.name + ' ' + method);
      }
      if (runtime)
        for (const binding of bindings)
          assert.equal(
            runtime.filter(
              actual =>
                actual.name === row.name &&
                actual.method === binding.method.toUpperCase() &&
                actual.path === binding.path.url
            ).length,
            1,
            'Missing actual registration: ' + row.name + ' ' + binding.method
          );
      return {
        ...base,
        classification: 'migrated',
        owner: original ? row.ownerTask : (row.nativeBinding?.migratedBy ?? row.ownerTask),
        runtime: {
          controller: route.declaration.controller,
          action: route.declaration.action,
          factory: factory[0].declaration.name,
          provider: route.provider,
          policies: route.effectivePolicies,
          csrf: route.effectiveCsrf ?? 'none',
          bindings: bindings.map(binding => ({ method: binding.method, path: binding.path.url, kind: binding.kind })),
        },
      };
    });
  assert.equal(rows.length, 220);
  assert.equal(rows.filter(row => row.classification === 'migrated').length, 220);
  assert.equal(rows.filter(row => row.classification === 'owned-by-later-task').length, 0);
  for (const [collection, count] of [['savedGridRoutes', 7], ['emailTemplateRoutes', 17]])
    assert.equal(rows.filter(row => row.source.export === collection && row.classification === 'migrated' && row.owner === 'FM-030').length, count);
  assert.equal(rows.filter(row => row.originalOwner === 'FM-030').length, 75);
  return {
    formatVersion: 1,
    counts: {
      browserAndIntegration: rows.length,
      migrated: rows.filter(row => row.classification === 'migrated').length,
      intentionalOverrides: 0,
      expressOnly: rows.filter(row => row.classification === 'express-only').length,
      later: rows.filter(row => row.classification === 'owned-by-later-task').length,
    },
    boundaries: inventory.integrations
      .filter(row => ['FM-030', 'FM-031', 'FM-033', 'FM-034', 'FM-035'].includes(row.ownerTask))
      .map(row => ({
        name: row.name,
        owner: row.ownerTask,
        classification:
          row.name === 'core-static-artifacts'
            ? 'migrated: contained static assets after declared routes, before fallback'
            : row.name === 'core-page-not-found'
              ? 'migrated: shared branded page-not-found behind reserved namespaces'
              : row.kind === 'mcp' ? 'extension-owned MCP operation'
                : row.ownerTask === 'FM-034' ? 'migrated: multipart staging and cleanup'
                  : row.ownerTask === 'FM-035' ? 'migrated: progress sockets and configured Companion transport'
                    : 'owned-by-later-task',
      })),
    rows,
  };
}
async function main() {
  const f = await offlineApplication();
  try {
    const report = reconcile(f.portal.installation);
    const bytes = JSON.stringify(report, null, 2) + '\n';
    const file = path.join(__dirname, 'FM-030.reconciliation.json');
    if (process.argv.includes('--check'))
      assert.equal(await fs.readFile(file, 'utf8'), bytes, 'Browser reconciliation drift');
    else await fs.writeFile(file, bytes);
    console.log(JSON.stringify(report.counts));
  } finally {
    await f.close();
  }
}
module.exports = { offlineApplication, reconcile, declarations: migratedDeclarations };
if (require.main === module)
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
