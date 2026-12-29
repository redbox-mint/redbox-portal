'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { EventEmitter, once } = require('node:events');
const {
  sourceFile,
  relativeDependency,
  collectInventory,
  validateInventory,
  checkInventory,
  identity,
  inspectBundledRegistration,
} = require('./generate-FM-002.cjs');
const root = path.resolve(__dirname, '../../../..');
const inventory = collectInventory();
const filename = path.join(__dirname, 'FM-002.inventory.json');
const allRows = () => [...inventory.routes, ...inventory.integrations, ...inventory.examples, ...inventory.bundled];
const changed = () => structuredClone(inventory);
const core = path.join(root, 'packages/redbox-core/src');

describe('FM-002 source-derived routes and identities', () => {
  it('reproduces the retained inventory byte for byte', () => checkInventory(inventory, filename));

  it('tracks imported JSON and rejects impossible source candidates without masking other errors', () => {
    const directory = 'packages/redbox-core/src/configuration/';
    const schema = directory + 'portal-domains.schema.json';
    assert.equal(sourceFile(schema + '/index.ts'), false);
    assert.equal(relativeDependency(directory + 'consumer.ts', './portal-domains.schema.json'), schema);
    assert.equal(
      inventory.sourceHashes[schema],
      createHash('sha256').update(fs.readFileSync(path.join(root, schema))).digest('hex')
    );
    assert.throws(() => sourceFile(schema + '\0'), { code: 'ERR_INVALID_ARG_VALUE' });
  });

  it('requires one real task and executable test references on every supported entry', () => {
    assert.equal(validateInventory(inventory), true);
    for (const row of allRows()) {
      assert.match(row.ownerTask, /^FM-\d{3}$/);
      assert(row.testReferences.every(reference => /\.(?:test\.(?:ts|cjs)|cjs)$/.test(reference.file)));
    }
  });

  it('rejects missing, unknown and multiple owners', () => {
    for (const value of [undefined, 'FM-999', ['FM-023', 'FM-024']]) {
      const copy = changed();
      copy.routes[0].ownerTask = value;
      assert.throws(() => validateInventory(copy), /single task owner/);
    }
  });

  it('rejects missing tests and duplicate stable identities', () => {
    for (const value of [undefined, []]) {
      const missing = changed();
      missing.routes[0].testReferences = value;
      assert.throws(() => validateInventory(missing), /Missing executable/);
    }
    for (const file of ['missing.test.cjs', 'support/specs/fastify-migration/tasks.md']) {
      const missing = changed();
      missing.integrations[0].testReferences[0].file = file;
      assert.throws(() => validateInventory(missing), /Missing test|Invalid executable/);
    }
    const duplicate = changed();
    duplicate.routes[1].name = duplicate.routes[0].name;
    assert.throws(() => validateInventory(duplicate), /Duplicate stable identity/);
  });

  it('detects declaration/metadata drift without rewriting evidence', () => {
    const copy = changed();
    copy.routes[0].controller = 'unreviewed-change';
    assert.throws(() => checkInventory(copy, filename), /Inventory drift/);
  });

  it('matches the independent Express acceptance fixture and retains the historical declarations', () => {
    const fixture = suffix => JSON.parse(fs.readFileSync(path.join(root,
      'test/fixtures/sails-retirement/http-acceptance' + suffix + '.json'), 'utf8'));
    const key = row => row.method + ' ' + row.path.replace(':key*', '*key').replace('datastream*', 'datastream{*tail}');
    const archived = fixture('').rows;
    assert.equal(archived.length, 335);
    assert.equal(archived.filter(row => row.path.includes('/api/')).length, 152);
    const current = fixture('.current');
    const keys = inventory.routes.map(key).sort();
    assert.deepEqual(keys, current.rows.map(key).sort());
    for (const row of archived) assert(keys.includes(key(row)), key(row));
    assert.equal(current.counts.registered, 230);
    assert.equal(keys.filter(name => name.includes('/api/')).length, 178);
  });

  it('separates the 348 G3 selections from the complete browser installation', () => {
    const selected = inventory.routes.filter(row => row.nativeBinding);
    assert.equal(inventory.routes.length, 450);
    assert.equal(selected.length, 449);
    assert.deepEqual(inventory.routes.filter(row => !row.nativeBinding).map(row => row.source.export), ['csrfTokenRoute']);
    assert.equal(selected.filter(row => row.kind === 'api').length, 230);
    const operations = selected.filter(row => !['FM-030', 'FM-031'].includes(row.nativeBinding.migratedBy));
    assert.equal(operations.length, 359);
    const g3 = operations.filter(row => row.ownerTask !== 'FM-035' &&
      (row.ownerTask !== 'FM-033' || row.kind === 'api'));
    assert.equal(g3.length, 348);
    assert.equal(g3.filter(row => row.kind === 'api').length, 230);
    assert.equal(g3.filter(row => !['FM-033', 'FM-034'].includes(row.ownerTask)).length, 335);
    for (const [name, count, task] of [
      ['datastreamReadRoutes', 6, 'FM-033'], ['datastreamWriteRoutes', 1, 'FM-034'],
      ['brandingUploadRoutes', 6, 'FM-034'], ['resumableUploadRoutes', 4, 'FM-034'],
      ['progressOperationRoutes', 6, 'FM-035'], ['progressSocketGrantRoute', 1, 'FM-035'],
    ]) {
      const rows = operations.filter(row => row.source.export === name);
      assert.equal(rows.length, count, name);
      for (const row of rows) {
        assert.equal(row.ownerTask, task, row.name);
        assert.equal(row.nativeBinding.migratedBy, task, row.name);
        assert.equal(row.nativeBinding.count, 1, row.name);
        assert.deepEqual(row.nativeBinding.effectivePolicies, row.access.effectivePolicies, row.name);
        assert.equal(g3.includes(row), task === 'FM-034' || row.kind === 'api', row.name);
      }
    }
    for (const [name, count] of [['pageRoutes', 41], ['pageRootRoute', 1], ['authenticationRoutes', 9],
      ['brandingDeliveryRoutes', 8], ['fontDeliveryRoute', 1], ['dynamicAssetRoutes', 6],
      ['savedGridRoutes', 7], ['emailTemplateRoutes', 17]]) {
      const rows = selected.filter(row => row.source.export === name);
      assert.equal(rows.length, count, name);
      for (const row of rows) {
        assert.equal(row.nativeBinding.migratedBy, row.ownerTask);
        assert.deepEqual(row.nativeBinding.declaration, row.source);
      }
    }
    for (const row of selected) {
      const { combined, browserCombined } = row.nativeBinding;
      const binding = browserCombined ?? combined;
      const factory = require(path.join(root, binding.file))[binding.export];
      assert.equal(factory.name, binding.factory, row.name);
      assert.equal(factory.actions.filter(action => action === binding.action).length, 1, row.name);
      if (browserCombined) {
        const original = require(path.join(root, combined.file))[combined.export];
        for (const action of original.actions) assert(factory.actions.includes(action), row.name + ' ' + action);
      }
    }
    const copy = changed();
    delete copy.routes.find(row => row.source.export === 'pageRootRoute').nativeBinding;
    assert.throws(() => validateInventory(copy));
  });

  it('keeps the seven added admin pages distinct from Express editor operations', () => {
    const pages = inventory.routes.filter(row => row.source.export === 'pageRoutes');
    for (const suffix of ['parties', 'integrations/figshare/sync', 'api-docs/reference', 'ai-models',
      'ai-profiles', 'email-templates', 'data-grids']) {
      const row = pages.find(item => item.path === '/:branding/:portal/admin/' + suffix);
      assert.equal(row.nativeBinding.migratedBy, 'FM-030', suffix);
      if (suffix === 'email-templates') assert(row.access.effectivePolicies.includes('emailtemplateadmin'));
      if (suffix === 'integrations/figshare/sync')
        assert.deepEqual(row.access.effectivePolicies.slice(0, 7), ['nocache', 'brandingandportal',
          'figsharevisibility', 'browseractor', 'figshareadminsession', 'brandactor', 'checkauth']);
    }
    for (const [name, count] of [['savedGridRoutes', 7], ['emailTemplateRoutes', 17]]) {
      const rows = inventory.routes.filter(row => row.source.export === name);
      assert.equal(rows.length, count);
      const grid = name === 'savedGridRoutes';
      const plan = require(path.join(core, 'application/portal/editorHttpPlan.ts'));
      const factory = grid ? require(path.join(core, 'http/controllers/EditorControllers.ts')).savedGridController
        : require(path.join(core, 'http/controllers/BrowserControllers.ts')).emailTemplatePageController;
      const actions = rows.map(row => row.action);
      if (!grid) actions.push('page');
      assert.deepEqual([...factory.actions].sort(), actions.sort());
      for (const row of rows) {
        const binding = row.nativeBinding;
        assert.equal(binding.migratedBy, 'FM-030');
        assert.equal(require(path.join(root, binding.file))[binding.export], factory);
        assert.deepEqual(plan[name][binding.nativeDeclaration.index], row.original);
        assert.equal(binding.effectiveCsrf, !grid && row.method !== 'get' ? 'protect' : 'none');
      }
    }
  });

  it('detects lost native editor declarations and duplicate grid token checks', () => {
    for (const field of ['nativeDeclaration', 'effectiveCsrf', 'productionBinding']) {
      const copy = changed();
      const row = copy.routes.find(row => row.source.export === 'savedGridRoutes' && row.action === 'update');
      if (field === 'nativeDeclaration') row.nativeBinding.nativeDeclaration.index++;
      else row.nativeBinding[field] = field === 'effectiveCsrf' ? 'protect' : row.source.file;
      assert.throws(() => validateInventory(copy), /core-http-put-/);
    }
  });

  it('keeps all translation wildcard methods and both native alternatives for the optional datastream tail', () => {
    const translations = inventory.routes.filter(row => row.original.path.endsWith('/:key*'));
    assert.deepEqual(translations.map(row => row.method + ' ' + row.action).sort(),
      ['delete deleteEntry', 'get getEntry', 'post setEntry', 'post setEntryApp']);
    assert(translations.every(row => row.path.endsWith('/*key') && row.nativeBinding));
    const tails = inventory.routes.filter(row => row.original.path.endsWith('/datastream*'));
    assert.equal(tails.length, 1);
    assert.equal(tails[0].ownerTask, 'FM-033');
    const [tail] = tails;
    assert.equal(tail.method, 'get');
    assert.equal(tail.path, '/:branding/:portal/record/:oid/datastream{*tail}');
    assert.equal(tail.controller, 'RecordController');
    assert.equal(tail.action, 'getDataStream');
    assert.equal(tail.head.behavior, 'implicit-get');
    assert.equal(tail.nativeBinding.family.export, 'recordReadController');
    assert.equal(tail.nativeBinding.combined.export, 'recordUploadController');
    assert.equal(tail.nativeBinding.browserCombined.export, 'recordUploadBrowserController');
    const { translateRoutePath } = require(path.join(core, 'http/fastify/routes.ts'));
    const paths = translateRoutePath(tail.original.path);
    assert.deepEqual(paths.map(item => item.template).sort(), [
      '/:branding/:portal/record/:oid/datastream', '/:branding/:portal/record/:oid/datastream*',
    ]);
    assert.deepEqual(paths.filter(item => item.wildcard).map(item => item.wildcard),
      [{ name: 'tail', required: false }]);
    const api = inventory.routes.filter(row => row.source.export === 'datastreamReadRoutes' && row.kind === 'api');
    assert.deepEqual(api.map(row => row.action).sort(), ['getDataStream', 'listDatastreams']);
    for (const row of api) {
      assert.equal(row.controller, 'webservice/RecordController');
      assert.equal(row.nativeBinding.family.export, 'apiRecordReadController');
      assert.equal(row.nativeBinding.combined.export, 'mutationUploadController');
    }
  });

  it('keeps browser guards distinct from registered API metadata', () => {
    const family = name => {
      const rows = inventory.routes.filter(row => row.source.export === name);
      assert(rows.length, name);
      return rows;
    };
    for (const [name, guard] of [['savedGridRoutes', 'namedquerymutationcsrf'],
      ['emailTemplateRoutes', 'emailtemplateadmin'], ['generationModelAdminRoutes', 'generationmodeladmin'],
      ['generationProfileAdminRoutes', 'generationmodeladmin']]) {
      for (const row of family(name)) {
        assert(row.access.effectivePolicies.includes(guard), row.path);
        assert.equal(row.csrf.effective, row.method === 'get' ? 'none' : 'protect');
      }
    }
    for (const row of family('partyImportRoutes')) assert.equal(row.csrf.effective, 'protect');
    for (const row of family('recordGraphqlRoutes')) assert.equal(row.csrf.effective, 'apiProtect');
    const figshare = family('figshareRecordRoutes').filter(row => row.method === 'post');
    assert(figshare.length);
    for (const row of figshare) assert.match(row.csrf.effective, /protect before Passport/);
    const admin = family('adminOperationRoutes');
    for (const action of ['testAuthorizedEmail', 'resetAppConfig', 'testConnection'])
      assert.equal(admin.find(row => row.action === action).csrf.effective, 'protect');
  });

  it('mounts party imports and related records behind private caching and the expected guards', async () => {
    const express = require(require.resolve('express', { paths: [core] }));
    const { mountRecordActions } = require(path.join(core, 'http/express/recordActions.ts'));
    const app = express();
    const calls = [];
    mountRecordActions(app, {
      policyConfiguration: { '*': ['inventory-guard'] },
      policies: {
        'inventory-guard': (req, res, next) => {
          calls.push('policy');
          if (req.get('X-Deny-Policy')) res.status(403).end();
          else next();
        },
      },
      csrf: { protect: (_req, res) => { calls.push('protect'); res.status(403).end(); } },
    });
    const server = createServer(app);
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const base = 'http://127.0.0.1:' + server.address().port + '/default/rdmp';
      const posts = ['/record/relatedMetadata/resolve',
        ...['inspect', 'preview', 'apply'].map(action => '/admin/parties/import/' + action)];
      for (const suffix of ['/api/records/resolved/oid', ...posts]) {
        const method = posts.includes(suffix) ? 'POST' : 'GET';
        for (const deny of method === 'POST' ? [true, false] : [true]) {
          calls.length = 0;
          const response = await fetch(base + suffix, { method, headers: deny ? { 'X-Deny-Policy': '1' } : {} });
          assert.equal(response.status, 403, suffix);
          assert.equal(response.headers.get('cache-control'), 'private, no-store');
          assert.deepEqual(calls, deny ? ['policy'] : ['policy', 'protect'], suffix);
        }
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  it('binds the live documentation example and preserves its public route through the handler override', () => {
    const example = require(path.join(root, 'support/documentation/examples/hook-override.ts'));
    const base = example.registerRedboxExtension();
    const override = example.healthOverride();
    assert.equal(base.apiVersion, 1);
    assert.equal(override.apiVersion, 1);
    assert.deepEqual(base.routes, [{
      name: 'extensionHealth', method: 'get', path: '/example/health', handler: 'extensionHealth', access: 'public',
    }]);
    assert.equal(override.routes, undefined);
    assert.equal(override.handlers[0].replaces, true);
    for (const provider of [base, override]) {
      assert.equal(provider.handlers.length, 1);
      const declaration = provider.handlers[0];
      assert.equal(declaration.name, base.routes[0].handler);
      for (const ready of [false, true]) {
        const calls = [];
        const response = {
          set(key, value) { calls.push([key, value]); return this; },
          status(code) { calls.push(code); return this; },
          json(body) { calls.push(body); },
        };
        example.bindHealth({ ready: () => ready })({ declaration })()({}, response, assert.fail);
        assert.deepEqual(calls, [
          ...(provider === override ? [['Cache-Control', 'no-store']] : []),
          ready ? 200 : 503, { data: { ready } },
        ]);
      }
    }
  });

  it('matches optional MCP registrations in their production phases', () => {
    const { bindMcpHttp } = require(path.join(core, 'application/portal/mcpHttp.ts'));
    const noop = () => {};
    const binding = bindMcpHttp({ create: () => ({ mcpResource: noop, mcpSetup: noop, mcpStatus: noop }) }, {}, '');
    const calls = [];
    const router = Object.fromEntries(['post', 'options', 'head', 'get', 'put', 'patch', 'delete']
      .map(method => [method, target => calls.push([method, target])]));
    binding.mountPublic(router);
    assert.equal(calls.length, 9);
    binding.mountBrowser(router, { nocache: noop, brandingandportal: noop, browseractor: noop, checkauth: noop });
    const rows = inventory.integrations.filter(row => row.kind === 'mcp');
    assert.equal(rows.length, 11);
    assert.deepEqual(calls, [...rows.slice(2), ...rows.slice(0, 2)].map(row => [row.method, row.path]));
    assert.deepEqual(rows.map(row => row.name), ['mcpSetup', 'mcpStatus', 'mcpResource_post',
      'mcpResource_options', 'mcpResource_head', 'mcpResource_get', 'mcpResource_put',
      'mcpResource_patch', 'mcpResource_delete', 'mcpMetadata_options', 'mcpMetadata_get']);
  });

  it('tracks private parser order and the scoped party import JSON limit', () => {
    const parser = inventory.integrations.find(row => row.name === 'core-portal-body-parser');
    const portal = fs.readFileSync(path.join(core, 'application/portal/http.ts'), 'utf8');
    const middleware = fs.readFileSync(path.join(core, 'http/express/middleware.ts'), 'utf8');
    let last = portal.indexOf('mcp?.mountPublic(router)');
    assert(last >= 0);
    for (const name of parser.privateParsers) {
      const next = portal.indexOf('router.use(' + name);
      assert(next > last, name);
      last = next;
    }
    assert(portal.indexOf('await http.prepareHttpMiddleware(') > last);
    assert(portal.indexOf('mcp?.mountBrowser(') > portal.indexOf('await http.prepareHttpMiddleware('));
    assert(middleware.includes('ordinary(httpBodyParser(input.parserExclusions, true, true))'));
    assert(middleware.includes('limit: 6 * PARTY_CSV_MAX_BYTES + 4096'));
    assert(middleware.includes("portalImports && req.method === 'POST'"));
    assert(middleware.includes('(inspect|preview|apply)'));
    assert(middleware.includes('isImport ? importJson : parsers[0]'));
  });

  it('matches the actual API registry with no copied, missing or duplicate API bindings', () => {
    const api = require(path.join(core, 'api-routes/route-registry.ts')).registerCoreApiRoutes();
    const key = route => [route.method, route.path, route.controller, route.action].join(' ');
    assert.deepEqual(
      inventory.routes
        .filter(route => route.kind === 'api')
        .map(route => key(route.original))
        .sort(),
      api.map(key).sort()
    );
    assert.equal(api.length, 230);
    for (const row of inventory.routes.filter(route => route.kind === 'api')) {
      const exported = require(path.join(root, row.apiDeclaration.file))[row.apiDeclaration.export];
      const source = row.apiDeclaration.index === undefined ? exported : exported[row.apiDeclaration.index];
      assert.equal(key(source), key(row.original));
      assert.deepEqual(Object.keys(row.original.responses ?? {}), Object.keys(source.responses ?? {}));
      assert.deepEqual(
        Object.keys(row.original.request ?? {}),
        Object.keys(source.request ?? {}).filter(name => source.request[name] !== undefined)
      );
    }
  });

  it('resolves every declaration reference, distinguishing scalar exports from array entries', () => {
    for (const row of inventory.routes) {
      const exported = require(path.join(root, row.source.file))[row.source.export];
      assert.equal(Array.isArray(exported), row.source.index !== undefined, row.name);
      const source = row.source.index === undefined ? exported : exported[row.source.index];
      for (const field of ['method', 'path', 'controller', 'action'])
        assert.equal(source[field], row.original[field], `${row.name}: ${field}`);
      assert.equal(
        row.source.line,
        fs
          .readFileSync(path.join(root, row.source.file), 'utf8')
          .split('\n')
          .findIndex(line => line.trim() === 'export { ' + row.source.export + ' };' || new RegExp(`\\b${row.source.export}\\s*=`).test(line)) + 1
      );
    }
  });

  it('preserves the core replacement names already exposed to installed extensions', () => {
    const { portalOwnedHttpRoutes } = require(path.join(core, 'http/express/ownedRoutes.ts'));
    const expected = new Set(inventory.routes.flatMap(route => route.replacementTargets.map(target => target.name)));
    for (const routePath of ['/companion', '/companion/{*companionPath}'])
      for (const method of ['get', 'head', 'post', 'put', 'patch', 'delete', 'options'])
        expected.add(identity(method, routePath));
    // Both global probe methods are reserved only at the empty root.
    for (const routePath of ['/healthz', '/readyz'])
      for (const method of ['get', 'head']) expected.add(identity(method, routePath));
    const separate = new Set(inventory.routes.filter(row => ['head', 'all'].includes(row.method))
      .map(row => identity('get', row.path)));
    for (const routePath of ['/companion', '/companion/{*companionPath}']) separate.add(identity('get', routePath));
    for (const rootContext of ['', '/nested/site']) {
      const owned = portalOwnedHttpRoutes({ server: { rootContext }, companion: { enabled: true, route: '/companion' } });
      const probes = owned.filter(row => ['/healthz', '/readyz'].includes(row.path));
      assert.equal(probes.length, rootContext ? 0 : 4);
      for (const row of owned) {
        assert.equal(Boolean(row.reserved), probes.includes(row));
        assert.equal(Boolean(row.separateHead), separate.has(row.name), row.path);
      }
    }
    const actual = portalOwnedHttpRoutes({
      server: { rootContext: '' },
      companion: { enabled: true, route: '/companion' },
    });
    assert.deepEqual([...expected].sort(), actual.map(route => route.name).sort());
  });

  it('freezes explicit OIDC HEAD denial independently from the GET identity', () => {
    const head = inventory.routes.find(route => route.method === 'head');
    assert.equal(head.name, 'core-http-head-e3ee2548904017ea');
    assert.equal(head.action, 'disallowedHeadRequestHandler');
    assert.equal(head.head.behavior, 'explicit-405');
    const get = inventory.routes.find(route => route.method === 'get' && route.path === head.path);
    assert.equal(get.head.explicitTarget, head.name);
    assert(!get.replacementTargets.some(target => target.method === 'head'));
    const contract = inventory.integrations.find(row => row.name === 'extension-http-contract');
    assert(contract.testReferences.some(reference => reference.file.endsWith('head-routes.test.ts')));
  });

  it('records each administration GET HEAD denial after its applicable guards', () => {
    const routes = inventory.routes.filter(route => route.source.export === 'adminOperationRoutes');
    const gets = routes.filter(route => route.method === 'get');
    assert.equal(gets.length, 3);
    for (const route of gets) {
      assert.equal(route.head.behavior, 'explicit-405', route.path);
      assert.equal(route.head.status, 405);
      assert.equal(route.head.allow, 'GET');
      assert.equal(route.head.explicitTarget, null, 'Denial is inside the GET adapter, not a separate declaration');
      assert.deepEqual(route.head.after, [
        'effectivePolicies',
        ...(route.action === 'refreshCachedResources' ? ['apiProtect'] : []),
      ]);
      assert.equal(route.head.before, 'request context, administrator/domain checks, validation and action work');
      assert(route.replacementTargets.some(target => target.method === 'head'));
    }
    assert.equal(routes.find(route => route.method === 'post').head.behavior, 'not-handled');
  });

  it('verifies all three administration HEAD denials over HTTP, including policy/CSRF precedence', async () => {
    const express = require(require.resolve('express', { paths: [core] }));
    const { mountAdminOperationRoutes, adminOperationRoutes } = require(
      path.join(core, 'http/express/adminOperations.ts')
    );
    const app = express();
    const calls = [];
    const unexpected = () => assert.fail('HEAD must not invoke administration operations');
    mountAdminOperationRoutes(app, {
      settings: { getMaskedAppConfigurationForBrand: unexpected, createOrUpdateConfig: unexpected },
      reloadTranslations: unexpected,
      invalidateAssets: unexpected,
      audit: unexpected,
      log: { error: unexpected },
      policyConfiguration: { '*': ['inventory-guard'] },
      policies: {
        'inventory-guard': (req, res, next) => {
          calls.push('effectivePolicies');
          if (req.get('X-Deny-Policy')) res.status(403).end();
          else next();
        },
      },
      csrf: {
        protect: unexpected,
        apiProtect: (req, res, next) => {
          calls.push('apiProtect');
          if (req.get('X-Deny-Csrf')) res.status(403).end();
          else next();
        },
      },
    });
    const server = createServer(app);
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const base = `http://127.0.0.1:${server.address().port}`;
      for (const route of adminOperationRoutes.filter(route => route.method === 'get')) {
        const url =
          base + route.path.replace(':branding', 'default').replace(':portal', 'rdmp').replace(':configKey', 'key');
        const expectedGuards = ['effectivePolicies', ...(route.action === 'getAppConfig' ? [] : ['apiProtect'])];
        calls.length = 0;
        const response = await fetch(url, { method: 'HEAD' });
        assert.equal(response.status, 405, route.path);
        assert.equal(response.headers.get('allow'), 'GET');
        assert.equal(await response.text(), '');
        assert.deepEqual(calls, expectedGuards);
        calls.length = 0;
        const policyDenied = await fetch(url, { method: 'HEAD', headers: { 'X-Deny-Policy': '1' } });
        assert.equal(policyDenied.status, 403);
        assert.equal(policyDenied.headers.get('allow'), null);
        assert.deepEqual(calls, ['effectivePolicies']);
        if (route.action === 'refreshCachedResources') {
          calls.length = 0;
          const csrfDenied = await fetch(url, { method: 'HEAD', headers: { 'X-Deny-Csrf': '1' } });
          assert.equal(csrfDenied.status, 403);
          assert.equal(csrfDenied.headers.get('allow'), null);
          assert.deepEqual(calls, expectedGuards);
        }
      }
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  });

  it('records explicit font HEAD metadata handling and its existing conditional-response coverage', () => {
    const font = inventory.routes.find(route => route.source.export === 'fontDeliveryRoute');
    assert.equal(font.head.behavior, 'explicit-metadata-only');
    assert.match(font.head.details, /brand\/hash.*304.*200.*no body/);
    assert.equal(font.head.reference.export, 'BrandingDelivery');
    assert(font.testReferences.some(reference => reference.file.endsWith('BrandingFontDelivery.express.test.ts')));
  });

  it('records Companion upgrade access separately for tracked uploads and format-checked OAuth callbacks', () => {
    const upgrade = inventory.integrations.find(row => row.name === 'core-companion-upgrade');
    assert.deepEqual(upgrade.access.common, ['not closing', 'ready', 'canonical origin']);
    assert.deepEqual(upgrade.access.byPath, [
      { path: upgrade.path[0], trackedTransferRequired: true, tokenPattern: '[^/]+' },
      { path: upgrade.path[1], trackedTransferRequired: false, tokenPattern: '[A-Za-z0-9_-]{16,256}' },
    ]);
    assert.equal(upgrade.access.sharedSecret, 'not a user identity');
  });

  it('verifies the Companion forwarding gate accepts callbacks with zero tracked transfers', () => {
    const { CompanionUploads } = require(path.join(core, 'http/integrations/companion/uploads.ts'));
    assert.equal(require(path.join(core, 'http/express/companion.ts')).CompanionUploads, CompanionUploads);
    let ready = true;
    const uploads = new CompanionUploads({
      owner: {},
      path: '/companion',
      options: {
        server: { implicitPath: '/portal', path: '/companion' },
        secret: 'x'.repeat(32),
        metrics: false,
        uploadUrls: ['http://uploads.invalid'],
      },
      origins: ['http://portal.invalid'],
      isReady: () => ready,
    });
    // Exercise the actual admission function without starting process-lifetime
    // provider resources. The bridge records forwarding, not provider acceptance.
    const bridge = new EventEmitter();
    Reflect.set(uploads, 'bridge', bridge);
    const transfers = Reflect.get(uploads, 'transfers');
    const events = [];
    bridge.on('upgrade', (...args) => events.push(['upgrade', args[0].url, ...args]));
    const attempt = (relative, origin = 'http://portal.invalid', mount = '/portal/companion') => {
      events.length = 0;
      let denied;
      let destroyed = false;
      const socket = Object.assign(new EventEmitter(), {
        writable: true,
        write: message => {
          denied = message;
        },
        destroy: () => {
          destroyed = true;
          socket.emit('close');
        },
      });
      const request = { url: mount + relative, headers: origin === null ? {} : { origin } };
      const head = Buffer.alloc(0);
      Reflect.get(uploads, 'upgrade')(request, socket, head);
      assert.equal(request.url, mount + relative);
      if (events.length) {
        assert.deepEqual(events, [['upgrade', '/portal/companion' + relative.split('?')[0], request, socket, head]]);
        assert.equal(denied, undefined);
        assert.equal(destroyed, false);
        socket.destroy();
        return true;
      }
      assert.match(denied, /^HTTP\/1\.1 403 Forbidden/);
      assert.equal(destroyed, true);
      return false;
    };
    assert.equal(transfers.size, 0);
    for (const token of ['a'.repeat(16), 'Z_9-'.repeat(64)])
      assert.equal(attempt('/api2/auth-callback/token/' + token), true);
    assert.equal(transfers.size, 0);
    for (const token of ['a'.repeat(15), 'a'.repeat(257), 'invalid.token-1234', 'a'.repeat(16) + '/extra'])
      assert.equal(attempt('/api2/auth-callback/token/' + token), false);
    assert.equal(attempt('/api/untracked-token'), false);
    transfers.set('tracked-token', { finish() {}, start() {} });
    assert.equal(attempt('/api/tracked-token'), true);
    assert.equal(attempt('/api/tracked-token?transport=websocket', undefined, '/PORTAL/Companion'), true);
    assert.equal(attempt('/api/TRACKED-TOKEN'), false);
    assert.equal(Reflect.get(uploads, 'sockets').size, 0);
    for (const relative of ['/api/tracked-token', '/api2/auth-callback/token/' + 'a'.repeat(16)]) {
      assert.equal(attempt(relative, 'http://attacker.invalid'), false);
      assert.equal(attempt(relative, null), false);
      ready = false;
      assert.equal(attempt(relative), false);
      ready = true;
    }
    uploads.quiesce();
    assert.equal(attempt('/api/tracked-token'), false);
    assert.equal(attempt('/api2/auth-callback/token/' + 'a'.repeat(16)), false);
  });

  it('distinguishes public Socket.IO client assets, origin-checked transport and authenticated namespace/rooms', () => {
    const progress = inventory.integrations.find(row => row.name === 'core-progress-transport');
    assert.equal(
      progress.access.clientAssets,
      'public provider client JS and source maps; no origin or grant required'
    );
    assert.equal(progress.access.transportHandshake, 'not closing; canonical origin; no grant required yet');
    assert.equal(progress.access.namespaceConnection, 'one-use expiring grant; fresh identity and brand authorization');
    assert.equal(progress.access.rooms, 'fresh identity and brand/room authorization on subscribe and emit');
  });

  it('verifies Socket.IO client JS is public while transport admission requires canonical origin before any grant', async () => {
    const { ProgressSockets } = require(path.join(core, 'http/express/progressSockets.ts'));
    const server = createServer((_req, res) => res.writeHead(404).end());
    const progress = new ProgressSockets({
      owner: {},
      path: '/portal-socket.io',
      origins: ['http://portal.invalid'],
      records: {},
      progress: {},
      authenticate: () => assert.fail('Transport handshake must not authenticate a namespace'),
    });
    try {
      progress.attach(server);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const base = `http://127.0.0.1:${server.address().port}/portal-socket.io`;
      const script = await fetch(base + '/socket.io.js');
      assert.equal(script.status, 200);
      assert.match(await script.text(), /Socket\.IO/);
      const rejected = await fetch(base + '/?EIO=4&transport=polling');
      assert.equal(rejected.status, 403);
      await rejected.text();
      const accepted = await fetch(base + '/?EIO=4&transport=polling', {
        headers: { Origin: 'http://portal.invalid' },
      });
      assert.equal(accepted.status, 200);
      assert.match(await accepted.text(), /^0\{"sid":/);
      assert.equal(Reflect.get(progress, 'grants').size, 0);
      assert.equal(Reflect.get(progress, 'connections').size, 0);
    } finally {
      await progress.close();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  });

  it('retains attachment HEAD fallthrough and TUS protection on all methods', () => {
    const attachments = inventory.routes.filter(
      route => route.source.export === 'datastreamReadRoutes' && route.action === 'doAttachment'
    );
    assert.equal(attachments.length, 2);
    for (const route of attachments) {
      const tus = inventory.routes.find(other => other.name === route.head.explicitTarget);
      assert.equal(route.method, 'get');
      assert.equal(route.original.headBehavior, 'fallthrough');
      assert.match(route.head.behavior, /falls through to TUS ALL/);
      assert.equal(route.nativeBinding.effectiveCsrf, 'none');
      assert.equal(route.head.explicitTarget, identity('all', route.path));
      assert.equal(tus.method, 'all');
      assert.equal(tus.path, route.path);
      assert.equal(tus.nativeBinding.effectiveCsrf, 'apiProtect');
      assert.equal(tus.nativeBinding.family.export, 'recordUploadController');
      assert.equal(tus.nativeBinding.browserCombined.export, 'recordUploadBrowserController');
      assert.equal(tus.source.export, 'resumableUploadRoutes');
      assert.match(tus.csrf.effective, /ALL methods/);
      assert.equal(tus.ownerTask, 'FM-034');
      assert.equal(route.ownerTask, 'FM-033');
    }
  });

  it('retains original API pattern spelling alongside effective Express patterns', () => {
    const changedPatterns = inventory.routes.filter(route => route.original.path !== route.path);
    assert(changedPatterns.some(route => route.original.path.includes(':key*') && route.path.includes('*key')));
    assert(
      changedPatterns.some(
        route => route.original.path.endsWith('datastream*') && route.path.endsWith('datastream{*tail}')
      )
    );
  });

  it('does not mistake declared csrf:false or public page mappings for bypassing runtime guards', () => {
    const apiWrite = inventory.routes.find(route => route.kind === 'api' && route.method === 'post' && route.source.export === 'recordMutationRoutes');
    assert.equal(apiWrite.csrf.declared, false);
    assert.equal(apiWrite.csrf.effective, 'apiProtect');
    const refresh = inventory.routes.find(
      route => route.source.export === 'adminOperationRoutes' && route.action === 'refreshCachedResources'
    );
    assert.equal(refresh.method, 'get');
    assert.equal(refresh.csrf.effective, 'apiProtect');
    const home = inventory.routes.find(route => route.source.export === 'pageRoutes' && route.path.endsWith('/home'));
    assert.equal(home.access.declaredAccess, 'public');
    assert.deepEqual(home.access.effectivePolicies, ['nocache', 'brandingandportal', 'browseractor', 'checkauth']);
    assert(
      inventory.routes.filter(route => route.kind === 'api').every(route => route.access.effectivePolicies.length > 0)
    );
  });

  it('includes health, assets, fallback, raw, polling/client assets, both Companion upgrades and extension stages', () => {
    for (const name of [
      'core-static-artifacts',
      'core-page-not-found',
      'core-unmatched',
      'core-progress-transport',
      'core-companion-http-0',
      'core-companion-http-1',
      'core-companion-upgrade',
      'core-authentication-providers',
      'core-multipart-parser',
      'extension-http-contract',
      'extension-middleware-stages',
      'extension-api-metadata',
    ])
      assert(
        inventory.integrations.some(row => row.name === name),
        name
      );
    assert.equal(inventory.integrations.filter(row => row.kind === 'health').length, 2);
    assert.equal(inventory.integrations.find(row => row.name === 'core-companion-upgrade').path.length, 2);
    assert(
      inventory.integrations.filter(row => row.kind === 'health').every(row => row.method === 'get/head' && row.head.startsWith('explicit host HEAD'))
    );
  });

  it('keeps the PDF route, handler, module and dispatcher jobs under one selected owner', () => {
    const row = inventory.integrations.find(item => item.name === 'pdfStatus');
    assert.equal(row.ownerTask, 'FM-038');
    assert.equal(row.provider, '@researchdatabox/sails-hook-redbox-pdfgen');
    assert.equal(row.stage, 'beforeRoutes');
    assert.equal(row.source.export, 'pdfStatus');
    assert.deepEqual(row.requires, ['pdf']);
    assert.deepEqual(row.access, ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'checkauth']);
    assert.equal(row.path, '/:branding/:portal/record/pdfStatus/:oid');
    assert.equal(row.method, 'get');
    assert.equal(row.handler, 'pdfStatus');
    const { selectedPdfOwner } = require(path.join(root, row.ownerSelection.file));
    const provider = row.provider;
    const owner = { provider, declaration: { name: 'pdf' } };
    const { jobs } = require(path.join(root, row.jobSource.file)).agendaQueue;
    assert.deepEqual(Object.keys(jobs).sort(), [...row.ownerJobs].sort());
    assert.equal(jobs['PDFService-ProcessSavedRenditions'].fnName, 'pdfservice.processSavedVersionPdf');
    const resolved = {
      modules: [owner], handlers: [{ provider, declaration: { name: row.handler } }],
      routes: [{ provider, declaration: row }], providers: [{ name: provider, declaration: { jobs } }],
    };
    assert.equal(selectedPdfOwner(resolved), owner);
    for (const name of row.ownerJobs) {
      const remaining = { ...jobs };
      delete remaining[name];
      assert.throws(() => selectedPdfOwner({ ...resolved, providers: [{ name: provider, declaration: { jobs: remaining } }] }),
        /one selected PDF owner/);
    }
    for (const part of ['modules', 'handlers', 'routes', 'providers'])
      assert.throws(() => selectedPdfOwner({ ...resolved, [part]: [] }), /one selected PDF owner/);
    assert.throws(() => selectedPdfOwner({ ...resolved, handlers: [{ ...resolved.handlers[0], provider: 'other' }] }),
      /one selected PDF owner/);
    assert.throws(() => selectedPdfOwner({ ...resolved, routes: [{ provider, declaration: { ...row, access: 'public' } }] }),
      /one selected PDF owner/);
  });

  it('checks PDF status input and reauthorizes after storage before sending versioned data', async () => {
    const row = inventory.integrations.find(item => item.name === 'pdfStatus');
    const { pdfStatus } = require(path.join(root, row.source.file));
    const actor = { brand: { name: 'default', id: 'b' }, user: { username: 'reader' }, roles: [] };
    const fileId = 'report-oid-1700000000000.pdf';
    async function run({ revision = '2', prefix = 'report', context = actor, version = '2.0',
      deniedAt = 0, missingAt = 0 } = {}) {
      let reads = 0;
      const events = [];
      const handler = pdfStatus({
        apiVersion: () => version, context: () => context,
        records: {
          getMeta: async () => ++reads === missingAt ? undefined : { revision: 2, metaMetadata: { brandId: 'b' } },
          hasViewAccess: () => { events.push('view'); return reads !== deniedAt; },
        },
        renditions: { get: async key => {
          assert.deepEqual(key, { oid: 'oid', brandId: 'b', rendition: 'pdf:report', revision: 2 });
          return { status: 'ready', revision: 2, fileId };
        } },
        datastreams: { listDatastreams: async () => { events.push('storage'); return [{}]; } },
      });
      const result = { status: 200, events };
      await handler({ params: { branding: 'default', oid: 'oid' }, query: { revision, prefix } }, {
        setHeader(name, value) { assert.equal(name, 'Cache-Control'); result.cache = value; },
        status(code) { result.status = code; return this; },
        json(body) { result.body = body; },
        end() {},
      });
      assert.equal(result.cache, 'no-store');
      return result;
    }
    for (const invalid of [{ revision: '-1' }, { revision: '9007199254740992' }, { prefix: 'a'.repeat(65) }]) {
      const result = await run(invalid);
      assert.equal(result.status, 400);
      assert.match(result.body.errors[0].detail, /Invalid record/);
      assert.deepEqual(result.events, []);
    }
    assert.equal((await run({ context: null })).status, 401);
    assert.equal((await run({ missingAt: 1 })).status, 404);
    assert.equal((await run({ deniedAt: 1 })).status, 403);
    assert.equal((await run({ missingAt: 2 })).status, 404);
    const denied = await run({ deniedAt: 2 });
    assert.equal(denied.status, 403);
    assert.equal(denied.body, undefined);
    assert.deepEqual(denied.events, ['view', 'storage', 'view']);
    const data = { pdf: { status: 'ready', file: { fileId, generatedAt: '2023-11-14T22:13:20.000Z' } } };
    const success = await run();
    assert.equal(success.status, 200);
    assert.deepEqual(success.body, { data, meta: {} });
    assert.deepEqual((await run({ version: '1.0' })).body, data);
  });

  it('audits all four bundled registrations and preserves the opt-in example name', () => {
    assert.deepEqual(inventory.bundled.map(row => row.provider).sort(), [
      'redbox-hook-dev',
      'redbox-mcp',
      'sails-hook-redbox-pdfgen',
      'sails-hook-redbox-storage-mongo',
    ]);
    const mcp = inventory.bundled.find(row => row.provider === 'redbox-mcp');
    const pdf = inventory.bundled.find(row => row.provider === 'sails-hook-redbox-pdfgen');
    assert(inventory.bundled.filter(row => row !== mcp && row !== pdf)
      .every(row => Object.keys(row.httpContributions).length === 0));
    assert.deepEqual(pdf.httpContributions, { handlers: ['pdfStatus'], routes: ['pdfStatus'] });
    const registration = fs.readFileSync(path.join(root, pdf.source), 'utf8');
    for (const token of ['checkauth', 'create: pdfStatus', "requires: ['pdf']", '/record/pdfStatus/:oid'])
      assert.throws(() => inspectBundledRegistration(pdf.source, registration.replace(token, 'changed')),
        /Inspect changed PDF registration/);
    assert.deepEqual(mcp.httpContributions.handlers, ['mcpSetup', 'mcpStatus', 'mcpResource']);
    assert.equal(mcp.httpContributions.routes.length, 11);
    const source = fs.readFileSync(path.join(root, mcp.source), 'utf8');
    assert.throws(() => inspectBundledRegistration(mcp.source, source.replace("name: 'mcpSetup'", "name: 'changedSetup'")),
      /Inspect changed MCP registration/);
    assert.deepEqual(
      inventory.examples.map(route => route.name),
      ['extensionHealth']
    );
    assert.equal(inventory.routes.length, 450);
  });

  it('rejects drift in MCP API2 ownership and the shared resource method order', () => {
    const file = 'packages/redbox-mcp/src/extension.ts';
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [before, after, error] of [
      ["action: 'setup', access", "action: 'status', access", /Inspect changed MCP API2 registration/],
      ["'head', 'get'", "'get', 'head'", /Inspect changed MCP resourceMethods/],
      ["name: 'McpController'", "name: 'OtherController'", /Inspect changed MCP controller/],
      ['function registerRedboxExtensionV2', 'function renamed', /Expected one MCP API2 registration/],
      ['const resourceMethods =', 'const renamed =', /Expected one MCP resourceMethods/],
      ['const controller =', 'const renamed =', /Expected one MCP controller/],
    ]) {
      const changed = source.replace(before, after);
      assert.notEqual(changed, source, before);
      assert.throws(() => inspectBundledRegistration(file, changed), error);
    }
    for (const [extra, error] of [
      ['export function registerRedboxExtensionV2() {}', /Expected one MCP API2 registration/],
      ['const resourceMethods = [];', /Expected one MCP resourceMethods/],
      ['const controller = {};', /Expected one MCP controller/],
    ])
      assert.throws(() => inspectBundledRegistration(file, source + '\n' + extra), error);
  });

  it('requires explicit inventory of new bundled HTTP contributions, including quoted fields', () => {
    for (const field of ['routes', 'handlers', 'middleware', 'integrations', 'views', 'assets'])
      for (const name of [field, JSON.stringify(field)])
        assert.throws(
          () =>
            inspectBundledRegistration(
              'fixture.ts',
              `export function registerRedboxExtension() { return { apiVersion: 1, ${name}: [] }; }`
            ),
          /Inventory new bundled HTTP contributions/
        );
  });

  it('fails closed on bundled spreads, computed fields and unrecognized registration returns', () => {
    for (const source of [
      'export function registerRedboxExtension() { return { apiVersion: 1, ...contributions }; }',
      'export function registerRedboxExtension() { return { [kind]: contributions }; }',
      'export function registerRedboxExtension() { return declaration; }',
      'export function registerRedboxExtension() { if (enabled) return { routes: [] }; return { apiVersion: 1 }; }',
      'export const registerRedboxExtension = () => ({ routes: [] });',
    ])
      assert.throws(() => inspectBundledRegistration('fixture.ts', source), /Inspect/);
    assert.deepEqual(
      inspectBundledRegistration(
        'fixture.ts',
        'export function registerRedboxExtension() { return { apiVersion: 1, modules: [{ create: () => { return {}; } }] }; }'
      ),
      {}
    );
  });

  it('fingerprints source inputs so unchanged route counts cannot hide metadata changes', () => {
    for (const file of [
      'http/policyConfiguration.ts',
      'http/integrations/companion/uploads.ts',
      'http/integrations/companion/actions.ts',
      'http/actions/recordMetadata.ts',
      'http/actions/datastreamUpload.ts',
      'http/actions/datastreamReads.ts',
      'http/datastreamRoutes.ts',
      'http/uploadRoutes.ts',
      'http/progressRoutes.ts',
      'http/controllers/UploadControllers.ts',
      'http/controllers/ProgressController.ts',
      'http/actions/progressGrant.ts',
      'authentication/Accounts.ts',
      'middleware/requestLifetime.ts',
    ]) assert(Object.hasOwn(inventory.sourceHashes, 'packages/redbox-core/src/' + file), file);
    for (const [file, expected] of Object.entries(inventory.sourceHashes))
      assert.equal(
        createHash('sha256')
          .update(fs.readFileSync(path.join(root, file)))
          .digest('hex'),
        expected
      );
    assert(Object.keys(inventory.sourceHashes).length > 50);
  });
});
