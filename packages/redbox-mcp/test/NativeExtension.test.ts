import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { reportingMcpHttpHandler } from '../src/transport';
import { mcpConfigSchema } from '../src/settings';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RequestHandler } from '@researchdatabox/redbox-core/extensions';
import { ReportingError, type ReportingPrincipal } from '@researchdatabox/redbox-core/dist/reporting/types';
import { registerRedboxExtension, showMcp, type McpHost } from '../src/extension';

const settings = {
  brand: 'main', enabled: true, resourceUrl: 'https://portal.example/main/mcp',
  issuer: 'https://id.example', jwksUrl: 'https://id.example/keys',
  identityClaim: 'preferred_username', usernameToLowercase: true,
  identityBindings: [{ issuer: 'https://id.example', subject: 'subject-1', username: 'alice' }],
  scope: 'redbox.reporting', algorithms: ['RS256'], allowedOrigins: [], maxRequestBytes: 16000,
};

function fixture(overrides: Partial<McpHost> = {}) {
  const controller = new AbortController();
  const roles = [{ id: 'admin', name: 'Admin' }, { id: 'lib', name: 'Librarians' }];
  const actor = {
    brand: { name: 'main', id: 'tenant', roles: [...roles] },
    user: { id: 'user', username: 'alice', type: 'oidc', roles }, roles,
  } as unknown as ReportingPrincipal;
  const events: string[] = [];
  const host: McpHost = {
    signal: controller.signal, enabled: true, reportingEnabled: true,
    labels: { rdmp: 'Plans', secret: 'Private' },
    brand: name => name === 'main' ? { name, id: 'tenant', mcp: settings } : undefined,
    session: () => ({ userId: 'user', brandId: 'tenant', loginUrl: '/main/rdmp/user/login' }),
    async resolvePrincipal(name, id) {
      assert.equal(name, 'main');
      assert(['user', 'alias'].includes(id));
      return actor;
    },
    async oidcIds(username) { assert.equal(username, 'alice'); return ['alias']; },
    async linkedAccounts() { return [{ type: 'oidc', username: 'alice' }]; },
    async renderSetup() { events.push('page'); },
    async signIn() { events.push('sign-in'); },
    audit: event => events.push(String(event.code)),
    reporting: {
      async execute() { throw new Error('Setup must not execute a query'); },
      async getReportingSchema(principal, { recordType }) {
        assert.equal(principal, actor);
        if (recordType !== 'rdmp') throw new ReportingError('FORBIDDEN');
        return {
          recordType, fields: [], dateSemantics: 'UTC', metadataFormCoverage: [],
          limits: { maxPageSize: 10, maxGroups: 5, maxOffset: 100, maxFilters: 5, maxGroupDimensions: 2,
            maxDateRangeDays: 365, aggregationTimeoutMs: 1000, maxSearchResults: 10, maxOutputBytes: 4096 },
        };
      },
    },
    ...overrides,
  };
  const handlers = new Map(registerRedboxExtension().handlers!.map(item =>
    [item.name, (item.create as (host: McpHost) => RequestHandler)(host)] as const));
  async function request(handler: string, url = '/main/mcp', method = 'GET', branding = 'main',
    headers: Record<string, string> = {}) {
    const fields = new Map<string, string>();
    let status = 200;
    let body = '';
    const res = Object.assign(new EventEmitter(), {
      setHeader(key: string, value: string) { fields.set(key.toLowerCase(), value); },
      getHeader(key: string) { return fields.get(key.toLowerCase()); },
      writeHead(code: number) { status = code; },
      status(code: number) { status = code; return this; },
      json(data: unknown) { body = JSON.stringify(data); },
      end(value = '') { body = value; },
    });
    const req = { params: { branding, portal: 'rdmp' }, headers: { host: 'portal.example', ...headers }, url, method };
    await handlers.get(handler)!(req as unknown as Parameters<RequestHandler>[0],
      res as unknown as Parameters<RequestHandler>[1], () => assert.fail('Unexpected fallthrough'));
    assert.equal(fields.get('cache-control'), 'no-store');
    return { status, fields, body: body ? JSON.parse(body) : undefined };
  }
  return { host, actor, request, controller, events };
}

