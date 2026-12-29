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
import { expect } from 'chai';
describe('The UsersService', function () {
  before(function (done) {
    done();
  });

  it('should retrieve user using ID, with valid roles, can update roles', async function () {
    const firstValueFrom = readUser;
    const brand = service('BrandingService').getDefault();
    const roles = await firstValueFrom<any>(service('RolesService').getRolesWithBrand(brand));
    const adminRole = service('RolesService').getAdminFromRoles(roles);
    expect(adminRole.users.length).to.be.greaterThan(0);
    const originalAdmin = await firstValueFrom<any>(service('UsersService').getUserWithId(adminRole.users[0].id));
    expect(originalAdmin.id).to.equal(adminRole.users[0].id);
    expect(service('UsersService').hasRole(originalAdmin, adminRole)?.id).to.equal(adminRole.id);
    const username = `role-update-${Date.now()}`;
    const user = await firstValueFrom<any>(createOwnedUser(username, 'Role update fixture', `${username}@example.test`, 'Testing123!'));
    try {
      await firstValueFrom<any>(service('UsersService').updateUserRoles(user.id, [adminRole.id]));
      const retrieved = await firstValueFrom<any>(service('UsersService').getUserWithId(user.id));
      expect(retrieved.id).to.equal(user.id);
      expect(service('UsersService').hasRole(retrieved, adminRole)).to.have.property('id', adminRole.id);
      const replacement = await firstValueFrom<any>(service('UsersService').updateUserRoles(user.id, roles.filter(role => role.name !== 'Admin').map(role => role.id)));
      expect(replacement.id).to.equal(user.id);
      expect(service('RolesService').getRoleWithName(replacement.roles, 'Admin')).to.be.undefined;
      const updated = await firstValueFrom<any>(service('UsersService').getUserWithId(user.id));
      expect(service('RolesService').getRoleWithName(updated.roles, 'Admin')).to.be.undefined;
      const members = await firstValueFrom<any>(service('UsersService').getUsersForBrand(brand, 'local'));
      const listed = members.find(member => member.id === user.id);
      expect(listed?.roles).to.have.deep.members(updated.roles);
    } finally {
      await fixtureRemove('User', { id: user.id });
    }
  });

  describe('login restrictions using authorised email config', function () {
    const tests = [
      // No email address provided
      {
        args: {
          conf: {},
          email: null,
        },
        expected: false,
      },
      // Unexpected email format: testexample.com
      {
        args: {
          conf: {},
          email: 'testexample.com',
        },
        expected: false,
      },
      // Unexpected email format: test@more@example.com
      {
        args: {
          conf: {},
          email: 'test@more@example.com',
        },
        expected: false,
      },
      // Authorized domains and emails config problem: unknown auth type 'blah
      {
        args: {
          conf: {authType: 'blah'},
          email: 'test@more@example.com',
        },
        expected: false,
      },
      // Authorized email configuration is disabled.
      {
        args: {
          conf: {enabled: false},
          email: 'test@example.com',
        },
        expected: true,
      },
      // No authorized email configuration. (oidc)
      {
        args: {
          conf: {enabled: true, domainsOidc: [], emailsOidc: []},
          email: 'test@example.com',
        },
        expected: true,
      },
      // No authorized email configuration. (aaf)
      {
        args: {
          conf: {enabled: true, domainsAaf: [], emailsAaf: []},
          email: 'test@example.com',
          authType: 'aaf',
        },
        expected: true,
      },
      // Authorized email domain: example.com
      {
        args: {
          conf: {enabled: true, domainsOidc: ['example.com'], emailsOidc: []},
          email: 'test@example.com',
        },
        expected: true,
      },
      // Authorized email exception: test@example.com
      {
        args: {
          conf: {enabled: true, domainsAaf: ['sub.example.com'], emailsAaf: ['test@example.com']},
          email: 'test@example.com',
          authType: 'aaf'
        },
        expected: true,
      },
      // Email is not authorized to login: test@example.com
      {
        args: {
          conf: {enabled: true, domainsOidc: ['example.net'], emailsOidc: ['test@example.net']},
          email: 'test@example.com',
        },
        expected: false,
      },
    ];

    tests.forEach(({args, expected}) => {
      it(`should ${expected ? 'pass' : 'fail'} with args ${JSON.stringify(args)}`, async function () {
        const authType = args.authType ?? 'oidc';
        const brandName = 'default';
        const email = args.email;
        const brand = service('BrandingService').getBrand(brandName);
        const config = service('AppConfigService');
        const key = 'authorizedDomainsEmails';
        const present = await config.hasConfigOverride(brand.id, key);
        const original = present ? await config.getAppConfigByBrandAndKey(brand.id, key) : undefined;
        try {
          await config.createOrUpdateConfig(brand, key, args.conf);
          const result = service('UsersService').checkAuthorizedEmail(email, brandName, authType);
          expect(result).to.equal(expected);
        } finally {
          if (present) await config.createOrUpdateConfig(brand, key, original);
          else await config.resetConfigOverride(brand, key);
        }
      });
    });
  });
});
