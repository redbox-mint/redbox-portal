import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpAuthentication } from '../../src/http/express/authentication';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { HttpIdentity } from '../../src/http/express/identity';
import { bindHttpPolicies, createHttpPolicies, pilotPolicyChain } from '../../src/http/express/policies';
import { mountRecordGraphqlRoutes } from '../../src/http/express/recordGraphql';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

describe('Record GraphQL policy responses on the mounted Express router', () => {
  it('keeps Passport, brand scope, path audit, CSRF and ordinary API refusals independent', async () => {
    const policy = httpPolicyFixture();
    policy.getRulesFromPath.returns([{ role: 'role-1' }]);
    const identity = sinon.createStubInstance(HttpIdentity);
    identity.bearer.resolves(false);
    identity.bearer.withArgs('reader').resolves(policy.actor);
    identity.bearer.withArgs('foreign').resolves({
      ...policy.actor, roles: [{ id: 'role-1', name: 'Researcher', brandId: 'elsewhere' }],
    });
    const authentication = createHttpAuthentication(identity);
    const csrf = createHttpCsrf({
      origins: ['https://portal.example'], authenticateBearer: token => identity.bearer(token),
    });
    const policies = createHttpPolicies({ ...policy.input, authenticate: authentication.authenticate });
    const execute = sinon.stub().resolves({ status: 200, data: { data: { record: null } } });
    const router = express.Router();
    router.use(express.json(), authentication.initialize);
    mountRecordGraphqlRoutes(router, {
      policies, policyConfiguration: portalHttpPolicies(), csrf, pathRules: policy.input.pathRules, graphql: { execute },
    });
    router.post('/:branding/:portal/api/control',
      ...bindHttpPolicies(pilotPolicyChain.map(name => name.toLowerCase()), policies),
      (_req, res) => { res.sendStatus(204); });
    const deniedRouter = express.Router();
    mountRecordGraphqlRoutes(deniedRouter, {
      policies, policyConfiguration: { '*': false }, csrf, pathRules: policy.input.pathRules, graphql: { execute },
    });
    const server = express().use('/context/disabled', deniedRouter).use('/context', router).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const base = 'http://127.0.0.1:' + address.port + '/context/';
      const post = (token?: string, path = 'default/portal/api/graphql', origin = 'https://portal.example') =>
        fetch(base + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-redbox-api-version': '2.0',
            ...(token ? { authorization: 'Bearer ' + token } : {}), origin },
          body: JSON.stringify({ query: '{ record(oid:"one"){oid} }' }),
        });
      async function refusal(response: Response, status: 401 | 403) {
        assert.equal(response.status, status);
        assert.equal(response.headers.get('www-authenticate'), status === 401 ? 'Bearer' : null);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        assert.equal(response.headers.get('vary'), 'Authorization, Cookie, Accept');
        assert.equal(response.headers.get('content-type')?.split(';')[0], 'application/graphql-response+json');
        assert.deepEqual(await response.json(), { errors: [{
          message: status === 401 ? 'Authentication is required.' : 'GraphQL route access is denied.',
          extensions: { code: status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN' },
        }] });
      }
      await refusal(await post('reader', 'disabled/default/portal/api/graphql'), 403);
      assert.equal(identity.bearer.callCount, 0);
      await refusal(await post(), 401);
      await refusal(await post('invalid'), 401);
      await refusal(await post('foreign'), 403);
      assert.equal(policy.canRead.callCount, 0);
      policy.canRead.returns(false);
      await refusal(await post('reader'), 403);
      assert.equal(policy.emitRequestFailure.callCount, 1);
      assert.deepEqual(policy.emitRequestFailure.firstCall.args.slice(1), ['authorization.failure', 'AuthorizationPolicy']);
      policy.canRead.returns(true);
      policy.getRulesFromPath.returns(null);
      await refusal(await post('reader'), 403);
      policy.getRulesFromPath.returns([{ role: 'role-1' }]);
      const blocked = await post('reader', undefined, 'https://foreign.example');
      assert.equal(blocked.status, 403);
      assert.deepEqual(await blocked.json(), { errors: [{ detail: 'Cross-origin request denied' }], meta: {} });
      policy.getBrand.resolves(null);
      const absent = await post('reader', 'missing/portal/api/graphql');
      assert.equal(absent.status, 404);
      assert.equal(await absent.text(), '');
      policy.getBrand.resolves(policy.brand);
      const invalidScope = await post('reader', 'default/unconfigured/api/graphql');
      assert.equal(invalidScope.status, 404);
      assert.equal(await invalidScope.text(), '');
      const ordinary = await post('invalid', 'default/portal/api/control');
      assert.equal(ordinary.status, 401);
      assert.deepEqual(await ordinary.json(), { message: 'Authentication required', details: '' });
      const foreign = await post('foreign', 'default/portal/api/control');
      assert.equal(foreign.status, 403);
      assert.equal(await foreign.text(), '');
      assert.equal(execute.callCount, 0);
      assert.equal(policy.emitRequestFailure.callCount, 1);
      const success = await post('reader');
      assert.equal(success.status, 200);
      assert.deepEqual(await success.json(), { data: { record: null } });
      assert.equal(execute.callCount, 1);
      assert.equal(execute.firstCall.args[0].user.id, policy.actor.id);
      assert.equal(execute.firstCall.args[0].portal, 'portal');
      assert.equal(execute.firstCall.args[0].brand.id, policy.brand.id);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