describe('Native MCP provider', () => {
  it('discovers the installed compiled export without loading comparison entrypoints', () => {
    const root = mkdtempSync(join(tmpdir(), 'native-mcp-'));
    try {
      const name = '@researchdatabox/redbox-mcp';
      mkdirSync(join(root, 'node_modules/@researchdatabox'), { recursive: true });
      symlinkSync(resolve(__dirname, '..'), join(root, 'node_modules', name), 'dir');
      writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { [name]: 'file:fixture' } }));
      execFileSync(process.execPath, ['-e', `
        const assert = require('node:assert/strict');
        const name = '@researchdatabox/redbox-mcp';
        const entry = require(name + '/extension');
        assert.equal(typeof entry.registerRedboxExtension, 'function');
        assert(!require.cache[require.resolve(name)]);
        assert(!require.cache[require.resolve('@researchdatabox/redbox-core')]);
        assert(!require.cache[require.resolve('@researchdatabox/redbox-core/dist/reporting/runtime')]);
        for (const file of ['auth', 'config', 'setup', 'http'])
          assert(!require.cache[require.resolve(name + '/dist/' + file)]);
        const { loadInstalledExtensionProviders, resolveExtensions } = require('@researchdatabox/redbox-core/extensions');
        loadInstalledExtensionProviders(process.argv[1]).then(({ providers }) => {
          assert.deepEqual(providers.map(p => p.name), [name]);
          const result = resolveExtensions(providers);
          assert.equal(result.handlers.length, 3);
          assert.equal(result.routes.length, 11);
          assert(!require.cache[require.resolve(name)]);
          assert.equal(global.sails, undefined);
        }).catch(error => { console.error(error); process.exitCode = 1; });
      `, root], { cwd: resolve(__dirname, '..'), timeout: 8000 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps browser and protocol policies separate', () => {
    const routes = registerRedboxExtension().routes!;
    for (const route of routes) {
      if (route.handler === 'mcpResource') assert.equal(route.access, 'public');
      else assert.deepEqual(route.access, ['nocache', 'brandingandportal', 'browseractor', 'checkauth']);
    }
    assert(routes.some(route => route.path === '/:branding/:portal/admin/mcp/status' && route.method === 'get'));
    assert(routes.some(route => route.path === '/:branding/mcp' && route.method === 'post'));
  });

  it('requires independent deployment and exact brand consent even with session access', async () => {
    for (const context of [fixture({ enabled: false }), fixture({ brand: () => undefined }),
      ...[{ enabled: false, brand: 'main' }, { enabled: true, brand: 'other' }].map(mcp =>
        fixture({ brand: name => ({ id: 'tenant', name, mcp }) }))]) {
      assert(!showMcp(context.host, 'main'));
      for (const handler of ['mcpSetup', 'mcpStatus', 'mcpResource'])
        assert.equal((await context.request(handler)).status, 404);
      assert.deepEqual(context.events, []);
    }
  });

  it('keeps incomplete setup visible while transport fails closed', async () => {
    const f = fixture({ brand: name => ({ name, id: 'tenant', mcp: { enabled: true, brand: name } }) });
    assert(showMcp(f.host, 'main'));
    await f.request('mcpSetup');
    assert.deepEqual(f.events, ['page']);
    assert.equal((await f.request('mcpStatus')).body.data.state, 'needs-configuration');
    assert.equal((await f.request('mcpResource')).status, 503);
    const off = fixture({ reportingEnabled: false });
    assert.equal((await off.request('mcpStatus')).body.data.state, 'reporting-disabled');
    assert.equal((await off.request('mcpResource')).status, 503);
  });

  it('redirects missing sessions and rejects stale, disabled or foreign roles', async () => {
    const guest = fixture({ session: () => undefined });
    await guest.request('mcpSetup');
    assert.deepEqual(guest.events, ['sign-in']);
    const f = fixture();
    f.actor.roles.splice(0, 2, { id: 'foreign', name: 'Admin' } as ReportingPrincipal['roles'][number]);
    assert.equal((await f.request('mcpStatus')).status, 403);
    assert.equal((await f.request('mcpSetup')).status, 403);
    assert.deepEqual(f.events, []);
    const disabled = fixture();
    Reflect.set(disabled.actor.user, 'loginDisabled', true);
    assert.equal((await disabled.request('mcpStatus')).status, 401);
    const foreign = fixture({ session: () => ({ userId: 'user', brandId: 'other', loginUrl: '/' }) });
    assert.equal((await foreign.request('mcpSetup')).status, 403);
  });

  it('verifies direct and linked OIDC accounts through the same persisted effective identity', async () => {
    for (const type of ['oidc', 'local']) {
      for (const scenario of ['valid', 'missing', 'ambiguous', 'other-user', 'storage', 'principal-storage']) {
        let lookups = 0;
        const f = fixture({
          async oidcIds(name) {
            lookups++;
            assert.equal(name, 'alice');
            if (scenario === 'storage') throw new Error('Private identity store failure');
            if (scenario === 'missing') return [];
            if (scenario === 'ambiguous') return ['alias', 'duplicate'];
            return ['alias'];
          },
        });
        Reflect.set(f.actor.user, 'type', type);
        const resolveActor = f.host.resolvePrincipal;
        f.host.resolvePrincipal = async (brand, id) => {
          const actor = await resolveActor(brand, id);
          if (id === 'alias' && scenario === 'principal-storage') throw new ReportingError('UNAVAILABLE');
          if (id === 'alias' && scenario === 'other-user')
            return { ...actor, user: { ...actor.user, id: 'someone-else' } };
          return actor;
        };
        const response = await f.request('mcpStatus');
        assert(lookups > 0);
        if (['ambiguous', 'storage', 'principal-storage'].includes(scenario)) {
          assert.equal(response.status, 503);
          assert.equal(response.body.displayErrors[0].code, 'UNAVAILABLE');
        } else {
          assert.equal(response.status, 200);
          assert.equal(response.body.data.state, scenario === 'valid' ? 'ready' : 'oidc-required');
          assert.deepEqual(response.body.data.recordTypes, scenario === 'valid' ? ['rdmp'] : []);
        }
      }
    }
  });

  it('authorizes only schema-visible labels and follows persisted linked accounts', async () => {
    const f = fixture();
    Reflect.set(f.actor.user, 'type', 'local');
    f.actor.roles.shift();
    const data = (await f.request('mcpStatus')).body.data;
    assert.equal(data.state, 'ready');
    assert.equal(data.isAdmin, false);
    assert(!('configurationProblems' in data));
    assert.deepEqual(data.recordTypeLabels, { rdmp: 'Plans' });
    assert.equal(data.institutionalLoginUrl, '/main/rdmp/user/login');
    for (const [ids, expected] of [[[], 200], [['one', 'two'], 503]] as const) {
      const invalid = fixture({ oidcIds: async () => ids });
      Reflect.set(invalid.actor.user, 'type', 'local');
      const result = await invalid.request('mcpStatus');
      assert.equal(result.status, expected);
      if (expected === 200) assert.equal(result.body.data.state, 'oidc-required');
    }
  });

  it('serves metadata, issues a bearer challenge, enforces origin and stops per owner', async () => {
    const f = fixture();
    const metadata = '/.well-known/oauth-protected-resource/main/mcp';
    assert.equal((await f.request('mcpResource', metadata)).body.resource, settings.resourceUrl);
    assert.equal((await f.request('mcpResource', metadata, 'GET', 'other')).status, 404);
    const denied = await f.request('mcpResource', '/main/mcp', 'POST');
    assert.equal(denied.status, 401);
    assert.match(denied.fields.get('www-authenticate')!, /resource_metadata=/);
    assert.deepEqual(f.events, ['invalid_token']);
    assert.equal((await f.request('mcpResource', metadata, 'GET', 'main', { origin: 'https://wrong.example' })).status, 403);
    assert.equal((await f.request('mcpResource', metadata, 'OPTIONS', 'main',
      { origin: 'https://portal.example', 'access-control-request-method': 'GET' })).status, 204);
    f.controller.abort();
    assert(!showMcp(f.host, 'main'));
    assert.equal((await f.request('mcpResource', metadata)).status, 503);
    assert.equal((await f.request('mcpStatus')).status, 503);
    assert.equal((await fixture().request('mcpResource', metadata)).status, 200);
  });
});

