import { GraphqlNamedQueryValidationError, graphqlDiagnostic } from '../../../src/services/named-query/graphql-validation';
import { NamedQueryUpdateConfirmationError, NamedQueryUpdateConflictError } from '../../../src/services/named-query/update-review';
import { NamedQueryInUseError } from '../../../src/services/named-query/usage';
import { NamedQueryDefinitionError } from '../../../src/services/named-query/definition';
import { SavedGridError } from '../../../src/services/SavedGridService';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { httpRouteFixture } from '../../helpers/httpRouteFixture';
import { mountQueryReadRoutes } from '../../../src/http/express/queryReads';
import { mountQueryWriteRoutes } from '../../../src/http/express/queryWrites';
import { namedQueryTarget } from '../../../src/persistence/reference/NamedQueryExecution';

const base = '/default/portal/api/named-query';
const definition = {
  name: 'new-query',
  collectionName: 'record',
  mongoQuery: {},
  queryParams: {},
  resultObjectMapping: {},
};
describe('Named query Express contracts', () => {
  let f: Awaited<ReturnType<typeof httpRouteFixture>>;
  let queries: Record<string, sinon.SinonStub>;
  let audit: sinon.SinonStub;
  let session: boolean;
  let allowed: boolean;
  beforeEach(async () => {
    audit = sinon.stub().resolves();
    session = true;
    allowed = true;
    queries = {
      getUsage: sinon.stub().resolves({}),
      list: sinon.stub().resolves([
        { ...definition, name: 'query-1' },
        { ...definition, name: 'query-2', collectionName: 'user' },
      ]),
      getNamedQueryConfig: sinon.stub().resolves(null),
      getSupportedCollections: sinon.stub().returns(['record', 'user']),
      create: sinon.stub().resolves({ id: 'new-query' }),
      update: sinon.stub().resolves([{ id: 'updated-query' }]),
      delete: sinon.stub().resolves([{ id: 'deleted-query' }]),
    };
    f = await httpRouteFixture((router, input) => {
      router.use((req, _res, next) => { Object.defineProperty(req, 'isAuthenticated', { value: () => session }); next(); });
      mountQueryReadRoutes(router, { ...input, explorerSources: async (_scope: unknown, definitions: unknown[]) => definitions, queries } as any);
      mountQueryWriteRoutes(router, { ...input, queries, canCreate: () => allowed, audit, validationError: GraphqlNamedQueryValidationError, savedGridError: SavedGridError } as any);
    });
  });
  afterEach(async () => {
    await f?.close();
  });
  it('lists all named queries', async () => {
    const result = await f.request(base);
    assert.equal(result.status, 200);
    assert(queries.list.calledOnce);
    assert.equal(result.body.length, 2);
    assert.equal(result.body[0].name, 'query-1');
    assert.equal(queries.list.firstCall.args[0].id, f.brand.id);
  });
  it('returns supported collections', async () => {
    const result = await f.request(base + '/collections');
    assert.equal(result.status, 200);
    assert(queries.getSupportedCollections.calledOnce);
    assert.deepEqual(result.body, ['record', 'user']);
  });
  it('gets a named query by name', async () => {
    queries.getNamedQueryConfig.resolves({ ...definition, name: 'query-1' });
    const result = await f.request(base + '/query-1');
    assert.equal(result.status, 200);
    assert.equal(result.body.name, 'query-1');
    assert(queries.getNamedQueryConfig.calledOnce);
  });
  it('returns 404 for a missing query', async () => {
    const result = await f.request(base + '/missing-query');
    assert.equal(result.status, 404);
    assert.match(result.body.message, /not found/);
  });
  it('does not route an empty get name to a definition read', async () => {
    const result = await f.request(base + '/');
    assert.equal(result.status, 200);
    assert(queries.list.calledOnce);
    assert(!queries.getNamedQueryConfig.called);
  });
  it('creates a named query', async () => {
    const result = await f.request(base, { method: 'POST', body: definition });
    assert.equal(result.status, 201);
    assert(queries.create.calledOnce);
    assert.equal(result.body.name, 'new-query');
    assert.equal(queries.create.firstCall.args[0].id, f.brand.id);
    assert.equal(queries.create.firstCall.args[1], 'new-query');
  });
  it('returns 400 for a reserved create name', async () => {
    const result = await f.request(base, { method: 'POST', body: { ...definition, name: 'collections' } });
    assert.equal(result.status, 400);
    assert.match(result.body.message, /reserved/);
    assert(!queries.create.called);
  });
  it('returns 400 for a missing create name', async () => {
    const { name: _, ...body } = definition;
    const result = await f.request(base, { method: 'POST', body });
    assert.equal(result.status, 400);
    assert(!queries.create.called);
  });
  it('maps an already existing query to 409', async () => {
    queries.create.rejects(new Error("Named query 'new-query' already exists"));
    assert.equal((await f.request(base, { method: 'POST', body: definition })).status, 409);
  });
  for (const [label, target, method] of [
    ['unscoped create', 'unscopedmodel', 'POST'],
    ['unknown create', 'badmodel', 'POST'],
    ['unscoped update', 'unscopedmodel', 'PUT'],
  ])
    it(`maps ${label} collection validation to 400`, async () => {
      queries[method === 'POST' ? 'create' : 'update'].callsFake(() =>
        namedQueryTarget({ config: {}, log: { warn() {} } }, target)
      );
      const result = await f.request(base + (method === 'PUT' ? '/new-query' : ''), {
        method,
        body: { ...definition, collectionName: target },
      });
      assert.equal(result.status, 400);
      assert(!result.text.includes('p3-r-operations.md'));
    });
  it('updates a named query', async () => {
    const { name: _, ...body } = definition;
    const result = await f.request(base + '/query-1', { method: 'PUT', body });
    assert.equal(result.status, 200);
    assert(queries.update.calledOnce);
    assert.equal(result.body.name, 'query-1');
  });
  it('does not dispatch an update without a route name', async () => {
    assert.equal((await f.request(base + '/', { method: 'PUT', body: {} })).status, 404);
    assert(!queries.update.called);
  });
  it('returns 400 when update changes the name', async () => {
    const result = await f.request(base + '/query-1', { method: 'PUT', body: { ...definition, name: 'query-2' } });
    assert.equal(result.status, 400);
    assert(!queries.update.called);
  });
  it('maps missing update definitions to 404', async () => {
    queries.update.rejects(new Error("Named query 'missing-query' not found"));
    const { name: _, ...body } = definition;
    assert.equal((await f.request(base + '/missing-query', { method: 'PUT', body })).status, 404);
  });
  it('deletes a named query', async () => {
    const result = await f.request(base + '/query-1', { method: 'DELETE' });
    assert.equal(result.status, 200);
    assert(queries.delete.calledOnce);
    assert.equal(result.body.name, 'query-1');
  });
  it('does not dispatch a deletion without a route name', async () => {
    assert.equal((await f.request(base + '/', { method: 'DELETE' })).status, 404);
    assert(!queries.delete.called);
  });
  it('maps missing delete definitions to 404', async () => {
    queries.delete.rejects(new Error("Named query 'missing-query' not found"));
    assert.equal((await f.request(base + '/missing-query', { method: 'DELETE' })).status, 404);
  });

  for (const missing of ['session', 'permission']) {
    it('rejects query creation without ' + missing, async () => {
      session = missing !== 'session';
      allowed = missing !== 'permission';
      const result = await f.request(base, { method: 'POST', body: definition });
      assert.equal(result.status, 403);
      assert.equal(queries.create.callCount, 0);
      assert.equal(queries.delete.callCount, 0);
    });
  }

  for (const version of ['1.0', '2.0']) {
    it('preserves typed update refusals and review metadata for ' + version, async () => {
      const review = { required: true, changes: [], usedBy: [], usageComplete: false as const };
      const diagnostics = [graphqlDiagnostic('invalid-selection', 'graphql', 'x'.repeat(1000))];
      const headers = { 'x-redbox-api-version': version };
      const { name: _, ...body } = definition;
      for (const [error, status, meta] of [
        [new NamedQueryUpdateConfirmationError(review), 409, { review }],
        [new NamedQueryUpdateConflictError(), 409, {}],
        [new GraphqlNamedQueryValidationError(diagnostics), 400, { diagnostics }],
        [new SavedGridError(403, 'forbidden'), 403, {}],
      ] as const) {
        queries.update.rejects(error);
        const result = await f.request(base + '/query-1', { method: 'PUT', body, headers });
        assert.equal(result.status, status);
        if (version === '2.0') {
          assert.deepEqual(result.body.meta, meta);
          assert.equal(result.body.errors[0].code, error.code);
          assert.equal(result.body.errors[0].status, String(status));
        } else {
          assert.equal(result.body.message, error.code);
          assert.equal(result.body.meta, undefined);
        }
        if (error instanceof GraphqlNamedQueryValidationError) {
          const detail = version === '2.0' ? result.body.errors[0].detail : result.body.details;
          assert.equal(detail, 'graphql: ' + 'x'.repeat(512));
        }
      }
      assert.equal(queries.update.callCount, 4);
      assert.equal(queries.delete.callCount, 0);
      assert.equal(audit.callCount, 0);
    });

    it('retains usage metadata and rejects invalid definitions without auditing for ' + version, async () => {
      const headers = { 'x-redbox-api-version': version };
      const consumers = [{ type: 'report' as const, name: 'summary', path: '/summary' }];
      const refusal = new NamedQueryInUseError(consumers);
      queries.delete.rejects(refusal);
      const result = await f.request(base + '/query-1', { method: 'DELETE', headers });
      assert.equal(result.status, 409);
      if (version === '2.0') {
        assert.deepEqual(result.body.meta.usedBy, consumers);
        assert.equal(result.body.errors[0].detail, refusal.message);
      } else {
        assert.equal(result.body.message, refusal.message);
        assert.equal(result.body.meta, undefined);
      }
      const invalid = new NamedQueryDefinitionError('source');
      queries.create.rejects(invalid);
      const bad = await f.request(base, { method: 'POST', body: definition, headers });
      assert.equal(bad.status, 400);
      assert.equal(version === '2.0' ? bad.body.errors[0].detail : bad.body.message, invalid.message);
      const tooLong = await f.request(base, { method: 'POST', body: { ...definition, name: 'x'.repeat(121) }, headers });
      assert.equal(tooLong.status, 400);
      assert.equal(queries.create.callCount, 1);
      assert.equal(audit.callCount, 0);
    });
  }

  it('passes the confirmation and scoped caller only from the verified request', async () => {
    const { name: _, ...body } = definition;
    const headers = { 'X-ReDBox-Named-Query-Confirmation': 'reviewed' };
    queries.update.onFirstCall().rejects(new NamedQueryUpdateConfirmationError({
      required: true, changes: [], usedBy: [], usageComplete: false
    }));
    const refused = await f.request(base + '/query-1', { method: 'PUT', body });
    assert.equal(refused.status, 409);
    assert.equal(audit.callCount, 0);
    const result = await f.request(base + '/query-1', { method: 'PUT', body, headers });
    assert.equal(result.status, 200);
    const args = queries.update.secondCall.args;
    assert.equal(args[3].brand.id, f.brand.id);
    assert.equal(args[3].user.id, f.actor.id);
    assert.equal(args[4], 'reviewed');
    assert.equal(audit.callCount, 1);
    session = false;
    await f.request(base + '/query-1', { method: 'PUT', body, headers });
    assert.equal(queries.update.lastCall.args[3], undefined);
  });
});
