import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRouteFixture } from '../../helpers/httpRouteFixture';
import { mountQueryReadRoutes, type QueryReadHttpInput } from '../../../src/http/express/queryReads';
import { mountQueryWriteRoutes, type QueryWriteHttpInput } from '../../../src/http/express/queryWrites';
import { GraphqlNamedQueryValidationError } from '../../../src/services/named-query/owned-validation';
import { SavedGridError } from '../../../src/queries/savedGrid';

const base = '/default/portal/api/named-query';
const definition = { name: 'test-query', collectionName: 'record', mongoQuery: {}, queryParams: {}, resultObjectMapping: {} };

describe('Named query creation boundaries and usage', () => {
  let f: Awaited<ReturnType<typeof httpRouteFixture>>;
  let create: sinon.SinonStub, getUsage: sinon.SinonStub, canCreate: sinon.SinonStub;
  beforeEach(async () => {
    create = sinon.stub().resolves();
    canCreate = sinon.stub().returns(true);
    getUsage = sinon.stub();
    const queries = { create, getUsage, list: async () => [{ name: 'query-1' }, { name: 'query-2' }] };
    f = await httpRouteFixture((router, input) => {
      router.use((req, _res, next) => { Object.assign(req, { isAuthenticated: () => true }); next(); });
      mountQueryReadRoutes(router, { ...input, queries,
        explorerSources: async (_scope: unknown, rows: unknown[]) => rows } as unknown as QueryReadHttpInput);
      mountQueryWriteRoutes(router, { ...input, queries, canCreate, audit: sinon.stub().resolves(),
        validationError: GraphqlNamedQueryValidationError, savedGridError: SavedGridError } as unknown as QueryWriteHttpInput);
    });
  });
  afterEach(async () => { await f.close(); });

  for (const name of ['', 'has spaces', 'collections', 'a'.repeat(121), ['valid']]) {
    it(`rejects invalid creation name ${JSON.stringify(name)} before persistence`, async () => {

      const result = await f.request(base, { method: 'POST', body: { ...definition, name } });
      assert.equal(result.status, 400);
      sinon.assert.notCalled(create);
    });
  }
  it('accepts a name at the 120 character boundary', async () => {
    const name = 'a'.repeat(120);
    const result = await f.request(base, { method: 'POST', body: { ...definition, name } });
    assert.equal(result.status, 201);
    assert.equal(result.body.name, name);
    sinon.assert.calledOnce(create);
  });
  it('checks independent destination CREATE on the actual persistence action', async () => {
    canCreate.returns(false);
    const result = await f.request(base, { method: 'POST', body: definition });
    assert.equal(result.status, 403);
    assert.equal(canCreate.firstCall.args[0].id, f.brand.id);
    assert.equal(canCreate.firstCall.args[1], 'portal');
    sinon.assert.notCalled(create);
  });
  it('aggregates brand-scoped usage once for the entire list', async () => {
    const consumer = { type: 'report', name: 'Report', path: '/admin/report/report' };
    getUsage.resolves({ 'query-1': [consumer] });
    const result = await f.request(base);
    assert.equal(result.status, 200);
    sinon.assert.calledOnceWithExactly(getUsage, sinon.match(f.brand));
    assert.deepEqual(result.body.map((row: { usedBy: unknown[] }) => row.usedBy), [[consumer], []]);
  });
  it('keeps unclassified validation details out of client display errors', async () => {
    create.throws(new Error('Invalid private database attribute secret_value'));
    const response = await f.request(base, { method: 'POST', body: definition, headers: { 'x-redbox-api-version': '2.0' } });
    assert.equal(response.status, 500);
    assert.equal(response.body.errors.length, 1);
    assert.equal(response.body.errors[0].detail, 'Definition mutation failed.');
    assert(!response.text.includes('secret_value'));
  });
});
