import assert from 'node:assert/strict';
import { reportingApiRoutes } from '../../src/api-routes/groups/reporting.js';
import { buildCoreApiOpenApiDocument, registerCoreApiRoutes } from '../../src/api-routes/route-registry.js';
import { validateApiRouteRequest } from '../../src/api-routes/validation.js';
import { PathRules } from '../../src/authorization/PathRules.js';
import { auth } from '../../src/config/auth.config.js';
import { apiReportingController } from '../../src/http/controllers/webservice/ReportingController.js';
import { createNativeCsrf } from '../../src/http/fastify/csrf.js';
import { bindNativeRouteSecurity, createNativePolicies, nativePolicyNames } from '../../src/http/fastify/policies.js';
import { apiRouteRegistrations, composeRoutes, createPortalRouter } from '../../src/http/fastify/routes.js';
import { recordQueryReadDeclarations } from '../../src/http/readRoutes.js';
import { ReportingError } from '../../src/reporting/types.js';
import { brand, configuration, principal, role } from './fixtures.js';

const query = { operation: 'count', recordType: 'rdmp' };
const url = '/a/rdmp/api/reporting';

async function fixture() {
  const plan = await composeRoutes(
    apiRouteRegistrations({ declarations: reportingApiRoutes }).map(item => ({
      ...item,
      effectiveCsrf: item.declaration.method === 'post' ? 'apiProtect' : 'none',
    })),
    { policyNames: nativePolicyNames }
  );
  const rules = auth.rules.filter(item => item.path === '/:branding/:portal/api/reporting(/*)');
  assert.deepEqual(rules.map(item => item.role).toSorted(), ['Librarians', 'Researcher']);
  const pathRules = new PathRules(async () =>
    rules.map(rule => ({ ...rule, branding: brand, role: rule.role === 'Researcher' ? role.id : 'librarian' }))
  );
  await pathRules.loadRules();
  const policies = createNativePolicies({
    branding: { getBrand: async () => brand },
    pathRules,
    portals: ['rdmp'],
    defaultUnauthenticatedRole: () => undefined,
    authenticate: async request =>
      request.headers.authorization
        ? {
            id: principal.user.id,
            username: principal.user.username,
            roles: [{ id: role.id, name: role.name, brandId: brand.id }],
          }
        : false,
    emitRequestFailure: async () => {},
  });
  const csrf = createNativeCsrf({
    origins: ['https://example.test'],
    authenticateBearer: async token => token === 'test',
  });
  const calls: unknown[] = [];
  let failure: Error | undefined;
  const controller = apiReportingController.create({
    principal: async (name, id) => {
      calls.push([name, id]);
      return principal;
    },
    reporting: {
      async execute(actor, input, audit) {
        calls.push([actor, input, audit]);
        if (failure) throw failure;
        return { count: 10 };
      },
      async getReportingSchema(actor, input, audit) {
        calls.push([actor, input, audit]);
        return {
          recordType: input.recordType,
          fields: [],
          limits: configuration.limits,
          dateSemantics: 'UTC',
          metadataFormCoverage: [],
        };
      },
    },
  });
  const app = createPortalRouter();
  plan.install(
    app,
    {
      action: target =>
        target.action === 'schema' ? controller.schema.bind(controller) : controller.query.bind(controller),
    },
    bindNativeRouteSecurity(plan, policies, csrf)
  );
  const headers = { authorization: 'Bearer test', 'x-redbox-api-version': '2.0' };
  const post = (payload: object, requestHeaders: Record<string, string> = headers) =>
    app.inject({ method: 'POST', url: url + '/query', headers: requestHeaders, payload });
  return {
    app,
    post,
    headers,
    calls,
    fail: (error: Error) => {
      failure = error;
    },
  };
}

describe('Reporting REST contracts and native routes', function () {
  this.timeout(20000);
  it('registers both routes once and rejects identity or raw query fields in the contract', () => {
    const paths = buildCoreApiOpenApiDocument().paths;
    for (const route of reportingApiRoutes) {
      assert.deepEqual(
        registerCoreApiRoutes().filter(item => item.path === route.path),
        [route]
      );
      assert.deepEqual(
        recordQueryReadDeclarations.filter(item => item.path === route.path),
        [route]
      );
      assert.ok(paths[route.path.replace(/:(\w+)/g, '{$1}')][route.method]);
    }
    for (const body of [
      { ...query, brand: 'other' },
      { ...query, pipeline: [{ $where: 'x' }] },
    ])
      assert.equal(validateApiRouteRequest({ body }, reportingApiRoutes[1]).valid, false);
  });

  it('refreshes the URL brand and authenticated user for each operation and negotiates the API envelope', async () => {
    const { app, post, calls, headers } = await fixture();
    try {
      const response = await post(query);
      assert.equal(response.statusCode, 200, response.body);
      assert.match(String(response.headers['cache-control']), /no-cache/);
      assert.deepEqual(response.json(), { data: { count: 10 }, meta: {} });
      const schema = await app.inject({ url: url + '/schema/rdmp', headers: { authorization: headers.authorization } });
      assert.equal(schema.statusCode, 200, schema.body);
      assert.equal(schema.json().recordType, 'rdmp');
      assert.deepEqual(calls, [
        [brand.name, principal.user.id],
        [principal, query, { channel: 'rest' }],
        [brand.name, principal.user.id],
        [principal, { recordType: 'rdmp' }, { channel: 'rest' }],
      ]);
    } finally {
      await app.close();
    }
  });

  it('applies authentication, CSRF and validation before execution and redacts internal errors', async () => {
    const { app, post, calls, fail, headers } = await fixture();
    try {
      assert.equal((await post(query, {})).statusCode, 401);
      assert.equal((await post(query, { ...headers, origin: 'https://other.test' })).statusCode, 403);
      assert.equal((await post({ ...query, brand: 'other' })).statusCode, 400);
      assert.equal((await post({ ...query, pipeline: [] })).statusCode, 400);
      assert.deepEqual(calls, []);
      for (const [code, status] of [
        ['FORBIDDEN', 403],
        ['NOT_FOUND', 404],
        ['LIMIT_EXCEEDED', 413],
        ['AUTHENTICATION_REQUIRED', 401],
        ['INVALID_QUERY', 400],
      ] as const) {
        fail(new ReportingError(code));
        const response = await post(query);
        assert.equal(response.statusCode, status);
        assert.equal(response.json().errors[0].code, code);
      }
      fail(new Error('private database details'));
      const response = await post(query);
      assert.equal(response.statusCode, 503);
      assert.doesNotMatch(response.body, /database/);
    } finally {
      await app.close();
    }
  });
});
