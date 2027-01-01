import assert from 'node:assert/strict';
import type { PortalApplicationContext } from '../../src/application/portal/application.js';
import { mcpRoutes, portalMcpEnabled } from '../../src/application/portal/mcp.js';
import { loadPortalConfiguration } from '../../src/configuration/portal.js';
import { apiRouteRegistrations, composeRoutes } from '../../src/http/fastify/routes.js';
import { nativePolicyNames } from '../../src/http/fastify/policies.js';

describe('MCP portal integration', function () {
  this.timeout(20000);
  it('requires the deployment switch even when an extension requests MCP', async () => {
    for (const value of [undefined, 'invalid', 'false', ' True ']) {
      const config = await loadPortalConfiguration({
        env: { REDBOX_SESSION_SECRET: 'test-session-configuration-secret-32-characters', REDBOX_MCP_ENABLED: value },
        extensions: { providers: [{ name: 'fixture', declaration: { config: { mcp: { enabled: true } } } }] },
      });
      assert.equal(config.mcp.enabled, value === ' True ');
      assert.equal(config.brandingConfigurationDefaults.mcp?.enabled, false);
    }
  });

  it('requires an existing brand and an exact per-brand opt-in on every lookup', () => {
    const mcp = { brand: 'alpha', enabled: true };
    const config = { mcp: { enabled: true } };
    let reads = 0;
    const portal = {
      config,
      data: {
        reference: {
          branding: {
            get: () => ({ getBrand: (name: string) => (['alpha', 'beta'].includes(name) ? { name } : undefined) }),
          },
          appConfigs: {
            get: () => ({
              getAppConfigurationForBrand: () => {
                reads++;
                return { mcp };
              },
            }),
          },
        },
      },
    } as unknown as PortalApplicationContext;
    for (const name of ['missing', '../alpha', 'alpha/beta', '']) assert.equal(portalMcpEnabled(portal, name), false);
    assert.equal(reads, 0);
    assert.equal(portalMcpEnabled(portal, 'alpha'), true);
    assert.equal(portalMcpEnabled(portal, 'beta'), false);
    mcp.enabled = false;
    assert.equal(portalMcpEnabled(portal, 'alpha'), false);
    mcp.enabled = true;
    config.mcp.enabled = false;
    assert.equal(portalMcpEnabled(portal, 'alpha'), false);
  });

  it('keeps OAuth discovery and protocol routes separate from the browser session chain', async () => {
    const plan = await composeRoutes(apiRouteRegistrations({ declarations: mcpRoutes }), {
      policyNames: nativePolicyNames,
    });
    assert.deepEqual(
      plan.routes.map(route => route.declaration.path),
      ['/:branding/mcp', '/.well-known/oauth-protected-resource/:branding/mcp', '/:branding/:portal/admin/mcp/status']
    );
    for (const route of plan.routes.slice(0, 2)) {
      assert.deepEqual(route.effectivePolicies, []);
      assert.equal(route.declaration.csrf, false);
      assert.ok(plan.bindings.some(binding => binding.route === route && binding.method === 'OPTIONS'));
    }
    assert.deepEqual(plan.routes[2].effectivePolicies, [
      'nocache',
      'brandingandportal',
      'browseractor',
      'browserauthenticated',
      'brandactor',
      'checkauth',
    ]);
  });
});
