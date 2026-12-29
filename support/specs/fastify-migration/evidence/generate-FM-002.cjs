'use strict';

// Offline source inventory, not a dispatch table. Run from any working directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../../..');
// Discover only source trees, including new declarations before staging. A
// packaged checkout has no Git index, and CI may have installed/build outputs.
function sourceFile(file) {
  if (path.posix.normalize(file) !== file || path.isAbsolute(file) || file.startsWith('../')) return false;
  try {
    return fs.lstatSync(path.join(root, file)).isFile();
  } catch (error) {
    // A regular file in a candidate's parent path rules out that candidate.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}
function relativeDependency(file, specifier) {
  const target = path.posix.join(path.posix.dirname(file), specifier);
  if (/\.(?:json|ts)$/.test(target) && sourceFile(target)) return target;
  // Resolve emitted .js specifiers against source, never the installed build.
  const stem = target.replace(/\.js$/, '');
  return [stem + '.ts', stem + '/index.ts'].find(sourceFile);
}
function declarations(directory, accept = file => file.endsWith('.ts')) {
  const files = [];
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const file = directory + '/' + entry.name;
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist', 'coverage', '.nyc_output'].includes(entry.name)) files.push(...declarations(file, accept));
    } else if (entry.isFile() && accept(file)) files.push(file);
  }
  return files.sort();
}
require(path.join(root, 'node_modules/ts-node')).register({
  project: path.join(root, 'packages/redbox-core/test/tsconfig.json'),
  transpileOnly: true,
  preferTsExts: true,
});
const fromSource = file => require(path.join(root, file));
const prefix = 'packages/redbox-core/src/';
const http = prefix + 'http/express/';
const ts = require(path.join(root, 'node_modules/typescript'));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const parse = file => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
const { canonicalHttpRoutePath } = fromSource(prefix + 'extensions/resolution.ts');
const { resolveEffectivePolicies, pilotPolicyChain } = fromSource(prefix + 'http/policyConfiguration.ts');
const { portalHttpPolicies } = fromSource(prefix + 'application/portal/httpPolicies.ts');
const runtimePath = value => value.replace(':key*', '*key').replace('datastream*', 'datastream{*tail}');
const identity = (method, routePath) =>
  `core-http-${method}-${sha256(canonicalHttpRoutePath(runtimePath(routePath))).slice(0, 16)}`;
const test = name => `packages/redbox-core/test/${name}`;
const inventoryTest = 'support/specs/fastify-migration/evidence/FM-002.test.cjs';

// Ownership is per source collection, never a second list of API paths/actions.
const owners = {
  queryExplorerRoutes: ['FM-024', 'http/QueryExplorer.test.ts'],
  recordGraphqlRoutes: ['FM-024', 'http/RecordGraphqlPolicies.test.ts'],
  adminUserRoutes: ['FM-025', 'http/AdminUsers.test.ts'],
  translationAdminRoutes: ['FM-025', 'http/TranslationAdministration.test.ts'],
  generationModelAdminRoutes: ['FM-025', 'http/GenerationModels.test.ts'],
  generationProfileAdminRoutes: ['FM-025', 'http/GenerationProfiles.test.ts'],
  bulkDeletedRecordsRoute: ['FM-026', 'http/DeletedRecordRoutes.test.ts'],
  partyImportRoutes: ['FM-026', inventoryTest],
  relatedRoutes: ['FM-026', inventoryTest],
  exportJobRoutes: ['FM-026', 'http/ExportJobs.test.ts'],
  queryAssistanceRoutes: ['FM-026', 'http/QueryAssistance.test.ts'],
  generationLaunchRoutes: ['FM-026', 'http/GenerationLaunch.test.ts'],
  reportingRoutes: ['FM-027', 'http/Reporting.test.ts'],
  figshareRecordRoutes: ['FM-027', 'http/FigshareRecords.test.ts'],
  emailTemplateRoutes: ['FM-030', 'http/EmailTemplates.test.ts'],
  savedGridRoutes: ['FM-030', 'http/SavedGrids.test.ts'],
  recordTypeApiRoutes: ['FM-023', 'http/RecordTypesMongo.test.ts'],
  metadataReadRoutes: ['FM-023', 'http/recordBrowserMetadata.test.ts'],
  configurationReadRoutes: ['FM-023', 'http/ConfigurationMongo.test.ts'],
  appConfigFormReadRoute: ['FM-023', 'http/ConfigurationMongo.test.ts'],
  configurationWriteRoutes: ['FM-026', 'http/ConfigurationMongo.test.ts'],
  formDeliveryRoutes: ['FM-023', 'http/recordBrowserForms.test.ts'],
  queryReadRoutes: ['FM-024', 'http/QueryReadsMongo.test.ts'],
  queryWriteRoutes: ['FM-026', 'http/IntegrationAdministrationMongo.test.ts'],
  recordReadRoutes: ['FM-024', 'http/recordApiReads.test.ts'],
  recordMutationRoutes: ['FM-026', 'http/recordApiMutations.test.ts'],
  harvestMutationRoutes: ['FM-026', 'http/recordHarvestDelegation.test.ts'],
  portalIdentityAdministrationRoutes: ['FM-025', 'http/IdentityAdministrationMongo.test.ts'],
  portalIdentityLinkRoutes: ['FM-025', 'http/identityDifferential.test.ts'],
  vocabularyIntegrationRoutes: ['FM-027', 'http/vocabularyVersionDifferential.test.ts'],
  vocabularyAdministrationRoutes: ['FM-027', 'http/IntegrationAdministrationMongo.test.ts'],
  siemWriteRoutes: ['FM-025', 'http/IntegrationAdministrationMongo.test.ts'],
  adminOperationRoutes: ['FM-025', 'http/IntegrationAdministrationMongo.test.ts'],
  brandingOperationRoutes: ['FM-027', 'http/IntegrationAdministrationMongo.test.ts'],
  brandingUploadRoutes: ['FM-034', 'http/IntegrationAdministrationMongo.test.ts'],
  figshareAdministrationRoutes: ['FM-027', 'http/IntegrationAdministrationMongo.test.ts'],
  integrationOperationRoutes: ['FM-027', 'http/IntegrationAdministrationMongo.test.ts'],
  datastreamReadRoutes: ['FM-033', 'http/recordDatastreamContracts.test.ts'],
  datastreamWriteRoutes: ['FM-034', 'http/recordDatastreamContracts.test.ts'],
  authenticationRoutes: ['FM-030', 'http/authentication-matrix.test.ts'],
  csrfTokenRoute: ['FM-016', 'http/CsrfMongo.test.ts'],
  pageRootRoute: ['FM-030', 'http/PagesMongo.test.ts'],
  pageRoutes: ['FM-030', 'http/recordBrowserPages.test.ts'],
  formVocabularyRoutes: ['FM-027', 'http/httpInputAcceptance.test.ts'],
  configuredActionRoutes: ['FM-026', 'http/IntegrationAdministrationMongo.test.ts'],
  resumableUploadRoutes: ['FM-034', 'http/recordResumableContracts.test.ts'],
  progressOperationRoutes: ['FM-035', 'http/recordProgressContracts.test.ts'],
  progressSocketGrantRoute: ['FM-035', 'http/ProgressSockets.test.ts'],
  brandingDeliveryRoutes: ['FM-031', 'http/PageArtifacts.test.ts'],
  fontDeliveryRoute: ['FM-031', 'http/PageArtifacts.test.ts'],
  dynamicAssetRoutes: ['FM-031', 'http/recordBrowserForms.test.ts'],
};

function declarationImports(file) {
  return parse(file)
    .statements.filter(ts.isImportDeclaration)
    .flatMap(node => {
      const bindings = node.importClause?.namedBindings;
      if (node.importClause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) return [];
      return bindings.elements
        .filter(item => !item.isTypeOnly && /Routes?$|Declarations$/.test(item.name.text))
        .map(item => ({
          file: path.posix.normalize(path.posix.join(path.posix.dirname(file), node.moduleSpecifier.text + '.ts')),
          export: item.propertyName?.text ?? item.name.text,
        }));
    });
}

