import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { executeNamedQueryRoute } from '../../src/api-routes/groups/reports';
import { sendNotificationRoute } from '../../src/api-routes/groups/notifications';
import { validateApiRouteRequest } from '../../src/api-routes/validation';
import { buildOpenApiDocument } from '../../src/api-routes/openapi';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountQueryReadRoutes } from '../../src/http/express/queryReads';

describe('Named query and notification parameters through owned HTTP', () => {
  afterEach(() => {
    sinon.restore();
  });
  it('preserves configured query keys through validation and query execution', async () => {
    const query = {
      queryName: 'listRDMPProjectWithEndingDate',
      projectEndDateStart: '2026-10-21',
      projectEndDateDays: '30',
      start: '0',
      rows: '100',
    };
    const config = { queryParams: { projectEndDateStart: {}, projectEndDateDays: {} } };
    const perform = sinon.stub().resolves({ records: [] });
    const f = await httpRouteFixture((router, input) => {
      router.use((req, _res, next) => { Object.defineProperty(req, 'isAuthenticated', { value: () => true }); next(); });
      mountQueryReadRoutes(router, {
        ...input,
        queries: { getNamedQueryConfig: sinon.stub().resolves(config), performNamedQueryFromConfig: perform },
      } as any);
    });
    try {
      const validated = validateApiRouteRequest({ query }, executeNamedQueryRoute);
      assert(validated.valid);
      assert.deepEqual(validated.query, query);
      const response = await f.request('/default/portal/api/report/namedQuery?' + new URLSearchParams(query));
      assert.equal(response.status, 200);
      assert.equal(perform.calledOnce, true);
      assert.deepEqual(perform.firstCall.args.slice(0, 2), [config, query]);
      assert.equal(perform.firstCall.args[2].id, f.brand.id);
      assert.deepEqual(perform.firstCall.args.slice(3, 5), [0, 100]);
      assert.equal(perform.firstCall.args[5].username, f.actor.username);
      assert.equal(perform.firstCall.args[7].brand.id, f.brand.id);
    } finally {
      await f.close();
    }
  });
  it('documents pagination and configured query parameters in OpenAPI', () => {
    const document = buildOpenApiDocument([executeNamedQueryRoute], { title: 'Reports', version: '1.0.0' });
    const operation = document.paths['/{branding}/{portal}/api/report/namedQuery'].get;
    assert.ok(operation && typeof operation === 'object' && 'description' in operation && 'parameters' in operation);
    assert.equal(typeof operation.description, 'string');
    assert.match(String(operation.description), /queryParams/);
    assert(Array.isArray(operation.parameters));
  });
  it('rejects non-string replyTo before delivery', () => {
    assert.equal(
      validateApiRouteRequest(
        { body: { to: 'to@example.com', template: 'test', otherSendOptions: { replyTo: { path: '/etc/passwd' } } } },
        sendNotificationRoute
      ).valid,
      false
    );
  });
});
