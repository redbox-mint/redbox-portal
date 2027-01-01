import { sourceDirectory } from '../../support/source-paths.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { recordTypeRoutePlugin } from '../../../src/api-routes/groups/recordtypes.js';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes.js';
import * as controllers from '../../../src/http/controllers/ReferenceControllers.js';
import { apiRouteRegistrations, composeRoutes } from '../../../src/http/fastify/routes.js';
import { coreRoutePrecedence } from '../../../src/http/fastify/precedence.js';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies.js';
import { nativePolicyNames } from '../../../src/http/fastify/policies.js';
import { coreRouteName } from '../../../src/http/fastify/routes.js';

// The FM-002 snapshot predates the form configuration editor.
const historicalDeclarations = referenceReadDeclarations.filter(route => !route.path.includes('/form-config/'));

describe('FM-023 declaration-derived reference bindings', () => {
  it('binds precisely the 43 FM-002 routes to one named action, preserving policy and implicit HEAD', async () => {
    assert.equal(historicalDeclarations.length, 43);
    const inventory = JSON.parse(
      readFileSync(
        path.resolve(
          sourceDirectory(import.meta.dirname),
          '../../../../../support/specs/fastify-migration/evidence/FM-002.inventory.json'
        ),
        'utf8'
      )
    );
    const rows = inventory.routes.filter((row: { ownerTask: string }) => row.ownerTask === 'FM-023');
    assert.equal(rows.length, 43);
    for (const row of rows) {
      assert.equal(row.nativeBinding.count, 1);
      assert.equal(row.selectedFactory, row.controller);
      assert.equal(row.nativeBinding.action, row.action);
    }

    // The deprecated export is available to hooks while core selects the plugin factory.
    const factories = [...Object.values(controllers), recordTypeRoutePlugin.controller]
      .filter(value => typeof value === 'object' && 'actions' in value)
      .filter(factory => factory !== controllers.recordTypeController);
    const registrations = apiRouteRegistrations({
      declarations: historicalDeclarations,
      configuration: portalHttpPolicies(),
      provider: 'core',
    });
    const selected = new Set(registrations.map(item => item.declaration.name));
    const plan = await composeRoutes(registrations, {
      policyNames: nativePolicyNames,
      rootContext: '/portal',
      legacyOrder: true,
      precedence: coreRoutePrecedence.filter(item => selected.has(item.winner) && selected.has(item.over)),
    });
    assert.equal(plan.routes.length, 43);
    for (const route of historicalDeclarations) {
      const bound = plan.routes.filter(item => item.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(bound.length, 1, route.path);
      const factory = factories.filter(
        item => item.name === route.controller && item.actions.some(action => action === route.action)
      );
      assert.equal(factory.length, 1, route.path);
      assert.strictEqual(bound[0].declaration.api, route);
      assert.equal(bound[0].effectiveCsrf ?? (bound[0].declaration.csrf ? 'protect' : 'none'), 'none');
    }
  });
});
