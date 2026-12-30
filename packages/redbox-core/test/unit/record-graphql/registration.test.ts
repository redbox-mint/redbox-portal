import assert from 'node:assert/strict';
import { registerCoreApiRoutes } from '../../../src/api-routes/route-registry.js';
import { recordGraphqlApiRoutes } from '../../../src/api-routes/groups/record-graphql.js';
import { PathRules, type PathRule } from '../../../src/authorization/PathRules.js';
import { auth } from '../../../src/config/auth.config.js';
import { recordGraphql } from '../../../src/config/recordGraphql.config.js';
import { apiRecordGraphqlController } from '../../../src/http/controllers/webservice/RecordGraphqlController.js';
import { createNativeCsrf } from '../../../src/http/fastify/csrf.js';
import {
  bindNativeRouteSecurity,
  createNativePolicies,
  nativePolicyNames,
} from '../../../src/http/fastify/policies.js';
import { apiRouteRegistrations, composeRoutes, createPortalRouter } from '../../../src/http/fastify/routes.js';
import { recordQueryReadDeclarations } from '../../../src/http/readRoutes.js';
import { RecordContractContributorRegistry } from '../../../src/record-contract/index.js';
import { Services } from '../../../src/services/RecordGraphqlService.js';
import { gridCaller, gridRecord } from '../../fixtures/record-grid.fixtures.js';

describe('Record GraphQL native route', () => {
  it('registers one authenticated POST with a default Admin read rule and no default execution', () => {
    const [route] = recordGraphqlApiRoutes;
    assert.equal(route.method, 'post');
    assert.equal(route.path, '/:branding/:portal/api/graphql');
    assert.equal(route.controller, apiRecordGraphqlController.name);
    assert.deepEqual(
      registerCoreApiRoutes().filter(item => item.path === route.path),
      [route]
    );
    assert.deepEqual(
      recordQueryReadDeclarations.filter(item => item.path === route.path),
      [route]
    );
    assert.deepEqual(
      auth.rules.filter(item => item.path === route.path),
      [{ path: route.path, role: 'Admin', can_read: true }]
    );
    assert.equal(recordGraphql.enabled, false);
  });

  it('requires a matching path rule and a brand-scoped actor, then validates before Yoga execution', async () => {
    const brand = gridCaller.brand;
    const rootContext = '/portal';
    const plan = await composeRoutes(
      apiRouteRegistrations({ declarations: recordGraphqlApiRoutes }).map(route => ({
        ...route,
        effectiveCsrf: 'apiProtect',
      })),
      { policyNames: nativePolicyNames, rootContext }
    );
    const rules: PathRule[] = [];
    const pathRules = new PathRules(async () => rules);
    await pathRules.loadRules();
    const policies = createNativePolicies({
      branding: { getBrand: async () => brand },
      pathRules,
      rootContext,
      portals: ['rdmp'],
      defaultUnauthenticatedRole: () => undefined,
      authenticate: async request =>
        request.headers.authorization
          ? {
              id: 'viewer-id',
              username: 'viewer',
              roles: [
                { id: 'admin', name: 'Admin', brandId: brand.id },
                { id: 'other', name: 'Researcher', brandId: 'other-brand' },
              ],
            }
          : false,
      emitRequestFailure: async () => {},
    });
    const csrf = createNativeCsrf({
      origins: ['https://example.test'],
      authenticateBearer: async token => token === 'test',
    });
    const registry = new RecordContractContributorRegistry([]);
    let enabled = false;
    let reads = 0;
    const service = new Services.RecordGraphql({
      getConfig: () => ({ ...recordGraphql, enabled }),
      getCandidates: async () => [],
      getContributorRegistry: () => registry,
      getContributorRegistrationIssues: () => [],
      getReusableDefinitions: () => ({}),
      getRecord: async oid => {
        reads++;
        return gridRecord(oid);
      },
      hasViewAccess: caller => {
        assert.equal(caller.portal, 'rdmp');
        assert.equal(caller.brand.id, brand.id);
        assert.equal(caller.user.username, 'viewer');
        assert.equal(caller.roles.length, 1);
        assert.equal(Reflect.get(caller.roles[0], 'id'), 'admin');
        return true;
      },
      getGridEnvironment: async () => {
        throw new Error('Unexpected collection read');
      },
    });
    const controller = apiRecordGraphqlController.create(service);
    const server = createPortalRouter();
    plan.install(
      server,
      { action: () => controller.execute.bind(controller) },
      bindNativeRouteSecurity(plan, policies, csrf)
    );
    const url = '/portal/default/rdmp/api/graphql';
    const query = { query: '{ record(oid: "one") { oid } }' };
    const post = (payload: object, authenticated = true) =>
      server.inject({
        method: 'POST',
        url,
        payload,
        headers: authenticated ? { authorization: 'Bearer test' } : {},
      });
    try {
      const unauthenticated = await post(query, false);
      assert.equal(unauthenticated.statusCode, 401);
      assert.equal(unauthenticated.json().errors[0].extensions.code, 'UNAUTHENTICATED');
      const denied = await post(query);
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.json().errors[0].extensions.code, 'FORBIDDEN');
      rules.push({ path: recordGraphqlApiRoutes[0].path, branding: brand, role: 'other', can_read: true });
      await pathRules.loadRules();
      assert.equal((await post(query)).statusCode, 403);
      rules.push({ ...rules[0], role: 'admin' });
      await pathRules.loadRules();
      const invalid = await post({ ...query, unexpected: true });
      assert.equal(invalid.statusCode, 400);
      assert.equal(invalid.json().errors[0].extensions.code, 'INVALID_REQUEST');
      const disabled = await post(query);
      assert.equal(disabled.statusCode, 503);
      assert.equal(disabled.json().errors[0].extensions.code, 'GRAPHQL_DISABLED');
      assert.equal(reads, 0);
      enabled = true;
      const allowed = await post(query);
      assert.equal(allowed.statusCode, 200);
      assert.deepEqual(allowed.json(), { data: { record: { oid: 'one' } } });
      assert.equal(reads, 1);
      for (const result of [unauthenticated, denied, invalid, disabled, allowed]) {
        assert.match(String(result.headers['content-type']), /^application\/graphql-response\+json/);
        assert.equal(result.headers['cache-control'], 'private, no-store');
        assert.equal(result.headers.vary, 'Authorization, Cookie, Accept');
      }
    } finally {
      await server.close();
    }
  });
});
