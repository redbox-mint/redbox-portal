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
import { randomUUID } from 'node:crypto';
import supertest from 'supertest';

/** Exercise the public transport and real Mongo filtering without touching remote vocabularies. */
describe('Dashboard record filter API', function () {
  this.timeout(60_000);
  let admin: supertest.Agent;
  const prefix = `lookup-api-${randomUUID()}`;
  const app = () => portal().server;
  before(async () => {
    admin = supertest.agent(app());
    await admin.get('/default/rdmp/user/login').expect(200);
    await signIn(admin);
    const brand = service('BrandingService').getDefault();
    for (const [suffix, brandId, allowed] of [['visible', String(brand.id), true], ['hidden', String(brand.id), false], ['other-brand', 'other-brand', true]] as const) {
      await fixtureCreate('Record', {
        redboxOid: `${prefix}-${suffix}`,
        metaMetadata: { type: 'party', brandId, packageType: 'party' },
        metadata: { fullName: `${prefix} Name`, email: `${prefix}@example.test` },
        workflow: { stage: 'draft' },
        authorization: { view: allowed ? ['admin'] : ['other-user'], edit: [], viewRoles: [], editRoles: [] },
      });
    }
  });
  after(async () => {
    await release(closeSessions, async () => fixtureRemove('Record', { redboxOid: { startsWith: prefix } }));
  });
  const records = (query: object) => admin.get('/default/rdmp/listRecords').set('X-ReDBox-Api-Version', '2.0')
    .query({ recordType: 'party', state: 'draft', start: '0', rows: '20', filterFields: 'metadata.fullName,metadata.email', ...query });
  it('keeps AND by default, opts into literal OR, and retains brand and authorization constraints', async () => {
    expect((await records({ filter: `${prefix} Name` }).expect(200)).body.data.totalItems).to.equal(0);
    for (const filter of [`${prefix} Name`, `${prefix}@example.test`]) {
      const result = (await records({ filter, filterMode: 'any' }).expect(200)).body.data;
      expect(result.totalItems).to.equal(1);
      expect(result.items[0].oid).to.equal(`${prefix}-visible`);
    }
    expect((await records({ filter: `${prefix}.*`, filterMode: 'any' }).expect(200)).body.data.totalItems).to.equal(0);
    // A valid dotted path must still narrow the fixed route brand.
    expect((await records({ filter: 'other-brand', filterFields: 'metaMetadata.brandId' }).expect(200)).body.data.totalItems).to.equal(0);
    await records({ filter: prefix, filterMode: 'unsupported' }).expect(400);
    await records({ filter: prefix, filterMode: 'any', filterFields: '$where' }).expect(400);
  });
});
