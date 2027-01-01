import assert from 'node:assert/strict';
import { createMcpAdapter } from '../src/index.js';
import {
  BrandingModel,
  type McpAdapterInput,
  RoleModel,
  UserModel,
  ReportingError,
  reporting,
  reportingPrincipal,
  type ReportingApi,
} from '@researchdatabox/redbox-core';
import { mcp, mcpDeploymentEnabled, mcpSetupConfigSchema, resolveMcpConfig } from '../src/config.js';
import { connectionSetup, oidcUsernames } from '../src/setup.js';

const brand = Object.assign(new BrandingModel(), { id: 'brand-setup', name: 'default' });
const role = Object.assign(new RoleModel(), { id: 'researcher', name: 'Researcher', branding: brand });
const librarianRole = Object.assign(new RoleModel(), { id: 'librarian', name: 'Librarians', branding: brand });
const adminRole = Object.assign(new RoleModel(), { id: 'admin', name: 'Admin', branding: brand });
brand.roles = [role, adminRole, librarianRole];
const user = Object.assign(new UserModel(), { id: 'alice', username: 'alice', type: 'oidc', roles: [role] });
const userWith = (overrides: Partial<UserModel>) => Object.assign(new UserModel(), user, overrides);
const principal = reportingPrincipal(brand, user);
const configuration = {
  ...mcp,
  enabled: true,
  resourceUrl: 'https://redbox.example/default/mcp',
  issuer: 'https://id.example',
  identityBindings: [{ issuer: 'https://id.example', subject: 'alice-subject', username: 'alice' }],
  jwksUrl: 'https://id.example/jwks',
};
let schemaCalls: string[] = [];
const api: ReportingApi = {
  async getReportingSchema(_actor, input) {
    schemaCalls.push(input.recordType);
    if (input.recordType === 'restricted') throw new ReportingError('FORBIDDEN');
    return {
      recordType: input.recordType,
      fields: [],
      limits: reporting.limits,
      dateSemantics: 'UTC',
      metadataFormCoverage: [],
    };
  },
  async execute() {
    throw new Error('Setup must never read records');
  },
};

