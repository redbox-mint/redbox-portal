import { expect } from 'chai';
const { current: portal, service } = require('../../helpers/portalFixture.cjs');
async function release(...steps: Array<() => Promise<unknown>>) {
  let failed = 0;
  for (const step of steps) {
    try { await step(); } catch { failed++; }
  }
  if (failed) throw new Error('Reporting fixture cleanup failures: ' + failed);
}
const sessions = new Set<supertest.Agent>();
async function csrfToken(agent: supertest.Agent): Promise<string> {
  const response = await agent.get('/csrfToken').query({ branding: 'default', portal: 'rdmp' }).expect(200);
  const token = response.body._csrf;
  if (typeof token !== 'string' || !token) throw new Error('Session CSRF unavailable');
  return token;
}
async function signIn(agent: supertest.Agent, username = 'admin', password = 'rbadmin') {
  const token = await csrfToken(agent);
  sessions.add(agent);
  const response = await agent.post('/user/login_local').set('X-CSRF-Token', token)
    .set('X-Source', 'jsclient').send({ username, password, branding: 'default', portal: 'rdmp' }).expect(200);
  if (response.body.user?.username !== username) throw new Error('Wrong session identity');
}
async function closeSessions() {
  await release(...Array.from(sessions, agent => async () => {
    const token = await csrfToken(agent);
    await agent.post('/default/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    sessions.delete(agent);
  }));
}
import { defer } from 'rxjs';
function ownedUser(username: string, name: string, email: string, password: string) {
  return defer(async () => {
    if (await getIdentityRepositories(portal().owner).one('user', { username }))
      throw new Error('Fixture account already exists');
    try {
      return await firstValueFrom<any>(service('UsersService').addLocalUser(username, name, email, password));
    } catch {
      await fixtureRemove('User', { username, email });
      throw new Error('Fixture account creation failed');
    }
  });
}
import { escapeRegExp } from 'lodash';
const { getIdentityRepositories, getBrandingRepository, getReferenceRepositories, prismaDatabase, mongoDatabase, mongoResourceDatabase } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'Record';
  const client = storage ? await prismaDatabase(portal().owner, 'redboxStorage') : await prismaDatabase(portal().owner, 'mongodb');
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
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'NamedQuery') return getReferenceRepositories(portal().owner).namedQueries.createDefinition(values);
  if (name === 'RBReport') return getReferenceRepositories(portal().owner).reports.createDefinition(values);
  if (name === 'BrandingConfig') return getBrandingRepository(portal().owner).createBrand(values);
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
async function fixturePatch(name: string, where: any, values: any): Promise<any[]> {
  const rows = await fixtureRows(name, where);
  if (name === 'BrandingConfig')
    return Promise.all(rows.map(row => getBrandingRepository(portal().owner).reviseBrand(row.id, values)));
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
}
async function fixturePatchOne(name: string, where: any, values: any): Promise<any> {
  return (await fixturePatch(name, where, values))[0] ?? null;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User') await release(
      async () => getIdentityRepositories(portal().owner).replaceMemberships('user', row.id, []),
      async () => fixtureRemove('UserAudit', { 'user.id': row.id }),
      async () => fixtureRemove('UserAudit', { 'user.username': row.username }),
      remove);
    else await remove();
  }));
  return rows;
}
import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';


