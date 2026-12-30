import assert from 'node:assert/strict';
import sinon from 'sinon';
import { createNamedQueryRoute, namedQueryEditorRoutes } from '../../../src/api-routes/groups/named-query.js';
import { recordGraphqlApiRoutes } from '../../../src/api-routes/groups/record-graphql.js';
import { HttpIdentity } from '../../../src/authentication/HttpIdentity.js';
import { session, wire, type Fixture, type Wire } from './mutationDifferentialSupport.js';
import { withoutSideEffects } from './noSideEffects.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';

const json = { Origin: referenceOrigin, 'Content-Type': 'application/json' };
const query = JSON.stringify({ query: '{ record(oid: "reference-record") { oid } }' });
const definition = {
  name: 'review-policy',
  collectionName: 'record',
  mongoQuery: {},
  queryParams: {},
  resultObjectMapping: {},
  expandRelations: false,
};

function assertGraphql(response: Wire, status: number) {
  assert.equal(response.status, status, response.text);
  assert.match(String(response.headers['content-type']), /^application\/graphql-response\+json\b/);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.headers.vary, 'Authorization, Cookie, Accept');
  assert.deepEqual(
    JSON.parse(response.text),
    status === 200
      ? { data: { record: { oid: 'reference-record' } } }
      : {
          errors: [
            status === 401
              ? { message: 'Authentication is required.', extensions: { code: 'UNAUTHENTICATED' } }
              : { message: 'GraphQL route access is denied.', extensions: { code: 'FORBIDDEN' } },
          ],
        }
  );
}

function assertEditorError(response: Wire, version: string, status: number, code: string) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(
    JSON.parse(response.text),
    version === '2.0' ? { errors: [{ code, detail: code }], meta: {} } : { message: code, details: '' }
  );
}

describe('Production query authorization', function () {
  this.timeout(120000);
  const sandbox = sinon.createSandbox();
  let f: Fixture;
  let login: Awaited<ReturnType<typeof session>>;
  let api: string;

  before(async () => {
    f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: [
        ...recordGraphqlApiRoutes,
        createNamedQueryRoute,
        ...namedQueryEditorRoutes.filter(route => ['reviewUpdate', 'describeFields'].includes(route.action)),
      ],
      configuration: { recordGraphql: { enabled: true, cursorSecret: 'query-policy-fixture-cursor-secret-0001' } },
    });
    login = await session(f);
    api = f.url + '/default/rdmp/api/';
    const saved = await wire(api + 'named-query', 'POST', { ...json, ...login }, JSON.stringify(definition));
    assert.equal(saved.status, 201, saved.text);
  });
  afterEach(() => sandbox.restore());
  after(async () => f?.close());

  const graphql = (headers: Record<string, string>) => wire(api + 'graphql', 'POST', { ...json, ...headers }, query);

  it('challenges an anonymous GraphQL request', async () => {
    const result = await withoutSideEffects(f, () => graphql({}));
    assertGraphql(result, 401);
    assert.equal(result.headers['www-authenticate'], 'Bearer');
  });

  it('rejects a GraphQL actor with only a foreign brand role before path lookup', async () => {
    const lookup = sandbox.spy(f.data.reference.pathRules, 'getRulesFromPath');
    const result = await withoutSideEffects(f, () => graphql({ Authorization: 'Bearer foreign-token' }));
    assertGraphql(result, 403);
    sinon.assert.notCalled(lookup);
  });

  it('rejects a GraphQL actor with an empty username or a non-string role ID before path lookup', async () => {
    const lookup = sandbox.spy(f.data.reference.pathRules, 'getRulesFromPath');
    const resolve = HttpIdentity.prototype.session;
    const identity = sandbox.stub(HttpIdentity.prototype, 'session');
    for (const missingName of [true, false]) {
      identity.callsFake(async function (this: HttpIdentity, id) {
        const actor = await resolve.call(this, id);
        assert(actor && actor.username && actor.roles.length);
        if (missingName) return { ...actor, username: '' };
        // Simulate an identity provider violating the runtime role contract.
        return { ...actor, roles: [{ ...actor.roles[0], id: 42 as unknown as string }] };
      });
      const result = await withoutSideEffects(f, () => graphql(login));
      assertGraphql(result, 401);
      assert.equal(result.headers['www-authenticate'], undefined);
    }
    sinon.assert.notCalled(lookup);
  });

  it('allows the GraphQL record read only for a matching path rule and role', async () => {
    const rules = f.data.reference.pathRules;
    const read = sandbox.spy(rules, 'canRead');
    assertGraphql(await graphql(login), 200);
    assert.equal(read.lastCall.returnValue, true);

    const denied = await withoutSideEffects(f, () => graphql({ Authorization: 'Bearer reader-token' }));
    assertGraphql(denied, 403);
    assert.equal(read.lastCall.returnValue, false);

    read.resetHistory();
    sandbox.stub(rules, 'getRulesFromPath').returns(null);
    assertGraphql(await withoutSideEffects(f, () => graphql(login)), 403);
    sinon.assert.notCalled(read);
  });

  for (const version of ['1.0', '2.0']) {
    const headers = () => ({ ...json, ...login, 'X-ReDBox-Api-Version': version });
    it(`refuses review without a query provider in API ${version}`, async () => {
      const review = () =>
        wire(
          api + 'named-query/' + definition.name + '/review-update',
          'POST',
          headers(),
          JSON.stringify({ definition })
        );
      const allowed = await review();
      assert.equal(allowed.status, 200, allowed.text);
      const body = JSON.parse(allowed.text);
      assert.equal((version === '2.0' ? body.data : body).required, false);
      // The production controller borrows the optional review provider lazily.
      const provider = sandbox.stub(f.data.reference.queries, 'get');
      assertEditorError(await withoutSideEffects(f, review), version, 403, 'FORBIDDEN');
      sinon.assert.called(provider);
    });

    it(`distinguishes forbidden field guidance from an unknown stage in API ${version}`, async () => {
      const fields = (stage: string) =>
        wire(
          api + 'named-query/editor/fields?collectionName=record&recordType=dataRecord&stage=' + stage,
          'GET',
          headers()
        );
      const access = sandbox.stub(f.data.records.get(), 'hasCreateAccess').resolves(false);
      const denied = await withoutSideEffects(f, () => fields('draft'));
      assertEditorError(denied, version, 403, 'FORBIDDEN');
      sinon.assert.calledOnce(access);
      assert.deepEqual(access.firstCall.args.slice(3, 5), ['dataRecord', 'draft']);
      const invalid = await withoutSideEffects(f, () => fields('unknown'));
      assertEditorError(invalid, version, 400, 'INVALID_SCHEMA_TARGET');
      sinon.assert.calledOnce(access);
    });
  }
});
