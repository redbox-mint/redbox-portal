import assert from 'node:assert/strict';
import cookie from '@fastify/cookie';
import session from '@fastify/session';
import fastify from 'fastify';
import { mcpBrowserGuards } from '../../../dist/application/portal/mcpNativeHttp';
import { resolveRequestActor, resolveRequestBrand } from '../../../dist/http/context';
import { observeIntegrationSession } from '../../../dist/http/fastify/observedIdentity';

const actor = { id: 'user', username: 'alice', roles: [] };
const brand = { name: 'tenant', id: 'brand', mcp: {} };
const setup = '/root/tenant/main/admin/mcp';
const login = '/root/tenant/main/user/login';

async function fixture() {
  const app = fastify();
  app.register(cookie);
  app.register(session, { secret: 'test-only-session-fixture-for-mcp-browser', cookie: { secure: false } });
  const stop = new AbortController();
  const guards = mcpBrowserGuards({
    enabled: true, signal: stop.signal, brand: name => name === brand.name ? brand : undefined,
  }, '/root');
  const state = { actors: 0, actions: 0, redirect: '', visible: true };
  app.addHook('onSend', async (request, _reply, payload) => {
    state.redirect = request.session.redirUrl ?? '';
    return payload;
  });
  for (const action of ['setup', 'status'] as const) {
    const before = guards.beforeActor(() => state.visible, action);
    app.get('/root/:branding/:portal/admin/mcp' + (action === 'status' ? '/status' : ''), async (request, reply) => {
      const scenario = request.headers.scenario;
      const user = scenario === 'guest' ? undefined : actor;
      if (user) {
        request.session.set('authenticationVersion', 6);
        request.session.set('passport', { user: user.id });
        request.session.branding = scenario === 'brand' ? 'other' : brand.name;
        request.session.portal = scenario === 'portal' ? 'other' : 'main';
      }
      if (scenario !== 'unverified') observeIntegrationSession(request, { actor: () => user });
      guards.observe(request, user);
      resolveRequestBrand(request, brand, 'main');
      // A later tenant rewrite cannot repair an originally mismatched session.
      request.session.branding = brand.name;
      request.session.portal = 'main';
      guards.observe(request, user);
      await before(request, reply);
      if (reply.sent) return;
      state.actors++;
      resolveRequestActor(request, scenario === 'actor' ? { ...actor, username: 'bob' } : actor);
      if (scenario === 'passport') request.session.set('passport', { user: 'other' });
      if (scenario === 'drift') request.session.portal = 'other';
      assert.equal(guards.session(request), undefined);
      await guards.afterAuth(request, reply);
      if (reply.sent) return;
      state.actions++;
      return guards.session(request);
    });
  }
  return { app, state, stop };
}

describe('native MCP browser session guards', () => {
  it('admits only an observed, unchanged browser actor for either exact root-aware path', async () => {
    const { app, state } = await fixture();
    try {
      for (const url of [setup, setup + '/status?query=value']) {
        const result = await app.inject({ url });
        assert.equal(result.statusCode, 200);
        assert.deepEqual(result.json(), { userId: actor.id, brandId: brand.id, loginUrl: login });
        assert.equal(result.headers['cache-control'], 'no-store');
      }
      for (const scenario of ['actor', 'passport', 'drift', 'unverified'])
        assert.equal((await app.inject({ url: setup, headers: { scenario } })).statusCode, 403);
      assert.equal(state.actions, 2);
    } finally { await app.close(); }
  });

  it('rejects hidden, noncanonical, cross-tenant and header requests before browseractor', async () => {
    const { app, state, stop } = await fixture();
    try {
      for (const scenario of ['brand', 'portal'])
        assert.equal((await app.inject({ url: setup, headers: { scenario } })).statusCode, 403);
      for (const authorization of ['', 'Bearer example', 'Basic example'])
        assert.equal((await app.inject({ url: setup, headers: { authorization } })).statusCode, 403);
      assert.equal((await app.inject({ url: setup, method: 'HEAD' })).statusCode, 404);
      assert.equal((await app.inject({ url: setup.replace('tenant', '%74enant') })).statusCode, 404);
      state.visible = false;
      assert.equal((await app.inject({ url: setup, headers: { authorization: 'example' } })).statusCode, 404);
      stop.abort();
      assert.equal((await app.inject({ url: setup })).statusCode, 503);
      assert.equal(state.actors, 0);
      assert.equal(state.actions, 0);
    } finally { await app.close(); }
  });

  it('redirects anonymous status to login with only the canonical setup return path', async () => {
    const { app, state } = await fixture();
    try {
      const result = await app.inject({ url: setup + '/status?discard=1', headers: { scenario: 'guest' } });
      assert.equal(result.statusCode, 302);
      assert.equal(result.headers.location, login);
      assert.equal(state.redirect, setup);
      assert.equal(state.actors, 0);
    } finally { await app.close(); }
  });
});