describe('MCP deployment and user setup', () => {
  let previousFlag: string | undefined;
  beforeEach(() => {
    previousFlag = process.env.REDBOX_MCP_ENABLED;
    process.env.REDBOX_MCP_ENABLED = 'true';
    schemaCalls = [];
  });
  afterEach(() => {
    if (previousFlag === undefined) delete process.env.REDBOX_MCP_ENABLED;
    else process.env.REDBOX_MCP_ENABLED = previousFlag;
  });

  it('requires an explicit true environment flag, including over customer enabled settings', () => {
    for (const value of [undefined, '', 'false', '0', '1', 'yes', 'invalid']) {
      assert.equal(mcpDeploymentEnabled(value === undefined ? {} : { REDBOX_MCP_ENABLED: value }), false);
      if (value === undefined) delete process.env.REDBOX_MCP_ENABLED;
      else process.env.REDBOX_MCP_ENABLED = value;
      assert.equal(resolveMcpConfig({ ...configuration, enabled: true }, brand.name).success, false);
    }
    process.env.REDBOX_MCP_ENABLED = ' true ';
    assert.equal(resolveMcpConfig(configuration, brand.name).success, true);
    for (const enabled of [false, 'true', undefined])
      assert.equal(resolveMcpConfig({ ...configuration, enabled }, brand.name).success, false);
  });

  it('does not permit credentials in public setup configuration', () => {
    assert.equal(
      mcpSetupConfigSchema.safeParse({ clients: { codex: { clientId: 'public-id', callbackPort: 52344 } } }).success,
      true
    );
    assert.equal(
      mcpSetupConfigSchema.safeParse({ clients: { codex: { clientId: 'id', clientSecret: 'secret' } } }).success,
      false
    );
    assert.equal(mcpSetupConfigSchema.safeParse({ chatgptPluginUrl: 'javascript:alert(1)' }).success, false);
  });

  it('reports malformed callback URLs as configuration diagnostics instead of throwing', async () => {
    const admin = reportingPrincipal(brand, userWith({ roles: [adminRole] }));
    const result = await connectionSetup(
      configuration,
      { clients: { codex: { callbackUrl: 'invalid URL' } } },
      true,
      ['rdmp'],
      admin,
      api
    );
    assert.equal(result.state, 'needs-configuration');
    assert.deepEqual(result.configurationProblems, ['mcpSetup.clients.codex.callbackUrl']);
  });

  it('uses authorized schema discovery and returns only permitted record types and public connection details', async () => {
    const result = await connectionSetup(configuration, {}, true, ['rdmp', 'restricted'], principal, api);
    assert.equal(result.state, 'ready');
    assert.deepEqual(result.recordTypes, ['rdmp']);
    assert.deepEqual(schemaCalls, ['rdmp', 'restricted']);
    assert.equal(result.connection?.endpoint, configuration.resourceUrl);
    assert.equal(
      result.connection?.metadataUrl,
      'https://redbox.example/.well-known/oauth-protected-resource/default/mcp'
    );
    assert.equal('configurationProblems' in result, false);
    assert.equal('jwksUrl' in (result.connection ?? {}), false);
  });

  it('reports missing identity bindings as configuration work without claiming the account is ready', async () => {
    const admin = reportingPrincipal(brand, userWith({ roles: [adminRole] }));
    for (const identityBindings of [
      [],
      [{ issuer: 'https://other.example', subject: 'alice-subject', username: 'alice' }],
    ]) {
      const result = await connectionSetup({ ...configuration, identityBindings }, {}, true, ['rdmp'], admin, api);
      assert.equal(result.state, 'needs-configuration');
      assert.deepEqual(result.configurationProblems, ['mcp.identityBindings']);
      assert.equal(result.checks.configuration, false);
    }
    assert.deepEqual(schemaCalls, []);
  });
  it('distinguishes disabled reporting, local accounts and missing reporting access without reading records', async () => {
    assert.equal(
      (await connectionSetup(configuration, {}, false, ['rdmp'], principal, api)).state,
      'reporting-disabled'
    );
    const local = reportingPrincipal(brand, userWith({ type: 'local' }));
    assert.equal((await connectionSetup(configuration, {}, true, ['rdmp'], local, api)).state, 'oidc-required');
    assert.deepEqual(schemaCalls, []);
    assert.equal(
      (await connectionSetup(configuration, {}, true, ['restricted'], principal, api)).state,
      'no-reporting-access'
    );
  });

  it('limits configuration diagnostics to canonical administrators and omits invalid settings', async () => {
    const invalid = { ...configuration, issuer: 'secret-invalid-value' };
    const ordinary = await connectionSetup(invalid, {}, true, ['rdmp'], principal, api);
    assert.equal(ordinary.state, 'needs-configuration');
    assert.equal(ordinary.connection, undefined);
    assert.equal('configurationProblems' in ordinary, false);
    const admin = reportingPrincipal(brand, userWith({ roles: [adminRole] }));
    const result = await connectionSetup(invalid, {}, true, ['rdmp'], admin, api);
    assert.deepEqual(result.configurationProblems, ['mcp.issuer']);
    assert.ok(!JSON.stringify(result).includes('secret-invalid-value'));
    const forged = reportingPrincipal(
      brand,
      userWith({
        roles: [Object.assign(new RoleModel(), { id: 'other-role', name: 'Admin' })],
      })
    );
    assert.equal((await connectionSetup(invalid, {}, true, [], forged, api)).isAdmin, false);
  });

  it('recognizes a linked OIDC identity on a local primary account and rechecks disabled aliases', async () => {
    const localUser = userWith({ type: 'local' });
    const local = reportingPrincipal(brand, localUser);
    let disabled = false;

    const input: McpAdapterInput = {
      settings: () => ({ mcp: configuration }),
      reportingEnabled: true,
      reporting: api,
      recordTypes: {},
      linkedAccounts: async () => [{ type: 'oidc', username: 'alice-oidc' }],
      resolveUsername: async (username, brandName) => {
        assert.equal(username, 'alice-oidc');
        assert.equal(brandName, brand.name);
        if (disabled) throw new ReportingError('AUTHENTICATION_REQUIRED');
        return local;
      },
      resolvePrincipal: async () => local,
      audit() {},
    };
    const boundConfig = {
      ...configuration,
      identityBindings: [{ issuer: configuration.issuer, subject: 'alias-subject', username: 'alice-oidc' }],
    };
    const available = await oidcUsernames(local, input);
    assert.deepEqual(available, ['alice-oidc']);
    assert.equal(
      (await connectionSetup(configuration, {}, true, ['rdmp'], local, api, available)).state,
      'needs-configuration'
    );
    assert.equal((await connectionSetup(boundConfig, {}, true, ['rdmp'], local, api, available)).state, 'ready');
    disabled = true;
    assert.deepEqual(await oidcUsernames(local, input), []);
  });

  it('does not turn infrastructure failures into a misleading access-denied result', async () => {
    await assert.rejects(
      connectionSetup(configuration, {}, true, ['rdmp'], principal, {
        ...api,
        async getReportingSchema() {
          throw new Error('database credentials');
        },
      })
    );
  });

  it('checks persisted role IDs and limits status to public settings and authorized labels', async () => {
    let roles = [role];
    let disabled = false;
    const adapter = createMcpAdapter({
      settings: name => (name === brand.name ? { mcp: configuration } : undefined),
      reportingEnabled: true,
      reporting: api,
      recordTypes: { rdmp: 'Plans', restricted: 'Restricted records' },
      resolvePrincipal: async (name, id) => {
        assert.equal(name, brand.name);
        assert.equal(id, user.id);
        return reportingPrincipal(brand, userWith({ roles, loginDisabled: disabled }));
      },
      resolveUsername: async () => principal,
      linkedAccounts: async () => [],
      audit() {},
    });
    const login = '/default/rdmp/user/login';
    const status = () => adapter.status(brand.name, user.id, login);
    assert.equal((await adapter.status('other', user.id, login)).status, 404);
    assert.equal((await adapter.status(brand.name, '', login)).status, 401);
    disabled = true;
    assert.equal((await status()).status, 401);
    disabled = false;
    for (roles of [[role], [], [Object.assign(new RoleModel(), { id: 'foreign', name: 'Admin' })]]) {
      assert.equal((await status()).status, 403);
    }
    for (roles of [[adminRole], [librarianRole]]) {
      const response = await status();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const { data } = JSON.parse(await response.text());
      assert.equal(data.state, 'ready');
      assert.deepEqual(data.recordTypeLabels, { rdmp: 'Plans' });
      assert.equal(data.institutionalLoginUrl, login);
      assert.ok(!JSON.stringify(data).includes('identityBindings'));
    }
  });
});
