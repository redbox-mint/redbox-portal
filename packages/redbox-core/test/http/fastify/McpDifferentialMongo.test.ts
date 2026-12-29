import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { inspect } from 'node:util';
import { z } from 'zod';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { getMetaRoute } from '../../../src/api-routes/groups/records';
import { recordQueryReadDeclarations } from '../../../src/http/readRoutes';
import { identityAdministrationDeclarations } from '../../../src/http/identityRoutes';
import { mutationDeclarations } from '../../../src/http/mutationRoutes';
import { integrationDeclarations } from '../../../src/http/integrationRoutes';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes';
import { BrandingModel } from '../../../src/model/storage/BrandingModel';
import { getIdentityRepositories } from '../../../src/persistence/identity/runtime';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture';
import { withMcpIssuer } from './mcpLoopbackIssuer';

// Same source descriptors as the full FM-028 selection. Pages add the browser owners.
const declarations = [
  ...referenceReadDeclarations, ...recordQueryReadDeclarations, ...identityAdministrationDeclarations,
  ...mutationDeclarations, ...integrationDeclarations, getMetaRoute,
];
const provider = '@researchdatabox/redbox-mcp';
const setup = '/default/rdmp/admin/mcp';
const statusPath = setup + '/status';
const loginPath = '/default/rdmp/user/login';
const resource = '/default/mcp';
const discovery = '/.well-known/oauth-protected-resource' + resource;
const audience = referenceOrigin + resource;
const marker = 'private-mcp-wire-marker';
type Fixture = Awaited<ReturnType<typeof referenceProductionFixture>>;
type Reply = { status: number; headers: IncomingHttpHeaders; text: string };

// The disposable consumer has its own static roots. Preserve the production
// filenames so PageArtifacts resolves the same logo, module preload and CSS.
async function installShell(directory: string) {
  const repository = path.resolve(__dirname, '../../../../..');
  const deployed = path.join(repository, '.tmp/public');
  const output = path.join(directory, '.tmp/public');
  const logo = 'images/logo.svg';
  await cp(path.join(repository, 'assets', logo), path.join(directory, 'assets', logo));

  // The provider runner mounts the built tree. Source-only Core jobs still
  // render the production templates with their normal unversioned bundle URLs.
  const browser = 'angular/mcp-connect/browser';
  if (existsSync(path.join(deployed, browser)))
    await cp(path.join(deployed, browser), path.join(output, browser), { recursive: true });
  const styles = 'default/default/styles';
  if (existsSync(path.join(deployed, styles))) {
    for (const name of await readdir(path.join(deployed, styles))) {
      if (/^admin-initial\.[a-f0-9]{12}\.min\.css$/.test(name))
        await cp(path.join(deployed, styles, name), path.join(output, styles, name));
    }
  }

  const language = path.join(directory, 'locales/en/translation.json');
  const translations = z.record(z.string(), z.unknown());
  const fixture = translations.parse(JSON.parse(await readFile(language, 'utf8')));
  const english = translations.parse(JSON.parse(await readFile(
    path.join(repository, 'language-defaults/en/translation.json'), 'utf8'
  )));
  for (const key of [
    'default-title', 'logo-heading-text', 'logo-alt-text', 'menu-admin', 'admin-home-title',
    'admin-breadcrumb-label', 'admin-nav-integrations', 'mcp-connect-title',
    'mcp-connect-description', 'mcp-check-readiness', 'mcp-loading',
  ]) fixture[key] = z.string().parse(english[key]);
  await writeFile(language, JSON.stringify(fixture));
}

