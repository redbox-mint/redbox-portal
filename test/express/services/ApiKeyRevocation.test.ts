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
const { prismaDatabase, mongoDatabase, getIdentityRepositories, getBrandingRepository } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
import { defer, firstValueFrom as readUser } from 'rxjs';
function createOwnedUser(username: string, name: string, email: string, password: string) {
  return defer(async () => {
    const users = service('UsersService');
    if (await identity().one('user', { username })) throw new Error('Fixture username occupied');
    try {
      return await readUser<any>(users.addLocalUser(username, name, email, password));
    } catch {
      // Creation may have committed before a post-create callback failed.
      await fixtureRemove('User', { username, email });
      throw new Error('Fixture user creation failed');
    }
  });
}
const identity = () => getIdentityRepositories(current().owner);
const collection = (name: string) => name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'Record';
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
async function fixtureRow(name: string, where: any, options: any = {}): Promise<any> {
  return (await fixtureRows(name, where, options))[0] ?? null;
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
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { firstValueFrom } from 'rxjs';

describe('API key revocation', function () {
  this.timeout(30_000);
  let userId: string;
  before(async () => {
    const brand = service('BrandingService').getDefault();
    const user = await firstValueFrom<any>(createOwnedUser(
      `revoke-${randomUUID()}`, 'Revocation test', 'revoke@example.invalid', 'RBTest123!'
    ));
    userId = String(user.id);
    await firstValueFrom<any>(service('UsersService').updateUserRoles(userId, service('RolesService').getRoleIds(brand.roles, ['Admin'])));
  });
  after(async () => {
    if (userId) await fixtureRemove('User', { id: userId });
  });

  for (const input of ['', null]) {
    it(`clears ${JSON.stringify(input)} in Prisma and denies the revoked bearer key`, async () => {
      const token = randomUUID();
      const authenticate = () => fetch(`http://127.0.0.1:${current().server.address().port}/default/rdmp/api/siem/config`, {
        redirect: 'manual', headers: { Authorization: `Bearer ${token}`, 'X-ReDBox-Api-Version': '2.0', 'Content-Type': 'application/json' },
      });
      await firstValueFrom<any>(service('UsersService').setUserKey(userId, token));
      const before = await authenticate();
      await before.arrayBuffer();
      assert.equal(before.status, 200);
      await firstValueFrom<any>(service('UsersService').setUserKey(userId, input));
      assert.ok((await fixtureRow('User', { id: userId })).token === null);
      const after = await authenticate();
      await after.arrayBuffer();
      assert.equal(after.status, 401);
      assert.equal(after.headers.get('www-authenticate'), 'Bearer');
    });
  }
});
