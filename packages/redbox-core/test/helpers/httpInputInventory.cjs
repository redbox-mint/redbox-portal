'use strict';

// Offline generation reads a separate, verified Sails source tree. Neither mode uses Git.
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '../../../..');
const core = path.join(root, 'packages/redbox-core');
const fromCore = createRequire(path.join(core, 'package.json'));
const ts = fromCore('typescript');
const baseline = '68c076c07b7fd91408505f2b26882462c2e56d67';
const baselineDigest = '7d44c19338fb2d10aca8f0a579ed6387cfabfa7a0fa99ea58b043847bf1868b6';
const prefix = 'packages/redbox-core/src/';
const current = file => require(path.join(core, 'src', file));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function sourceTree(directory) {
  const names = [];
  function visit(folder) {
    for (const entry of fs.readdirSync(path.join(directory, folder), { withFileTypes: true })) {
      const file = path.posix.join(folder, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) names.push(file);
      else throw new Error('Unexpected source entry ' + file);
    }
  }
  visit(prefix);
  const digest = createHash('sha256');
  for (const file of names.sort()) digest.update(file + ' ' + hash(fs.readFileSync(path.join(directory, file))) + '\n');
  return { names, digest: digest.digest('hex') };
}

function provenance() {
  return {
    baseline, baselineDigest, candidateDigest: sourceTree(root).digest,
    generator: hash(fs.readFileSync(__filename)),
    lock: hash(fs.readFileSync(path.join(root, 'package-lock.json'))),
    routes: hash(fs.readFileSync(archivePath)),
    historical: hash(fs.readFileSync(path.join(root, 'test/fixtures/sails-retirement/http-acceptance.json'))),
  };
}

const archivePath = path.join(root, 'test/fixtures/sails-retirement/http-routes.5077.json');
function archivedRoutes() {
  const bytes = fs.readFileSync(archivePath);
  assert.equal(hash(bytes), '28825b20e2262f252cc3b197ab6029df86389af1766f8fd16b6c5658cb9335cd');
  const entries = JSON.parse(bytes.toString('utf8'));
  const routes = Object.fromEntries(entries.map(({ pattern, target }) => [pattern, target]));
  assert.equal(Object.keys(routes).length, 446);
  assert.equal(entries.length, 446);
  return routes;
}