// The runner assembles sibling packages with fresh dist trees and separate
// node_modules mounts. Preserve Node's realpath resolution of the SDK and Core.
async function install(directory: string) {
  await installShell(directory);
  const root = path.resolve(__dirname, '../../../../redbox-mcp');
  const entry = path.join(root, 'dist/extension.js');
  const manifest = z.object({ name: z.literal(provider), version: z.string() })
    .parse(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')));
  const consumer = path.join(directory, 'package.json');
  const app = z.object({ dependencies: z.record(z.string(), z.string()) }).passthrough()
    .parse(JSON.parse(await readFile(consumer, 'utf8')));
  app.dependencies[provider] = manifest.version;
  const target = path.join(directory, 'node_modules', provider);
  await mkdir(path.dirname(target), { recursive: true });
  await symlink(root, target, 'dir');
  await writeFile(consumer, JSON.stringify(app));
  assert.equal(await realpath(createRequire(consumer).resolve(provider + '/extension')), await realpath(entry));
  const types = '@researchdatabox/redbox-core/dist/reporting/types';
  assert.equal(await realpath(createRequire(entry).resolve(types)),
    await realpath(path.resolve(__dirname, '../../../dist/reporting/types.js')));
}

function wire(url: string, method = 'GET', headers: Record<string, string> = {}, body = ''): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, agent: false,
      headers: {
        Host: new URL(referenceOrigin).host, 'X-Forwarded-Proto': 'https', ...headers,
        ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}),
      },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.once('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('MCP HTTP timeout')));
    req.end(body);
  });
}

function cookie(reply: Reply) {
  const value = reply.headers['set-cookie']?.find(line => line.startsWith('fm023.sid='));
  assert(value, 'expected the production session cookie');
  return value.split(';')[0];
}

async function login(f: Fixture, username: string, branding = 'default', initial?: string) {
  const csrf = await wire(f.url + '/csrfToken', 'GET', initial ? { Cookie: initial } : {});
  assert.equal(csrf.status, 200);
  const session = initial ?? cookie(csrf);
  const result = await wire(f.url + '/user/login_local', 'POST', {
    Cookie: session, Origin: referenceOrigin, Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded',
  }, new URLSearchParams({
    username, password: 'pilot-password', branding, portal: 'rdmp',
    _csrf: z.object({ _csrf: z.string() }).parse(JSON.parse(csrf.text))._csrf,
  }).toString());
  assert.equal(result.status, 302);
  if (initial) assert.equal(result.headers.location, setup);
  const rotated = cookie(result);
  assert(rotated !== session, 'successful login must rotate the session');
  return rotated;
}

function noStore(reply: Reply, status: number) {
  assert.equal(reply.status, status);
  assert.match(reply.headers['cache-control'] ?? '', /\bno-store\b/i);
  assert(!reply.text.includes(marker), 'reflected private request data');
}