function sourceReference(file, symbol) {
  const ast = parse(file);
  // Follow named module re-exports to the declaration. Local export lists
  // remain anchored to the adapter that explicitly selects the symbol.
  for (const node of ast.statements) {
    if (!ts.isExportDeclaration(node) || !node.moduleSpecifier || !node.exportClause ||
        !ts.isNamedExports(node.exportClause)) continue;
    const entry = node.exportClause.elements.find(item => item.name.text === symbol);
    if (!entry || !node.moduleSpecifier.text.startsWith('.')) continue;
    const dependency = relativeDependency(file, node.moduleSpecifier.text);
    assert(dependency, 'Unresolved declaration source: ' + file + '#' + symbol);
    return sourceReference(dependency, entry.propertyName?.text ?? symbol);
  }
  let line;
  function visit(node) {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) || ts.isExportSpecifier(node)) &&
      node.name?.getText(ast) === symbol
    )
      line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert(line !== undefined, `Missing source declaration: ${file}#${symbol}`);
  return { file, export: symbol, line };
}

const pdfRegistration = 'packages/sails-hook-redbox-pdfgen/src/extension.ts';

// Inspect declarations only: loading a bundled hook can acquire unrelated resources.
// Unknown syntax must fail closed so a spread cannot conceal HTTP contributions.
function inspectBundledRegistration(file, source = read(file)) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const registrations = ast.statements.filter(
    node => ts.isFunctionDeclaration(node) && node.name?.text === 'registerRedboxExtension'
  );
  assert.equal(registrations.length, 1, 'Inspect new bundled registration: ' + file);
  const returns = [];
  function findReturns(node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) returns.push(node);
    ts.forEachChild(node, findReturns);
  }
  assert(registrations[0].body, 'Inspect new bundled registration body: ' + file);
  findReturns(registrations[0].body);
  assert.equal(returns.length, 1, 'Inspect new bundled registration return: ' + file);
  const returned = returns[0].expression;
  assert(returned && ts.isObjectLiteralExpression(returned), 'Inspect new bundled registration: ' + file);
  const fields = {};
  for (const field of returned.properties) {
    assert(
      field.name && (ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)),
      'Inspect bundled spread/computed contribution: ' + file
    );
    if (['routes', 'handlers', 'middleware', 'integrations', 'views', 'assets'].includes(field.name.text))
      fields[field.name.text] = field.getText(ast);
  }
  if (file === pdfRegistration) {
    // Freeze the complete registration, including the handler dependency, route and job binding.
    assert.deepEqual(Object.keys(fields).sort(), ['handlers', 'routes']);
    assert.equal(sha256(registrations[0].getText(ast)),
      '49d2eba6b9dcc0ce12160f4b0e01e2798247c5a0f5d2f661b3e3101d9432957d', 'Inspect changed PDF registration');
    return fields;
  }
  if (file === 'packages/redbox-mcp/src/extension.ts') {
    // Both registrations use the shared verb order. API2 also takes its route owner from the controller.
    assert.equal(ast.parseDiagnostics.length, 0, 'Inspect malformed MCP declarations');
    assert.deepEqual(Object.keys(fields).sort(), ['handlers', 'routes']);
    assert.equal(sha256(registrations[0].getText(ast)),
      '57cbe1e708696b118478d11fa1b78c3a299a8343f79dd3110340f35410728a81', 'Inspect changed MCP registration');
    const native = ast.statements.filter(
      node => ts.isFunctionDeclaration(node) && node.name?.text === 'registerRedboxExtensionV2'
    );
    assert.equal(native.length, 1, 'Expected one MCP API2 registration');
    assert.equal(sha256(native[0].getText(ast)),
      'f779f10718c0646aa4af8fd2176c2623639d5d352ae76e230254ee9df4158321', 'Inspect changed MCP API2 registration');
    for (const [name, digest] of [
      ['resourceMethods', '3c9872aadb56099acd4427bb14811762d2f97e584e420f3b476e431e40951178'],
      ['controller', 'b15fc2cb2fd09aa2a7043bc68989ee06880e7e00874a0c33706e2242d99b5a87'],
    ]) {
      const statements = ast.statements.filter(node => ts.isVariableStatement(node) &&
        node.declarationList.declarations.some(declaration =>
          ts.isIdentifier(declaration.name) && declaration.name.text === name));
      assert.equal(statements.length, 1, 'Expected one MCP ' + name);
      assert.equal(sha256(statements[0].getText(ast)), digest, 'Inspect changed MCP ' + name);
    }
    return fields;
  }
  assert.equal(Object.keys(fields).length, 0, 'Inventory new bundled HTTP contributions: ' + file);
  return fields;
}

// Keep exact metadata and executable schema references without attempting to
// translate Zod refinements/transforms into a lossy JSON Schema validation rule.
function metadata(value, reference) {
  if (value === undefined) return null;
  if (typeof value === 'function')
    return { function: value.name || 'anonymous', reference, sha256: sha256(String(value)) };
  if (!value || typeof value !== 'object') return value;
  if (typeof value.safeParse === 'function') {
    const shape = value.shape;
    return { zod: value.type ?? value._def?.type, reference, ...(shape ? { fields: Object.keys(shape) } : {}) };
  }
  if (Array.isArray(value)) return value.map((item, index) => metadata(item, `${reference}[${index}]`));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, metadata(item, `${reference}.${key}`)])
  );
}

function accessFor(route, collection, configuration) {
  if (['authenticationRoutes', 'csrfTokenRoute', 'pageRootRoute', 'fontDeliveryRoute'].includes(collection)) return [];
  const browser = ['nocache', 'brandingandportal', 'browseractor'];
  const extra = {
    savedGridRoutes: ['gridadmin', 'namedquerymutationcsrf'],
    emailTemplateRoutes: ['emailtemplateadmin'],
    figshareRecordRoutes: ['figshareadminsession'],
    translationAdminRoutes: ['translationadmin'],
    queryExplorerRoutes: ['exploreradmin'],
    generationLaunchRoutes: [],
    generationModelAdminRoutes: ['generationmodeladmin'],
    generationProfileAdminRoutes: ['generationmodeladmin'],
  }[collection];
  let mandatory = extra ? [...browser, ...extra, 'checkauth'] : [];
  if (collection === 'adminUserRoutes')
    mandatory = ['nocache', 'brandingandportal', 'adminusersession', 'iswebserviceauthenticated', 'brandactor', 'checkauth'];
  if (['reportingRoutes', 'queryAssistanceRoutes'].includes(collection))
    mandatory = pilotPolicyChain.map(name => name.toLowerCase());
  if (collection === 'pageRoutes')
    mandatory = [
      'nocache',
      'brandingandportal',
      'browseractor',
      ...(route.access === 'public' ? [] : ['browserauthenticated', 'brandactor']),
      'checkauth',
    ];
  if (collection === 'pageRoutes' && route.controller === 'EmailTemplateAdminController')
    mandatory.push('emailtemplateadmin');
  if (collection === 'pageRoutes' && route.action === 'figshareSyncIndex')
    mandatory = ['nocache', 'brandingandportal', 'figsharevisibility', 'browseractor', 'figshareadminsession', 'brandactor', 'checkauth'];
  if (collection === 'brandingDeliveryRoutes') mandatory = ['brandingandportal', 'browseractor', 'checkauth'];
  if (collection === 'dynamicAssetRoutes')
    mandatory = [
      'nocache',
      'brandingandportal',
      'browseractor',
      ...(route.action === 'get' ? [] : ['browserauthenticated', 'brandactor']),
      'checkauth',
    ];
  const configured = resolveEffectivePolicies(route, configuration);
  if (editorCollections.has(collection))
    return [...mandatory, ...configured.filter(name => name === false || !mandatory.includes(name))];
  return mandatory.length ? [...new Set([...mandatory, ...configured])] : [...configured];
}

