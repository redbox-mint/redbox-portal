import assert from 'node:assert/strict';
import type { ResolvedPortalInstallation } from '../../../src/application/portal/installation';
import { deliverDynamicAsset } from '../../../src/pages/dynamicAssets';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { PageArtifacts } from '../../../src/pages/Artifacts';
import { Services as Templates } from '../../../src/pages/Templates';
import { HttpFailure } from '../../../src/http/fastify/errorBoundary';
const audit = require('../../../../../support/specs/fastify-migration/evidence/reconcile-FM-031.cjs') as {
  offlineApplication(): Promise<{ portal: { installation: ResolvedPortalInstallation }; close(): Promise<void> }>;
  reconcile(installation: ResolvedPortalInstallation, runtime?: unknown): { assetCounts: unknown; counts: unknown };
};
describe('FM-031 complete production asset bindings', function () {
  this.timeout(120000);
  let fixture: Awaited<ReturnType<typeof audit.offlineApplication>>;
  before(async () => {
    fixture = await audit.offlineApplication();
  });
  after(async () => {
    await fixture?.close();
  });
  it('closes all 15 asset entries and the contained static boundary', () => {
    const report = audit.reconcile(fixture.portal.installation);
    assert.deepEqual(report.counts, {
      browserAndIntegration: 220, migrated: 202, intentionalOverrides: 0, expressOnly: 0, later: 18,
    });
    assert.deepEqual(report.assetCounts, {
      declarations: 15,
      migrated: 15,
      staticBoundaries: 1,
      laterAssetEntries: 0,
    });
  });
  for (const [controller, action] of [
    ['SavedGridController', 'schema'],
    ['EmailTemplateAdminController', 'previewFrame'],
  ] as const)
    it('rejects missing pre-static ownership for ' + controller + '.' + action, () => {
      const installation = fixture.portal.installation;
      const { ownership } = installation;
      const declarations = ownership.declarations.filter(({ route }) =>
        route.controller !== controller || route.action !== action);
      assert.equal(declarations.length, ownership.declarations.length - 1);
      assert.throws(() => audit.reconcile({ ...installation, ownership: { ...ownership, declarations } }),
        /Missing pre-static declaration/);
    });
  it('rejects changes to branded font exclusions and the literal woff2 suffix', () => {
    const installation = fixture.portal.installation;
    const { routePlan } = installation;
    const target = routePlan.bindings.find(binding => binding.method === 'HEAD' &&
      binding.route.declaration.path === '/fonts/branding/:branding/:sha256.woff2');
    assert(target);
    for (const token of ['[dD][aA][sS][hH]', '[vV][oO][cC][aA][bB]', '\\.[wW][oO][fF][fF]2']) {
      assert(target.path.url.includes(token), token);
      const bindings = routePlan.bindings.map(binding => binding === target
        ? { ...binding, path: { ...binding.path, url: binding.path.url.replace(token, '') } } : binding);
      assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...routePlan, bindings } }),
        /Browser path alias drift/);
    }
  });
  for (const path of ['/', '/:branding/:portal/dynamicAsset/formCompiledItems/:recordType{/:oid}'])
    it('rejects a duplicated binding in place of the second GET alias for ' + path, () => {
      const installation = fixture.portal.installation;
      const { routePlan } = installation;
      const aliases = routePlan.bindings.filter(binding =>
        binding.method === 'GET' && binding.route.declaration.path === path);
      assert.equal(aliases.length, 2);
      const [first, second] = aliases;
      assert(first && second && first.path.url !== second.path.url);
      const bindings = routePlan.bindings.map(binding => binding === second ? first : binding);
      assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...routePlan, bindings } }),
        /Browser path alias drift/);
    });
  for (const field of ['missing', 'policy', 'csrf', 'action'])
    it('rejects asset ' + field + ' drift', () => {
      const installation = fixture.portal.installation;
      const routes = installation.routePlan.routes.flatMap(route => {
        if (route.declaration.path !== '/:branding/:portal/dynamicAsset/formCompiledItems/:recordType{/:oid}')
          return [route];
        return field === 'missing'
          ? []
          : [
              {
                ...route,
                ...(field === 'policy'
                  ? { effectivePolicies: [] }
                  : field === 'csrf'
                    ? { effectiveCsrf: 'protect' }
                    : { declaration: { ...route.declaration, action: 'get' } }),
              },
            ];
      });
      assert.throws(() => audit.reconcile({ ...installation, routePlan: { ...installation.routePlan, routes } }));
    });
});
describe('FM-031 shared generated asset failures', () => {
  for (const status of [400, 403, 404])
    it('preserves typed ' + status + ' from form selection', async () => {
      const error = new HttpFailure(status);
      const unexpected = (): never => { throw new Error('Unexpected asset service or response'); };
      await assert.rejects(
        () =>
          deliverDynamicAsset(
            {
              context: {
                brand: { id: 'brand', name: 'default' },
                portal: 'rdmp',
                actor: { id: 'actor', username: 'actor', roles: [] },
              },
              params: { oid: 'record' },
              query: {},
              session: {},
            },
            {
              set: unexpected, removeHeader: unexpected, status: unexpected, contentType: unexpected,
              type: unexpected, send: unexpected, json: unexpected, end: unexpected,
            },
            {
              artifacts: new PageArtifacts([__dirname], [__dirname]),
              config: {},
              defaultBrand: 'default',
              defaultPortal: 'rdmp',
              forms: { getFormByStartingWorkflowStep: unexpected, getForm: unexpected, extractRawTemplates: unexpected },
              dashboards: { extractDashboardTemplates: unexpected, extractDashboardViewTemplates: unexpected },
              reports: { extractReportTemplates: unexpected },
              templates: new Templates.Template(nothingLogger),
              canCreate: unexpected,
              loadRecord: async () => {
                throw error;
              },
            },
            'getFormCompiledItems'
          ),
        value => value === error
      );
    });
});