function ownerInputs(owner) {
  const ast = ts.createSourceFile(
    owner,
    fs.readFileSync(path.join(root, owner), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const nativeSites = [];
  function walk(node) {
    const text = node.getText(ast);
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      /^(?:req\.(?:body|query|params|headers)|(?:body|query|q|params|details)\.)/.test(text) &&
      !nativeSites.some(s => s.expression === text)
    )
      nativeSites.push({ expression: text, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1 });
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return nativeSites;
}

function nativeDeclarations() {
  // Only the selected exports participate. Verify their order and object identity against the manifest.
  const owners = [
    ['../../api-routes/groups/recordtypes', 'recordTypeApiRoutes'],
    ['metadata', 'metadataReadRoutes'],
    ['translationAdmin', 'translationAdminRoutes'],
    ['configuration', 'configurationReadRoutes'],
    ['configurationWrites', 'configurationWriteRoutes'],
    ['formDelivery', 'formDeliveryRoutes'],
    ['queryExplorer', 'queryExplorerRoutes'],
    ['queryAssistance', 'queryAssistanceRoutes'],
    ['queryReads', 'queryReadRoutes'],
    ['queryWrites', 'queryWriteRoutes'],
    ['recordReads', 'recordReadRoutes'],
    ['exportJobs', 'exportJobRoutes'],
    ['generationLaunch', 'generationLaunchRoutes'],
    ['generationModels', 'generationModelAdminRoutes'],
    ['generationModels', 'generationProfileAdminRoutes'],
    ['recordMutations', 'recordMutationRoutes'],
    ['bulkDeletedRecords', 'bulkDeletedRecordsRoute'],
    ['harvestMutations', 'harvestMutationRoutes'],
    ['reporting', 'reportingRoutes'],
    ['adminUsers', 'adminUserRoutes'],
    ['identityAdministration', 'portalIdentityAdministrationRoutes'],
    ['identityLinks', 'portalIdentityLinkRoutes'],
    ['vocabularyIntegrations', 'vocabularyIntegrationRoutes'],
    ['vocabularyAdministration', 'vocabularyAdministrationRoutes'],
    ['siemWrites', 'siemWriteRoutes'],
    ['adminOperations', 'adminOperationRoutes'],
    ['brandingOperations', 'brandingOperationRoutes'],
    ['brandingUploads', 'brandingUploadRoutes'],
    ['figshareAdministration', 'figshareAdministrationRoutes'],
    ['figshareRecords', 'figshareRecordRoutes'],
    ['integrationOperations', 'integrationOperationRoutes'],
    ['datastreamReads', 'datastreamReadRoutes'],
    ['datastreamWrites', 'datastreamWriteRoutes'],
    ['recordGraphql', 'recordGraphqlRoutes'],
    ['recordActions', 'partyImportRoutes'],
    ['recordActions', 'relatedRoutes'],
  ];
  const manifest = current('http/express/apiManifest.ts').ownedHttpDeclarations;
  const schemaReads = current('http/express/recordSchemaReads.ts').recordSchemaReadRoutes;
  const api = [];
  for (const [moduleName, exported] of owners) {
    const file = path.posix.join('http/express', moduleName + '.ts');
    const value = current(file)[exported];
    for (const route of Array.isArray(value) ? value : [value]) {
      assert.equal(route, manifest[api.length], 'Manifest owner mismatch ' + exported);
      // Retain the manifest binding even when a different module dispatches the route.
      let dispatch;
      if (exported === 'recordTypeApiRoutes')
        dispatch = { file: prefix + 'http/express/recordTypes.ts', export: 'mountRecordTypeRoutes' };
      else if (schemaReads.includes(route))
        dispatch = { file: prefix + 'http/express/recordSchemaReads.ts', export: 'mountRecordSchemaReadRoutes' };
      api.push({ ...route, declaration: prefix + file, exported, dispatch });
    }
  }
  assert.equal(api.length, manifest.length);
  const groups = [
    ['http/express/savedGrids.ts', 'savedGridRoutes'],
    ['http/express/emailTemplates.ts', 'emailTemplateRoutes'],
    ['http/express/login.ts', 'authenticationRoutes'],
    ['http/express/csrf.ts', 'csrfTokenRoute'],
    ['http/express/configuration.ts', 'appConfigFormReadRoute'],
    ['http/express/pages.ts', 'pageRootRoute'],
    ['http/express/pages.ts', 'pageRoutes'],
    ['http/express/formVocabulary.ts', 'formVocabularyRoutes'],
    ['http/express/configuredActions.ts', 'configuredActionRoutes'],
    ['http/express/resumableUploads.ts', 'resumableUploadRoutes'],
    ['http/express/progressOperations.ts', 'progressOperationRoutes'],
    ['http/express/progressOperations.ts', 'progressSocketGrantRoute'],
    ['http/express/pageAssets.ts', 'brandingDeliveryRoutes'],
    ['http/express/pageAssets.ts', 'fontDeliveryRoute'],
    ['http/express/pageAssets.ts', 'dynamicAssetRoutes'],
  ];
  const declarations = groups.flatMap(([file, exported]) => {
    const value = current(file)[exported];
    return (Array.isArray(value) ? value : [value]).map(route => ({ ...route, declaration: prefix + file, exported }));
  });
  return [...api, ...declarations];
}

function collectInventory(directory) {
  const { names, digest } = sourceTree(directory);
  assert.equal(digest, baselineDigest, 'Unexpected Sails source tree');
  const files = new Set(names);
  const modules = new Map();
  const read = file => {
    assert(files.has(file), 'Outside verified source tree ' + file);
    return fs.readFileSync(path.join(directory, file), 'utf8');
  };
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} };
    modules.set(file, module);
    const code = ts.transpileModule(read(file), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
      },
      fileName: file,
    }).outputText;
    const localRequire = specifier => {
      if (!specifier.startsWith('.')) {
        assert(!path.isAbsolute(specifier) && !specifier.startsWith('@researchdatabox/redbox-core'));
        return fromCore(specifier);
      }
      const stem = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
      const selected = [stem + '.ts', stem + '/index.ts', stem].find(candidate => files.has(candidate));
      if (!selected) throw new Error('Missing baseline dependency ' + file + ' -> ' + specifier);
      return load(selected);
    };
    new Function('require', 'module', 'exports', '__filename', '__dirname', code)(
      localRequire,
      module,
      module.exports,
      path.join(directory, file),
      path.dirname(path.join(directory, file))
    );
    return module.exports;
  }
  const declarations = nativeDeclarations();
  const baselineApi = load(prefix + 'api-routes/route-registry.ts').registerCoreApiRoutes();
  const baselineRoutes = archivedRoutes();
  const baselineMethods = new Map();
  const controllers = names.filter(f => f.startsWith(prefix + 'controllers/') && f.endsWith('.ts'));
  controllers.push(prefix + 'CoreController.ts', prefix + 'CoreBase.ts');
  for (const file of controllers) {
    const source = read(file),
      ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const methods = new Map();
    function visit(node) {
      if (ts.isMethodDeclaration(node) && node.body && ts.isClassDeclaration(node.parent)) {
        const name = node.name.getText(ast);
        assert(!methods.has(name), 'Ambiguous controller method ' + file + ' ' + name);
        methods.set(name, node);
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
    baselineMethods.set(file, { ast, methods });
  }
  function methodInputs(controller, action) {
    const file = prefix + 'controllers/' + controller + '.ts';
    const hierarchy = [file];
    if (controller === 'DashboardConfigController') hierarchy.push(prefix + 'controllers/webservice/DashboardConfigController.ts');
    hierarchy.push(prefix + 'CoreController.ts', prefix + 'CoreBase.ts');
    function lookup(name) {
      for (const owner of hierarchy) {
        const parsed = baselineMethods.get(owner);
        if (!parsed) continue;
        const matches = [...parsed.methods].filter(([key]) => key.toLowerCase() === name.toLowerCase());
        assert(matches.length <= 1, 'Ambiguous method ' + owner + ' ' + name);
        if (matches.length) return { owner, parsed, method: matches[0][1] };
      }
    }
    const found = baselineMethods.has(file) && lookup(action);
    if (!found) return { file, action, resolved: false, inputs: [], helpers: [] };
    const { owner, method, parsed } = found;
    const inputs = [],
      helpers = [],
      visited = new Set();
    function walkMethod({ method: node, parsed, owner }, name) {
      if (visited.has(name)) return;
      visited.add(name);
      function walk(child) {
        const text = child.getText(parsed.ast);
        if (
          (ts.isPropertyAccessExpression(child) || ts.isElementAccessExpression(child) || ts.isCallExpression(child)) &&
          /^(?:req\.(?:param\(|(?:body|query|params|headers|session)(?:\?\.|\.|\[|$)|(?:header|allParams|file|files|get)\()|(?:validated|query|body|bodyObj|details|params)\.)/.test(
            text
          )
        ) {
          // Keep maximal expressions, so req.param('name') does not become an anonymous req.param row.
          let statement = child;
          while (statement.parent && !ts.isStatement(statement)) statement = statement.parent;
          if (!inputs.some(input => input.expression === text))
            inputs.push({
              expression: text,
              file: owner,
              context: statement.getText(parsed.ast).slice(0, 2000),
              line: parsed.ast.getLineAndCharacterOfPosition(child.getStart(parsed.ast)).line + 1,
              method: name,
            });
        }
        if (
          ts.isCallExpression(child) &&
          ts.isPropertyAccessExpression(child.expression) &&
          child.expression.expression.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const called = child.expression.name.text;
          const helper = lookup(called);
          if (helper) {
            helpers.push(called);
            walkMethod(helper, called);
          }
        }
        ts.forEachChild(child, walk);
      }
      walk(node.body);
    }
    walkMethod(found, action);
    return {
      file: owner,
      inheritedVia: owner === file ? undefined : file,
      action,
      resolved: true,
      line: parsed.ast.getLineAndCharacterOfPosition(method.getStart(parsed.ast)).line + 1,
      inputs,
      helpers: [...new Set(helpers)],
    };
  }
  const normalize = p =>
    p
      .replace(':key*', '*key')
      .replace('datastream*', 'datastream{*tail}')
      .replace(':token([a-z0-9]+)', ':token')
      .replace(/\/:([A-Za-z_]\w*)\?/g, '{/:$1}');
  const key = r => r.method + ' ' + normalize(r.path);
  function unique(routes) {
    const map = new Map();
    for (const route of routes) {
      assert(!map.has(key(route)), 'Ambiguous declaration ' + key(route));
      map.set(key(route), route);
    }
    return map;
  }
  const oldApi = unique(baselineApi);

  // The archived policy wrote req.apiRequest without replacing req.body.
  // These actions subsequently parsed req.body directly, before service access.
  const controllerFile = prefix + 'controllers/AppConfigController.ts';
  assert.equal(hash(read(controllerFile)), '00066258ba8f23a3235b07a44f822644491c2cffad4717bd8813287ae87b1ff9');
  const bodies = load(prefix + 'api-routes/groups/appconfig.ts');
  const rawBodies = new Map([
    ['resetAppConfig', bodies.resetAppConfigBody],
    ['testConnection', bodies.integrationConnectionBody],
    ['testAuthorizedEmail', bodies.authorizedEmailTestBody],
  ]);
  const oldExtract = load(prefix + 'api-routes/request-extraction.ts');
  const newExtract = current('api-routes/request-extraction.ts');
  const oldHelpers = load(prefix + 'api-routes/helpers.ts');
  const newHelpers = current('api-routes/helpers.ts');
  const routeMap = unique(declarations);
  for (const [name, contract] of oldApi) {
    const route = routeMap.get(name);
    assert(route && route.controller === contract.controller && route.action === contract.action, 'Contract mismatch ' + name);
  }
  const historical = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/sails-retirement/http-acceptance.json'), 'utf8'));
  const identities = new Map(historical.rows.map(row => [key(row), row.id]));
  if (identities.size !== historical.rows.length) throw new Error('Ambiguous historical declaration');
  for (const name of identities.keys()) {
    if (!routeMap.has(name)) throw new Error('Missing historical route ' + name);
  }
  let nextId = historical.rows.length;
  for (const name of [...routeMap.keys()].sort()) {
    if (!identities.has(name)) identities.set(name, 'HTTP-' + String(++nextId).padStart(3, '0'));
  }
  const rows = [...routeMap.values()].map(route => {
    let target = route.controller && route.action ? { controller: route.controller, action: route.action } : undefined;
    // Follow the original route target, including native action aliases.
    const targets = Object.entries(baselineRoutes).filter(([pattern]) => {
      const match = /^(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL)\s+)?(\/.*)$/i.exec(pattern);
      return (
        match &&
        normalize(match[2]) === normalize(route.path) &&
        (!match[1] || match[1].toLowerCase() === 'all' || match[1].toLowerCase() === route.method || route.method === 'all')
      );
    });
    const oldTarget = targets[0];
    for (const [, alternative] of targets.slice(1)) assert.deepEqual(alternative, oldTarget[1], 'Ambiguous ' + key(route));
    if (oldTarget?.[1]?.controller) target = oldTarget[1];
    if (oldTarget && typeof oldTarget[1] === 'string' && oldTarget[1].includes('.')) {
      const split = oldTarget[1].lastIndexOf('.');
      target = { controller: oldTarget[1].slice(0, split), action: oldTarget[1].slice(split + 1) };
    }
    const old = target?.action && target.controller ? methodInputs(target.controller, target.action) : undefined;
    const owner = route.dispatch?.file ?? route.declaration;
    const nativeSites = ownerInputs(owner);
    const auth = route.declaration.endsWith('/login.ts');
    const disposition = auth
      ? 'parent-authentication-matrix'
      : route.action === 'entries' && route.controller === 'FormVocabularyController'
        ? 'A-P2-fixed-legacy-boolean'
        : route.action === 'expandPath'
          ? 'A-P2-fixed-notation-list'
          : route.action === 'listEntriesApp'
            ? 'A-P2-fixed-optional-translation-filters'
            : route.controller === 'AdminController' &&
                ['generateUserKey', 'revokeUserKey', 'updateUserDetails', 'updateUserRoles'].includes(route.action)
              ? 'A-P1-fixed-browser-userid-precedence'
              : route.controller === 'VocabularyController' && route.action === 'sync'
                ? 'A-P2-fixed-optional-browser-sync-body'
                : route.controller === 'RecordController' && ['edit', 'getForm'].includes(route.action)
                  ? 'A-P2-fixed-query-oid-selection'
                  : !old?.resolved
                    ? 'native-owner-or-explicit-migration-see-notes'
                    : 'source-reviewed-plus-contract-cases';
    const oldContract = oldApi.get(key(route));
    const bodySchema = old?.file === controllerFile ? rawBodies.get(old.action) : undefined;
    const bodyProjection = bodySchema ? [] : undefined;
    if (bodySchema) {
      assert(old.resolved && old.action === oldContract?.action);
      assert.equal(oldContract.request.body.content['application/json'].schema, bodySchema);
      assert.equal(route.request.strictInput, true);
    }
    const { contractCases, fields, schemaGaps } = compareSchemas(
      route, oldContract, newHelpers, oldHelpers, newExtract, oldExtract, bodyProjection
    );
    return {
      id: identities.get(key(route)),
      method: route.method,
      path: normalize(route.path),
      controller: route.controller,
      action: route.action,
      current: {
        file: route.declaration,
        export: route.exported,
        dispatch: route.dispatch,
        // These are owner-level input sites, not a claim that every action consumes every site.
        ownerInputSites: nativeSites,
      },
      patterns: targets.map(([pattern]) => pattern),
      baseline: old ? { ...old, bodyProjection, routePattern: oldTarget?.[0] } : { resolved: false, routePattern: oldTarget?.[0] },
      disposition,
      fields,
      schemaGaps,
      registered: Boolean(oldContract),
      contractCases,
      bodyRequired: route.request?.body?.required ?? false,
      coverageKind: auth
        ? 'source-and-parent-native-authentication-matrix'
        : disposition.startsWith('A-') || route.action === 'updateBundleEnabled'
          ? 'source-and-focused-native-http'
          : oldContract
            ? 'source-and-baseline-schema-differential'
            : contractCases.length
              ? 'source-and-current-schema-snapshot'
              : 'source-comparison',
      verification: auth
        ? [
            'test/http/authentication-matrix.test.ts',
            'archived R13 local-input-baseline.cjs on stack/sails-retirement at 853f21caa',
            'archived R13 oidc-identifier-baseline.cjs on stack/sails-retirement at 853f21caa',
            '5f887304f',
            '2f9634213',
          ]
        : disposition.startsWith('A-') || route.controller === 'FormVocabularyController'
          ? ['test/http/httpInputAcceptance.test.ts', 'afaf6ef010ff00e4cdf6f98b8bce62daf2c64db4']
          : route.action === 'updateBundleEnabled'
            ? ['test/http/httpInputAcceptance.test.ts', 'test/http/ConfigurationMongo.test.ts']
            : route.controller?.includes('QueryController') || route.action === 'listRecords'
              ? ['source comparison', 'test/http/recordReadLimits.test.ts', '2d7516aaa']
              : [
                  'source comparison',
                  ...(contractCases.length ? ['schema acceptance and extraction cells'] : []),
                ],
    };
  });
  const supplemental = [
    ['all', '/companion', 'companion.ts', 'Conditional configured base; authenticated provider protocol'],
    [
      'all',
      '/companion/{*companionPath}',
      'companion.ts',
      'Conditional configured subtree; provider owns OAuth/upload inputs',
    ],
    ['get/head', '/healthz', 'ExpressHost.ts', 'Public boolean health; no business input'],
    ['get/head', '/readyz', 'ExpressHost.ts', 'Public boolean readiness; no business input'],
    ['get/head', 'artifact-manifest-path', 'pageAssets.ts', 'Manifest-contained static fallback; pathname only'],
    ['all', '/:branding/:portal{/*pageNotFound}', 'pages.ts', 'Final page fallback; explicit 404 behavior'],
    [
      'upgrade',
      'configured-progress-socket-path',
      'progressSockets.ts',
      'Intentional one-use grant protocol replaces legacy room subscription',
    ],
    [
      'upgrade',
      'configured-companion-socket-path',
      'companion.ts',
      'Pinned provider transfer/OAuth callback capabilities',
    ],
    [
      'all',
      'registered-extension-routes',
      '../../application/portal/application.ts',
      'Before/after middleware and named routes require deployment bindings',
    ],
    ['all', 'unmatched', 'ExpressHost.ts', 'Final bounded 404'],
  ].map(([method, route, owner, disposition]) => ({ method, path: route, owner, disposition }));
  const bundled = [{
    package: 'sails-hook-redbox-storage-mongo',
    source: 'packages/sails-hook-redbox-storage-mongo/src/extension.ts',
    routeDeclarations: 0,
    disposition: 'Storage module, configuration and revision migration',
  }];
  const owners = Object.fromEntries(rows.map(row => [row.current.dispatch?.file ?? row.current.file, row.current.ownerInputSites]));
  for (const row of rows) delete row.current.ownerInputSites;
  const cells = rows.flatMap(row => row.contractCases);
  const baselineCoverage = Object.entries(baselineRoutes).map(([pattern]) => {
    const match = /^(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ALL)\s+)?(\/.*)$/i.exec(pattern);
    const mapped = rows.filter(
      row =>
        match &&
        normalize(match[2]) === row.path &&
        (!match[1] || match[1].toLowerCase() === 'all' || match[1].toLowerCase() === row.method || row.method === 'all')
    );
    return {
      pattern,
      routes: mapped.map(row => row.id),
      disposition: mapped.length ? 'mapped-to-native-route' : 'unresolved',
    };
  });
  return {
    baseline,
    rows,
    supplemental,
    bundled,
    owners,
    archivedBaseline: historical.baseline,
    nativeCaseGroups: historical.nativeCaseGroups,
    baselineCoverage,
    baselineRoutes: Object.entries(baselineRoutes).map(([pattern, target]) => ({
      pattern,
      target: typeof target === 'function' ? 'inline-function' : target,
    })),
    counts: {
      declarations: rows.length,
      api: rows.filter(r => r.path.includes('/api/')).length,
      baselineControllerResolved: rows.filter(r => r.baseline.resolved).length,
      fields: rows.reduce((n, r) => n + r.fields.length, 0),
      cases: rows.reduce((n, r) => n + r.contractCases.length, 0),
      differences: rows.reduce(
        (n, r) => n + r.contractCases.filter(c => c.disposition === 'review-difference').length,
        0
      ),
      differentialCases: cells.filter(cell => cell.compared).length,
      currentAliasSnapshotCases: cells.filter(cell => !cell.compared).length,
      baselineRoutePatterns: baselineCoverage.length,
      unresolvedBaselinePatterns: baselineCoverage.filter(row => row.disposition === 'unresolved').length,
      schemaGaps: rows.reduce((n, row) => n + row.schemaGaps.length, 0),
      registered: oldApi.size,
      supplemental: supplemental.length,
      bundled: bundled.length,
    },
    provenance: provenance(),
  };
}

module.exports = { archivedRoutes, ownerInputs, collectInventory, root, nativeDeclarations, provenance, compareSchemas };

if (require.main === module) {
  const [, , directory, output] = process.argv;
  assert(directory && output && path.isAbsolute(directory) && path.isAbsolute(output));
  assert.equal(process.argv.length, 4);
  const result = collectInventory(directory);
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

// A body has one independent schema per media type. Keep unions and other
// non-object schemas as whole values instead of inventing fields for them.
function schemaFields(request, helpers) {
  const entries = ['params', 'query', 'headers'].filter(source => request?.[source])
    .map(source => [source, '', request[source]]);
  for (const [media, content] of Object.entries(request?.body?.content ?? {}))
    entries.push(['body', media, content.schema]);
  const fields = new Map();
  for (const [source, media, schema] of entries) {
    const shape = schema && helpers.getObjectSchemaShape(schema);
    const properties = shape && Object.keys(shape).length ? Object.entries(shape) : [[null, schema]];
    for (const [name, field] of properties) {
      const id = JSON.stringify([source, media, name]);
      assert(!fields.has(id), 'Duplicate field ' + id);
      const fallback = name === null ? [] : request.legacyParamFallbacks?.[name] ?? [];
      fields.set(id, { source, media, name, schema, field, precedence: [source, ...fallback.filter(s => s !== source)] });
    }
  }
  return fields;
}

function sampleValues(route, name) {
  const values = {
    absent: undefined, null: null, empty: '', text: 'sample', 'numeric-string': '12', integer: 12,
    'zero-string': '0', 'true-string': 'true', 'false-string': 'false', boolean: true,
    array: ['sample'], object: { nested: 'sample' },
  };
  if (name === null && route.path.endsWith('/api/reporting/query')) {
    const base = { recordType: 'sample' };
    for (const input of [
      { operation: 'count' }, { operation: 'group', groupBy: ['field'] },
      { operation: 'time_series', dateHistogram: { field: 'date', interval: 'day', start: '2026-01-01', end: '2026-01-02' } },
      { operation: 'records' }, { operation: 'search', text: 'sample' }, { operation: 'get_record', oid: 'sample' },
    ]) values[input.operation] = { ...base, ...input };
  }
  return values;
}

function compareSchemas(route, oldContract, newHelpers, oldHelpers, newExtract, oldExtract, bodyProjection) {
  const currentFields = schemaFields(route.request, newHelpers);
  const previous = schemaFields(oldContract?.request, oldHelpers);
  const fields = [], contractCases = [], schemaGaps = [];
  for (const id of previous.keys()) if (!currentFields.has(id)) schemaGaps.push({ id, reason: 'removed' });
  if (oldContract && Boolean(oldContract.request?.body?.required) !== Boolean(route.request?.body?.required))
    schemaGaps.push({ reason: 'body-required' });
  for (const [id, item] of currentFields) {
    const { source, media, name, field, precedence } = item;
    const old = previous.get(id);
    const compared = Boolean(old?.field && field);
    const identity = { source, media, name };
    fields.push({
      ...identity, precedence, baselinePrecedence: old?.precedence,
      required: field ? !field.safeParse(undefined).success : null,
      currentType: field?._def?.type, baselineType: old?.field?._def?.type,
    });
    if (old && JSON.stringify(old.precedence) !== JSON.stringify(precedence))
      schemaGaps.push({ id, reason: 'precedence' });
    if (old?.field && !field) schemaGaps.push({ id, reason: 'schema-removed' });
    if (!field) continue;
    const samples = sampleValues(route, name);
    if (name !== null) {
      for (const location of new Set([...precedence, ...(old?.precedence ?? [])]))
        if (location !== source) samples['fallback-' + location] = '12';
      samples['primary-precedence'] = undefined;
    }
    for (const [label, sample] of Object.entries(samples)) {
      const extraction = label === 'primary-precedence' || label.startsWith('fallback-');
      function evaluate(definition, request, extractor, rawBody = false) {
        const input = { params: {}, query: {}, headers: {}, body: {} };
        if (media) input.headers['content-type'] = media;
        if (name === null) input[source] = sample;
        else if (label === 'primary-precedence') {
          for (const [index, location] of ['params', 'query', 'headers', 'body'].entries())
            input[location][name] = String(31 + index);
        } else if (label.startsWith('fallback-')) input[label.slice(9)][name] = sample;
        else if (sample !== undefined) input[source][name] = sample;
        const result = rawBody ? input.body : extractor.buildRequestSourceInput(input, request, source, definition.schema);
        const value = name === null ? result : result?.[name];
        // JSON would otherwise collapse absent values, null and non-finite numbers.
        const encoded = JSON.stringify(value, (_key, v) => {
          if (v === undefined) return { $undefined: true };
          if (typeof v === 'number' && !Number.isFinite(v)) return { $number: String(v) };
          return v;
        });
        return { extracted: encoded, accepted: definition.field.safeParse(value).success };
      }
      const after = evaluate(item, route.request, newExtract);
      const projected = compared ? evaluate(old, oldContract.request, oldExtract) : null;
      let before = projected;
      if (bodyProjection && source === 'body') {
        assert(compared);
        // Keep the unmodified historical extractor result alongside the value
        // consumed by the strict controller schema. Never use the new extractor here.
        bodyProjection.push([media, name, label, projected.extracted, projected.accepted]);
        before = evaluate(old, oldContract.request, oldExtract, true);
      }
      contractCases.push({
        ...identity, case: label, mode: extraction ? 'extraction' : name === null ? 'schema' : 'field',
        compared, before, after,
        disposition: !compared ? 'current-snapshot'
          : before.extracted === after.extracted && before.accepted === after.accepted ? 'equivalent' : 'review-difference',
      });
    }
  }
  return { fields, contractCases, schemaGaps };
}