function csrfFor(route, collection) {
  if (collection === 'queryWriteRoutes') return route.controller === 'ReportController' ? 'protect' : 'sessionQueryCsrf(input.csrf, true)';
  if (collection === 'queryReadRoutes' && route.method === 'post' && route.path.includes('/api/') && route.action === 'previewConfig')
    return 'sessionQueryCsrf';
  if (collection === 'figshareAdministrationRoutes' && route.action === 'updateSource') return 'protect';
  if (collection === 'adminOperationRoutes' && ['testAuthorizedEmail', 'resetAppConfig', 'testConnection'].includes(route.action))
    return 'protect';
  if (collection === 'queryAssistanceRoutes')
    return !route.csrf ? 'none' : route.action === 'reviewUpdate' ? 'sessionQueryCsrf' : 'apiProtect';
  if (['adminUserRoutes', 'translationAdminRoutes'].includes(collection))
    return route.method === 'post' && route.csrf ? 'protect' : 'none';
  if (collection === 'queryExplorerRoutes') return route.csrf ? 'protect' : 'none';
  if (collection === 'figshareRecordRoutes') return route.method === 'post' ? 'Origin and token required; protect before Passport session' : 'none';
  if (collection === 'reportingRoutes') return route.method === 'post' ? 'apiProtect' : 'none';
  if (collection === 'recordGraphqlRoutes') return 'apiProtect';
  if (['generationModelAdminRoutes', 'generationProfileAdminRoutes', 'generationLaunchRoutes',
    'emailTemplateRoutes', 'savedGridRoutes', 'exportJobRoutes', 'bulkDeletedRecordsRoute',
    'partyImportRoutes', 'relatedRoutes'].includes(collection)) return route.method === 'get' ? 'none' : 'protect';
  if (collection === 'csrfTokenRoute') return 'canonical-origin; generate and await session save';
  if (collection === 'authenticationRoutes') {
    if (route.action === 'localLogin' || (route.action === 'logout' && route.method === 'post')) return 'protect';
    return route.action === 'aafLogin'
      ? 'verified provider assertion (no synchronizer token)'
      : /[Oo]idc|[Oo]penid/.test(route.action)
        ? 'provider state/PKCE/nonce; HEAD begin is denied'
        : 'none';
  }
  if (collection === 'resumableUploadRoutes') return 'apiProtect on ALL methods, including HEAD/OPTIONS';
  if (collection === 'recordReadRoutes') return 'none';
  if (collection === 'adminOperationRoutes') return route.action === 'getAppConfig' ? 'none' : 'apiProtect';
  if (collection === 'brandingDeliveryRoutes' || collection === 'pageRoutes') return 'protect except GET/HEAD/OPTIONS';
  if (
    ['pageRootRoute', 'fontDeliveryRoute', 'dynamicAssetRoutes'].includes(collection) ||
    route.method === 'get' ||
    route.method === 'head'
  )
    return 'none';
  return route.path.includes('/api/') ||
    ['resumableUploadRoutes', 'progressOperationRoutes', 'progressSocketGrantRoute'].includes(collection)
    ? 'apiProtect'
    : 'protect';
}

