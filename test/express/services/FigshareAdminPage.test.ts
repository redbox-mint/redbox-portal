const { withMount } = require('../../helpers/figshareMount.cjs');
import { escapeRegExp } from 'lodash';
const { current: selected, service } = require('../../helpers/portalFixture.cjs');
const runtime: typeof import('@researchdatabox/redbox-core/dist/persistence/runtime') =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
async function cleanAll(...tasks: Array<() => Promise<unknown>>) {
  let failed = 0;
  for (const task of tasks) {
    try { await task(); } catch { failed++; }
  }
  if (failed) throw new Error('Failed fixture cleanups ' + failed);
}
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await runtime.prismaDatabase(selected().owner, 'redboxStorage') : await runtime.prismaDatabase(selected().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}): Promise<any[]> {
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await cleanAll(...rows.map(row => async () => {
    if (name === 'User') await runtime.getIdentityRepositories(selected().owner).replaceMemberships('user', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }));
  return rows;
}
type Browser = { server: any; prefix: string; username: string; role: string; cookie: string; id: string };
const sessions = new Map<supertest.Agent, Browser>();
const origin = () => new URL(selected().config.server.publicUrl).origin;
const defaults = () => selected().config.brandingConfigurationDefaults.auth.local.default;
const adminName = () => process.env.RBPORTAL_TEST_ADMIN_USER ?? defaults().adminUser;
function cookieField(response: supertest.Response) {
  const key = (selected().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const fields = ([] as string[]).concat(response.headers['set-cookie'] ?? []).filter(x => x.startsWith(key));
  if (fields.length !== 1) throw new Error('Expected one session cookie');
  return fields[0];
}
function checkUser(user: any, state: Browser) {
  const brand = String(service('BrandingService').getDefault().id);
  const roles = Array.isArray(user?.roles) ? user.roles.filter((r: any) => String(r.branding?.id ?? r.branding) === brand) : [];
  if (!user?.id || user.username !== state.username || (state.id && String(user.id) !== state.id) ||
      !roles.some((r: any) => r.name === state.role) ||
      (state.role !== 'Admin' && roles.some((r: any) => r.name === 'Admin')))
    throw new Error('Unexpected browser identity or brand membership');
  state.id = String(user.id);
}
async function verifyCookie(state: Browser) {
  const profile = await supertest(state.server).get(state.prefix + '/default/rdmp/user/info')
    .set('Cookie', state.cookie).expect(200).catch(() => { throw new Error('Session profile unavailable'); });
  checkUser(profile.body.user, state);
}
async function handshake(agent: supertest.Agent, prefix: string) {
  const response = await agent.get(prefix + '/csrfToken').query({ branding: 'default', portal: 'rdmp' })
    .expect(200).catch(() => { throw new Error('CSRF handshake failed'); });
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token.trim()) throw new Error('Missing CSRF token');
  return { token, response };
}
async function csrfToken(agent: supertest.Agent): Promise<string> {
  return (await handshake(agent, sessions.get(agent)?.prefix ?? '')).token;
}
async function loginSession(username = adminName(), password = process.env.RBPORTAL_TEST_ADMIN_PASSWORD ?? defaults().adminPw,
                            role = 'Admin', id = '', server = selected().server, prefix = '') {
  if (!username || !password) throw new Error('Missing selected credentials');
  const agent = supertest.agent(server);
  const initial = await handshake(agent, prefix);
  const anonymous = cookieField(initial.response).split(';')[0];
  const state: Browser = { server, prefix, username, role, cookie: '', id };
  sessions.set(agent, state);
  const response = await agent.post(prefix + '/user/login_local').set('Origin', origin())
    .set('X-Source', 'jsclient').set('X-CSRF-Token', initial.token)
    .send({ username, password, branding: 'default', portal: 'rdmp' }).expect(200)
    .catch(() => { throw new Error('Browser login failed'); });
  state.cookie = cookieField(response).split(';')[0];
  if (anonymous.endsWith('=') || state.cookie.endsWith('=') || state.cookie === anonymous)
    throw new Error('Session rotation failed');
  checkUser(response.body.user, state);
  await verifyCookie(state);
  return agent;
}
async function logout(name?: string, prefix = '') {
  await cleanAll(...Array.from(sessions).filter(([, state]) => state.prefix === prefix && (!name || state.username === name))
    .map(([agent, state]) => async () => {
      let recognized = false;
      try { await verifyCookie(state); recognized = true; } catch { /* Logout still runs. */ }
      const token = await csrfToken(agent);
      const response = await agent.post(prefix + '/default/rdmp/user/logout').set('Origin', origin())
        .set('X-CSRF-Token', token).send({}).expect(302);
      const field = cookieField(response);
      const expires = field.match(/;\s*expires=([^;]+)/i)?.[1];
      const denied = await supertest(state.server).get(prefix + '/default/rdmp/user/info')
        .set('Cookie', state.cookie).expect(403);
      if (!recognized || denied.body.message !== 'error-please-login' || !expires || !(Date.parse(expires) <= Date.now()) ||
          field.split(';')[0] !== (selected().config.redboxSession.name ?? 'redbox.v6.sid') + '=')
        throw new Error('Session revocation failed');
      sessions.delete(agent);
    }));
}
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { FigsharePublishing } from '@researchdatabox/redbox-core/dist/configmodels/FigsharePublishing';
import { firstValueFrom } from 'rxjs';
import sinon from 'sinon';
import supertest from 'supertest';

describe('Figshare synchronisation admin page', function () {
  this.timeout(60_000);
  const overview = '/default/rdmp/admin';
  const page = overview + '/integrations/figshare/sync';
  const sandbox = sinon.createSandbox();
  let admin: supertest.Agent;
  let config: FigsharePublishing;

  before(async () => {
    admin = await loginSession();
    const original = service('AppConfigService').getAppConfigurationForBrand.bind(service('AppConfigService'));
    sandbox.stub(service('AppConfigService'), 'getAppConfigurationForBrand').callsFake((name: string) =>
      name === 'default' ? { ...original(name), figsharePublishing: config } : original(name));
  });
  after(() => cleanAll(() => logout(), async () => sandbox.restore()));
  beforeEach(() => {
    config = new FigsharePublishing();
    config.administrationEnabled = true;
  });

  it('shows the translated link and renders the shell only for a session Admin', async () => {
    const home = await admin.get(overview).expect(200);
    assert.ok(home.text.includes('href="' + page + '"'));
    assert.match(home.text, /Figshare synchronisation/);
    const response = await admin.get(page).expect(200);
    assert.match(response.headers['cache-control'], /no-store/);
    assert.match(response.text, /<admin-figshare-sync[ >]/);
    assert.doesNotMatch(response.text, /data-migration-enabled/);
    assert.ok(response.text.includes('href="' + page + '" aria-current="page"'));
    await supertest(selected().server).get(page).set('Authorization', 'Bearer synthetic').expect(401);
  });

  it('denies a signed-in librarian both the link and direct page access', async () => {
    const name = 'fa15' + Date.now();
    const user = await firstValueFrom<{ id: string }>(service('UsersService').addLocalUser(name, 'Librarian', name + '@example.test', 'Testing123!'));
    const id = String(user.id);
    try {
      await firstValueFrom(service('UsersService').updateUserRoles(id, service('RolesService').getRoleIds(service('BrandingService').getDefault().roles, ['Librarians'])));
      const librarian = await loginSession(name, 'Testing123!', 'Librarians', id);
      const home = await librarian.get(overview).expect(200);
      assert.ok(!home.text.includes(page));
      await librarian.get(page).expect(403);
    } finally {
      await cleanAll(() => logout(name), () => fixtureRemove('User', { id }));
    }
  });

  it('hides the entry and gives the missing-page response even before sign-in when disabled', async () => {
    config.administrationEnabled = false;
    const home = await admin.get(overview).expect(200);
    assert.ok(!home.text.includes(page));
    // Unmatched branded paths can redirect guests to login. Disabled pages must always stay hidden.
    const missing = await admin.get(overview + '/missing-fa-page').accept('json').expect(404);
    assert.equal(missing.text, '');
    for (const session of [admin, supertest.agent(selected().server)]) {
      const hidden = await session.get(page).accept('json').expect(404);
      assert.equal(hidden.text, missing.text);
      const html = await session.get(page).accept('html').expect(404);
      assert.doesNotMatch(html.text, /admin-figshare-sync/);
    }
  });

  it('scopes bundle URLs and navigation to a non-root deployment without exposing publishing configuration', async function () {
    this.timeout(480_000);
    await withMount(async (server: string) => {
      const deployment = '/repository';
      try {
        const mounted = await loginSession(undefined, undefined, 'Admin', '', server, deployment);
        const response = await mounted.get(deployment + page).expect(200);
        assert.match(response.text, /<admin-figshare-sync[ >]/);
        assert.doesNotMatch(response.text, /synthetic-private-value/);
        assert.ok(response.text.includes('href="/repository' + page + '"'));
        const base = '/repository/angular/admin-figshare-sync/browser/';
        const staged = '.tmp/public/angular/admin-figshare-sync/browser';
        assert.doesNotMatch(response.text, /\/angular\/admin-figshare-sync\/browser\/polyfills/);
        for (const name of ['main', 'styles']) {
          const ext = name === 'styles' ? '.css' : '.js';
          // EJS renders a missing cache entry as an empty suffix.
          const suffix = service('CacheService').getNgAppFileHash('admin-figshare-sync', name, '-') ?? '';
          const file = name + suffix + ext;
          assert.ok(response.text.includes('"' + base + file + '"'), file);
          // The backend-only test image may omit compiled apps. Where staged, exercise
          // the static middleware with the reverse proxy's deployment prefix stripped.
          if (existsSync(staged)) {
            assert.ok(statSync(staged + '/' + file).isFile(), file);
            const asset = await admin.get((base + file).slice('/repository'.length)).expect(200);
            assert.match(asset.headers['content-type'], name === 'styles' ? /text\/css/ : /javascript/);
            assert.ok(asset.text.length > 0);
            const direct = await mounted.get(base + file).expect(200);
            assert.match(direct.headers['content-type'], name === 'styles' ? /text\/css/ : /javascript/);
            assert.equal(direct.text, asset.text);
          }
        }
      } finally {
        await logout(undefined, deployment);
      }
    });
  });
});
