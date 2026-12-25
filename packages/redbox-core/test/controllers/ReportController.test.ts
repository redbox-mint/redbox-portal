import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../src/http/express/queryReads';
import { NamedQueryParameterError } from '../../src/queries/namedQueryParameters';
import { NamedQueryConfig, Services, type NamedQueriesInput } from '../../src/queries/NamedQueries';

describe('Report controller named-query errors', () => {
  const message = 'filter must be a valid JSON object';
  it('returns 400 when the webservice cannot parse an object parameter', async () => {
    const f = await httpRouteFixture((router, input) => {
      const service = new Services.NamedQueryService({ log: input.log,
        target: () => ({ scope: { fieldPath: 'metaMetadata.brandId' } }),
      } as unknown as NamedQueriesInput);
      const config = new NamedQueryConfig({ collectionName: 'record',
        queryParams: { filter: { type: 'object', path: 'metadata' } } });
      mountQueryReadRoutes(router, { ...input, queries: {
        getNamedQueryConfig: async () => config,
        performNamedQueryFromConfig: service.performNamedQueryFromConfig.bind(service),
      } } as unknown as QueryReadHttpInput);
    });
    try {
      const query = new URLSearchParams({ queryName: 'report', filter: '{"status":' });
      const response = await f.request('/default/portal/api/report/namedQuery?' + query);
      assert.equal(response.status, 400);
      assert.equal(response.body.message, 'invalid-query-params');
      assert(!response.text.includes(message));
    } finally { await f.close(); }
  });
  for (const [action, path] of [
    ['getResults', 'getReportResults'], ['getCSVResult', 'downloadReportCSV'], ['previewConfig', 'report-config/preview'],
  ] as const) {
    it(`returns 400 when the named query rejects an admin ${action} parameter`, async () => {
      const owner = sinon.stub().rejects(new NamedQueryParameterError(message));
      const f = await httpRouteFixture((router, input) => {
        router.use((req, _res, next) => { Object.assign(req, { isAuthenticated: () => true }); next(); });
        mountQueryReadRoutes(router, { ...input, reports: { [action]: owner } } as unknown as QueryReadHttpInput);
      });
      try {
        const options = action === 'previewConfig' ? { method: 'POST', body: {
          name: 'report', title: 'Report', reportSource: 'database',
        } } : {};
        const response = await f.request('/default/portal/admin/' + path + '?name=report', options);
        assert.equal(owner.callCount, 1);
        assert.equal(response.status, 400);
        assert.equal(response.body.message, message);

        const url = '/default/portal/admin/' + path + '?name=report';
        const v2 = await f.request(url, { ...options, headers: { 'x-redbox-api-version': '2.0' } });
        assert.equal(v2.status, 400);
        assert.deepEqual(v2.body, { errors: [{ detail: message, status: '400' }], meta: {} });

        owner.rejects(new NamedQueryParameterError('PRIVATE backend detail'));
        const masked = await f.request(url, options);
        assert.equal(masked.status, 400);
        assert.equal(masked.body.message, 'invalid-query-params');
        assert(!masked.text.includes('PRIVATE'));

        owner.rejects(Object.assign(new Error('PRIVATE backend detail'), { status: 400, name: 'NamedQueryParameterError' }));
        const unexpected = await f.request(url, options);
        assert.equal(unexpected.status, action === 'previewConfig' ? 500 : 200);
        assert(!unexpected.text.includes('PRIVATE'));
        assert.equal(owner.callCount, 4);
      } finally { await f.close(); }
    });
  }
});
