import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { mutationDeclarations } from '../../../src/http/mutationRoutes';
import * as controllers from '../../../src/http/controllers/MutationControllers';
import { apiRouteRegistrations, composeRoutes, coreRouteName } from '../../../src/http/fastify/routes';
import { coreRoutePrecedence } from '../../../src/http/fastify/precedence';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { createPortalRouter } from '../../../src/http/fastify/router';
import { nativeBodyParserPlugin, NativeParserError, selectPrivateParserFailure } from '../../../src/http/fastify/parsers';
import { normalizeHttpError } from '../../../src/http/fastify/errorBoundary';
import { nativePolicyNames } from '../../../src/http/fastify/policies';

// Exercise the parser and raw fault writer without a listener or a database.
// The live differential covers the portal registry's selection of the six jobs.
async function checkParserPrivacy() {
  const app = createPortalRouter({ exposeHeadRoutes: false });
  const url = '/default/rdmp/export/jobs';
  let prior: Error | undefined;
  let actions = 0;
  try {
    for (const method of ['POST', 'PUT', 'HEAD'] as const)
      app.addHttpMethod(method, { hasBody: false, overrideExisting: true });
    await nativeBodyParserPlugin(app, {});
    app.register(async scope => {
      scope.addHook('onRequest', async (_request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        reply.header('X-Buffered-Test', 'discard');
      });
      // The parent router normalizes again before writing the raw response.
      scope.setErrorHandler(error => {
        const normalized = normalizeHttpError(error);
        prior ??= normalized;
        throw normalized;
      });
      scope.route({
        method: ['POST', 'HEAD'],
        url,
        onRequest: async (_request, reply) => selectPrivateParserFailure(reply),
        async handler(request) {
          actions++;
          if (request.headers['x-test-replay']) throw prior;
          if (request.headers['x-test-status']) throw new NativeParserError(400);
          throw new Error('ordinary action fault');
        },
      });
      scope.put(url, async () => { actions++; });
      scope.post('/unrelated', async () => { actions++; });
    });
    const check = async (method: 'POST' | 'PUT' | 'HEAD', path: string, status: number,
      cache: string, payload: string | undefined, headers: Record<string, string> = {}) => {
      const response = await app.inject({
        method, url: path, ...(payload === undefined ? {} : { payload }), headers: { 'content-type': 'application/json', ...headers },
      });
      assert.equal(response.statusCode, status);
      assert.equal(response.headers['cache-control'], cache);
      assert.equal(response.headers['x-buffered-test'], undefined);
    };
    const selected = 'private, no-store';
    const ordinary = 'no-cache, private';
    await check('POST', url, 400, selected, '{');
    assert(prior);
    await check('PUT', url, 400, ordinary, '{');
    await check('POST', '/unrelated', 400, ordinary, '{');
    await check('POST', url, 413, selected, ' '.repeat(1024 * 1024 + 1));
    await check('POST', url, 415, selected, '{}', { 'content-type': 'application/json; charset=ascii' });
    // HEAD injection needs no entity. Explicit framing still checks charset.
    await check('HEAD', url, 415, selected, undefined, {
      'content-length': '0', 'content-type': 'application/json; charset=ascii',
    });
    assert.equal(actions, 0);
    await check('POST', url, 500, ordinary, '{}');
    await check('POST', url, 400, ordinary, '{}', { 'x-test-status': '1' });
    await check('POST', url, 400, ordinary, '{}', { 'x-test-replay': '1' });
    assert.equal(actions, 3);
  } finally {
    await app.close();
  }
}

