import { fixture } from './identity';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  BrandingModel,
  RoleModel,
  UserModel,
  ReportingError,
  reporting,
  reportingPrincipal,
  type ReportingApi,
} from '@researchdatabox/redbox-core';
import { mcp, mcpDeploymentEnabled, mcpSetupConfigSchema, resolveMcpConfig } from '../src/config';
import { connectionSetup as inspect, hasMcpOidcIdentity as check, type IdentityAccess } from '../src/setup';
import { registerRedboxExtension, showMcp } from '../src/index';

const brand = Object.assign(new BrandingModel(), { id: 'brand-setup', name: 'default' });
const role = Object.assign(new RoleModel(), { id: 'researcher', name: 'Researcher', branding: brand });
const librarianRole = Object.assign(new RoleModel(), { id: 'librarian', name: 'Librarians', branding: brand });
const adminRole = Object.assign(new RoleModel(), { id: 'admin', name: 'Admin', branding: brand });
brand.roles = [role, adminRole, librarianRole];
const user = Object.assign(new UserModel(), { id: 'alice', username: 'alice', type: 'oidc', roles: [role] });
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
  let identity: IdentityAccess;
  beforeEach(() => {
    previousFlag = process.env.RBPORTAL_MCP_ENABLED;
    process.env.RBPORTAL_MCP_ENABLED = 'true';
    schemaCalls = [];
    identity = { linkedAccounts: async () => [], resolve: async () => principal };
  });
  afterEach(() => {
    if (previousFlag === undefined) delete process.env.RBPORTAL_MCP_ENABLED;
    else process.env.RBPORTAL_MCP_ENABLED = previousFlag;
  });
  function hasMcpOidcIdentity(actor: typeof principal, config?: Parameters<typeof check>[2]) {
    return check(identity, actor, config);
  }

  it('requires an explicit true environment flag, including over customer enabled settings', () => {
    for (const value of [undefined, '', 'false', '0', '1', 'yes', 'invalid', ' true ', 'TRUE']) {
      assert.equal(mcpDeploymentEnabled(value === undefined ? {} : { RBPORTAL_MCP_ENABLED: value }), false);
      if (value === undefined) delete process.env.RBPORTAL_MCP_ENABLED;
      else process.env.RBPORTAL_MCP_ENABLED = value;
      assert.equal(resolveMcpConfig({ ...configuration, enabled: true }, brand.name).success, false);
    }
    process.env.RBPORTAL_MCP_ENABLED = 'true';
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
    const admin = reportingPrincipal(brand, { ...user, roles: [adminRole] });
    const result = await inspect(identity, mcpDeploymentEnabled(),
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

  it('resolves navigation availability from the deployment flag and brand opt-in', () => {
    for (const enabled of [false, true]) {
      const { host } = fixture({ enabled, brand: () => ({ ...brand, mcp: configuration }) });
      assert.equal(showMcp(host, brand.name), enabled);
    }
  });

  it('registers only admin setup URLs and the admin browser policy chain', () => {
    const routes = registerRedboxExtension().routes!;
    const admin = routes.filter(route => route.path.includes('/admin/mcp'));
    assert.deepEqual(admin.map(route => route.method + ' ' + route.path),
      ['get /:branding/:portal/admin/mcp', 'get /:branding/:portal/admin/mcp/status']);
    assert.ok(!routes.some(route => route.path.includes('/user/mcp')));
    for (const route of admin)
      assert.deepEqual(route.access, ['nocache', 'brandingandportal', 'browseractor', 'checkauth']);
  });

  it('uses authorized schema discovery and returns only permitted record types and public connection details', async () => {
    const result = await inspect(identity, mcpDeploymentEnabled(), configuration, {}, true, ['rdmp', 'restricted'], principal, api);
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
    const admin = reportingPrincipal(brand, { ...user, roles: [adminRole] });
    for (const identityBindings of [
      [],
      [{ issuer: 'https://other.example', subject: 'alice-subject', username: 'alice' }],
    ]) {
      const result = await inspect(identity, mcpDeploymentEnabled(), { ...configuration, identityBindings }, {}, true, ['rdmp'], admin, api);
      assert.equal(result.state, 'needs-configuration');
      assert.deepEqual(result.configurationProblems, ['mcp.identityBindings']);
      assert.equal(result.checks.configuration, false);
    }
    assert.deepEqual(schemaCalls, []);
  });
  it('distinguishes disabled reporting, local accounts and missing reporting access without reading records', async () => {
    assert.equal(
      (await inspect(identity, mcpDeploymentEnabled(), configuration, {}, false, ['rdmp'], principal, api)).state,
      'reporting-disabled'
    );
    const local = reportingPrincipal(brand, { ...user, type: 'local' });
    assert.equal((await inspect(identity, mcpDeploymentEnabled(), configuration, {}, true, ['rdmp'], local, api)).state, 'oidc-required');
    assert.deepEqual(schemaCalls, []);
    assert.equal(
      (await inspect(identity, mcpDeploymentEnabled(), configuration, {}, true, ['restricted'], principal, api)).state,
      'no-reporting-access'
    );
  });

  it('limits configuration diagnostics to canonical administrators and omits invalid settings', async () => {
    const invalid = { ...configuration, issuer: 'secret-invalid-value' };
    const ordinary = await inspect(identity, mcpDeploymentEnabled(), invalid, {}, true, ['rdmp'], principal, api);
    assert.equal(ordinary.state, 'needs-configuration');
    assert.equal(ordinary.connection, undefined);
    assert.equal('configurationProblems' in ordinary, false);
    const admin = reportingPrincipal(brand, { ...user, roles: [adminRole] });
    const result = await inspect(identity, mcpDeploymentEnabled(), invalid, {}, true, ['rdmp'], admin, api);
    assert.deepEqual(result.configurationProblems, ['mcp.issuer']);
    assert.ok(!JSON.stringify(result).includes('secret-invalid-value'));
    const forged = reportingPrincipal(brand, {
      ...user,
      roles: [Object.assign(new RoleModel(), { id: 'other-role', name: 'Admin' })],
    });
    assert.equal((await inspect(identity, mcpDeploymentEnabled(), invalid, {}, true, [], forged, api)).isAdmin, false);
  });

  it('recognizes a linked OIDC identity on a local primary account and rechecks disabled aliases', async () => {
    const localUser = { ...user, type: 'local' };
    const local = reportingPrincipal(brand, localUser);
    let disabled = false;
    identity = {
      linkedAccounts: async id => {
        assert.equal(id, localUser.id);
        return [{ type: 'oidc', username: 'alice-oidc' }];
      },
      async resolve(username, name) {
        assert.equal(name, brand.name);
        assert.equal(username, 'alice-oidc');
        if (disabled) throw new ReportingError('AUTHENTICATION_REQUIRED');
        return local;
      },
    };
    const boundConfig = {
      ...configuration,
      identityBindings: [{ issuer: configuration.issuer, subject: 'alias-subject', username: 'alice-oidc' }],
    };
    const available = await hasMcpOidcIdentity(local);
    assert.equal(await hasMcpOidcIdentity(local, resolveMcpConfig(configuration, brand.name).data), false);
    assert.equal(available, true);
    assert.equal((await inspect(identity, mcpDeploymentEnabled(), boundConfig, {}, true, ['rdmp'], local, api, available)).state, 'ready');
    disabled = true;
    assert.equal(await hasMcpOidcIdentity(local), false);
    assert.equal(
      (await inspect(identity, mcpDeploymentEnabled(), boundConfig, {}, true, ['rdmp'], local, api, true)).state,
      'needs-configuration'
    );
  });

  it('does not turn infrastructure failures into a misleading access-denied result', async () => {
    await assert.rejects(
      inspect(identity, mcpDeploymentEnabled(), configuration, {}, true, ['rdmp'], principal, {
        ...api,
        async getReportingSchema() {
          throw new Error('database credentials');
        },
      })
    );
  });

  it('guards both page and status against disabled, anonymous, other-brand and disabled-user requests', async () => {
    let persistedDisabled = false;
    let persistedRoles = [adminRole];
    const { host, request } = fixture({
      brand: name => name === brand.name ? { ...brand, mcp: configuration } : undefined,
      reporting: api,
      labels: { rdmp: '@plan-label', dataRecord: 'Data record', unnamed: '', restricted: 'Restricted records' },
      session: req => Reflect.get(req, 'user') ? { userId: user.id, brandId: brand.id, loginUrl: '/default/rdmp/user/login' } : undefined,
      oidcIds: async () => [user.id],
      resolvePrincipal: async () => reportingPrincipal(brand, { ...user, roles: persistedRoles, loginDisabled: persistedDisabled }),
    });
    const authenticated = { params: { branding: 'default' }, user: { id: user.id } };
    Object.assign(host, { enabled: false });
    for (const action of ['page', 'status'] as const)
      assert.equal((await request(action, authenticated)).status, 404);
    Object.assign(host, { enabled: true });
    for (const action of ['page', 'status'] as const)
      assert.equal((await request(action, { params: { branding: 'default' } })).status, 302);
    authenticated.params.branding = 'another';
    for (const action of ['page', 'status'] as const)
      assert.equal((await request(action, authenticated)).status, 404);
    authenticated.params.branding = 'default';
    persistedDisabled = true;
    assert.equal((await request('status', authenticated)).status, 401);
    persistedDisabled = false;
    for (const allowedRole of [adminRole, librarianRole]) {
      persistedRoles = [allowedRole];
      assert.equal((await request('page', authenticated)).status, 200);
      const response = await request('status', authenticated);
      assert.equal(Reflect.get(response.data as object, 'state'), 'ready');
      assert.equal(Reflect.get(response.data as object, 'brand'), 'default');
      assert.deepEqual(Reflect.get(response.data as object, 'recordTypeLabels'), {
        rdmp: '@plan-label',
        dataRecord: 'Data record',
        unnamed: 'unnamed',
      });
      assert.ok(!JSON.stringify(response.data).includes('Restricted records'));
      assert.equal(Reflect.get(response.data as object, 'institutionalLoginUrl'), '/default/rdmp/user/login');
    }
    // Session claims cannot override persisted roles. Same-named foreign roles cannot grant access.
    for (const denied of [[role], [], [Object.assign(new RoleModel(), { id: 'forged', name: 'Admin' })]]) {
      persistedRoles = denied;
      for (const action of ['page', 'status'] as const)
        assert.equal(
          (await request(action, { ...authenticated, user: { id: user.id, roles: [adminRole] } })).status,
          403
        );
    }
  });

  it('gates real discovery HTTP requests before and after an MCP handler has been cached', async () => {
    const { host, resource } = fixture({
      brand: () => ({ ...brand, mcp: configuration }), reporting: api,
    });
    const server = createServer((req, res) => { void resource(req, res, 'default'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const previousResource = configuration.resourceUrl;
    configuration.resourceUrl = `https://127.0.0.1:${port}/default/mcp`;
    const url = `http://127.0.0.1:${port}/.well-known/oauth-protected-resource/default/mcp`;
    try {
      Object.assign(host, { enabled: false });
      assert.equal((await fetch(url)).status, 404);
      Object.assign(host, { enabled: true });
      assert.equal((await fetch(url)).status, 200);
      Object.assign(host, { reportingEnabled: false });
      assert.equal((await fetch(url)).status, 503);
      Object.assign(host, { reportingEnabled: true });
      Object.assign(host, { enabled: false });
      assert.equal((await fetch(url)).status, 404);
      assert.deepEqual(schemaCalls, []);
    } finally {
      configuration.resourceUrl = previousResource;
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    }
  });
});
