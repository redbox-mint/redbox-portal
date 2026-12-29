import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ownsIdentityValidation } from '../../../src/http/fastify/identityAdministration';
import { adminOperationRoutes, browserConfigRoutes, identityActionValidationRoutes, identityAdministrationDeclarations } from '../../../src/http/identityRoutes';
import {
  adminIdentityBrowserController, appConfigMutationBrowserController,
  generationModelBrowserController, generationProfileBrowserController,
} from '../../../src/http/controllers/BrowserControllers';
import * as controllers from '../../../src/http/controllers/IdentityAdministrationControllers';
import { apiRouteRegistrations, composeRoutes, coreRouteName } from '../../../src/http/fastify/routes';
import { coreRoutePrecedence } from '../../../src/http/fastify/precedence';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { nativePolicyNames } from '../../../src/http/fastify/policies';

describe('FM-025 production identity/administration scope and bindings', () => {
  it('binds 73 inventory identities once with their policies, actions and method reservations', async () => {
    const inventory = JSON.parse(
      readFileSync(
        path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/FM-002.inventory.json'),
        'utf8'
      )
    );
    const rows = inventory.routes.filter((row: { ownerTask: string }) => row.ownerTask === 'FM-025');
    assert.equal(rows.length, 73);
    assert.equal(identityAdministrationDeclarations.length, 73);
    const registrations = apiRouteRegistrations({
      declarations: identityAdministrationDeclarations,
      configuration: portalHttpPolicies(),
      provider: '@researchdatabox/redbox-core',
    });
    const selected = new Set(registrations.map(item => item.declaration.name));
    assert.equal(selected.size, 73);
    assert.deepEqual([...selected].sort(), rows.map((row: { name: string }) => row.name).sort());
    const plan = await composeRoutes(registrations, {
      policyNames: nativePolicyNames,
      rootContext: '/portal',
      legacyOrder: true,
      precedence: coreRoutePrecedence.filter(item => selected.has(item.winner) && selected.has(item.over)),
    });
    assert.equal(plan.routes.length, 73);
    const factories = Object.values(controllers).filter(value => typeof value === 'object' && 'actions' in value);
    const selectedControllers = factories.map(declaration => ({ provider: 'core', declaration }));
    assert.equal(plan.routes.filter(route => ownsIdentityValidation(route, selectedControllers)).length, 39);
    const browserFactories = [
      adminIdentityBrowserController, appConfigMutationBrowserController,
      generationModelBrowserController, generationProfileBrowserController,
    ];
    const browserControllers = selectedControllers.map(({ provider, declaration }) => ({
      provider,
      declaration: browserFactories.find(factory => factory.name === declaration.name) ?? declaration,
    }));
    const exercised = new Set<string>();
    for (const source of browserConfigRoutes) assert(adminOperationRoutes.includes(source));
    const settings = registrations.find(item => item.declaration.api === browserConfigRoutes[0]);
    assert(settings);
    const replacement = await composeRoutes([settings, {
      ...settings, provider: 'extension', declaration: { ...settings.declaration, replaces: true },
    }], { policyNames: nativePolicyNames, rootContext: '/portal', legacyOrder: true, precedence: [] });
    assert.equal(replacement.routes.length, 1);
    assert(!ownsIdentityValidation(replacement.routes[0], selectedControllers));
    assert.deepEqual(replacement.routes[0].effectivePolicies, settings.effectivePolicies);
    assert.equal(replacement.routes[0].effectiveCsrf, settings.effectiveCsrf);
    for (const row of rows) {
      const source = identityAdministrationDeclarations[row.nativeBinding.declaration.index];
      assert(source, row.name);
      assert.equal(row.nativeBinding.declaration.export, 'identityAdministrationDeclarations');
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
      assert.equal(native.migratedBy, 'FM-025');
      assert.equal(row.selectedFactory, source.controller);
      assert.equal(native.factory, source.controller);
      assert.equal(native.action, source.action);
      assert.deepEqual(native.effectivePolicies, route.effectivePolicies);
      assert.equal(native.effectiveCsrf, route.effectiveCsrf);
      assert.equal(native.family.file, 'packages/redbox-core/src/http/controllers/IdentityAdministrationControllers.ts');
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
      assert.strictEqual(route.declaration.api, source);
      const owned = identityActionValidationRoutes.some(candidate => candidate === source);
      assert.equal(ownsIdentityValidation(route, selectedControllers), owned, row.name);
      assert.equal(ownsIdentityValidation(route, browserControllers), owned, row.name);
      const browser = browserFactories.find(factory => factory.name === source.controller);
      if (owned && browser) {
        exercised.add(browser.name);
        assert(!ownsIdentityValidation(route, [{ provider: 'core', declaration: { ...browser } }]));
        assert(!ownsIdentityValidation(route, [{ provider: 'extension', declaration: browser }]));
        assert(!ownsIdentityValidation({ ...route, replaced: route }, browserControllers));
        assert(!ownsIdentityValidation({ ...route, effectivePolicies: [false] }, browserControllers));
        assert(!ownsIdentityValidation({
          ...route, declaration: { ...route.declaration, action: 'page' },
        }, browserControllers));
      }
      if (owned) {
        const declaration = route.declaration;
        assert(declaration.api);
        assert(!ownsIdentityValidation({ ...route, provider: 'extension' }, selectedControllers));
        assert(!ownsIdentityValidation({ ...route, replaced: route }, selectedControllers));
        assert(!ownsIdentityValidation({ ...route, declaration: { ...declaration, api: { ...declaration.api } } }, selectedControllers));
        assert(!ownsIdentityValidation(route, [{ provider: 'extension', declaration: matching[0] }]));
        assert(!ownsIdentityValidation(route, [{ provider: 'core', declaration: { ...matching[0] } }]));
      }
    }
    assert.deepEqual(exercised, new Set(browserFactories.map(factory => factory.name)));
  });
});
