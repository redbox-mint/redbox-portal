import assert from 'node:assert/strict';
import path from 'node:path';
import type { ResolvedPortalInstallation } from '../../../src/application/portal/installation';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes';
import { buildCoreApiBlueprint, buildCoreApiOpenApiDocument } from '../../../src/api-routes/route-registry';

const audit: Audit = require(
  path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence/reconcile-FM-028.cjs')
);
interface Audit {
  offlineApplication(declarations?: typeof referenceReadDeclarations): Promise<{
    portal: { installation: ResolvedPortalInstallation };
    close(): Promise<void>;
  }>;
  reconcile(
    installation: ResolvedPortalInstallation,
    document?: ReturnType<typeof buildCoreApiOpenApiDocument>,
    blueprint?: string
  ): {
    composition: { declarations: number };
    counts: { api: number; migrated: number; intentionalOverrides: number; later: number };
  };
}

describe('FM-028 complete declaration/runtime/documentation reconciliation', function () {
  this.timeout(120000);
  let fixture: Awaited<ReturnType<typeof audit.offlineApplication>>;
  before(async () => {
    fixture = await audit.offlineApplication();
  });
  after(async () => {
    await fixture?.close();
  });
  it('resolves every migrated API once with the same executable contract and generated documentation', () => {
    const report = audit.reconcile(fixture.portal.installation);
    assert.equal(report.composition.declarations, 335);
    assert.deepEqual(report.counts, {
      api: 230,
      migrated: 224,
      intentionalOverrides: 0,
      later: 6,
    });
  });
  it('rejects a missing runtime API instead of silently reclassifying it', () => {
    const installation = fixture.portal.installation;
    const graphql = installation.routePlan.routes.find(route =>
      route.declaration.controller === 'webservice/RecordGraphqlController' && route.declaration.action === 'execute');
    assert(graphql);
    assert.throws(
      () =>
        audit.reconcile({
          ...installation,
          routePlan: {
            ...installation.routePlan,
            routes: installation.routePlan.routes.filter(
              route => route !== graphql
            ),
          },
        }),
      /API must resolve exactly once/
    );
  });
  it('rejects missing and altered generated operations', () => {
    const document = buildCoreApiOpenApiDocument();
    const operationPath = '/{branding}/{portal}/api/recordtypes';
    delete document.paths[operationPath].get;
    assert.throws(() => audit.reconcile(fixture.portal.installation, document), /230/);
    document.paths[operationPath].get = { summary: 'wrong operation' };
    assert.throws(() => audit.reconcile(fixture.portal.installation, document), /metadata drift/);
  });
  it('rejects a missing party factory binding and altered GraphQL documentation', () => {
    const installation = fixture.portal.installation;
    const bindings = installation.bindings.filter(binding => binding.factory.name !== 'PartyImportController');
    assert.equal(bindings.length, installation.bindings.length - 1);
    assert.throws(() => audit.reconcile({ ...installation, bindings }), assert.AssertionError);
    const blueprint = buildCoreApiBlueprint();
    const changed = blueprint.replace('POST /{branding}/{portal}/api/graphql', 'GET /{branding}/{portal}/api/graphql');
    assert.notEqual(changed, blueprint);
    assert.throws(() => audit.reconcile(installation, undefined, changed), /Blueprint metadata drift/);
  });
  it('constructs no unused metadata pilot when only reference controllers are selected', async () => {
    const selected = await audit.offlineApplication(referenceReadDeclarations);
    try {
      assert(
        !selected.portal.installation.controllerPlan.controllers.some(
          controller => controller.declaration.name === 'webservice/RecordController'
        )
      );
    } finally {
      await selected.close();
    }
  });
});
