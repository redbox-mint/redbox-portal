import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../src/http/express/queryReads';

describe('ReportController authenticated named queries', () => {
  it('passes the authenticated user to relation-filter execution', async () => {
    const config = { relatedRecordFilters: [{ relationId: 'activities' }] };
    const result = { total: 1, records: [{ title: 'Authorized match' }] };
    const execute = sinon.stub().resolves(result);
    const f = await httpRouteFixture((router, input) => {
      router.use((req, _res, next) => { Object.assign(req, { isAuthenticated: () => true }); next(); });
      mountQueryReadRoutes(router, { ...input, queries: {
        getNamedQueryConfig: async () => config, performNamedQueryFromConfig: execute,
      } } as unknown as QueryReadHttpInput);
    });
    try {
      const response = await f.request('/default/portal/api/report/namedQuery?queryName=related');
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, result);
      assert.equal(execute.callCount, 1);
      const args = execute.firstCall.args;
      assert.equal(args[0], config);
      assert.equal(args[5].id, f.actor.id);
      assert.equal(args[5].username, f.actor.username);
      assert.deepEqual(args[7].user, { ...args[5] });
    } finally { await f.close(); }
  });
});