async function browser(f: Fixture, issuer: string) {
  const anonymous = await wire(f.url + statusPath);
  noStore(anonymous, 302);
  assert.equal(anonymous.headers.location, loginPath);
  const admin = await login(f, 'pilot-admin', 'default', cookie(anonymous));
  const reader = await login(f, 'reader');
  // Authorize the same person in both brands. A role denial cannot mask a lost session scope.
  await getIdentityRepositories(f.owner).create('user', {
    username: 'two-brands', name: 'Two brands', email: 'two-brands@example.invalid',
    type: 'local', password: 'pilot-password', roles: ['000000000000000000000013', '000000000000000000000016'],
  });
  const differentTenant = await login(f, 'two-brands', 'other');
  for (const route of [setup, statusPath]) {
    for (const Cookie of [reader, differentTenant]) noStore(await wire(f.url + route, 'GET', { Cookie }), 403);
    noStore(await wire(f.url + route, 'GET', { Cookie: admin, Authorization: 'Bearer pilot-api-token' }), 403);
    noStore(await wire(f.url + route, 'GET', { Authorization: 'Bearer pilot-api-token' }), 403);
    noStore(await wire(f.url + route, 'HEAD', { Cookie: admin }), 404);
  }
  const sameTenant = await login(f, 'two-brands');
  noStore(await wire(f.url + statusPath, 'GET', { Cookie: sameTenant }), 200);
  const page = await wire(f.url + setup, 'GET', { Cookie: admin });
  noStore(page, 200);
  assert.match(page.text, /<mcp-connect\b/);
  assert.match(page.text, /<svg class="rb-inline-logo"/);
  assert.match(page.text, /<meta name="rb-client-config"/);
  assert.match(page.text, /<link rel="stylesheet" href="\/angular\/mcp-connect\/browser\/styles(?:-[A-Z2-7]{8})?\.css"/);
  assert.match(page.text, /class="rb-admin-sidebar-item active"\s+href="\/default\/rdmp\/admin\/mcp"\s+aria-current="page"/);
  assert.match(page.text, /\/angular\/mcp-connect\/browser\/main/);
  const status = await wire(f.url + statusPath + '?private=' + marker, 'GET', { Cookie: admin });
  noStore(status, 200);
  assert.doesNotMatch(status.text, /clientSecret|identityBindings|jwksUrl|pilot-password|pilot-api-token/);
  const { data } = z.strictObject({ data: z.strictObject({
    state: z.literal('oidc-required'), brand: z.literal('default'), isAdmin: z.literal(true),
    institutionalLoginUrl: z.literal(loginPath),
    checks: z.strictObject({
      configuration: z.literal(true), reporting: z.literal(true), account: z.literal(false), records: z.literal(false),
    }),
    recordTypes: z.array(z.string()).length(0), recordTypeLabels: z.strictObject({}),
    configurationProblems: z.array(z.string()).length(0),
    connection: z.strictObject({
      endpoint: z.literal(audience), brand: z.literal('default'), issuer: z.literal(issuer),
      scope: z.literal('redbox.reporting'), metadataUrl: z.literal(referenceOrigin + discovery),
      clients: z.strictObject({}),
    }),
  }) }).parse(JSON.parse(status.text));
  // Each disposable issuer has its own ephemeral port, verified above.
  return { admin, data: { ...data, connection: { ...data.connection, issuer: '<loopback>' } } };
}

async function protocol(f: Fixture, Cookie: string, issuer: string) {
  const call = async (target: string, method: string, status: number, headers: Record<string, string> = {}, body = '') => {
    const reply = await wire(f.url + target, method, headers, body);
    noStore(reply, status);
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.equal(reply.headers.location, undefined);
    return reply;
  };
  const metadata = await call(discovery, 'GET', 200, { Cookie });
  assert.deepEqual(JSON.parse(metadata.text), {
    resource: audience, authorization_servers: [issuer], scopes_supported: ['redbox.reporting'],
    bearer_methods_supported: ['header'], resource_name: 'ReDBox reporting (default)',
  });
  for (const [target, method] of [[resource, 'POST'], [discovery, 'GET']]) {
    const response = await call(target, 'OPTIONS', 204, {
      Origin: referenceOrigin, 'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': method === 'GET' ? 'accept' : 'authorization, content-type, mcp-method',
    });
    assert.equal(response.headers['access-control-allow-origin'], referenceOrigin);
    assert.equal(response.headers['access-control-allow-methods'], method);
  }
  await call(resource, 'OPTIONS', 403, { Origin: referenceOrigin, 'Access-Control-Request-Method': 'DELETE' });
  await call(discovery, 'GET', 403, { Host: 'other.example.invalid' });
  await call(resource, 'POST', 403, { Origin: 'https://other.example.invalid' });
  await call('/other/mcp', 'GET', 404);
  await call(resource + '/', 'GET', 404);
  await call(discovery, 'HEAD', 404);
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
    const denied = await call(resource, method, 401, { Cookie });
    assert.match(denied.headers['www-authenticate'] ?? '', /invalid_token/);
  }
  // The SDK authenticates before reading invalid JSON, even with a real admin cookie.
  const denied = await call(resource + '?private=' + marker, 'POST', 401, {
    Cookie, Origin: referenceOrigin, 'Content-Type': 'application/json', Authorization: 'Bearer ' + marker,
  }, marker);
  assert.equal(denied.headers['access-control-allow-origin'], referenceOrigin);
  const challenge = denied.headers['www-authenticate'];
  assert(challenge?.includes('resource_metadata="' + referenceOrigin + discovery + '"'));
  assert.deepEqual(JSON.parse(denied.text), { error: 'invalid_token' });
  return challenge;
}

