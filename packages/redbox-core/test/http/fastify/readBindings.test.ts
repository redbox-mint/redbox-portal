import { reportingApiRoutes } from '../../../src/api-routes/groups/reporting.js';
import { apiReportingController } from '../../../src/http/controllers/webservice/ReportingController.js';
import { recordGraphqlApiRoutes } from '../../../src/api-routes/groups/record-graphql.js';
import { relatedRecordsApiRoutes } from '../../../src/api-routes/groups/related-records.js';
import { apiRecordGraphqlController } from '../../../src/http/controllers/webservice/RecordGraphqlController.js';
import { exportJobRoutes } from '../../../src/api-routes/groups/export.js';
import { sourceDirectory } from '../../support/source-paths.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  editorReadRoutes,
  pdfStatusRoute,
  recordQueryReadDeclarations,
  recordReadRoutes,
  queryReadRoutes,
} from '../../../src/http/readRoutes.js';
import * as controllers from '../../../src/http/controllers/ReadControllers.js';
import { apiRouteRegistrations, composeRoutes, coreRouteName } from '../../../src/http/fastify/routes.js';
import { coreRoutePrecedence } from '../../../src/http/fastify/precedence.js';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies.js';
import { nativePolicyNames } from '../../../src/http/fastify/policies.js';

describe('FM-024 production read scope and bindings', () => {
  it('binds the 45 inventory declarations and additional harvest reads once, excludes the pilot, and preserves ALL/HEAD and request metadata', async () => {
    const inventory = JSON.parse(
      readFileSync(
        path.resolve(
          sourceDirectory(import.meta.dirname),
          '../../../../../support/specs/fastify-migration/evidence/FM-002.inventory.json'
        ),
        'utf8'
      )
    );
    const rows = inventory.routes.filter(
      (row: { ownerTask: string; controller: string; action: string }) =>
        row.ownerTask === 'FM-024' && !(row.controller === 'webservice/RecordController' && row.action === 'getMeta')
    );
    assert.equal(rows.length, 45);
    const additions = [
      { path: '/:branding/:portal/api/harvest-runs/summary', action: 'getStatistics' },
      { path: '/:branding/:portal/api/harvest-runs/:id/chunks', action: 'listRunChunks' },
    ];
    const native = [
      pdfStatusRoute,
      ...reportingApiRoutes,
      ...recordGraphqlApiRoutes,
      ...relatedRecordsApiRoutes,
      ...editorReadRoutes,
    ];
    assert.equal(
      recordQueryReadDeclarations.length,
      rows.length + additions.length + exportJobRoutes.length + native.length
    );
    assert.equal(recordReadRoutes.length, 21 + recordGraphqlApiRoutes.length + relatedRecordsApiRoutes.length);
    assert.equal(queryReadRoutes.length, 25 + additions.length);
    const registrations = apiRouteRegistrations({
        declarations: recordQueryReadDeclarations,
        configuration: portalHttpPolicies(),
        provider: 'core',
      }),
      selected = new Set(registrations.map(item => item.declaration.name));
    const plan = await composeRoutes(registrations, {
      policyNames: nativePolicyNames,
      rootContext: '/portal',
      legacyOrder: true,
      precedence: coreRoutePrecedence.filter(item => selected.has(item.winner) && selected.has(item.over)),
    });
    const factories = [apiReportingController, apiRecordGraphqlController, ...Object.values(controllers)].filter(
      value => typeof value === 'object' && 'actions' in value
    );
    assert.deepEqual(
      [...selected].toSorted((a: string, b: string) => a.localeCompare(b)),
      [
        ...rows.map((row: { name: string }) => row.name),
        ...additions.map(row => coreRouteName('get', row.path)),
        ...native.map(route => coreRouteName(route.method, route.path)),
        ...exportJobRoutes.map(job => coreRouteName(job.method, job.path)),
      ].toSorted((a: string, b: string) => a.localeCompare(b))
    );
    for (const route of native) {
      const matches = plan.routes.filter(item => item.declaration.name === coreRouteName(route.method, route.path));
      assert.equal(matches.length, 1, route.path);
      assert.equal(matches[0].declaration.action, route.action);
      assert.equal(
        factories.filter(item => item.name === route.controller && item.actions.some(action => action === route.action))
          .length,
        1,
        route.path
      );
    }
    for (const job of exportJobRoutes) {
      const matches = plan.routes.filter(item => item.declaration.name === coreRouteName(job.method, job.path));
      assert.equal(matches.length, 1);
      assert.equal(matches[0].declaration.controller, controllers.exportReadController.name);
      assert.equal(matches[0].declaration.action, job.action);
      assert(controllers.exportReadController.actions.some(candidate => candidate === job.action));
      assert.deepEqual(matches[0].effectivePolicies, [
        'nocache',
        'brandingandportal',
        'iswebserviceauthenticated',
        'brandactor',
        'checkauth',
      ]);
      assert.equal(Boolean(matches[0].declaration.csrf), job.method !== 'get');
    }
    for (const { path, action } of additions) {
      const matches = plan.routes.filter(item => item.declaration.name === coreRouteName('get', path));
      assert.equal(matches.length, 1);
      assert.equal(matches[0].declaration.controller, controllers.apiHarvestRunReadController.name);
      assert.equal(matches[0].declaration.action, action);
      assert(controllers.apiHarvestRunReadController.actions.some(candidate => candidate === action));
    }
    for (const row of rows) {
      assert.equal(row.nativeBinding.count, 1);
      assert.equal(row.nativeBinding.migratedBy, 'FM-024');
      const binding = plan.routes.filter(item => item.declaration.name === row.name);
      assert.equal(binding.length, 1);
      const factory = factories.filter(
        item => item.name === row.controller && item.actions.some(action => action === row.action)
      );
      assert.equal(factory.length, 1, row.path);
      assert.equal(binding[0].declaration.action, row.action);
    }
    for (const route of recordQueryReadDeclarations) {
      const binding = plan.routes.find(item => item.declaration.name === coreRouteName(route.method, route.path))!;
      if (route.method !== 'all') assert.strictEqual(binding.declaration.api, route);
      else assert.equal(binding.declaration.method, 'all');
    }
    assert(
      !recordQueryReadDeclarations.some(
        route => route.controller === 'webservice/RecordController' && route.action === 'getMeta'
      )
    );
    assert(controllers.apiRecordReadController.actions.includes('getMeta'));
    assert(controllers.apiRecordReadController.actions.includes('updateMeta'));
    assert(controllers.recordReadController.actions.includes('getForm'));
  });
});
