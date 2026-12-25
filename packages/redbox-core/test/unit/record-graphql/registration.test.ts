import assert from 'node:assert/strict';
import { registerCoreApiRoutes } from '../../../src/api-routes';
import { buildContractApiPolicies } from '../../../src/config/policies.config';
import { recordGraphql } from '../../../src/config/recordGraphql.config';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { resolveEffectivePolicies } from '../../../src/http/express/policies';
import { ownedHttpDeclarations } from '../../../src/http/express/apiManifest';
import { recordGraphqlRoutes } from '../../../src/http/express/recordGraphql';
import { Services } from '../../../src/record-graphql/RecordGraphql';

describe('GraphQL registration', () => {
  it('registers one authenticated POST action with explicit route authorization', () => {
    const routes = registerCoreApiRoutes().filter(route => route.controller === 'webservice/RecordGraphqlController');
    assert.equal(routes.length, 1);
    assert.equal(routes[0].method, 'post');
    assert.equal(routes[0].path, '/:branding/:portal/api/graphql');
    assert.deepEqual(routes[0].security, [{ bearerAuth: [] }]);
    const policies = buildContractApiPolicies(routes)['webservice/RecordGraphqlController'];
    assert.ok(typeof policies === 'object' && !Array.isArray(policies));
    assert.deepEqual(policies.execute, [
      'noCache',
      'brandingAndPortal',
      'checkBrandingValid',
      'setLang',
      'prepWs',
      'i18nLanguages',
      'menuResolver',
      'isWebServiceAuthenticated',
      'checkRecordGraphqlAuth',
      'contentSecurityPolicy',
      'validateApiContractRequest',
    ]);
    assert.deepEqual(recordGraphqlRoutes, routes);
    assert.deepEqual(ownedHttpDeclarations.filter(route => route.path === routes[0].path), routes);
    assert.equal(recordGraphqlRoutes[0].action, 'execute');
    assert.deepEqual(resolveEffectivePolicies(recordGraphqlRoutes[0], portalHttpPolicies()), [
      'nocache', 'brandingandportal', 'iswebserviceauthenticated', 'brandactor', 'checkauth',
    ]);
    assert.equal(typeof Services.RecordGraphql.prototype.execute, 'function');
    assert.equal(recordGraphql.enabled, false);
  });
});