async function sdk(f: Fixture, token: string) {
  const identities = getIdentityRepositories(f.owner);
  await identities.create('user', {
    username: 'mcp-reader', name: 'MCP reader', email: 'mcp-reader@example.invalid',
    type: 'oidc', roles: ['000000000000000000000014'],
  });
  // The fixture already contains inaccessible records. Only one of these two
  // additional records belongs to the selected tenant, despite identical ACLs.
  for (const brand of [f.brand, f.otherBrand]) {
    await f.data.storage().create(Object.assign(new BrandingModel(), brand), {
      redboxOid: 'mcp-' + brand.name, revision: 1, metadata: { title: 'Reporting fixture' },
      metaMetadata: { brandId: brand.id, type: 'dataRecord', form: 'dataRecord', workflow: { stage: 'draft' } },
      authorization: { view: ['mcp-reader'], edit: [], viewRoles: [], editRoles: [] },
    }, 'dataRecord');
  }
  const protocolVersion = '2025-11-25';
  const headers = {
    Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json', 'MCP-Protocol-Version': protocolVersion,
  };
  const rpc = async (id: number, method: string, params: object, name?: string) => {
    const response = await wire(f.url + resource, 'POST', {
      ...headers, 'Mcp-Method': method, ...(name ? { 'Mcp-Name': name } : {}),
    }, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    noStore(response, 200);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.headers['mcp-session-id'], undefined);
    assert(!response.text.includes(token), 'reflected bearer token');
    return z.object({ jsonrpc: z.literal('2.0'), id: z.literal(id), result: z.record(z.string(), z.unknown()) })
      .parse(JSON.parse(response.text)).result;
  };
  const initialized = await rpc(1, 'initialize', {
    protocolVersion, capabilities: {}, clientInfo: { name: 'redbox-integration', version: '1' },
  });
  assert.equal(initialized.protocolVersion, protocolVersion);
  const tools = z.array(z.object({ name: z.string() })).parse((await rpc(2, 'tools/list', {})).tools);
  assert.equal(tools.length, 7);
  assert(tools.some(tool => tool.name === 'count_records'));
  const result = await rpc(3, 'tools/call', { name: 'count_records', arguments: { recordType: 'dataRecord' } }, 'count_records');
  assert.deepEqual(result.structuredContent, { count: 1 });
  noStore(await wire(f.url + resource, 'POST', headers, 'invalid'), 400);
  noStore(await wire(f.url + resource, 'POST', headers, JSON.stringify({ value: 'x'.repeat(18000) })), 413);
  const get = await wire(f.url + resource, 'GET', headers);
  noStore(get, 405);
  assert.equal(get.headers.allow, 'POST');
  return tools.map(tool => tool.name).sort();
}

function inventory(f: Fixture, native: boolean) {
  const owners = f.portal.resolved.providers.filter(item => item.name === provider);
  assert.equal(owners.length, 1);
  assert.equal(owners[0].declaration.apiVersion, native ? 2 : 1);
  assert.equal(owners[0].declaration.routes?.length, 11);
  if ('installation' in f.portal) {
    assert(native);
    // Core owns 335 API, 66 browser and 24 editor operations. The installed
    // provider belongs to the resolved route plan outside this conversion scope.
    assert.equal(f.portal.installation.scope.included.length, 425);
    const plan = f.portal.installation.routePlan;
    const selected = plan.bindings.filter(binding => binding.route.provider === provider);
    assert.equal(selected.filter(binding => binding.kind === 'action').length, 11);
    assert.deepEqual(selected.filter(binding => binding.kind === 'denied-head')
      .map(binding => binding.route.declaration.name).sort(), ['mcpMetadata_get', 'mcpSetup', 'mcpStatus']);
    for (const route of plan.routes.filter(row => row.provider === provider)) {
      assert.equal(route.declaration.controller, 'McpController');
      assert.equal(route.replaced, undefined);
      assert.deepEqual(route.effectivePolicies, route.declaration.action === 'resource'
        ? [] : ['nocache', 'brandingandportal', 'browseractor', 'checkauth']);
    }
  } else assert(!native);
}

