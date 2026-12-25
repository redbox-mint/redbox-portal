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
async function fixtureRow(name: string, where: any): Promise<any> {
  return (await fixtureRows(name, where))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'Vocabulary') return runtime.getVocabularyRepositories(selected().owner).createVocabulary(values);
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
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
import { expect } from 'chai';
import supertest from 'supertest';

describe('Figshare source update API', function () {
  this.timeout(60_000);
  let admin: supertest.Agent; let csrf = ''; let source: any; let vocabulary: any;
  const app = () => selected().server;
  const path = () => `/default/rdmp/api/figshare-vocabularies/sources/${source.id}`;
  before(async () => {
    const brand = service('BrandingService').getDefault();
    vocabulary = await fixtureCreate('Vocabulary', { branding: brand.id, name: 'Source API fixture', slug: `source-api-${Date.now()}`, source: 'external', type: 'tree' });
    source = await fixtureCreate('FigshareVocabularySource', { branding: brand.id, vocabulary: vocabulary.id, scope: 'public', taxonomyId: `source-api-${Date.now()}`, displayName: 'API fixture', createdBy: 'integration-test', updatedBy: 'integration-test' });
    admin = await loginSession();
    csrf = await csrfToken(admin);
  });
  after(async () => {
    await cleanAll(
      () => logout(),
      async () => { if (source) await fixtureRemove('FigshareVocabularySource', { id: source.id }); },
      async () => { if (vocabulary) await fixtureRemove('Vocabulary', { id: vocabulary.id }); }
    );
  });
  const update = (body: unknown) => admin.put(path()).set('Origin', origin()).set('X-ReDBox-Api-Version','2.0').set('X-CSRF-Token',csrf).send(body);
  it('protects updates with Admin session and CSRF, validates metadata and stores a real schedule', async () => {
    const draft = { expectedRevision: 0, displayName: 'Renamed API fixture', scope: 'public', archived: false, syncSchedule: 'daily' };
    const denied = await supertest(app()).put(path()).send(draft).expect(401);
    expect(denied.headers['www-authenticate']).to.equal('Bearer');
    expect(denied.body).to.deep.equal({ message: 'Authentication required', details: '' });
    const refused = await admin.put(path()).set('Origin', origin()).send(draft).expect(403);
    expect(refused.body).to.deep.equal({ message: 'Invalid CSRF token', details: '' });
    await update({ ...draft, syncSchedule: 'every-second' }).expect(400);
    const saved = (await update(draft).expect(200)).body.data;
    expect(saved.settingsRevision).to.equal(1); expect(saved.syncSchedule).to.equal('daily'); expect(saved.nextSyncAt).to.be.a('string');
    await update(draft).expect(409);
    await update({ ...draft, expectedRevision: 1, scope: 'account' }).expect(422);
    const claim = `figshare-vocabulary-sync:${source.branding}:${source.scope}:${source.taxonomyId}`;
    const lock = await fixtureCreate('CacheEntry', { name: claim, ts_added: Date.now(), data: { owner: 'integration-test' } });
    try {
      await update({ ...draft, expectedRevision: 1 }).expect(409);
    } finally { await fixtureRemove('CacheEntry', { id: lock.id, name: claim }); }
    await update({ ...draft, expectedRevision: 1, syncSchedule: 'manual' }).expect(200);
    expect((await fixtureRow('FigshareVocabularySource', { id: source.id })).nextSyncAt).to.equal(null);
  });
});
