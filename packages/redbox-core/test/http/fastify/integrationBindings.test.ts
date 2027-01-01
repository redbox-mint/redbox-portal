import { generationRoutes } from '../../../src/http/generationRoutes.js';
import { generationModelAdminRoutes } from '../../../src/api-routes/groups/ai-models.js';
import { generationProfileAdminRoutes } from '../../../src/api-routes/groups/ai-profiles.js';
import {
  generationController,
  generationModelAdminController,
  generationProfileAdminController,
} from '../../../src/http/controllers/GenerationControllers.js';
import { brandingResetDraftRoute, brandingDraftImageRoute } from '../../../src/api-routes/groups/branding.js';
import { emailTemplateDeclarations, emailTemplateControllerName } from '../../../src/http/emailRoutes.js';
import { sourceDirectory } from '../../support/source-paths.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getMergedApiRoutes } from '../../../src/api-routes/route-registry.js';
import { adminTranslationApiRoutes } from '../../../src/api-routes/groups/admin-translation.js';
import { translationAdminController } from '../../../src/http/controllers/TranslationAdminController.js';
import { partyImportController } from '../../../src/http/controllers/PartyImportController.js';
import { partyImportApiRoutes } from '../../../src/api-routes/groups/party-import.js';
import { figshareAdminApiRoutes } from '../../../src/api-routes/groups/figshare-admin.js';
import { updateFigshareSourceRoute } from '../../../src/api-routes/groups/figshare-vocabulary.js';
import { savedGridController } from '../../../src/http/controllers/SavedGridController.js';
import { integrationDeclarations, savedGridDeclarations } from '../../../src/http/integrationRoutes.js';
import * as controllers from '../../../src/http/controllers/IntegrationControllers.js';
import { apiRouteRegistrations, composeRoutes, coreRouteName } from '../../../src/http/fastify/routes.js';
import { coreRoutePrecedence } from '../../../src/http/fastify/precedence.js';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies.js';
import { nativePolicyNames } from '../../../src/http/fastify/policies.js';
describe('FM-027 declaration-derived production integration bindings', () => {
  it('preserves brand Admin and CSRF declarations on all translation operations', () => {
    const routes = getMergedApiRoutes({
      auth: { rules: [{ path: '/:branding/:portal/admin(/*)', role: 'Librarians', can_update: true }] },
    }).filter(route => route.controller === translationAdminController.name);
    assert.equal(routes.length, 7);
    for (const route of routes) {
      assert.equal(route.csrf, true);
      assert.deepEqual(route.extensions?.['x-redbox-roles'], ['Admin']);
    }
  });

  it('binds all 70 assigned declarations once and retains complete API inventory closure after FM-034', async () => {
    const inventory = JSON.parse(
      readFileSync(
        path.resolve(
          sourceDirectory(import.meta.dirname),
          '../../../../../support/specs/fastify-migration/evidence/FM-002.inventory.json'
        ),
        'utf8'
      )
    );
    const rows = inventory.routes.filter((r: { ownerTask: string }) => r.ownerTask === 'FM-027');
    assert.equal(rows.length, 70);
    const draftingRoutes = [...generationRoutes, ...generationModelAdminRoutes, ...generationProfileAdminRoutes];
    const imageRoutes = [brandingResetDraftRoute, brandingDraftImageRoute];
    assert.equal(
      integrationDeclarations.length,
      rows.length +
        1 +
        imageRoutes.length +
        draftingRoutes.length +
        figshareAdminApiRoutes.length +
        partyImportApiRoutes.length +
        savedGridDeclarations.length +
        emailTemplateDeclarations.length +
        adminTranslationApiRoutes.length
    );
    const registrations = apiRouteRegistrations({
        declarations: integrationDeclarations,
        configuration: portalHttpPolicies(),
        provider: 'core',
      }),
      names = new Set(registrations.map(r => r.declaration.name));
    const plan = await composeRoutes(registrations, {
      policyNames: nativePolicyNames,
      rootContext: '/portal',
      legacyOrder: true,
      precedence: coreRoutePrecedence.filter(r => names.has(r.winner) && names.has(r.over)),
    });
    const factories = Object.values(controllers).filter(value => typeof value === 'object' && 'actions' in value);
    const update = coreRouteName('put', updateFigshareSourceRoute.path);
    assert.deepEqual(
      [...names].toSorted((a: string, b: string) => a.localeCompare(b)),
      [
        ...rows.map((r: { name: string }) => r.name),
        update,
        ...draftingRoutes.map(route => coreRouteName(route.method, route.path)),
        ...imageRoutes.map(route => coreRouteName(route.method, route.path)),
        ...adminTranslationApiRoutes.map(route => coreRouteName(route.method, route.path)),
        ...savedGridDeclarations.map(route => coreRouteName(route.method, route.path)),
        ...emailTemplateDeclarations.map(route => coreRouteName(route.method, route.path)),
        ...figshareAdminApiRoutes.map(route => coreRouteName(route.method, route.path)),
        ...partyImportApiRoutes.map(route => coreRouteName('post', route.path)),
      ].toSorted((a: string, b: string) => a.localeCompare(b))
    );
    assert.equal(plan.routes.find(r => r.declaration.name === update)?.declaration.action, 'updateSource');
    assert(controllers.apiFigshareVocabularyController.actions.some(a => a === 'updateSource'));
    assert.equal(draftingRoutes.length, 32);
    for (const route of draftingRoutes) {
      const bound = plan.routes.find(r => r.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(bound?.declaration.controller, route.controller);
      assert.equal(bound.declaration.action, route.action);
      const controller = [generationController, generationModelAdminController, generationProfileAdminController].find(
        c => c.name === route.controller
      );
      assert(controller?.actions.some(action => action === route.action));
    }
    for (const route of imageRoutes) {
      const bound = plan.routes.find(r => r.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(bound?.declaration.controller, controllers.brandingAppController.name);
      assert.equal(bound.declaration.action, route.action);
      assert(controllers.brandingAppController.actions.some(action => action === route.action));
    }
    assert.equal(savedGridDeclarations.length, 7);
    for (const route of savedGridDeclarations) {
      const bound = plan.routes.find(r => r.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(bound?.declaration.controller, savedGridController.name);
      assert.equal(bound.declaration.action, route.action);
      assert(savedGridController.actions.some(action => action === route.action));
    }
    for (const route of emailTemplateDeclarations) {
      const bound = plan.routes.find(r => r.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(bound?.declaration.controller, emailTemplateControllerName);
      assert.equal(bound?.declaration.action, route.action);
    }
    for (const route of adminTranslationApiRoutes) {
      const bound = plan.routes.find(r => r.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(bound?.declaration.controller, translationAdminController.name);
      assert.equal(bound.declaration.action, route.action);
      assert(translationAdminController.actions.some(action => action === route.action));
    }
    for (const route of figshareAdminApiRoutes) {
      const bound = plan.routes.find(r => r.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(bound?.declaration.action, route.action);
      assert.equal(bound?.declaration.controller, 'webservice/FigshareAdminController');
      assert.equal(bound?.declaration.csrf, true);
    }
    for (const route of partyImportApiRoutes) {
      const bound = plan.routes.find(r => r.declaration.name === coreRouteName('post', route.path));
      assert.equal(bound?.declaration.action, route.action);
      assert.equal(bound.declaration.controller, partyImportController.name);
      assert(partyImportController.actions.some(action => action === route.action));
    }
    for (const row of rows) {
      assert.equal(row.nativeBinding.count, 1);
      assert.equal(plan.routes.filter(r => r.declaration.name === row.name).length, 1);
      assert.equal(factories.filter(f => f.name === row.controller && f.actions.some(a => a === row.action)).length, 1);
    }
    const remaining = inventory.routes.filter(
      (r: { kind: string; nativeBinding?: object }) => r.kind === 'api' && !r.nativeBinding
    );
    assert.equal(remaining.length, 0);
  });
});
