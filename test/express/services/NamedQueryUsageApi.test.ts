async function captureAdminToken(id: string | number) {
  const db = await compiled('persistence/runtime').mongoDatabase(activePortal().owner, 'mongodb');
  const users = db.collection('user');
  const row = await users.findOne({ username: 'admin' }, { projection: { token: 1 } });
  if (!row || String(row._id) !== String(id)) throw new Error('Wrong admin token owner');
  const present = Object.hasOwn(row, 'token');
  return async () => {
    const result = await users.updateOne({ _id: row._id },
      present ? { $set: { token: row.token } } : { $unset: { token: '' } });
    if (result.matchedCount !== 1) throw new Error('Admin token owner disappeared');
    const restored = await users.findOne({ _id: row._id }, { projection: { token: 1 } });
    if (!restored || Object.hasOwn(restored, 'token') !== present || restored.token !== row.token)
      throw new Error('Admin token was not restored exactly');
  };
}

const { current: activePortal, service: selectedDomain } = require('../../helpers/portalFixture.cjs');
const compiled = (name: string) => require(require('node:path').join(
  require('node:path').dirname(require.resolve('@researchdatabox/redbox-core/package.json')), 'dist', name + '.js'
));
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories, getReferenceRepositories, getBrandingRepository } = compiled('persistence/runtime');
const { prismaModelFilter } = compiled('persistence/prisma/modelFilter');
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
  const client = storage ? await prismaDatabase(activePortal().owner, 'redboxStorage') : await prismaDatabase(activePortal().owner, 'mongodb');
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
function order(value: any): any {
  if (!value) return undefined;
  const parts =
    typeof value === 'string'
      ? value.split(',').map((v: string) => {
          const [field, direction = 'ASC'] = v.trim().split(/\s+/);
          return { [field]: direction };
        })
      : Array.isArray(value)
        ? value
        : [value];
  return Object.assign(
    {},
    ...parts.map((part: any) =>
      Object.fromEntries(
        Object.entries(part).map(([k, v]) => [k === 'id' ? '_id' : k, v === 'DESC' || v === -1 ? -1 : 1])
      )
    )
  );
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return getIdentityRepositories(activePortal().owner).list(collection(name) as any, where, { populate: [options.populate] });
  let query = (await model(name)).where(prismaModelFilter(predicate(where)));
  if (options.sort ?? where.sort) query = query.orderBy(order(options.sort ?? where.sort));
  if (options.skip) query = query.offset(options.skip);
  if (options.limit) query = query.limit(options.limit);
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'NamedQuery') return getReferenceRepositories(activePortal().owner).namedQueries.createDefinition(values);
  if (name === 'RBReport') return getReferenceRepositories(activePortal().owner).reports.createDefinition(values);
  if (name === 'Role' || name === 'PathRule')
    return getIdentityRepositories(activePortal().owner).create(name === 'Role' ? 'role' : 'pathrule', values);
  if (name === 'User') return getIdentityRepositories(activePortal().owner).create('user', values);
  if (name === 'BrandingConfig') return getBrandingRepository(activePortal().owner).createBrand(values);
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
    return Promise.all(rows.map(row => getBrandingRepository(activePortal().owner).reviseBrand(row.id, values)));
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  for (const row of rows) {
    if (name === 'User' || name === 'Role')
      await getIdentityRepositories(activePortal().owner).replaceMemberships(name === 'User' ? 'user' : 'role', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }
  return rows;
}
import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
async function releaseAll(...steps: Array<() => unknown>) {
  const failures: unknown[] = [];
  for (const step of steps) {
    try { await step(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Query fixture cleanup failed');
}

import supertest from 'supertest';
import { firstValueFrom } from 'rxjs';

/** Run by the existing Docker Mocha integration suite; fixtures are always removed. */
describe('Named query usage API', function () {
  const name = 'integrationNamedQueryUsage_' + randomUUID().replace(/-/g, '');
  const reportName = name + 'Report';
  const token = '2d72a4d6-e142-43ee-853a-145e9be5d6d7';
  let request: supertest.Agent;
  let brand: any;
  let adminId: string | number;
  let restoreToken: (() => Promise<void>) | undefined;

  before(async function () {
    request = supertest.agent(activePortal().server);
    brand = selectedDomain('BrandingService').getBrand('default');
    const admin = await fixtureRow('User', { username: 'admin' });
    if (!admin) throw new Error('Integration admin fixture is missing');
    adminId = admin.id;
    restoreToken = await captureAdminToken(admin.id);
    await firstValueFrom(selectedDomain('UsersService').setUserKey(adminId, token));
    await selectedDomain('NamedQueryService').create(brand, name, { collectionName: 'record', mongoQuery: {}, queryParams: {}, resultObjectMapping: {} });
    await fixtureCreate('RBReport', { branding: brand.id, name: reportName, title: 'Usage integration report', reportSource: 'database', databaseQuery: { queryName: name }, columns: [], filter: [] });
  });

  after(async function () {
    await releaseAll(
      async () => { if (brand) await fixtureRemove('RBReport', { key: `${brand.id}_${reportName}` }); },
      async () => { if (brand) await fixtureRemove('NamedQuery', { key: `${brand.id}_${name}` }); },
      () => restoreToken?.(),
    );
  });

  it('does not expose consumer configuration to anonymous callers', async function () {
    const response = await supertest(activePortal().server).get('/default/rdmp/api/named-query');
    expect(response.status).to.equal(401);
    expect(response.headers['www-authenticate']).to.equal('Bearer');
  });

  it('returns linked consumers on list and detail, refuses in-use deletion even with force', async function () {
    const list = await request.get('/default/rdmp/api/named-query').set('Authorization', `Bearer ${token}`).set('X-ReDBox-Api-Version', '2.0').expect(200);
    const query = list.body.data.find((entry: any) => entry.name === name);
    expect(query.usedBy).to.deep.equal([{ type: 'report', name: 'Usage integration report', path: `/admin/report/${reportName}` }]);
    const detail = await request.get(`/default/rdmp/api/named-query/${name}`).set('Authorization', `Bearer ${token}`).set('X-ReDBox-Api-Version', '2.0').expect(200);
    expect(detail.body.data.usedBy).to.deep.equal(query.usedBy);
    const refused = await request.delete(`/default/rdmp/api/named-query/${name}?force=true`).set('Authorization', `Bearer ${token}`).set('X-ReDBox-Api-Version', '2.0').expect(409);
    expect(refused.body.meta.usedBy).to.deep.equal(query.usedBy);
    expect(await fixtureRow('NamedQuery', { key: `${brand.id}_${name}` })).not.to.equal(null);
  });

  it('allows deletion after all references are removed', async function () {
    await fixtureRemove('RBReport', { key: `${brand.id}_${reportName}` });
    await request.delete(`/default/rdmp/api/named-query/${name}`).set('Authorization', `Bearer ${token}`).set('X-ReDBox-Api-Version', '2.0').expect(200);
    expect(await fixtureRow('NamedQuery', { key: `${brand.id}_${name}` })).to.equal(null);
  });
});