async function exercise(native: boolean, enabled: boolean) {
  return withMcpIssuer(async issuer => {
    const logs: string[] = [];
    const record = (...args: unknown[]) => { logs.push(inspect(args, { depth: 6, maxStringLength: 16000 })); };
    const f = await referenceProductionFixture(native, undefined, undefined, {
      declarations, rootContext: '', pages: {}, artifacts: install,
      env: { RBPORTAL_MCP_ENABLED: String(enabled) },
      log: {
        ...nothingLogger, info: record, log: record, debug: record, warn: record, error: record,
        fatal: record, crit: record, trace: record, verbose: record, silly: record,
      },
      referenceForms: {
        async beforeActivation(url) {
          for (const target of [setup, statusPath, discovery, resource])
            assert.equal((await wire(url + target)).status, 503);
        },
      },
      configuration: {
        i18n: { next: { init: { debug: false, fallbackLng: 'en', supportedLngs: ['en'], preload: ['en'] } } },
        reporting: { enabled: true },
        recordtype: { dataRecord: {
          packageType: 'dataRecord', searchable: true,
          reporting: { enabled: true, allowedRoles: ['Researcher', 'Admin'], fields: [] },
        } },
        auth: {
          roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
          rules: [
            { path: '/:branding/:portal(/*)', role: 'Admin', can_update: true, can_read: true },
            // Give the reader path access so the controller's brand-role test is exercised.
            ...['', '/status'].flatMap(suffix => ['Admin', 'Researcher'].map(role => ({
              path: '/:branding/:portal/admin/mcp' + suffix, role, can_read: true,
            }))),
          ],
        },
        brandingConfigurationDefaults: {
          auth: { active: ['local'] },
          mcp: {
            enabled: true, brand: 'default', resourceUrl: audience, issuer: issuer.url, jwksUrl: issuer.url + '/keys',
            scope: 'redbox.reporting', algorithms: ['RS256'], identityClaim: 'preferred_username',
            usernameToLowercase: false, allowedOrigins: [], maxRequestBytes: 16000,
            identityBindings: [{ issuer: issuer.url, subject: 'fixture-subject', username: 'mcp-reader' }],
          },
        },
      },
    });
    try {
      inventory(f, native);
      assert(f.host.status().ready);
      if (!enabled) {
        for (const path of [setup, statusPath, resource, discovery]) noStore(await wire(f.url + path), 404);
        const Cookie = await login(f, 'pilot-admin');
        const page = await wire(f.url + '/default/rdmp/admin', 'GET', { Cookie });
        assert.equal(page.status, 200);
        assert.match(page.text, /rb-admin-sidebar/);
        assert(!page.text.includes('href="' + setup + '"'));
        return;
      }
      const { admin, data } = await browser(f, issuer.url);
      const challenge = await protocol(f, admin, issuer.url);
      const tools = await issuer.signed(audience, async token => {
        const result = await sdk(f, token);
        assert(!logs.some(line => line.includes(token)), 'bearer token appeared in logs');
        return result;
      });
      assert(logs.some(line => line.includes('"event":"mcp-auth"')), 'missing redacted MCP audit');
      assert(!logs.some(line => line.includes(marker)), 'private MCP request data appeared in logs');
      return { data, challenge, tools };
    } finally {
      await f.close();
      assert.equal(f.host.status().ready, false);
      assert.equal(f.host.status().listening, false);
      assert.equal(f.host.status().stopped, true);
      assert.equal(f.host.status().stopFailed, false);
      assert.equal(f.host.address(), null);
    }
  });
}

describe('Installed MCP production HTTP with isolated Mongo and loopback JWKS', function () {
  this.timeout(300000);
  it('keeps API1 and API2 browser grants, protocol authentication and reporting results aligned', async () => {
    const express = await exercise(false, true);
    const fastify = await exercise(true, true);
    assert.deepEqual(fastify, express);
  });
  it('retains disabled route ownership and hides navigation on both hosts', async () => {
    await exercise(false, false);
    await exercise(true, false);
  });
});
