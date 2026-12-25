import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRouteFixture } from '../../helpers/httpRouteFixture';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../../src/http/express/queryReads';
import { NAMED_QUERY_PREVIEW_LIMITS } from '../../../src/utilities/NamedQueryPreview';

describe('Report assistance HTTP boundary', () => {
  const body = { name: 'report-name', title: 'Report title', reportSource: 'database' };
  let f: Awaited<ReturnType<typeof httpRouteFixture>>;
  let previewConfig: sinon.SinonStub, validateConfig: sinon.SinonStub;
  beforeEach(async () => {
    previewConfig = sinon.stub().resolves({ valid: true, diagnostics: [] });
    validateConfig = sinon.stub().resolves({ valid: false, diagnostics: [{ code: 'INVALID_REPORT', severity: 'error' }] });
    f = await httpRouteFixture((router, input) => {
      router.use((req, _res, next) => { Object.assign(req, { isAuthenticated: () => true }); next(); });
      mountQueryReadRoutes(router, { ...input, reports: { previewConfig, validateConfig } } as unknown as QueryReadHttpInput);
    });
  });
  afterEach(async () => { await f.close(); });
  for (const endpoint of ['api', 'admin']) it(`${endpoint} preview filters do not leak report body properties`, async () => {
    for (const title of ['coral', '']) {
      const result = await f.request('/default/portal/' + endpoint + '/report-config/preview?created_fromDate=2026-01-01&title=' + title,
        { method: 'POST', body });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('cache-control'), 'no-store');
      const [brand, config, parameters, context] = previewConfig.lastCall.args;
      assert.equal(brand.id, f.brand.id);
      assert.deepEqual(config, body);
      assert.equal(context.portal, 'portal');
      assert.equal(context.caller.user.id, f.actor.id);
      assert.equal(parameters.param('title'), title);
      assert.equal(parameters.param('name'), undefined);
      assert.equal(parameters.param('created_fromDate'), '2026-01-01');
    }
  });
  it('keeps completed validation diagnostics available in v1 and v2', async () => {
    for (const version of ['1.0', '2.0']) {
      const result = await f.request('/default/portal/api/report-config/validate',
        { method: 'POST', body, headers: { 'x-redbox-api-version': version } });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('cache-control'), 'no-store');
      const [brand, portal, caller, config] = validateConfig.lastCall.args;
      assert.equal(brand.id, f.brand.id);
      assert.equal(portal, 'portal');
      assert.equal(caller.user.id, f.actor.id);
      assert.deepEqual(config, body);
      assert.equal((version === '2.0' ? result.body.data : result.body).diagnostics[0].code, 'INVALID_REPORT');
    }
  });
  it('bounds HTTP responses before serialization and hides unexpected exception content', async () => {
    const request = () => f.request('/default/portal/api/report-config/preview', { method: 'POST', body });
    previewConfig.resolves({ payload: 'x'.repeat(NAMED_QUERY_PREVIEW_LIMITS.responseBytes) });
    assert.equal((await request()).status, 413);
    previewConfig.rejects(new Error('PRIVATE'));
    const result = await request();
    assert.equal(result.status, 500);
    assert(!result.text.includes('PRIVATE'));
    assert.equal(NAMED_QUERY_PREVIEW_LIMITS.rows, 100);
  });
});