/** Session routes exercise the same persisted settings used by the researcher dashboard. */
describe('Dashboard page size API', function () {
  this.timeout(60_000);
  const path = '/default/rdmp/admin/dashboard-config/workflows/rdmp/draft';
  let admin: supertest.Agent;
  let ordinary: supertest.Agent;
  let csrf: string;
  let original: any;
  let otherDocument: any;
  let userId: string;
  const app = () => portal().server;
  const token = async (agent: supertest.Agent) => {
    await agent.get('/default/rdmp/user/login').expect(200);
    return csrfToken(agent);
  };
  const login = async (username: string, password: string) => {
    const agent = supertest.agent(app());
    const sessionCsrf = await token(agent);
    sessions.add(agent);
    const response = await agent.post('/user/login_local').set('X-CSRF-Token', sessionCsrf)
      .set('X-Source', 'jsclient').send({ username, password, branding: 'default', portal: 'rdmp' }).expect(200);
    expect(response.body.user?.username).to.equal(username);
    return agent;
  };
  before(async () => {
    const brand = service('BrandingService').getDefault();
    original = await fixtureRow('DashboardConfiguration', { branding: String(brand.id) });
    expect(original, 'dashboard configuration must be initialised').to.exist;
    otherDocument = await fixtureCreate('DashboardConfiguration', {
      branding: new (require('mongodb').ObjectId)().toHexString(), revision: 1,
      configData: { schemaVersion: 1, workflows: {}, views: {}, contexts: {} }
    });
    const username = `dashboardpagesize${Date.now()}`;
    const user = await firstValueFrom<any>(ownedUser(username, 'Dashboard fixture', `${username}@example.test`, 'Testing123!'));
    userId = String(user.id);
    const roles = service('RolesService').getRoleIds(brand.roles, ['Researcher']);
    expect(roles.length).to.be.greaterThan(0);
    await firstValueFrom(service('UsersService').updateUserRoles(userId, roles));
    admin = await login('admin', 'rbadmin');
    ordinary = await login(username, 'Testing123!');
    csrf = await token(admin);
  });
  after(async () => {
    await release(closeSessions, async () => {
    if (original) {
      await fixturePatchOne('DashboardConfiguration', { id: original.id }, {
        configData: original.configData,
        revision: original.revision,
        updatedAt: original.updatedAt
      });
    }
    },
      async () => otherDocument && fixtureRemove('DashboardConfiguration', { id: otherDocument.id }),
      async () => userId && fixtureRemove('UserAudit', { 'user.id': userId }),
      async () => userId && fixtureRemove('User', { id: userId }));
  });
  it('requires brand Admin and session CSRF', async function () {
    const anonymous = supertest.agent(app());
    const anonymousCsrf = await token(anonymous);
    try {
      await anonymous.put(path).set('X-CSRF-Token', anonymousCsrf).send({}).expect(401).expect('WWW-Authenticate', 'Bearer');
    } finally { await signIn(anonymous); }
    const ordinaryCsrf = await token(ordinary);
    await ordinary.put(path).set('X-CSRF-Token', ordinaryCsrf).send({}).expect(403);
    {
      await admin.put(path).send({}).expect(403);
      await admin.put(path).set('X-CSRF-Token', 'invalid').send({}).expect(403);
    }
  });
  it('validates page sizes, saves one brand/target, and returns it in runtime settings', async () => {
    const read = (await admin.get(path).set('X-ReDBox-Api-Version', '2.0').expect(200)).body.data;
    const beforeOther = await fixtureRow('DashboardConfiguration', { id: otherDocument.id });
    const beforeBrand = await fixtureRow('DashboardConfiguration', { id: original.id });
    for (const rowsPerPage of [0, 11, 101, '25', null]) {
      await admin.put(path).set('X-ReDBox-Api-Version', '2.0').set('X-CSRF-Token', csrf)
        .send({ expectedRevision: read.revision, settings: { ...read.settings, rowsPerPage } }).expect(400);
    }
    expect(await fixtureRow('DashboardConfiguration', { id: original.id })).to.deep.equal(beforeBrand);
    const next = { ...read.settings, rowsPerPage: 25 };
    const validation = (await admin.post('/default/rdmp/admin/dashboard-config/validate').set('X-ReDBox-Api-Version', '2.0').set('X-CSRF-Token', csrf)
      .send({ target: { kind: 'workflow', recordType: 'rdmp', stage: 'draft' }, expectedRevision: read.revision, settings: next }).expect(200)).body.data;
    const saved = (await admin.put(path).set('X-ReDBox-Api-Version', '2.0').set('X-CSRF-Token', csrf).send({
      expectedRevision: read.revision, settings: next,
      validationFingerprint: validation.validationFingerprint,
      acknowledgedWarningIds: validation.warnings.map((w: any) => w.id)
    }).expect(200)).body.data;
    expect(saved.settings.rowsPerPage).to.equal(25);
    expect(saved.revision).to.equal(read.revision + 1);
    const runtime = (await admin.get('/default/rdmp/dashboard/settings/workflow/rdmp').expect(200)).body;
    // Legacy AJAX responses are unwrapped for v1 session clients.
    expect((runtime.data ?? runtime).targets.draft.settings.rowsPerPage).to.equal(25);
    const after = await fixtureRow('DashboardConfiguration', { id: original.id });
    const expected = JSON.parse(JSON.stringify(beforeBrand.configData));
    expected.workflows.rdmp.draft.rowsPerPage = 25;
    expect(after.configData).to.deep.equal(expected);
    expect(await fixtureRow('DashboardConfiguration', { id: otherDocument.id })).to.deep.equal(beforeOther);
    await admin.put(path).set('X-ReDBox-Api-Version', '2.0').set('X-CSRF-Token', csrf).send({ expectedRevision: read.revision, settings: next }).expect(409);
    const page = await admin.get('/default/rdmp/listRecords').query({ recordType: 'rdmp', state: 'draft', rows: 25, start: 25 }).expect(200);
    expect(Number(page.body.noItems)).to.equal(25);
    expect(page.body.currentPage).to.equal(2);
  });
});