describe('FM-026 production mutation scope and bindings', () => {
  it('binds 85 inventory identities once with their policies, actions and method reservations', async () => {
    const inventory = JSON.parse(
      readFileSync(
        path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/FM-002.inventory.json'),
        'utf8'
      )
    );
    const rows = inventory.routes.filter((row: { ownerTask: string }) => row.ownerTask === 'FM-026');
    assert.equal(rows.length, 85);
    assert.equal(mutationDeclarations.length, 85);
    const families = {
      configurationWriteRoutes: 22,
      recordMutationRoutes: 21,
      queryAssistanceRoutes: 9,
      generationLaunchRoutes: 9,
      queryWriteRoutes: 9,
      exportJobRoutes: 6,
      partyImportRoutes: 3,
      relatedRoutes: 2,
      harvestMutationRoutes: 2,
      bulkDeletedRecordsRoute: 1,
      configuredActionRoutes: 1,
    };
    for (const [name, count] of Object.entries(families))
      assert.equal(rows.filter((row: { source: { export: string } }) => row.source.export === name).length, count, name);
    const authenticated = ['nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth'];
    const registrations = apiRouteRegistrations({
      declarations: mutationDeclarations,
      configuration: portalHttpPolicies(),
      provider: 'core',
    });
    const selected = new Set(registrations.map(item => item.declaration.name));
    assert.equal(selected.size, 85);
    assert.deepEqual([...selected].sort(), rows.map((row: { name: string }) => row.name).sort());
    const plan = await composeRoutes(registrations, {
      policyNames: nativePolicyNames,
      rootContext: '/portal',
      legacyOrder: true,
      precedence: coreRoutePrecedence.filter(item => selected.has(item.winner) && selected.has(item.over)),
    });
    assert.equal(plan.routes.length, 85);
    const factories = Object.values(controllers).filter(value => typeof value === 'object' && 'actions' in value);
    for (const row of rows) {
      const source = mutationDeclarations[row.nativeBinding.declaration.index];
      assert(source, row.name);
      assert.equal(row.nativeBinding.declaration.export, 'mutationDeclarations');
      assert.equal(coreRouteName(source.method, source.path), row.name);
      assert.deepEqual([source.method, source.path, source.controller, source.action],
        [row.method, row.original.path, row.controller, row.action], row.name);
      const matches = plan.routes.filter(item => item.declaration.name === row.name);
      assert.equal(matches.length, 1, row.name);
      const route = matches[0];
      assert.strictEqual(route.allSource ?? route.declaration.api, source);
      assert.equal(route.declaration.controller, row.controller);
      assert.equal(route.declaration.action, row.action);
      assert.deepEqual(route.effectivePolicies, row.access.effectivePolicies, row.name);
      assert.equal(route.effectiveCsrf, row.csrf.effective, row.name);
      const native = row.nativeBinding;
      assert.equal(native.count, 1);
      const family = row.source.export;
      const read = source.method === 'get';
      const api = source.path.includes('/api/');
      assert.equal(native.family.productionBinding, 'packages/redbox-core/src/application/portal/mutationHttpPlan.ts');
      assert.equal(native.declaration.file, 'packages/redbox-core/src/http/mutationRoutes.ts');
      const pilot = source.controller === 'webservice/RecordController' && source.action === 'updateMeta';
      assert.equal(native.migratedBy, pilot ? 'FM-019' : 'FM-026');
      if (pilot) assert.equal(native.export, 'recordController');
      const generation = family === 'generationLaunchRoutes';
      assert.deepEqual(route.effectivePolicies, generation
        ? ['nocache', 'brandingandportal', 'browseractor', 'checkauth'] : authenticated, row.name);
      const csrf = read ? 'none'
        : family === 'queryWriteRoutes' && api ? 'sessionQueryCsrf(input.csrf, true)'
        : family === 'queryAssistanceRoutes' && source.action === 'reviewUpdate' ? 'sessionQueryCsrf'
        : api ? 'apiProtect' : 'protect';
      assert.equal(route.effectiveCsrf, csrf, row.name);
      if (generation || ['partyImportRoutes', 'exportJobRoutes', 'bulkDeletedRecordsRoute'].includes(family))
        assert.equal(route.effectiveCsrf, read ? 'none' : 'protect', row.name);
      assert.equal(row.selectedFactory, source.controller);
      assert.equal(native.factory, source.controller);
      assert.equal(native.action, source.action);
      assert.deepEqual(native.effectivePolicies, route.effectivePolicies);
      assert.equal(native.effectiveCsrf, route.effectiveCsrf);
      assert.equal(native.family.file, 'packages/redbox-core/src/http/controllers/MutationControllers.ts');
      const matching = factories.filter(factory => factory.name === source.controller);
      assert.equal(matching.length, 1, row.name);
      assert.strictEqual(Reflect.get(controllers, native.family.export), matching[0]);
      assert.equal(matching[0].actions.filter(action => action === source.action).length, 1, row.name);
      for (const owner of [native.family, native.combined]) {
        assert.equal(owner.factory, source.controller);
        assert.equal(owner.action, source.action);
      }
      const bindings = plan.bindings.filter(binding => binding.route === route);
      assert(bindings.some(binding => binding.kind === 'action'), row.name);
      assert.equal(row.replacement.replaces, route.declaration.replaces ?? false);
      assert(row.replacementTargets.some((target: { method: string }) =>
        target.method === (row.method === 'all' ? 'get' : row.method)));
      for (const target of row.replacementTargets) {
        assert.equal(target.name, coreRouteName(target.method, source.path));
        const selectedMethod = bindings.filter(binding => binding.method === target.method.toUpperCase());
        assert.equal(selectedMethod.length, route.paths.length, target.name);
        const kind = source.method === 'get' && target.method === 'head'
          ? row.head.behavior === 'explicit-405' ? 'denied-head' : 'implicit-head'
          : 'action';
        assert(selectedMethod.every(binding => binding.kind === kind), target.name);
      }
      assert.deepEqual(row.replacementTargets.map((t: { method: string }) => t.method),
        read ? ['get', 'head'] : [source.method]);
      assert.equal(bindings.length, route.paths.length * (read ? 2 : 1));
      if (read) assert(bindings.some(binding => binding.kind === 'implicit-head'));
      assert.strictEqual(route.declaration.api, source);
    }
    await checkParserPrivacy();
  });
});