describe('MCP response lifetime', () => {
  function exchange(mode: string) {
    const { actor, host } = fixture();
    const calls: string[] = [];
    const res = Object.assign(new EventEmitter(), {
      headersSent: false, destroyed: false, writableEnded: false, writableFinished: false,
      setHeader() {}, getHeader() { return undefined; },
      writeHead(status: number) { calls.push('status-' + status); res.headersSent = true; },
      end() { res.writableEnded = true; calls.push('end'); },
      destroy() { res.destroyed = true; calls.push('destroy'); res.emit('close'); },
    });
    const req = {
      url: '/main/mcp', method: 'POST', headers: { host: 'portal.example' },
      async *iterator() {
        if (mode === 'body-close') res.emit('close');
        yield Buffer.from('{}');
      },
    };
    const handle = reportingMcpHttpHandler(mcpConfigSchema.parse(settings), host.reporting, {
      async authenticate() {
        if (mode === 'auth-close') res.emit('close');
        return actor;
      },
    }, event => calls.push(String(event.code)), () => {
      calls.push('create');
      return {
        async connect() {
          calls.push('connect');
          if (mode === 'connect-close') res.emit('close');
          if (mode === 'connect-error') throw new Error('connect');
        },
        async dispatch() {
          calls.push('dispatch');
          if (mode === 'dispatch-error') throw new Error('dispatch');
          res.headersSent = true;
          if (mode === 'partial-error') throw new Error('partial');
          if (mode === 'dispatch-close') res.emit('close');
          if (mode === 'response-error') res.emit('error', new Error('write'));
          if (mode === 'flushing-error') {
            res.end();
            throw new Error('late');
          }
        },
        async close() {
          calls.push('close');
          if (mode === 'close-error') throw new Error('cleanup');
        },
      };
    });
    return { calls, res, run: () => handle(req as unknown as IncomingMessage, res as unknown as ServerResponse) };
  }

  it('does not allocate after disconnect during authentication or body consumption', async () => {
    for (const mode of ['auth-close', 'body-close', 'closed']) {
      const f = exchange(mode);
      if (mode === 'closed') f.res.destroyed = true;
      await f.run();
      assert.deepEqual(f.calls, []);
    }
  });

  it('releases once on disconnect and never dispatches after a disconnected connect', async () => {
    for (const mode of ['connect-close', 'dispatch-close', 'response-error']) {
      const f = exchange(mode);
      await f.run();
      f.res.emit('close');
      await nextTurn();
      assert.equal(f.calls.includes('dispatch'), mode !== 'connect-close');
      assert.equal(f.res.destroyed, mode === 'response-error');
      assert.equal(f.calls.filter(call => call === 'close').length, 1);
    }
  });

  it('closes on failure, returns 503 before headers and destroys a broken partial response', async () => {
    for (const mode of ['connect-error', 'dispatch-error', 'partial-error']) {
      const f = exchange(mode);
      await f.run();
      await nextTurn();
      assert.equal(f.calls.filter(call => call === 'close').length, 1);
      assert.equal(f.res.destroyed, mode === 'partial-error');
      assert.equal(f.calls.includes('status-503'), mode !== 'partial-error');
      assert.equal(f.calls.includes('end'), mode !== 'partial-error');
    }
  });

  it('waits for response completion, tolerates repeated terminal events and audits rejected cleanup', async () => {
    for (const mode of ['success', 'close-error', 'flushing-error']) {
      const f = exchange(mode);
      await f.run();
      await nextTurn();
      assert(!f.calls.includes('close'));
      assert(!f.res.destroyed);
      f.res.writableFinished = true;
      f.res.emit('finish');
      f.res.emit('close');
      await nextTurn();
      assert.equal(f.calls.filter(call => call === 'close').length, 1);
      assert.equal(f.calls.includes('close_failed'), mode === 'close-error');
    }
  });
});
