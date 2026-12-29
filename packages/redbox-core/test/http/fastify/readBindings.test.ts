import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { recordController } from '../../../src/http/controllers/webservice/RecordController';
import {
  allRecordQueryReadDeclarations, recordQueryReadDeclarations, recordReadRoutes, queryReadRoutes,
  recordGraphqlRoutes, queryExplorerRoutes,
} from '../../../src/http/readRoutes';
import * as controllers from '../../../src/http/controllers/ReadControllers';
import { apiRouteRegistrations, composeRoutes, coreRouteName } from '../../../src/http/fastify/routes';
import { coreRoutePrecedence } from '../../../src/http/fastify/precedence';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { nativePolicyNames } from '../../../src/http/fastify/policies';

describe('FM-024 production read scope and bindings', () => {
  it('binds 53 inventory identities once with their policies, actions and method reservations', async () => {
    const inventory = JSON.parse(
      readFileSync(
        path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/FM-002.inventory.json'),
        'utf8'
      )
    );
    const rows = inventory.routes.filter((row: { ownerTask: string }) => row.ownerTask === 'FM-024');
    assert.equal(rows.length, 53);
    assert.equal(allRecordQueryReadDeclarations.length, 53);
    assert.equal(recordReadRoutes.length, 21);
    assert.equal(queryReadRoutes.length, 28);
    assert.equal(queryExplorerRoutes.length, 3);
    assert.equal(recordGraphqlRoutes.length, 1);
    const isPilot = (row: { controller: string; action: string }) =>
      row.controller === recordController.name && row.action === 'getMeta';
    assert.equal(allRecordQueryReadDeclarations.filter(isPilot).length, 1);
    assert.equal(recordQueryReadDeclarations.length, 52);
    assert.deepEqual(recordQueryReadDeclarations, allRecordQueryReadDeclarations.filter(row => !isPilot(row)));
    assert(controllers.apiRecordReadController.actions.includes('getMeta'));
    assert(controllers.apiRecordReadController.actions.includes('updateMeta'));
    assert(controllers.recordReadController.actions.includes('getForm'));
    const incremental = apiRouteRegistrations({
      declarations: recordQueryReadDeclarations, configuration: portalHttpPolicies(), provider: 'core',
    });
    const incrementalNames = new Set(incremental.map(item => item.declaration.name));
    const incrementalPlan = await composeRoutes(incremental, {
      policyNames: nativePolicyNames, rootContext: '/portal', legacyOrder: true,
      precedence: coreRoutePrecedence.filter(item => incrementalNames.has(item.winner) && incrementalNames.has(item.over)),
    });
    assert.deepEqual(incrementalPlan.routes.map(route => route.declaration.name).sort(),
      rows.filter((row: { controller: string; action: string }) => !isPilot(row))
        .map((row: { name: string }) => row.name).sort());
    const registrations = apiRouteRegistrations({
      declarations: allRecordQueryReadDeclarations,
      configuration: portalHttpPolicies(),
      provider: 'core',
    });
    const selected = new Set(registrations.map(item => item.declaration.name));
    assert.equal(selected.size, 53);
    assert.deepEqual([...selected].sort(), rows.map((row: { name: string }) => row.name).sort());
    const plan = await composeRoutes(registrations, {
      policyNames: nativePolicyNames,
      rootContext: '/portal',
      legacyOrder: true,
      precedence: coreRoutePrecedence.filter(item => selected.has(item.winner) && selected.has(item.over)),
    });
    assert.equal(plan.routes.length, 53);
    const factories = Object.values(controllers).filter(value => typeof value === 'object' && 'actions' in value);
    for (const row of rows) {
      const source = allRecordQueryReadDeclarations[row.nativeBinding.declaration.index];
      assert(source, row.name);
      assert.equal(row.nativeBinding.declaration.export, 'allRecordQueryReadDeclarations');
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
      assert.equal(native.migratedBy, isPilot(source) ? 'FM-019' : 'FM-024');
      assert.equal(row.selectedFactory, source.controller);
      assert.equal(native.factory, source.controller);
      assert.equal(native.action, source.action);
      assert.deepEqual(native.effectivePolicies, route.effectivePolicies);
      assert.equal(native.effectiveCsrf, route.effectiveCsrf);
      assert.equal(native.family.file, 'packages/redbox-core/src/http/controllers/ReadControllers.ts');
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
      if (source.method === 'get')
        assert.deepEqual(row.replacementTargets.map((t: { method: string }) => t.method), ['get', 'head']);
      if (source.method === 'all') {
        assert.strictEqual(route.allSource, source);
        assert.deepEqual(row.replacementTargets.map((t: { method: string }) => t.method),
          ['get', 'head', 'post', 'put', 'patch', 'delete', 'options']);
      } else assert.strictEqual(route.declaration.api, source);
      if (isPilot(source)) {
        assert.equal(native.export, 'recordController');
        assert.equal(recordController.actions.filter(action => action === source.action).length, 1);
      }
    }
  });
});
