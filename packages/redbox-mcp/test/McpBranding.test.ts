import assert from 'node:assert/strict';
import { createMcpAdapter } from '../src/index.js';
import { z } from 'zod';
import {
  BrandingModel,
  type McpAdapterInput,
  RoleModel,
  UserModel,
  reportingPrincipal,
  type ReportingApi,
} from '@researchdatabox/redbox-core';
import { mcp, mcpConfigSchema, resolveMcpConfig } from '../src/config.js';
import { connectionSetup } from '../src/setup.js';

async function unexpected(): Promise<never> {
  throw new Error('Unexpected identity or record lookup');
}

const brands: Record<string, BrandingModel> = Object.fromEntries(
  ['alpha', 'beta'].map(name => [name, Object.assign(new BrandingModel(), { id: `brand-${name}`, name, roles: [] })])
);
const settings = (name: string) => ({
  mcp: {
    ...mcp,
    enabled: true,
    brand: name,
    resourceUrl: `https://portal.example/${name}/mcp`,
    issuer: `https://identity.example/${name}`,
    identityBindings: [
      { issuer: `https://identity.example/${name}`, subject: 'alice-subject', username: 'alice' },
      { issuer: `https://identity.example/${name}`, subject: 'user-subject', username: 'user' },
    ],
    jwksUrl: `https://identity.example/${name}/jwks`,
  },
  mcpSetup: { clients: { codex: { clientId: `${name}-client` } } },
});

describe('MCP brand configuration and browser isolation', () => {
  it('requires a canonical brand resource URL and exact requested-brand binding', () => {
    const { mcp: configuration } = settings('alpha');
    assert.equal(resolveMcpConfig(configuration, 'alpha', true).success, true);
    assert.equal(resolveMcpConfig(configuration, 'beta', true).success, false);
    for (const resourceUrl of [
      'https://portal.example/mcp',
      'https://portal.example/beta/mcp',
      'https://portal.example/alpha/../alpha/mcp',
      'https://portal.example/%61lpha/mcp',
      'https://portal.example/alpha/mcp/',
      'https://portal.example/alpha/mcp?brand=beta',
    ])
      assert.equal(mcpConfigSchema.safeParse({ ...configuration, resourceUrl }).success, false, resourceUrl);
  });

  it('isolates discovery, observes changed configuration, and gates cached handlers on every request', async () => {
    const configurations: Record<string, ReturnType<typeof settings>> = {
      alpha: settings('alpha'),
      beta: settings('beta'),
    };
    const input: McpAdapterInput = {
      settings: name => (configurations[name]?.mcp.enabled ? configurations[name] : undefined),
      reportingEnabled: true,
      reporting: { execute: unexpected, getReportingSchema: unexpected },
      recordTypes: {},
      resolveUsername: unexpected,
      resolvePrincipal: unexpected,
      linkedAccounts: unexpected,
      audit() {},
    };
    const adapter = createMcpAdapter(input);
    const discovery = (name: string) =>
      adapter.handle(name, {
        method: 'GET',
        url: `/.well-known/oauth-protected-resource/${name}/mcp`,
        headers: { host: 'portal.example' },
      });
    for (const name of ['alpha', 'beta', 'alpha', 'beta']) {
      const response = await discovery(name);
      assert.equal(response.status, 200);
      const metadata = z
        .object({ resource: z.string(), authorization_servers: z.array(z.string()) })
        .parse(await response.json());
      assert.equal(metadata.resource, configurations[name].mcp.resourceUrl);
      assert.deepEqual(metadata.authorization_servers, [configurations[name].mcp.issuer]);
    }
    configurations.alpha.mcp.issuer = 'https://identity.example/new-alpha';
    for (const name of ['alpha', 'beta']) {
      assert.deepEqual(JSON.parse(await (await discovery(name)).text()).authorization_servers, [
        configurations[name].mcp.issuer,
      ]);
    }
    input.reportingEnabled = false;
    assert.equal((await discovery('alpha')).status, 503);
    input.reportingEnabled = true;
    configurations.alpha.mcp.enabled = false;
    assert.equal((await discovery('alpha')).status, 404);
    assert.equal((await discovery('beta')).status, 200);
    configurations.beta.mcp.resourceUrl = configurations.alpha.mcp.resourceUrl;
    assert.equal((await discovery('beta')).status, 503);
    assert.equal((await discovery('missing')).status, 404);
  });

  it('returns only the requested brand registration after refreshing session identity', async () => {
    const adapter = createMcpAdapter({
      settings: name => (brands[name] ? settings(name) : undefined),
      reportingEnabled: true,
      reporting: { execute: unexpected, getReportingSchema: unexpected },
      recordTypes: {},
      resolveUsername: unexpected,
      linkedAccounts: async () => [],
      audit() {},
      resolvePrincipal: async (name, id) => {
        const brand = brands[name];
        const role = Object.assign(new RoleModel(), { id: `${name}-admin`, name: 'Admin', branding: brand });
        brand.roles = [role];
        return reportingPrincipal(
          brand,
          Object.assign(new UserModel(), { id, username: 'user', type: 'oidc', roles: [role] })
        );
      },
    });
    for (const name of ['alpha', 'beta']) {
      const response = await adapter.status(name, 'session-user', `/${name}/rdmp/user/login`);
      assert.equal(response.status, 200);
      const { data } = JSON.parse(await response.text());
      assert.equal(data.connection.brand, name);
      assert.equal(data.connection.endpoint, settings(name).mcp.resourceUrl);
      assert.deepEqual(data.connection.clients, settings(name).mcpSetup.clients);
    }
  });

  it('withholds connection settings and schema discovery when the principal brand mismatches', async () => {
    const brand = brands.alpha;
    const role = Object.assign(new RoleModel(), { id: 'alpha-researcher', name: 'Researcher', branding: brand });
    const user = Object.assign(new UserModel(), { id: 'alice', username: 'alice', type: 'oidc', roles: [role] });
    const principal = reportingPrincipal(Object.assign(new BrandingModel(), brand, { roles: [role] }), user);
    const api: ReportingApi = {
      async getReportingSchema() {
        throw new Error('Must not reach reporting');
      },
      async execute() {
        throw new Error('Must not read records');
      },
    };
    const other = settings('beta');
    const response = await connectionSetup(other.mcp, other.mcpSetup, true, ['rdmp'], principal, api);
    assert.equal(response.state, 'needs-configuration');
    assert.equal(response.connection, undefined);
    assert.deepEqual(response.recordTypes, []);
  });
});
