import { env } from 'node:process';
function selectedAdmin() {
  const defaults = current().config.brandingConfigurationDefaults.auth.local.default;
  const username = env.REDBOX_ADMIN_USER ?? defaults.adminUser;
  const password = env.REDBOX_ADMIN_PASSWORD ?? defaults.adminPw;
  if (!username?.trim() || !password) throw new Error('Missing local administrator settings');
  return { username, password, role: 'Admin' as const };
}
import { expect } from 'chai';
const { current, service } = require('../../helpers/portalFixture.cjs');
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('Fixture cleanup failures: ' + failures);
}
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
const identity = () => getIdentityRepositories(current().owner);
const collection = (name: string) => name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'IntegrationAudit';
  const client = storage ? await prismaDatabase(current().owner, 'redboxStorage') : await prismaDatabase(current().owner, 'mongodb');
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
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return identity().list(collection(name) as any, where, { populate: [options.populate] });
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User' || name === 'Role') {
      await release(
        async () => identity().replaceMemberships(collection(name), row.id, []),
        async () => name === 'User' && row.username && fixtureRemove('UserAudit', { 'user.username': row.username }),
        remove);
    } else await remove();
  }));
  return rows;
}
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  if (name === 'User') return identity().create('user', values);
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
  const entity = await model(name),
    result = [];
  for (const row of rows) result.push(snapshot(await entity.where(prismaModelFilter({ _id: row.id })).update(values)));
  return result;
}
async function fixtureCreateMany(name: string, rows: readonly object[]): Promise<void> {
  for (const row of rows) await fixtureCreate(name, row);
}
const { HttpIdentity } = require('@researchdatabox/redbox-core/dist/http/express/identity.js');
import supertest from 'supertest';
import { randomUUID } from 'node:crypto';
import { firstValueFrom } from 'rxjs';

/** Runs in the existing Docker Mocha suite. All fixtures and credentials are restored. */
describe('Harvest run global statistics API', function () {
  const prefix = `harvest-statistics-${randomUUID()}`;
  const token = randomUUID();
  const nonAdminToken = randomUUID();
  const path = '/default/rdmp/api/harvest-runs/summary';
  let brand: any;
  let adminId: string | number;
  let originalToken: string | null | undefined;

  before(async function () {
    brand = service('BrandingService').getBrand('default');
    const seed = await fixtureRow('User', { username: selectedAdmin().username });
    if (!seed) throw new Error('Integration admin fixture is missing');
    const admin = await fixtureCreate('User', {
      username: prefix + '-admin', type: 'local', name: 'Harvest statistics Admin',
      email: prefix + '-admin@example.invalid', token: null,
    });
    adminId = admin.id;
    originalToken = (await fixtureRow('User', { id: adminId })).token;
    const adminRoles = service('RolesService').getRoleIds(brand.roles, ['Admin']);
    expect(adminRoles).to.have.length(1);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(adminId, adminRoles));
    await firstValueFrom<any>(service('UsersService').setUserKey(adminId, token));
    const nonAdmin = await fixtureCreate('User', {
      username: prefix,
      name: 'Harvest statistics test',
      type: 'local',
      email: `${prefix}@example.invalid`,
      token: null,
    });
    await firstValueFrom<any>(service('UsersService').setUserKey(nonAdmin.id, nonAdminToken));
    const roles = service('RolesService').getRoleIds(brand.roles, ['Researcher']);
    expect(roles).to.have.length(1);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(nonAdmin.id, roles));
    const httpIdentity = new HttpIdentity(identity());
    for (const [key, id, role] of [[token, adminId, 'Admin'], [nonAdminToken, nonAdmin.id, 'Researcher']] as const) {
      const actor = await httpIdentity.bearer(key);
      expect(actor?.id).to.equal(String(id));
      const names = actor.roles.filter((r: any) => r.brandId === String(brand.id)).map((r: any) => r.name);
      expect(names).to.include(role);
      if (role === 'Researcher') expect(names).not.to.include('Admin');
    }
  });

  after(async function () {
    await release(
      async () => fixtureRemove('HarvestRun', { sourceName: prefix }),
      async () => fixtureRemove('User', { username: prefix }),
      async () => {
        if (adminId == null) return;
        await fixturePatch('User', { id: adminId }, { token: originalToken });
        const restored = await fixtureRow('User', { id: adminId });
        if (!restored || restored.token !== originalToken) throw new Error('Admin key restoration failed');
      },
      async () => fixtureRemove('User', { username: prefix + '-admin' })
    );
  });

  it('requires authentication and Admin access', async function () {
    const anonymous = await supertest(current().server).get(path).set('Content-Type', 'application/json');
    expect(anonymous.status).to.equal(401);
    expect(anonymous.headers['www-authenticate']).to.equal('Bearer');
    const nonAdmin = await supertest(current().server)
      .get(path)
      .set('Content-Type', 'application/json')
      .set('Authorization', `Bearer ${nonAdminToken}`);
    expect(nonAdmin.status).to.equal(403);
  });

  it('counts in Mongo across pages and filters while isolating the brand', async function () {
    const get = (suffix = '') =>
      supertest(current().server)
        .get(path + suffix)
        .set('Authorization', `Bearer ${token}`)
        .set('X-ReDBox-Api-Version', '2.0');
    const before = (await get().expect(200)).body.data;
    const now = Date.now();
    const iso = (days: number) => new Date(now - days * 86400000).toISOString();
    await fixtureCreateMany('HarvestRun', [
      {
        brandId: String(brand.id),
        sourceRunId: prefix + '-1',
        sourceName: prefix,
        recordType: 'rdmp',
        status: 'failed',
        startedAt: iso(1),
      },
      {
        brandId: String(brand.id),
        sourceRunId: prefix + '-2',
        sourceName: prefix,
        recordType: 'rdmp',
        status: 'running',
        startedAt: iso(1),
      },
      {
        brandId: String(brand.id),
        sourceRunId: prefix + '-3',
        sourceName: prefix,
        recordType: 'rdmp',
        status: 'completed_with_errors',
        startedAt: iso(1),
        completedAt: iso(0),
      },
      {
        brandId: String(brand.id),
        sourceRunId: prefix + '-4',
        sourceName: prefix,
        recordType: 'rdmp',
        status: 'failed',
        startedAt: iso(8),
      },
      {
        brandId: prefix + '-other-brand',
        sourceRunId: prefix + '-5',
        sourceName: prefix,
        recordType: 'rdmp',
        status: 'failed',
        startedAt: iso(1),
      },
    ]);
    const response = await get('?status=completed&sourceName=missing&brandId=other&page=99&pageSize=1').expect(200);
    expect(response.body.data.runsLast7Days).to.equal(before.runsLast7Days + 3);
    expect(response.body.data.failedLast7Days).to.equal(before.failedLast7Days + 1);
    expect(response.body.data.runningNow).to.equal(before.runningNow + 1);
    expect(response.body.data.lastSuccessfulRun).to.deep.equal(before.lastSuccessfulRun);
    expect(response.headers['cache-control']).to.contain('no-cache');
  });
});