// Reconcile the source families independently of the Express manifest. A
// controller name may be shared, but installation selects one superset for it.
function nativeInventory(inputs, configuration) {
  const { apiRouteRegistrations } = fromSource(prefix + 'http/fastify/routes.ts');
  const installation = prefix + 'application/portal/installation.ts';
  const pilotFile = prefix + 'http/controllers/webservice/RecordController.ts';
  const pilot = fromSource(pilotFile).recordController;
  for (const file of [installation, pilotFile, prefix + 'application/portal/host.ts',
    prefix + 'http/fastify/routes.ts', prefix + 'http/fastify/composition.ts',
    prefix + 'http/fastify/requestOwnership.ts', prefix + 'http/fastify/errorBoundary.ts',
    prefix + 'queries/NamedQueries.ts', prefix + 'queries/namedQueryParameters.ts',
    prefix + 'config/namedQuery.config.ts']) inputs.add(file);

  // Resolve the actual factory references passed to bindControllerFactory.
  // Never construct a portal, call create(), or guess actions from class names.
  function boundFactories(plan, file) {
    const ast = parse(plan);
    const namespaces = new Set();
    const named = new Map();
    for (const node of ast.statements) {
      if (!ts.isImportDeclaration(node) || node.importClause?.isTypeOnly) continue;
      const names = node.importClause?.namedBindings;
      if (names && ts.isNamedImports(names) && node.moduleSpecifier.text.startsWith('.') &&
          relativeDependency(plan, node.moduleSpecifier.text) === file)
        for (const item of names.elements)
          if (!item.isTypeOnly) named.set(item.name.text, item.propertyName?.text ?? item.name.text);
      if (names && ts.isNamespaceImport(names) && node.moduleSpecifier.text.startsWith('.') &&
          relativeDependency(plan, node.moduleSpecifier.text) === file)
        namespaces.add(names.name.text);
    }
    const exports = fromSource(file);
    const factories = [];
    function visit(node) {
      if (ts.isCallExpression(node) && node.expression.getText(ast) === 'bindControllerFactory') {
        const target = node.arguments[0];
        const key = target && ts.isPropertyAccessExpression(target) && namespaces.has(target.expression.getText(ast))
          ? target.name.text : target && ts.isIdentifier(target) ? named.get(target.text) : undefined;
        if (key) {
          const factory = exports[key];
          assert(factory && typeof factory.create === 'function' && Array.isArray(factory.actions), plan + '#' + key);
          factories.push({ factory, file, productionBinding: plan, export: key });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
    assert(factories.length, 'No native controller bindings in ' + plan);
    return factories;
  }

  const families = new Map();
  const combined = new Map();
  // Low to high priority, following resolvePortalInstallation. Identity owns
  // the browser administration supersets, integrations own User and Search.
  for (const [task, stem, symbol, group] of [
    ['FM-023', 'reference', 'referenceReadDeclarations', 'Reference'],
    ['FM-024', 'read', 'allRecordQueryReadDeclarations', 'Read'],
    ['FM-026', 'mutation', 'mutationDeclarations', 'Mutation'],
    ['FM-025', 'identity', 'identityAdministrationDeclarations', 'IdentityAdministration'],
    ['FM-027', 'integration', 'integrationDeclarations', 'Integration'],
  ]) {
    const file = prefix + 'http/' + stem + 'Routes.ts';
    const plan = prefix + 'application/portal/' + stem + 'HttpPlan.ts';
    const controllers = prefix + 'http/controllers/' + group + 'Controllers.ts';
    for (const input of [file, plan, controllers]) inputs.add(input);
    const factories = boundFactories(plan, controllers);
    const declarations = fromSource(file)[symbol];
    assert(Array.isArray(declarations) && declarations.length > 0, 'Missing declarations: ' + file + '#' + symbol);
    const registrations = apiRouteRegistrations({ declarations, configuration, provider: '@researchdatabox/redbox-core' });
    const pending = new Map();
    for (const [index, row] of declarations.entries()) {
      const name = identity(row.method, row.path);
      assert(!pending.has(name), 'Duplicate native declaration: ' + task + ' ' + name);
      const matches = factories.filter(item => item.factory.name === row.controller);
      assert.equal(matches.length, 1, 'Expected one bound factory: ' + task + ' ' + row.controller);
      const binding = matches[0];
      combined.set(row.controller, binding);
      pending.set(name, { row, index, binding, registration: registrations[index] });
    }
    families.set(task, { pending, file, symbol, group });
  }

  // Page-enabled installations replace individual F4 factories with supersets.
  // Keep the original selection intact for the independent FM-028 application.
  const browser = new Map();
  for (const [group, plans] of [
    ['EditorControllers', ['editorHttpPlan']],
    ['BrowserControllers', ['installation', 'editorHttpPlan', 'identityHttpPlan', 'integrationHttpPlan', 'mutationHttpPlan', 'readHttpPlan']],
    ['PageController', ['installation']],
    ['AssetControllers', ['installation', 'integrationHttpPlan']],
  ]) {
    const file = prefix + 'http/controllers/' + group + '.ts';
    inputs.add(file);
    for (const stem of plans) {
      const plan = prefix + 'application/portal/' + stem + '.ts';
      inputs.add(plan);
      for (const binding of boundFactories(plan, file)) {
        const { name } = binding.factory;
        assert(!browser.has(name), 'Duplicate browser factory: ' + name);
        browser.set(name, binding);
      }
    }
  }
  for (const file of ['http/assetRoutes', 'http/pageRoutes', 'http/authenticationRoutes',
    'http/fastify/assets', 'http/fastify/assetCookies', 'http/fastify/pages', 'http/fastify/authentication',
    'http/fastify/staticOwnership', 'pages/browser', 'pages/rendering', 'pages/brandingDelivery',
    'pages/dynamicAssets', 'application/portal/pageHttpPlan']) inputs.add(prefix + file + '.ts');

  // Resolve upload supersets by the same production binding calls as the earlier families.
  const uploadFile = prefix + 'http/controllers/UploadControllers.ts';
  const progressFile = prefix + 'http/controllers/ProgressController.ts';
  const streamFile = prefix + 'http/controllers/webservice/DatastreamController.ts';
  for (const file of [uploadFile, progressFile, streamFile, prefix + 'application/portal/rawHttp.ts',
    prefix + 'http/integrations/upgrades.ts', prefix + 'http/actions/progressOperations.ts',
    ...['datastreamReads', 'brandingUploads', 'resumableUploads'].flatMap(name =>
      ['actions', 'fastify'].map(layer => prefix + 'http/' + layer + '/' + name + '.ts'))]) inputs.add(file);
  const uploads = ['mutation', 'integration'].flatMap(stem =>
    boundFactories(prefix + 'application/portal/' + stem + 'HttpPlan.ts', uploadFile));
  const progress = boundFactories(installation, progressFile);
  const datastream = boundFactories(installation, streamFile);
  const reads = boundFactories(prefix + 'application/portal/readHttpPlan.ts', prefix + 'http/controllers/ReadControllers.ts');
  const selectedUploads = uploads.filter(item => item.export !== 'recordUploadBrowserController');
  assert.equal(new Set(selectedUploads.map(item => item.factory.name)).size, 4);
  assert.equal(selectedUploads.length, 4);
  for (const item of [...selectedUploads, ...progress]) combined.set(item.factory.name, item);
  const browserUploads = uploads.filter(item => item.export === 'recordUploadBrowserController');
  assert.equal(browserUploads.length, 1);
  browser.set(browserUploads[0].factory.name, browserUploads[0]);

  for (const [task, stem, symbols, group, factories] of [
    ['FM-033', 'datastream', ['datastreamReadRoutes'], 'Datastream', reads],
    ['FM-034', 'upload', ['uploadDeclarations'], 'Upload',
      [...selectedUploads.filter(item => item.export !== 'mutationUploadController'), ...datastream]],
    ['FM-035', 'progress', ['progressOperationRoutes', 'progressSocketGrantRoute'], 'Progress', progress],
  ]) {
    const file = prefix + 'http/' + stem + 'Routes.ts';
    inputs.add(file);
    const pending = new Map();
    for (const symbol of symbols) {
      const value = fromSource(file)[symbol];
      const declarations = Array.isArray(value) ? value : [value];
      const registrations = apiRouteRegistrations({ declarations, configuration });
      for (const [index, row] of declarations.entries()) {
        const name = identity(row.method, row.path);
        const matches = factories.filter(item => item.factory.name === row.controller && item.factory.actions.includes(row.action));
        assert.equal(matches.length, 1, 'Expected one family binding: ' + name);
        assert(!pending.has(name), 'Duplicate declaration: ' + name);
        pending.set(name, { row, binding: matches[0], registration: registrations[index],
          index: Array.isArray(value) ? index : undefined, symbol });
      }
    }
    families.set(task, { pending, file, group });
  }

  const editorPlan = fromSource(editorPlanFile);
  for (const collection of editorCollections) {
    const expressFile = collection === 'savedGridRoutes' ? 'savedGrids' : 'emailTemplates';
    assert.deepEqual(editorPlan[collection], fromSource(http + expressFile + '.ts')[collection],
      'Editor declaration or order drift: ' + collection);
  }
  function describe(binding, route) {
    assert(binding, 'Missing factory: ' + route.controller + '.' + route.action);
    const { factory, ...source } = binding;
    assert.equal(factory.name, route.controller, route.path);
    assert.equal(factory.actions.filter(action => action === route.action).length, 1,
      'Missing or duplicate action: ' + source.file + ' ' + route.controller + '.' + route.action);
    return { ...source, factory: factory.name, action: route.action };
  }
  return {
    take(task, route, declaration) {
      if (browserCollections.has(declaration.export)) {
        const target = declaration.export === 'pageRootRoute'
          ? { ...route, controller: 'PageRootController', action: 'redirect' } : route;
        const selection = describe(browser.get(target.controller), target);
        const editor = editorCollections.has(declaration.export);
        const suite = editor ? 'Editor' : task === 'FM-031' ? 'Asset' : 'Browser';
        const differential = test('http/fastify/' + suite + 'DifferentialMongo.test.ts');
        return { count: 1, ...selection, migratedBy: task, differential, declaration,
          ...(editor ? {
            nativeDeclaration: { ...sourceReference(editorPlanFile, declaration.export), index: declaration.index },
            effectiveCsrf: declaration.export === 'emailTemplateRoutes' && route.method !== 'get' ? 'protect' : 'none',
          } : {}),
          family: selection, combined: selection };
      }
      const family = families.get(task);
      if (!family) return null;
      const name = identity(route.method, route.path);
      const match = family.pending.get(name);
      assert(match, 'Unbound or repeated Express route: ' + task + ' ' + route.method + ' ' + route.path);
      family.pending.delete(name);
      const { row, index, binding, registration } = match;
      for (const key of ['method', 'path', 'controller', 'action'])
        assert.equal(row[key], route[key], name + ' ' + key);
      assert.equal(registration.declaration.name, name);
      assert.strictEqual(registration.allSource ?? registration.declaration.api, row);
      const original = describe(binding, row);
      const inherited = row.controller === pilot.name && pilot.actions.includes(row.action);
      const selected = inherited
        ? describe({ factory: pilot, file: pilotFile, productionBinding: installation, export: 'recordController' }, row)
        : original;
      const differential = test('http/fastify/' + (inherited ? 'Metadata' : family.group) + 'DifferentialMongo.test.ts');
      assert(sourceFile(differential), 'Missing differential fixture: ' + differential);
      return {
        count: 1, ...selected, migratedBy: inherited ? 'FM-019' : task, differential,
        declaration: { file: family.file, export: match.symbol ?? family.symbol, ...(index === undefined ? {} : { index }) },
        family: original,
        combined: describe(combined.get(row.controller), row),
        ...(browser.has(row.controller) ? { browserCombined: describe(browser.get(row.controller), row) } : {}),
        effectivePolicies: registration.effectivePolicies,
        effectiveCsrf: registration.effectiveCsrf,
      };
    },
    finish() {
      for (const [task, { pending }] of families)
        assert.equal(pending.size, 0, 'Unowned native declarations: ' + task + ' ' + [...pending.keys()].join(', '));
    },
  };
}

const editorPlanFile = prefix + 'application/portal/editorHttpPlan.ts';
const editorCollections = new Set(['savedGridRoutes', 'emailTemplateRoutes']);
const browserCollections = new Set([
  ...editorCollections,
  'pageRoutes', 'pageRootRoute', 'authenticationRoutes', 'brandingDeliveryRoutes', 'fontDeliveryRoute', 'dynamicAssetRoutes',
]);

function collectInventory() {
  const inputs = new Set([
    __filename.slice(root.length + 1),
    prefix + 'http/express/ownedRoutes.ts',
    http + 'apiManifest.ts',
    prefix + 'api-routes/route-registry.ts',
    prefix + 'api-routes/route-factory.ts',
    prefix + 'api-routes/define.ts',
    http + 'policies.ts',
    prefix + 'application/portal/httpPolicies.ts',
    prefix + 'application/portal/http.ts',
    prefix + 'extensions/contract.ts',
    prefix + 'extensions/resolution.ts',
    prefix + 'extensions/composition.ts',
    prefix + 'config/companion.config.ts',
    prefix + 'config/companionDefaults.ts',
    http + 'ExpressHost.ts',
    http + 'progressSockets.ts',
    http + 'companion.ts',
    prefix + 'http/integrations/companion/uploads.ts',
    prefix + 'http/integrations/companion/actions.ts',
    prefix + 'http/integrations/companion/fastify.ts',
    prefix + 'http/integrations/companion/companionLogging.ts',
    prefix + 'http/integrations/companion/companionSendToken.ts',
    prefix + 'http/policyConfiguration.ts',
    prefix + 'http/apiResponses.ts',
    prefix + 'http/actors.ts',
    prefix + 'http/actions/recordMetadata.ts',
    prefix + 'http/actions/datastreamUpload.ts',
    prefix + 'http/actions/progressGrant.ts',
    prefix + 'authentication/Accounts.ts',
    prefix + 'middleware/requestLifetime.ts',
    http + 'middleware.ts',
    http + 'responses.ts',
    'packages/sails-ng-common/src/siem.model.ts',
  ]);
  // Imports are the current production manifests, including browser aliases.
  const imported = [
    ...declarationImports(http + 'apiManifest.ts'),
    ...declarationImports(http + 'ownedRoutes.ts').filter(item => item.export !== 'ownedHttpDeclarations'),
  ];
  // The static owner manifest imports datastream declarations for metadata too.
  const seenCollections = new Set();
  const collections = imported.filter(item => {
    const key = item.file + '#' + item.export;
    if (!seenCollections.has(key)) {
      seenCollections.add(key);
      return true;
    }
    assert(['datastreamReadRoutes', 'datastreamWriteRoutes'].includes(item.export), 'Repeated source collection: ' + key);
    return false;
  });
  const api = fromSource(prefix + 'api-routes/route-registry.ts').registerCoreApiRoutes();
  const apiReferences = new Map();
  for (const filename of declarations(prefix + 'api-routes/groups')) {
    inputs.add(filename);
    for (const [name, value] of Object.entries(fromSource(filename))) {
      if (api.includes(value)) apiReferences.set(value, sourceReference(filename, name));
      if (Array.isArray(value))
        value.forEach((route, index) => {
          if (api.includes(route) && !apiReferences.has(route))
            apiReferences.set(route, { ...sourceReference(filename, name), index });
        });
    }
  }
  for (const file of declarations(prefix + 'api-routes/schemas', () => true)) inputs.add(file);
  const configuration = portalHttpPolicies();
  const native = nativeInventory(inputs, configuration);
  const routes = collections.flatMap(collection => {
    assert(owners[collection.export], 'Unassigned source collection: ' + collection.export);
    inputs.add(collection.file);
    const value = fromSource(collection.file)[collection.export];
    assert(value, 'Missing declaration export: ' + collection.export);
    return (Array.isArray(value) ? value : [value]).map((route, index) => {
      const reference = apiReferences.get(route) ?? sourceReference(collection.file, collection.export);
      const declarationIndex = Array.isArray(value) ? { index } : {};
      const referenceIndex = apiReferences.has(route) ? reference.index : declarationIndex.index;
      const original = metadata(
        route,
        `${reference.file}#${reference.export}${referenceIndex === undefined ? '' : `[${referenceIndex}]`}`
      );
      const effectivePolicies = accessFor(route, collection.export, configuration);
      const source = { ...sourceReference(collection.file, collection.export), ...declarationIndex };
      const nativeBinding = native.take(owners[collection.export][0], route, source);
      return {
        name: identity(route.method, route.path),
        kind: api.includes(route) ? 'api' : collection.export === 'pageRoutes' ? 'page' : 'browser-or-integration',
        provider: '@researchdatabox/redbox-core',
        source,
        apiDeclaration: apiReferences.get(route) ?? null,
        original,
        method: route.method,
        path: runtimePath(route.path),
        deploymentPath: '${rootContext}' + runtimePath(route.path),
        controller: route.controller ?? null,
        action: route.action ?? null,
        selectedFactory: nativeBinding?.factory ?? null,
        ...(nativeBinding ? { nativeBinding } : {}),
        implementation: {
          file:
            route.controller === 'webservice/RecordSchemaController'
              ? http + 'recordSchemaReads.ts'
              : collection.export === 'recordTypeApiRoutes'
                ? http + 'recordTypes.ts'
                : collection.file,
          kind: nativeBinding
            ? 'Express adapter with a named native controller binding'
            : 'explicit Express adapter; no controller factory exists at this revision',
        },
        access: {
          declaredPolicy: route.policy ?? null,
          declaredAccess: route.access ?? null,
          effectivePolicies,
          domainGuards:
            'Action/domain authorization is additional; see implementation, not implied public by an empty chain',
        },
        csrf: { declared: route.csrf ?? null, effective: csrfFor(route, collection.export) },
        validation: {
          requestRef: original.request ? 'original.request' : null,
          reference,
          owner: 'route adapter and selected domain; Zod references retain executable semantics',
        },
        responses: {
          declaredRef: original.responses ? 'original.responses' : null,
          view: route.view ?? null,
          reference: collection.file,
          serialization: 'existing response helpers; schemas are documentation, not field filtering',
        },
        head: {
          behavior:
            route.method === 'head'
              ? 'explicit-405'
              : route.method === 'get'
                ? 'implicit-get'
                : route.method === 'all'
                  ? 'all-handler'
                  : 'not-handled',
          explicitTarget: null,
        },
        replacement: { replaces: route.replaces ?? false, target: null },
        ownerTask: owners[collection.export][0],
        testReferences: [
          ...(['FM-033', 'FM-034', 'FM-035'].includes(owners[collection.export][0]) ? [
            { file: nativeBinding.differential, scope: 'production transport differential' },
            { file: test('http/fastify/AssetDifferentialMongo.test.ts'), scope: 'static collision ownership' },
          ] : []),
          ...(browserCollections.has(collection.export) ? [
            { file: nativeBinding.differential, scope: 'production browser, editor or asset differential' },
            ...(owners[collection.export][0] === 'FM-031' ? [] : [
              { file: test('http/fastify/AssetDifferentialMongo.test.ts'), scope: 'static collision ownership' },
            ]),
            ...(collection.export === 'pageRoutes' || collection.export === 'pageRootRoute'
              ? [{ file: test('http/fastify/PageDifferentialMongo.test.ts'), scope: 'FM-029 shared page rendering' }] : []),
          ] : []),
          { file: test('http/httpInputInventory.test.ts'), scope: 'per-route input inventory assertions' },
          ...(owners[collection.export][1] === inventoryTest ? [] : [
            { file: inventoryTest, scope: 'declaration and independent acceptance fixture parity' },
          ]),
          {
            file: owners[collection.export][1] === inventoryTest ? inventoryTest : test(owners[collection.export][1]),
            scope: owners[collection.export][1] === inventoryTest ? 'declaration parity, mounted record actions, private caching and policy/CSRF precedence' :
              'family coverage; not a claim every route has an individual end-to-end case',
          },
        ],
      };
    });
  });
  native.finish();
  for (const route of routes) {
    if (route.method === 'get') {
      const explicit = routes.find(other => other.method === 'head' && other.path === route.path);
      if (explicit) route.head = { behavior: 'explicit-head-wins', explicitTarget: explicit.name };
      if (route.source.export === 'adminOperationRoutes') {
        route.head = {
          behavior: 'explicit-405',
          explicitTarget: null,
          status: 405,
          allow: 'GET',
          after: ['effectivePolicies', ...(route.csrf.effective === 'apiProtect' ? ['apiProtect'] : [])],
          before: 'request context, administrator/domain checks, validation and action work',
          reference: sourceReference(http + 'adminOperations.ts', 'mountAdminOperationRoutes'),
        };
        route.testReferences.push({
          file: inventoryTest,
          scope: 'all three administration GET HEAD denials, Allow: GET and policy/CSRF precedence over HTTP',
        });
      }
      if (route.source.export === 'fontDeliveryRoute') {
        route.head = {
          behavior: 'explicit-metadata-only',
          explicitTarget: null,
          details:
            'renderFont validates brand/hash and reads verified or cached bytes before conditional 304 or HEAD 200 with file headers and no body',
          reference: sourceReference(http + 'brandingDelivery.ts', 'BrandingDelivery'),
        };
        route.testReferences.push({
          file: test('controllers/BrandingFontDelivery.express.test.ts'),
          scope: 'explicit font HEAD headers/no body, conditional ETag and invalid/missing/corrupt object checks',
        });
      }
      if (route.source.export === 'datastreamReadRoutes' && route.action === 'doAttachment')
        route.head = {
          behavior: 'policies then next(); falls through to TUS ALL handler',
          explicitTarget: identity('all', route.path),
        };
    }
    route.replacementTargets = (
      route.method === 'all'
        ? ['get', 'head', 'post', 'put', 'patch', 'delete', 'options']
        : route.method === 'get'
          ? ['get', ...(route.head.behavior === 'explicit-head-wins' ? [] : ['head'])]
          : [route.method]
    ).map(method => ({ method, name: identity(method, route.path) }));
  }

  const surface = (name, kind, file, symbol, method, routePath, task, coverage, details) => {
    inputs.add(file);
    return {
      name,
      kind,
      provider: '@researchdatabox/redbox-core',
      source: sourceReference(file, symbol),
      method,
      path: routePath,
      controller: null,
      action: symbol,
      selectedFactory: null,
      ownerTask: task,
      testReferences: [{ file: coverage === inventoryTest ? inventoryTest : test(coverage), scope: 'existing integration/contract coverage' }],
      ...details,
    };
  };
  const mcpFile = prefix + 'application/portal/mcpHttp.ts';
  const mcpOwner = prefix + 'application/portal/mcpOwner.ts';
  inputs.add(mcpOwner);
  const { mcpProvider, setupAccess } = fromSource(mcpOwner);
  const mcp = (name, method, routePath, browser = false) =>
    surface(name, 'mcp', mcpFile, 'bindMcpHttp', method, routePath, browser ? 'FM-030' : 'FM-027',
      inventoryTest, {
        provider: mcpProvider,
        declaration: sourceReference(mcpOwner, 'routes'),
        registration: sourceReference('packages/redbox-mcp/src/extension.ts', 'registerRedboxExtension'),
        handler: browser ? name : 'mcpResource',
        testReferences: [{ file: inventoryTest, scope: 'conditional MCP binding methods, paths and phase' }],
        access: browser ? { policies: setupAccess, session: 'visible brand; no Authorization; sign-in or scoped session' }
          : 'public dispatch before shared middleware; provider owns resource authorization',
        csrf: browser ? 'GET only' : 'provider boundary; no shared synchronizer',
        validation: browser ? 'exact original target, brand and portal; visibility and session checks'
          : 'empty rootContext, exact raw target and method, branding grammar, live enabled host',
        responses: 'conditional plan; aborted host 503, unavailable target 404, terminal provider handler',
        head: browser || name.startsWith('mcpMetadata_') ? 'GET dispatch rejects HEAD by method check'
          : 'explicit mcpResource_head precedes GET',
        replacement: 'conditional extension owner contract',
      });
  const pdfApplication = prefix + 'application/portal/application.ts';
  inputs.add(pdfApplication);
  const integrations = [
    surface('pdfStatus', 'extension-route', 'packages/sails-hook-redbox-pdfgen/src/status.ts', 'pdfStatus',
      'get', '/:branding/:portal/record/pdfStatus/:oid', 'FM-038', inventoryTest, {
        provider: '@researchdatabox/sails-hook-redbox-pdfgen',
        registration: sourceReference(pdfRegistration, 'registerRedboxExtension'),
        ownerSelection: sourceReference(pdfApplication, 'selectedPdfOwner'),
        stage: 'beforeRoutes',
        handler: 'pdfStatus',
        selectedFactory: 'pdfStatus',
        requires: ['pdf'],
        jobSource: sourceReference('packages/sails-hook-redbox-pdfgen/src/config/agendaQueue.ts', 'agendaQueue'),
        ownerJobs: ['PDFService-ProcessSavedRenditions', 'PDFService-CreatePDF'],
        access: ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'checkauth'],
        csrf: 'none in the declared GET access chain',
        validation: 'trimmed nonempty oid, decimal safe revision, prefix matching /^[a-zA-Z0-9_-]{1,64}$/',
        domainGuards: 'actor, path brand and record tenant, view access; recheck record tenant and view after storage I/O',
        responses: 'no-store; 400 invalid input, 401 missing actor, 404 brand/record mismatch, 403 denied; 200 {pdf} or v2 {data:{pdf},meta:{}}',
        head: 'implicit GET unless a separate HEAD owns the path',
        replacement: 'one selected provider must own pdf module, handler, route and both dispatcher jobs',
        testReferences: [
          { file: inventoryTest, scope: 'PDF registration, ownership, validation, access recheck and versioned status' },
          { file: test('extensions/head-routes.test.ts'), scope: 'shared extension HEAD precedence' },
        ],
      }),
    mcp('mcpSetup', 'get', '/:branding/:portal/admin/mcp', true),
    mcp('mcpStatus', 'get', '/:branding/:portal/admin/mcp/status', true),
    ...['post', 'options', 'head', 'get', 'put', 'patch', 'delete'].map(method =>
      mcp('mcpResource_' + method, method, '/:branding/mcp')),
    ...['options', 'get'].map(method =>
      mcp('mcpMetadata_' + method, method, '/.well-known/oauth-protected-resource/:branding/mcp')),
    surface('core-portal-body-parser', 'parser', http + 'middleware.ts', 'httpBodyParser', 'all', '*',
      'FM-016', inventoryTest, {
        testReferences: [{ file: inventoryTest, scope: 'production parser ordering and party import limit' }],
        access: 'ordinary requests before session; privateRequest bypass; Companion segment excluded when enabled',
        csrf: 'downstream',
        validation: '1 MiB JSON and extended form; matching party inspect/preview/apply POST JSON uses 6 * PARTY_CSV_MAX_BYTES + 4096',
        privateParsers: ['emailAdminParser', 'savedGridParser', 'reportingParser', 'translationAdminParser',
          'explorerParser', 'assistanceParser', 'generationParser', 'modelParser'],
        responses: 'HttpBodyParserError through shared error handling',
        head: 'same ordinary request selection',
        replacement: 'portal middleware',
      }),
    ...['healthz', 'readyz'].map(name =>
      surface(
        identity('get', '/' + name),
        'health',
        http + 'ExpressHost.ts',
        'ExpressHost',
        'get/head',
        '/' + name,
        'FM-011',
        'http/ExpressHost.test.ts',
        {
          access: 'public, outside rootContext and ordinary readiness admission',
          csrf: 'none',
          validation: 'exact case-sensitive req.method GET or HEAD and req.path match',
          responses: { status: [200, 503], body: name === 'healthz' ? '{healthy:boolean}' : '{ready:boolean}' },
          head: 'explicit host HEAD; same status as GET, no response body',
          replacement: 'host-owned; no extension replacement',
        }
      )
    ),
    surface(
      'core-static-artifacts',
      'static-assets',
      http + 'pageAssets.ts',
      'mountStaticPageArtifacts',
      'get/head',
      'manifest-contained pathname after owned routes',
      'FM-031',
      'http/PageArtifacts.test.ts',
      {
        access: 'public contained manifest lookup',
        csrf: 'none',
        validation: 'URI decoding, manifest containment; branded/default portal/default fallback',
        responses: 'sendFile, immutable caching, nosniff, no immutable Set-Cookie; miss calls next()',
        head: 'same file metadata, no body',
        replacement: 'deployment overrides > extension assets > core assets',
      }
    ),
    surface(
      'core-page-not-found',
      'fallback',
      http + 'pages.ts',
      'mountPageNotFound',
      'all',
      '/:branding/:portal{/*pageNotFound}',
      'FM-030',
      'http/PagesMongo.test.ts',
      {
        access: ['nocache', 'brandingandportal', 'browseractor', 'checkauth'],
        csrf: 'protect except GET/HEAD/OPTIONS',
        validation: 'brand/portal, cross-brand actor, scalar query',
        responses: 'branded EJS 404 or policy response',
        head: 'same guards, no body; OPTIONS next(route)',
        replacement: 'after extension afterRoutes; not an onResponse hook',
      }
    ),
    surface(
      'core-unmatched',
      'fallback',
      http + 'ExpressHost.ts',
      'ExpressHost',
      'all',
      'unmatched outside portal router',
      'FM-011',
      'http/ExpressHost.test.ts',
      {
        access: 'ordinary admission gate',
        csrf: 'none',
        validation: 'none',
        responses: '404 {error:not-found}',
        head: '404 without body',
        replacement: 'host-owned',
      }
    ),
    surface(
      'core-progress-transport',
      'http-and-upgrade',
      http + 'progressSockets.ts',
      'ProgressSockets',
      'provider HTTP + upgrade',
      '${rootContext}/portal-socket.io',
      'FM-035',
      'http/ProgressSockets.test.ts',
      {
        access: {
          clientAssets: 'public provider client JS and source maps; no origin or grant required',
          transportHandshake: 'not closing; canonical origin; no grant required yet',
          namespaceConnection: 'one-use expiring grant; fresh identity and brand authorization',
          rooms: 'fresh identity and brand/room authorization on subscribe and emit',
        },
        csrf: 'grant endpoint is protected separately',
        validation: 'socket auth token, subscribe/unsubscribe room, maxHttpBufferSize 16384',
        responses: 'Engine.IO polling/WebSocket; serveClient:true also serves client JS',
        head: 'provider-owned HTTP handling; characterize in FM-003',
        replacement: 'one attach to the host server; not a router/controller factory',
        testReferences: [
          { file: test('http/ProgressSockets.test.ts'), scope: 'authenticated namespace and room authorization' },
          { file: inventoryTest, scope: 'public client JS versus origin-checked Engine.IO handshake before any grant' },
        ],
      }
    ),
    ...['${companion.route}', '${companion.route}/{*companionPath}'].map((routePath, index) =>
      surface(
        `core-companion-http-${index}`,
        'conditional-raw-provider',
        http + 'companion.ts',
        'mountCompanionRoutes',
        'all',
        routePath,
        'FM-035',
        'http/CompanionUploadsMongo.test.ts',
        {
          enabledWhen: 'companion.enabled (default false)',
          deploymentPath: '${rootContext}' + routePath,
          access: {
            mandatory: pilotPolicyChain.map(name => name.toLowerCase()),
            configured: [
              ...resolveEffectivePolicies({ controller: 'CompanionController', action: 'handle' }, configuration),
            ],
            context: 'validated session/default brand and portal',
          },
          csrf: 'apiProtect except GET/HEAD/OPTIONS',
          validation: 'scoped JSON/urlencoded parser (extended:false), URL/meta/get body check, provider protocol',
          responses: 'provider HTTP; canonical send-token HTML override and sanitized errors',
          head: 'ALL handler guards; provider responds',
          replacement: 'method-specific existing core-http hash identities at configured mount',
        }
      )
    ),
    surface(
      'core-companion-upgrade',
      'conditional-upgrade',
      prefix + 'http/integrations/companion/uploads.ts',
      'CompanionUploads',
      'upgrade',
      [
        '${rootContext}${companion.server.path}/api/:token',
        '${rootContext}${companion.server.path}/api2/auth-callback/token/:token',
      ],
      'FM-035',
      'http/CompanionUploadsMongo.test.ts',
      {
        enabledWhen: 'companion.enabled',
        access: {
          common: ['not closing', 'ready', 'canonical origin'],
          byPath: [
            {
              path: '${rootContext}${companion.server.path}/api/:token',
              trackedTransferRequired: true,
              tokenPattern: '[^/]+',
            },
            {
              path: '${rootContext}${companion.server.path}/api2/auth-callback/token/:token',
              trackedTransferRequired: false,
              tokenPattern: '[A-Za-z0-9_-]{16,256}',
            },
          ],
          sharedSecret: 'not a user identity',
        },
        csrf: 'HTTP upgrade capability checks',
        validation: 'case-insensitive mount prefix, exact token path without query; api token must belong to a tracked transfer; auth-callback token uses [A-Za-z0-9_-]{16,256}',
        responses: 'pinned Companion WebSocket protocol or denial',
        head: 'not applicable',
        replacement: 'single owned server with event-only provider bridge',
        testReferences: [
          { file: test('http/CompanionUploadsMongo.test.ts'), scope: 'real provider tracked upload integration' },
          {
            file: inventoryTest,
            scope:
              'actual forwarding gate: tracked/untracked upload tokens, OAuth callbacks without transfers, token format, origin/readiness/quiesce denials; provider bridge is a fixture',
          },
        ],
      }
    ),
    surface(
      'core-authentication-providers',
      'authentication-integration',
      http + 'identityProviders.ts',
      'installLocalAuthentication',
      'provider callbacks',
      'local, bearer, session, OIDC and AAF (route rows above)',
      'FM-015',
      'http/authentication-matrix.test.ts',
      {
        access: 'fresh credential, linked/disabled account, version and brand checks',
        csrf: 'local synchronizer / OIDC state-PKCE / AAF verified assertion',
        validation: 'provider/domain checks',
        responses: 'session rotation, login/logout redirects and safe errors',
        head: 'OIDC begin explicit 405',
        replacement: 'application-local provider bindings',
      }
    ),
    surface(
      'core-multipart-parser',
      'raw-multipart-integration',
      http + 'multipart.ts',
      'StreamingMultipart',
      'post',
      'datastreamWriteRoutes and brandingUploadRoutes',
      'FM-034',
      'http/StreamingMultipart.test.ts',
      {
        access: 'route policies/CSRF before parser acquisition',
        csrf: 'owned by route mount',
        validation: 'bounded files, fileSize, fields, fieldSize and staging; no ordinary body parser pre-consumption',
        responses: 'route-owned response and staged cleanup',
        head: 'not applicable',
        replacement: 'one application-owned parser; fields may occur before/after file parts',
      }
    ),
    surface(
      'extension-middleware-stages',
      'extension-middleware',
      prefix + 'extensions/composition.ts',
      'composeExtensionApplication',
      'all',
      'beforeRoutes / afterRoutes global middleware',
      'FM-018',
      'extensions/handler-lifetime.test.ts',
      {
        access: 'current API1 middleware has no per-route access declaration; core admission remains host-owned',
        csrf: 'handler-owned',
        validation: 'offline handler binding and named stage',
        responses: 'middleware may respond or call next; afterRoutes is dispatch fallback, not observation',
        head: 'middleware sees HEAD',
        replacement: 'named handler/middleware resolution; convert deliberately to scoped hooks/fallback',
      }
    ),
    surface(
      'extension-api-metadata',
      'api-provider-contract',
      prefix + 'api-routes/route-registry.ts',
      'registerHookApiRoutes',
      'declared method',
      'configuration.apiRoutesHooks providers',
      'FM-017',
      'unit/api-routes.test.ts',
      {
        access: 'declaration metadata does not grant runtime access',
        csrf: 'actual handler/route access remains authoritative',
        validation: 'duplicate contract detection; source Zod metadata',
        responses: 'merged documentation metadata, not an automatic HTTP dispatcher',
        head: 'actual registered handler determines HEAD',
        replacement: 'contract collisions rejected; explicit extension route needed for dispatch',
      }
    ),
    surface(
      'extension-http-contract',
      'extension-contract',
      prefix + 'extensions/contract.ts',
      'ExtensionRoute',
      'declared method',
      'installed extension declarations',
      'FM-017',
      'extensions/head-routes.test.ts',
      {
        access: 'literal public OR non-empty ordered policy-name array; csrf only when explicitly named in access',
        csrf: 'extension access chain may name csrf => apiProtect',
        validation: 'offline names, handler bindings and replacements; domain inputs remain handler-owned',
        responses: 'selected handler owns metadata',
        head: 'explicit HEAD sorted before GET independent of declaration/provider order',
        replacement:
          'stable route.name and replaces:true; same core name/method/path required; missing replacement rejected',
        testReferences: [
          {
            file: test('extensions/head-routes.test.ts'),
            scope: 'public GET read vs protected HEAD headers, both orders, standalone and production',
          },
          { file: test('extensions/resolution.test.ts'), scope: 'stable names, access and deliberate replacement' },
          {
            file: test('extensions/handler-lifetime.test.ts'),
            scope: 'beforeRoutes/afterRoutes and owned handler work',
          },
        ],
        note: 'Open supported contract, not a claim external institution declarations have been located; FM-006/FM-040 own WSU discovery/qualification',
      }
    ),
  ];
  const exampleFile = 'support/documentation/examples/hook-override.ts';
  inputs.add(exampleFile);
  const examples = fromSource(exampleFile)
    .registerRedboxExtension()
    .routes.map(route => ({
      ...route,
      provider: 'documentation example (opt-in; not a bundled production route)',
      ownerTask: 'FM-037',
      testReferences: [{ file: inventoryTest, scope: 'live example registration, binding, readiness and no-store override' }],
      source: sourceReference(exampleFile, 'registerRedboxExtension'),
      head: 'implicit GET; extension explicit HEAD precedence applies',
      csrf: 'none (explicit public GET)',
      validation: 'none; 200 or 503 with {data:{ready:boolean}}',
      replacement: route.replaces ?? false,
    }));
  const bundled = fs.readdirSync(path.join(root, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => `packages/${entry.name}/src/extension.ts`)
    .filter(sourceFile)
    .sort()
    .flatMap(file => {
      const name = file.split('/')[1];
      inputs.add(file);
      const fields = inspectBundledRegistration(file);
      return [
        {
          provider: name,
          source: file,
          httpContributions: file === pdfRegistration ? {
            handlers: ['pdfStatus'], routes: ['pdfStatus'],
          } : name === 'redbox-mcp' ? {
            handlers: ['mcpSetup', 'mcpStatus', 'mcpResource'],
            routes: integrations.filter(row => row.kind === 'mcp').map(row => row.name),
          } : fields,
          ownerTask: 'FM-038',
          testReferences: [
            {
              file: 'support/specs/fastify-migration/evidence/FM-002.test.cjs',
              scope: 'bundled registration source audit',
            },
          ],
          note:
            file === pdfRegistration ? 'Selected PDF owner contributes pdfStatus under integrations' :
            name === 'redbox-mcp' ? 'Conditional MCP routes enumerated under integrations' : name === 'redbox-hook-dev'
              ? 'Config landingPath is consumed by core pageRootRoute, not an independent route'
              : 'Non-HTTP modules/jobs/migrations only',
        },
      ];
    });
  const declaredApis = routes.filter(route => route.kind === 'api');
  assert.equal(declaredApis.length, api.length, 'API registry/production manifest count drift');
  for (const route of api)
    assert.equal(
      routes.filter(
        row =>
          row.apiDeclaration &&
          row.original.method === route.method &&
          row.original.path === route.path &&
          row.controller === route.controller &&
          row.action === route.action
      ).length,
      1,
      'API not owned exactly once: ' + route.path
    );
  // Include relative executable source dependencies: imported schema/refinement
  // changes must be visible even when the route's shape/name/count is unchanged.
  for (const file of inputs) {
    if (!file.endsWith('.ts')) continue;
    for (const node of parse(file).statements) {
      if (
        (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) ||
        !node.moduleSpecifier ||
        node.importClause?.isTypeOnly ||
        node.isTypeOnly
      )
        continue;
      const specifier = node.moduleSpecifier.text;
      if (!specifier.startsWith('.')) continue;
      const dependency = relativeDependency(file, specifier);
      if (dependency) inputs.add(dependency);
    }
  }
  const sourceHashes = Object.fromEntries([...inputs].sort().map(file => [file, sha256(read(file))]));
  const inventory = {
    formatVersion: 1,
    scope:
      'current core production declarations, configurable integration boundaries, bundled registrations and opt-in documentation example',
    generation:
      'node --no-experimental-strip-types support/specs/fastify-migration/evidence/generate-FM-002.cjs [--check]',
    identityRule:
      'core-http-${lowercase declared method}-${first 16 hex SHA256(canonicalHttpRoutePath(runtimePath))}; existing per-method replacement names unchanged; all uses a new collection identity and lists concrete replacementTargets',
    allMethodSemantics:
      'Express ALL handles every supported Express/Node method. Seven replacementTargets reproduce the existing offline manifest reservations, not a restriction of runtime ALL. FM-003 characterizes other methods.',
    policyConfiguration: configuration,
    sourceHashes,
    counts: {
      routes: routes.length,
      api: declaredApis.length,
      otherDeclared: routes.length - declaredApis.length,
      integrations: integrations.length,
      exampleRoutes: examples.length,
      bundledProviders: bundled.length,
    },
    routes,
    integrations,
    examples,
    bundled,
  };
  validateInventory(inventory);
  return inventory;
}

function validateInventory(inventory) {
  const tasks = new Set(
    [...read('support/specs/fastify-migration/tasks.md').matchAll(/\*\*(FM-\d+) /g)].map(match => match[1])
  );
  const names = new Set();
  for (const row of [...inventory.routes, ...inventory.integrations, ...inventory.examples, ...inventory.bundled]) {
    assert(
      typeof row.ownerTask === 'string' && /^FM-\d{3}$/.test(row.ownerTask) && tasks.has(row.ownerTask),
      'Missing/unknown single task owner: ' + (row.name ?? row.provider)
    );
    if (editorCollections.has(row.source?.export)) {
      const grid = row.source.export === 'savedGridRoutes';
      const binding = row.nativeBinding;
      assert.equal(row.ownerTask, 'FM-030', row.name);
      assert.equal(binding?.productionBinding, editorPlanFile, row.name);
      assert.equal(binding.export, grid ? 'savedGridController' : 'emailTemplatePageController', row.name);
      assert.equal(binding.nativeDeclaration.file, editorPlanFile, row.name);
      assert.equal(binding.nativeDeclaration.export, row.source.export, row.name);
      assert.equal(binding.nativeDeclaration.index, row.source.index, row.name);
      assert.equal(row.csrf.effective, row.method === 'get' ? 'none' : 'protect', row.name);
      // Grid mutations spend the token within the ordered policy chain.
      assert.equal(binding.effectiveCsrf, grid ? 'none' : row.csrf.effective, row.name);
    }
    if (browserCollections.has(row.source?.export)) {
      assert.equal(row.nativeBinding?.migratedBy, row.ownerTask, row.name);
      assert.deepEqual(row.nativeBinding.declaration, row.source, row.name);
    }
    if (row.original && ['FM-033', 'FM-034', 'FM-035'].includes(row.ownerTask)) {
      const binding = row.nativeBinding;
      assert.equal(binding?.migratedBy, row.ownerTask, row.name);
      const source = binding.declaration;
      const stem = { 'FM-033': 'datastream', 'FM-034': 'upload', 'FM-035': 'progress' }[row.ownerTask];
      assert.equal(source.file, prefix + 'http/' + stem + 'Routes.ts', row.name);
      assert.equal(source.export, row.ownerTask === 'FM-034' ? 'uploadDeclarations' : row.source.export, row.name);
      const value = fromSource(source.file)[source.export];
      assert.equal(Array.isArray(value), source.index !== undefined, row.name);
      const declaration = Array.isArray(value) ? value[source.index] : value;
      for (const key of ['method', 'path', 'controller', 'action'])
        assert.equal(declaration[key], row.original[key], row.name + ' ' + key);
      assert.deepEqual(binding.effectivePolicies, row.access.effectivePolicies, row.name);
      const tus = row.source.export === 'resumableUploadRoutes';
      if (tus) assert.equal(row.csrf.effective, 'apiProtect on ALL methods, including HEAD/OPTIONS', row.name);
      assert.equal(binding.effectiveCsrf, tus ? 'apiProtect' : row.csrf.effective, row.name);
    }
    if (row.nativeBinding) {
      const binding = row.nativeBinding;
      assert.equal(binding.count, 1, row.name);
      const redirect = row.source.export === 'pageRootRoute';
      const controller = redirect ? 'PageRootController' : row.controller;
      assert.equal(row.selectedFactory, controller, row.name);
      for (const selection of [binding, binding.family, binding.combined,
        ...(binding.browserCombined ? [binding.browserCombined] : [])]) {
        assert.equal(selection.factory, controller, row.name);
        assert.equal(selection.action, redirect ? 'redirect' : row.action, row.name);
        for (const file of [selection.file, selection.productionBinding])
          assert(Object.hasOwn(inventory.sourceHashes, file), 'Missing native source: ' + file);
      }
      assert(Object.hasOwn(inventory.sourceHashes, binding.declaration.file), row.name);
    }
    assert(Array.isArray(row.testReferences) && row.testReferences.length, 'Missing executable test reference');
    for (const reference of row.testReferences) {
      assert(
        typeof reference.file === 'string' && /\.test\.(?:ts|cjs)$/.test(reference.file),
        'Invalid executable test reference: ' + reference.file
      );
      assert(sourceFile(reference.file), 'Missing test: ' + reference.file);
      assert(typeof reference.scope === 'string' && reference.scope.trim(), 'Missing test coverage scope');
    }
    if (row.name) {
      assert(!names.has(row.name), 'Duplicate stable identity: ' + row.name);
      names.add(row.name);
    }
  }
  return true;
}

function checkInventory(inventory, filename) {
  assert.equal(
    fs.readFileSync(filename, 'utf8'),
    JSON.stringify(inventory, null, 2) + '\n',
    'Inventory drift: inspect the source/ownership change, then regenerate deliberately'
  );
}
if (require.main === module) {
  const inventory = collectInventory();
  const filename = path.join(__dirname, 'FM-002.inventory.json');
  if (process.argv.includes('--check')) checkInventory(inventory, filename);
  else fs.writeFileSync(filename, JSON.stringify(inventory, null, 2) + '\n');
  console.log(JSON.stringify(inventory.counts));
  console.log(
    process.argv.includes('--check')
      ? 'Inventory matches source; ownership/test references valid.'
      : 'Inventory written.'
  );
}
module.exports = { sourceFile, relativeDependency, collectInventory, validateInventory, checkInventory, identity, inspectBundledRegistration };
