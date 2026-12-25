import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compare, getRounds } from 'bcryptjs';
import * as sinon from 'sinon';
import { firstValueFrom as first, of } from 'rxjs';
import { AuthenticationAccounts } from '../../src/authentication/Accounts';
import { Services, hasForeignBrandRoles, mergeBrandRoleIds, requireUserInBrand } from '../../src/identity/Users';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { UserAttributes, UserLinkAttributes } from '../../src/persistence/rows';
import { createSinonStubLogger } from '../logger.test';

function user(id: string, fields: Partial<UserAttributes> = {}): UserAttributes {
  return Object.freeze({ id, username: id, name: id, email: id + '@example.invalid', type: 'local', ...fields });
}

function link(secondaryUserId: string, brandId = 'b', primaryUserId = 'p'): UserLinkAttributes {
  return Object.freeze({
    id: secondaryUserId,
    primaryUserId,
    secondaryUserId,
    brandId,
    status: 'active',
    primaryUsername: primaryUserId,
    secondaryUsername: secondaryUserId,
    createdBy: 'admin',
  });
}

function fixture() {
  const repository = {
    one: sinon.stub().resolves(null),
    list: sinon.stub().resolves([]),
    memberships: sinon.stub().resolves([]),
    create: sinon.stub(),
    update: sinon.stub(),
    replaceMemberships: sinon.stub(),
    addMemberships: sinon.stub().resolves(),
    removeMemberships: sinon.stub().resolves(),
    changeMembership: sinon.stub().resolves(true),
    verifyPassword: sinon.stub(),
  };
  const log = createSinonStubLogger(sinon);
  const brand = new BrandingModel();
  brand.id = 'b';
  const defaultBrand = () => brand;
  const accounts = new AuthenticationAccounts({
    repository,
    log,
    defaultBrand,
    getBrand: defaultBrand,
    authConfig: () => ({ local: { usernameField: 'name', passwordField: 'email' } }),
    defaultAuthenticatedRole: () => undefined,
    nestedRoles: () => [],
    resolveHook: sinon.stub(),
    authorizedEmails: () => ({ enabled: true, domainsOidc: ['example.invalid'] }),
    event: sinon.stub(),
  });
  const roles = { getRolesWithBrand: sinon.stub(), getDefUnathenticatedRole: sinon.stub() };
  const input = { repository, accounts, log, defaultBrand };
  return { ...repository, brand, input, roles, service: new Services.Users({ ...input, roles }) };
}

const local = Object.freeze({ id: '1', branding: { id: 'b' } });
const foreign = Object.freeze({ id: 2, branding: 'other' });

describe('Injected user reads', () => {
  it('delegates cold populated lookups, resolves aliases and checks email through accounts', async () => {
    const { service, one } = fixture();
    const alias = user('a', { linkedPrimaryUserId: 'p' });
    one.withArgs('user', { username: 'a' }).resolves(alias);
    one.withArgs('user', { id: 'p' }).resolves(user('p'));
    const read = service.getUserWithUsername('a');
    assert.equal(one.callCount, 0);
    assert.equal(await first(read), alias);
    assert.deepEqual(one.firstCall.args, ['user', { username: 'a' }, { populate: ['roles'] }]);
    assert.equal(await first(service.getUserWithId(17)), null);
    assert.deepEqual(one.secondCall.args, ['user', { id: 17 }, { populate: ['roles'] }]);
    assert.equal((await first(service.getEffectiveUser('a')))?.id, 'p');
    assert.deepEqual(await first(service.getEffectiveUser({ ...user('a'), password: 'x', token: 'x' })), {
      ...user('a'),
      accountLinkState: 'active',
    });
    assert.equal(service.checkAuthorizedEmail('a@example.invalid', 'b', 'oidc'), true);
    assert.equal(service.checkAuthorizedEmail('a@other.invalid', 'b', 'oidc'), false);
  });

  it('shares the populated list on repeated subscriptions and propagates lookup errors', async () => {
    const { service, list, one } = fixture();
    list.resolves([user('u')]);
    const read = service.getUsers();
    assert.equal(list.callCount, 0);
    assert.deepEqual(await first(read), [user('u')]);
    await first(read);
    assert.deepEqual(list.args, [['user', {}, { populate: ['roles'] }]]);
    const failure = new Error('read failed');
    one.rejects(failure);
    await assert.rejects(service.requireUserInBrand('u', 'b'), failure);
  });

  it('preserves foreign role ids and compares populated and scalar brands', () => {
    const { service } = fixture();
    const row = user('u', { roles: [local, foreign, { id: '2', branding: 'other' }] });
    assert.equal(service.hasRole(row, { id: 1 }), local);
    assert.equal(service.hasRole(row, { id: 3 }), undefined);
    assert.deepEqual(mergeBrandRoleIds(row, 'b', ['3', 3]), [2, '3']);
    assert.deepEqual(service.mergeBrandRoleIds(row, 'other', []), ['1']);
    assert(hasForeignBrandRoles(row, 'b'));
    assert(hasForeignBrandRoles({ roles: [null] }, 'b'));
    assert(!hasForeignBrandRoles({ roles: [local, { branding: 'b' }] }, 'b'));
  });

  it('checks either active endpoint for a single target without listing', async () => {
    const { service, one, list } = fixture();
    one.withArgs('user', { id: 'u' }).resolves(user('u', { roles: [local] }));
    assert.equal((await service.requireUserInBrand('u', 'b'))?.id, 'u');
    assert.equal(one.callCount, 1);
    for (const id of ['p', 'a']) {
      one.withArgs('user', { id }).resolves(user(id));
      one.withArgs('userlink').resolves(link('a'));
      assert.equal(
        (await requireUserInBrand(id, 'b', { repository: { one }, getUserWithId: service.getUserWithId }))?.id,
        id
      );
      assert.deepEqual(one.lastCall.args, [
        'userlink',
        { brandId: 'b', status: 'active', or: [{ primaryUserId: id }, { secondaryUserId: id }] },
      ]);
      one.withArgs('userlink').resolves(link('a', 'other'));
      assert.equal(await service.requireUserInBrand(id, 'b'), null);
    }
    assert.equal(await service.requireUserInBrand('missing', 'b'), null);
    assert.equal(list.callCount, 0);
  });

  it('rechecks stale associations, includes roleless aliases and hydrates all roles in order', async () => {
    const { service, list, memberships, brand } = fixture();
    list.onFirstCall().resolves([local]);
    list.onSecondCall().resolves([link('u'), link('a')]);
    list.onThirdCall().resolves([user('u'), user('stale'), user('a')]);
    list.onCall(3).resolves([foreign, local]);
    memberships.onFirstCall().resolves([{ user_roles: 'u' }, { user_roles: 'stale' }, { user_roles: '' }]);
    memberships.onSecondCall().resolves([2, '1', '2'].map(role_users => ({ user_roles: 'u', role_users })));
    assert.deepEqual(await first(service.getUsersForBrand(brand)), [
      user('u', { roles: [local, foreign] }),
      user('a', { roles: [] }),
    ]);
    assert.deepEqual(list.args, [
      ['role', { branding: 'b' }],
      ['userlink', { brandId: 'b', status: 'active' }],
      ['user', { id: ['u', 'stale', 'a'] }],
      ['role', { id: [2, '1'] }],
    ]);
    assert.deepEqual(memberships.args, [
      ['role_users', ['1']],
      ['user_roles', ['u', 'stale', 'a']],
    ]);
  });

  it('uses exact sign-in and ignores inactive and foreign supplied links', async () => {
    const { service, list, memberships } = fixture();
    list.resolves(['a', 'foreign', 'inactive', 'p'].map(id => user(id)));
    const inactive = link('inactive');
    const links = Object.freeze([
      link('a'),
      link('foreign', 'other'),
      Object.assign({}, inactive, { status: String('inactive') }),
    ]);
    const rows = await first(service.getUsersForBrand('b', 'local', links));
    assert.deepEqual(
      rows.map(row => row.id),
      ['a']
    );
    assert.deepEqual(list.args, [['user', { type: 'local' }]]);
    assert.equal(memberships.callCount, 1);
    assert.deepEqual(await first(service.getUsersForBrand('')), []);
    assert.equal(list.callCount, 1);
  });

  it('chunks both membership directions, users and roles at 5000 normalized ids', async () => {
    const { service, list, memberships } = fixture();
    const keys = Array.from({ length: 5001 }, (_, i) => i);
    list.callsFake(async (entity: string, query: { id?: number[] }) =>
      entity === 'role'
        ? (query.id ?? [...keys, 0]).map(id => ({ id, branding: 'b' }))
        : query.id?.map(id => user(String(id)))
    );
    memberships.callsFake(async (_: string, batch: number[]) => batch.map(id => ({ role_users: id, user_roles: id })));
    const rows = await first(service.getUsersForBrand('b', undefined, [link('0')]));
    assert.equal(rows.length, 5001);
    assert.deepEqual(rows[5000].roles, [{ id: '5000', branding: 'b' }]);
    assert.deepEqual(
      memberships.args.map(([key, batch]) => [key, batch.length]),
      [
        ['role_users', 5000],
        ['role_users', 1],
        ['user_roles', 5000],
        ['user_roles', 1],
      ]
    );
    assert.deepEqual(
      list.args.map(([name, q]) => [name, q.id?.length]),
      [
        ['role', undefined],
        ['user', 5000],
        ['user', 1],
        ['role', 5000],
        ['role', 1],
      ]
    );
  });

  it('uses preloaded maps without reads, including disabled and missing primaries', async () => {
    const { service, list } = fixture();
    const primary = user('p', {
      loginDisabled: true,
      password: 'x',
      token: 'x',
      additionalAttributes: { secret: 'x' },
    });
    const rows = Object.freeze([
      primary,
      user('a', { linkedPrimaryUserId: 'p' }),
      user('m', { linkedPrimaryUserId: 'missing' }),
    ]);
    const map = new Map([['p', primary]]);
    const metadata = await service.enrichUsersWithLinkMetadata(rows, 'b', [link('a'), link('f', 'foreign')], map);
    const result = await service.enrichUsersWithEffectiveDisabledState(metadata, map);
    assert(!('password' in metadata[0] || 'token' in metadata[0]));
    assert.deepEqual(metadata[0].additionalAttributes, {});
    assert.equal(result[0].linkedAccountCount, 1);
    assert.equal(result[0].disabledByPrimaryUsername, undefined);
    assert.equal(result[1].effectivePrimaryUsername, 'p');
    assert.equal(result[1].disabledByPrimaryUserId, 'p');
    assert.equal(result[1].disabledByPrimaryUsername, 'p');
    assert.deepEqual(
      result.map(row => row.effectiveLoginDisabled),
      [true, true, false]
    );
    assert.equal(result[2].effectivePrimaryUsername, 'm');
    assert.equal(list.callCount, 0);
  });

  it('batches disabled-state reads, discards empty keys and avoids stale attribution', async () => {
    const { service, list } = fixture();
    const rows = Array.from({ length: 5001 }, (_, i) => user(String(i), { linkedPrimaryUserId: String(i) }));
    const result = await service.enrichUsersWithEffectiveDisabledState([
      ...rows,
      rows[0],
      user('empty', { linkedPrimaryUserId: '', disabledByPrimaryUsername: 'old' }),
    ]);
    assert.deepEqual(
      list.args.map(([, q]) => q.id.length),
      [5000, 1]
    );
    assert.equal(result.at(-1)?.disabledByPrimaryUsername, undefined);
  });

  it('lists scoped linked summaries in link order, skipping missing users and private fields', async () => {
    const { service, list } = fixture();
    list.onFirstCall().resolves([{ ...link('z'), createdAt: 'then' }, link('missing'), link('a'), link('f', 'other')]);
    list.onSecondCall().resolves([user('a'), user('z', { password: 'x', token: 'x' })]);
    const result = await first(service.getLinkedAccounts(user('p'), 'b'));
    assert.deepEqual(
      result.linkedAccounts.map(row => row.id),
      ['z', 'a']
    );
    assert.equal(result.linkedAccounts[0].linkedAt, 'then');
    assert(!('password' in result.linkedAccounts[0] || 'token' in result.linkedAccounts[0]));
    assert.deepEqual(list.args, [
      ['userlink', { primaryUserId: 'p', brandId: 'b', status: 'active' }],
      ['user', { id: ['z', 'missing', 'a'] }],
    ]);
    await assert.rejects(first(service.getLinkedAccounts('missing')), /No such user/);
  });

  it('searches without populate, excluding foreign roles, disabled aliases and global primaries', async () => {
    const { service, list, memberships } = fixture();
    list.onFirstCall().resolves([user('z'), user('a'), user('f'), user('p'), user('d', { linkedPrimaryUserId: 'p' })]);
    memberships.resolves([
      { user_roles: 'f', role_users: 2 },
      { user_roles: 'a', role_users: '1' },
    ]);
    list.onSecondCall().resolves([foreign, local]);
    list.onThirdCall().resolves([user('p', { loginDisabled: true })]);
    list.onCall(3).resolves([link('other', 'other')]);
    const matches = await first(service.searchLinkCandidates(' ab ', 'b', 'self'));
    assert.deepEqual(
      matches.map(row => row.id),
      ['a', 'z']
    );
    assert.deepEqual(list.firstCall.args, [
      'user',
      {
        accountLinkState: 'active',
        loginDisabled: { '!=': true },
        id: { '!=': 'self' },
        or: [{ username: { contains: 'ab' } }, { name: { contains: 'ab' } }, { email: { contains: 'ab' } }],
      },
    ]);
    assert.deepEqual(list.lastCall.args, ['userlink', { status: 'active', primaryUserId: ['z', 'a', 'f', 'p', 'd'] }]);
    assert.equal(list.callCount, 4);
    assert.equal(memberships.callCount, 1);
  });

  it('keeps find queries immutable and limits brand searches to role holders', async () => {
    const { service, list } = fixture();
    const rows = Object.freeze([user('u', { roles: [local] }), user('alias')]);
    list.resolves(rows);
    const query = Object.freeze({ name: { contains: 'u' } });
    assert.deepEqual(await first(service.findUsersWithQuery(query, 'b', 'local')), [rows[0]]);
    assert.deepEqual(await first(service.findUsersWithName('u', 'b')), [rows[0]]);
    assert.deepEqual(await first(service.findUsersWithEmail('u', null)), rows);
    assert.deepEqual(
      list.args.map(([, q]) => q),
      [{ ...query, type: 'local' }, query, { email: { contains: 'u' } }]
    );
  });

  it('propagates membership and primary lookup failures', async () => {
    const { service, list, memberships } = fixture();
    const failure = new Error('unavailable');
    list.resolves([local]);
    memberships.rejects(failure);
    await assert.rejects(first(service.getUsersForBrand('b', undefined, [])), failure);
    list.rejects(failure);
    await assert.rejects(service.enrichUsersWithLinkMetadata([user('a')], 'b', [link('a')]), failure);
  });

  it('redacts populated users and app metadata recursively without serializing dates or changing frozen inputs', async () => {
    const { service, one } = fixture();
    const date = new Date('2026-01-01T12:00:00Z');
    const member = user('nested', { password: 'private', token: 'private', lastLogin: date });
    const role = Object.freeze({ ...local, users: Object.freeze([member]) });
    const info = Object.freeze({ token: 'private', label: 'visible', dates: [date] });
    const app = Object.freeze({ app: 'example', info });
    const row = Object.freeze({
      ...user('u', { lastLogin: date, roles: [role], workspaceApps: [app] }),
      hasApiKey: true,
      extension: { secret: 'private', count: 0 },
    });
    one.resolves(row);
    const reads = [
      await service.requireUserInBrand('u', 'b'),
      (await service.enrichUsersWithLinkMetadata([row], 'b', [], new Map()))[0],
      (await service.enrichUsersWithEffectiveDisabledState([row], new Map()))[0],
      await first(service.getEffectiveUser(row)),
    ];
    for (const result of reads) {
      assert(result);
      assert.equal(result.hasApiKey, true);
      assert.deepEqual(result.lastLogin, date);
      assert.notEqual(result.lastLogin, date);
      assert.deepEqual(result.roles, [{ ...local, users: [user('nested', { lastLogin: date })] }]);
      assert.deepEqual(result.workspaceApps, [{ app: 'example', info: { label: 'visible', dates: [date] } }]);
      assert(!JSON.stringify(result).includes('private'));
      assert.deepEqual(Reflect.get(result, 'extension'), { count: 0 });
    }
    assert.equal(member.password, 'private');
    assert.equal(info.token, 'private');
    assert.equal(row.extension.secret, 'private');
  });

  it('exposes computed fields on narrow inputs and clears stale primary attribution', async () => {
    const { service } = fixture();
    const row = Object.freeze({
      id: 'u',
      username: 'user',
      type: 'local',
      name: 'User',
      email: 'u@example.invalid',
      password: 'private',
      token: 'private',
      disabledByPrimaryUsername: 'old',
      disabledByPrimaryUserId: 'old',
    });
    const [metadata] = await service.enrichUsersWithLinkMetadata([row], 'b', [], new Map());
    const [disabled] = await service.enrichUsersWithEffectiveDisabledState([row], new Map());
    const count: number = metadata.linkedAccountCount;
    const state: boolean = disabled.effectiveLoginDisabled;
    assert.equal(count, 0);
    assert.equal(metadata.effectivePrimaryUsername, row.username);
    assert.equal(state, false);
    assert(!('disabledByPrimaryUsername' in disabled || 'disabledByPrimaryUserId' in disabled));
    for (const result of [metadata, disabled]) {
      assert(!('password' in result || 'token' in result || 'roles' in result || 'lastLogin' in result));
    }
    assert.equal(row.disabledByPrimaryUsername, 'old');
  });
});

describe('Injected user writes', () => {
  const email = 'new@example.invalid';
  const password = 'synthetic-password';
  const stored = user('new', { password: 'private-hash', token: 'private-token' });

  it('creates one local account lazily with canonical fields and leaves hashing to storage', async () => {
    const { service, one, list, create } = fixture();
    create.resolves({ ...stored, profile: { password, token: 'private-token', visible: true } });
    const result = service.addLocalUser('new', 'Name', email, password);
    sinon.assert.notCalled(one);
    sinon.assert.notCalled(create);
    assert.deepEqual(await first(result), { ...user('new'), profile: { visible: true } });
    sinon.assert.calledOnceWithExactly(list, 'user', { email: { contains: email } }, { populate: ['roles'] });
    sinon.assert.calledOnceWithExactly(create, 'user', {
      username: 'new',
      name: 'Name',
      email,
      password,
      type: 'local',
    });
  });

  it('omits an absent email without matching every existing account', async () => {
    const { service, list, create } = fixture();
    list.resolves([user('other')]);
    create.resolves(stored);
    await first(service.addLocalUser('new', 'Name', '', password));
    sinon.assert.calledOnceWithExactly(create, 'user', { username: 'new', name: 'Name', password, type: 'local' });
  });

  it('stops at a duplicate username before querying email and rejects an email match before creating', async () => {
    const { service, one, list, create } = fixture();
    one.onFirstCall().resolves(stored);
    list.resolves([user('other', { email })]);
    const add = () => first(service.addLocalUser('new', 'Name', email, password));
    await assert.rejects(add(), /Username already exists/);
    sinon.assert.notCalled(list);
    await assert.rejects(add(), /Email already exists, it must be unique/);
    sinon.assert.notCalled(create);
  });

  it('updates only profile fields with one bcrypt digest and returns sanitized rows', async () => {
    const { service, one, update } = fixture();
    one.resolves(stored);
    update.resolves([stored]);
    assert.deepEqual(await first(service.updateUserDetails(7, 'Name', email, password)), [user('new')]);
    sinon.assert.calledOnceWithExactly(one, 'user', { id: 7 }, { populate: ['roles'] });
    sinon.assert.calledOnceWithExactly(
      update,
      'user',
      { id: 7 },
      { name: 'Name', email, password: sinon.match.string }
    );
    const digest = update.firstCall.args[2].password;
    assert.equal(getRounds(digest), 10);
    assert.ok(await compare(password, digest));
  });

  it('preserves blank email and password fields and passes through an empty profile result', async () => {
    const { service, one, update } = fixture();
    one.resolves(stored);
    update.resolves([]);
    assert.deepEqual(await first(service.updateUserDetails('new', 'Renamed', '', '')), []);
    sinon.assert.calledOnceWithExactly(update, 'user', { id: 'new' }, { name: 'Renamed' });
  });

  it('stores a SHA256 base64 digest and revokes with either empty string or null', async () => {
    const { service, one, update } = fixture();
    one.resolves(stored);
    update.resolves([stored]);
    for (const key of ['synthetic-key', '', null]) {
      const token = key ? createHash('sha256').update(key).digest('base64') : null;
      assert.deepEqual(await first(service.setUserKey('new', key)), user('new'));
      sinon.assert.calledOnceWithExactly(update, 'user', { id: 'new' }, { token });
      update.resetHistory();
    }
  });

  it('rejects missing and non-scalar IDs before constructing repository predicates', async () => {
    const { service, one, update } = fixture();
    one.resolves(stored);
    for (const id of [undefined, null, '', '  ', NaN, Infinity, false, ['new'], { in: ['new'] }]) {
      // @ts-expect-error Exercise malformed IDs from untyped callers.
      await assert.rejects(first(service.updateUserDetails(id, 'Name', '', '')), /No such user with id:/);
      // @ts-expect-error Exercise malformed IDs from untyped callers.
      await assert.rejects(first(service.setUserKey(id, null)), /No such user with id:/);
    }
    sinon.assert.notCalled(one);
    sinon.assert.notCalled(update);
  });

  it('rejects missing accounts before updating and a missing result after token assignment', async () => {
    const { service, one, update } = fixture();
    const missing = /No such user with id:7/;
    await assert.rejects(first(service.updateUserDetails(7, 'Name', email, password)), missing);
    await assert.rejects(first(service.setUserKey(7, null)), missing);
    sinon.assert.notCalled(update);
    one.resolves(stored);
    update.resolves([]);
    await assert.rejects(first(service.setUserKey(7, null)), missing);
  });

  it('propagates lookup and write failures without retrying or continuing past failed checks', async () => {
    const { service, list, one, create, update } = fixture();
    const failure = new Error('storage unavailable');
    list.onFirstCall().rejects(failure);
    create.rejects(failure);
    update.rejects(failure);
    const add = () => first(service.addLocalUser('new', 'Name', email, password));
    await assert.rejects(add(), failure);
    sinon.assert.notCalled(create);
    await assert.rejects(add(), failure);
    sinon.assert.calledOnce(create);
    one.resolves(stored);
    await assert.rejects(first(service.updateUserDetails('new', 'Name', '', '')), failure);
    await assert.rejects(first(service.setUserKey('new', null)), failure);
    sinon.assert.calledTwice(update);
  });
});

describe('Injected user role assignments', () => {
  const admin = { ...local, name: 'Admin' };
  const guest = { id: 3, branding: 'b', name: 'Guest' };
  const member = { id: '4', branding: 'b', name: 'Member' };
  const elsewhere = { ...foreign, name: 'Admin' };

  function setup(current: unknown[] = [member]) {
    const f = fixture();
    f.one.resolves(user('u', { roles: current }));
    f.list.withArgs('role', { branding: 'b' }).resolves([admin, guest, member, elsewhere]);
    f.roles.getRolesWithBrand.returns(of([admin, guest, member, elsewhere]));
    f.roles.getDefUnathenticatedRole.returns(guest);
    return f;
  }

  it('assigns scoped ids to a new account and emits a refreshed recursively safe row', async () => {
    const f = setup([]);
    f.one
      .onSecondCall()
      .resolves(user('u', { roles: [{ ...guest, users: [{ password: 'private' }] }], token: 'private' }));
    const update = f.service.updateUserRoles('u', ['3', 3], 'b');
    assert(!f.one.called);
    const row = await first(update);
    assert.deepEqual(row.roles, [{ ...guest, users: [{}] }]);
    assert(!('token' in row));
    assert(!f.removeMemberships.called);
    assert.deepEqual(f.addMemberships.args, [['user', 'u', ['3']]]);
    assert(!f.replaceMemberships.called);
  });

  it('keeps explicit unscoped replacement and reports a disappearing user', async () => {
    const f = setup();
    f.one.onSecondCall().resolves(null);
    await assert.rejects(first(f.service.updateUserRoles('u', [2, '2', 3])), /No such user/);
    assert.deepEqual(f.replaceMemberships.args, [['user', 'u', [2, 3]]]);
  });

  it('rejects malformed selections, targets and brands before membership writes', async () => {
    const f = setup();
    for (const selection of [[], [''], [' '], [NaN], [Infinity], Array<string>(2), [2]]) {
      await assert.rejects(first(f.service.updateUserRoles('u', selection, 'b')));
    }
    for (const invalid of ['', ' ', NaN, Infinity]) {
      await assert.rejects(first(f.service.updateUserRoles(invalid, [3])));
      await assert.rejects(first(f.service.updateUserRoles('u', [3], invalid)));
      await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', invalid));
    }
    for (const names of [[], ['Admin', 'invalid'], [' '], Array<string>(2)]) {
      await assert.rejects(f.service.updateUserRolesForBrand(f.brand, 'u', names), /valid role/);
    }
    assert(
      !f.replaceMemberships.called &&
        !f.removeMemberships.called &&
        !f.addMemberships.called &&
        !f.changeMembership.called
    );
  });

  it('does not replay foreign grants changed after the named lookup', async () => {
    const f = setup([member, foreign]);
    const grants = new Set(['4', '2']);
    f.roles.getRolesWithBrand.callsFake(() => {
      grants.delete('2');
      grants.add('another');
      return of([guest, elsewhere]);
    });
    f.removeMemberships.callsFake((_side, _user, selected: unknown[]) =>
      selected.forEach(id => grants.delete(String(id)))
    );
    f.addMemberships.callsFake((_side, _user, selected: unknown[]) => selected.forEach(id => grants.add(String(id))));
    await f.service.updateUserRolesForBrand(f.brand, 'u', ['Guest']);
    assert.deepEqual([...grants], ['another', '3']);
    assert(!f.replaceMemberships.called);
  });

  for (const mode of ['ids', 'names']) {
    function replace(f: ReturnType<typeof setup>) {
      return mode === 'ids'
        ? first(f.service.updateUserRoles('u', [1, '1', 3, '3'], 'b'))
        : f.service.updateUserRolesForBrand(f.brand, 'u', ['Admin', 'Guest', 'Guest']);
    }

    it(`preserves the sole Admin and all prior grants when adding by ${mode} fails`, async () => {
      const f = setup([admin, member, foreign]);
      const failure = new Error('addition failed');
      f.addMemberships.rejects(failure);
      await assert.rejects(replace(f), failure);
      assert.deepEqual(f.addMemberships.args, [['user', 'u', [3]]]);
      assert(!f.removeMemberships.called && !f.replaceMemberships.called);
    });

    it(`adds only missing grants before removing obsolete ones by ${mode} and skips repeated writes`, async () => {
      const f = setup([admin, member, foreign]);
      await replace(f);
      sinon.assert.callOrder(f.addMemberships, f.removeMemberships);
      assert.deepEqual(f.addMemberships.args, [['user', 'u', [3]]]);
      assert.deepEqual(f.removeMemberships.args, [['user', 'u', ['4']]]);
      f.one.resolves(user('u', { roles: [admin, guest, foreign] }));
      await replace(f);
      sinon.assert.calledOnce(f.addMemberships);
      sinon.assert.calledOnce(f.removeMemberships);
      assert(!f.replaceMemberships.called);
    });
  }

  for (const missing of [member, guest]) {
    it(`rejects removal when the refreshed catalogue no longer places ${missing.name} in the brand`, async () => {
      const f = setup([member, guest, foreign]);
      f.roles.getRolesWithBrand.returns(
        of([member, guest].map(role => (role === missing ? { ...role, branding: 'other' } : role)))
      );
      await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', 4), /reload/);
      assert(!f.changeMembership.called && !f.roles.getDefUnathenticatedRole.called);
    });
  }

  it('rejects missing, foreign-only and linked accounts for named edits and removal', async () => {
    const f = setup();
    for (const row of [
      null,
      user('u', { roles: [foreign] }),
      user('u', { roles: [member], accountLinkState: 'linked-alias' }),
    ]) {
      f.one.resolves(row);
      await assert.rejects(f.service.updateUserRolesForBrand(f.brand, 'u', ['Guest']), /not found/);
      await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', 4), /not found/);
    }
    assert(!f.roles.getRolesWithBrand.called && !f.changeMembership.called && !f.removeMemberships.called);
  });

  it('exchanges the sole local grant for the configured default and rejects a stale exchange', async () => {
    const f = setup([member, foreign]);
    assert.deepEqual(await f.service.removeRoleForBrand(f.brand, 'u', 4), [guest]);
    assert.deepEqual(f.changeMembership.args, [['u', '4', '3']]);
    assert.deepEqual(f.roles.getDefUnathenticatedRole.firstCall.args[0].roles, [admin, guest, member]);
    f.changeMembership.resolves(false);
    await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', '4'), /Membership changed/);
  });

  it('removes one of several grants without consulting defaults and sanitizes remaining members', async () => {
    const f = setup([guest, member]);
    f.roles.getRolesWithBrand.returns(of([{ ...guest, users: [{ token: 'private' }] }, member]));
    assert.deepEqual(await f.service.removeRoleForBrand(f.brand, 'u', 4), [{ ...guest, users: [{}] }]);
    assert.deepEqual(f.changeMembership.args, [['u', '4', undefined]]);
    assert(!f.roles.getDefUnathenticatedRole.called);
  });

  it('refuses missing, foreign or unchanged defaults and foreign removal', async () => {
    const f = setup([guest, foreign]);
    for (const role of [undefined, guest, elsewhere]) {
      f.roles.getDefUnathenticatedRole.returns(role);
      await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', 3), /Assign another/);
    }
    await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', 2), /not found/);
    assert(!f.changeMembership.called);
  });

  it('guards all paths against losing the last effective local Admin', async () => {
    const f = setup([admin, elsewhere]);
    sinon.stub(f.service, 'getUsersForBrand').returns(
      of([
        { ...user('u'), roles: [admin] },
        { ...user('alias'), accountLinkState: 'linked-alias', roles: [admin] },
        { ...user('disabled'), loginDisabled: true, roles: [admin] },
        { ...user('other'), roles: [{ ...admin, branding: 'other' }] },
        { ...user('secondary'), linkedPrimaryUserId: 'p', roles: [admin] },
      ])
    );
    f.list.withArgs('user', { id: ['p'] }).resolves([user('p', { loginDisabled: true })]);
    await assert.rejects(first(f.service.updateUserRoles('u', [3], 'b')), /last active Admin/);
    await assert.rejects(first(f.service.updateUserRoles('u', [1])), /last active Admin/);
    await assert.rejects(f.service.updateUserRolesForBrand(f.brand, 'u', ['Guest']), /last active Admin/);
    await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', 1), /last active Admin/);
    assert(!f.changeMembership.called && !f.replaceMemberships.called && !f.removeMemberships.called);
  });

  it('allows another active local Admin to cover removal without checking untouched brands', async () => {
    const f = setup([admin, elsewhere]);
    const read = sinon.stub(f.service, 'getUsersForBrand').returns(of([{ ...user('active'), roles: [admin] }]));
    await f.service.removeRoleForBrand(f.brand, 'u', 1);
    assert.deepEqual(read.args, [['b']]);
    assert.deepEqual(f.changeMembership.args, [['u', '1', '3']]);
  });

  it('requires optional dependencies before destructive writes', async () => {
    const f = setup();
    const { addMemberships, ...repository } = f.input.repository;
    const service = new Services.Users({ ...f.input, repository });
    await assert.rejects(first(service.updateUserRoles('u', [3], 'b')), /addMemberships/);
    await assert.rejects(service.updateUserRolesForBrand(f.brand, 'u', ['Guest']), /getRolesWithBrand/);
    assert(!f.removeMemberships.called && !addMemberships.called);
  });
});

describe('Injected user audit', () => {
  function history(direct: unknown[], admin: unknown[] = []) {
    const f = fixture();
    f.one.resolves(user('u', { username: 'Alice' }));
    f.list.onFirstCall().resolves(direct);
    f.list.onSecondCall().resolves(admin);
    return f;
  }
  const login = { id: 'login', action: 'login', user: { id: 'u', username: 'Alice' } };
  const credentials = {
    rawHEADERS: ['aUtHoRiZaTiOn', 'private', 'Accept', 'json', 'X-Forwarded-For', 'private'],
    extra: JSON.stringify({ password: 'private', keep: true }),
    nested: { cookie: 'private', apiToken: 'private', secret: 'private' },
  };

  it('scopes shared-account history before truncation and omits rows without a trusted brand', async () => {
    const f = history([
      { ...login, additionalContext: '{"brandId":"b"}', createdAt: new Date(0) },
      ...Array.from({ length: 101 }, (_, i) => ({
        ...login,
        id: String(i),
        createdAt: new Date(i + 1),
        additionalContext: { brandId: 'foreign' },
      })),
      ...[{}, '{broken', { brandId: ['b'] }, { nested: { brandId: 'b' } }].map((additionalContext, i) => ({
        ...login,
        id: 'invalid' + i,
        additionalContext,
      })),
    ]);
    const result = await f.service.getUserAudit('u', 'b');
    assert.deepEqual(
      result.records.map(x => x.id),
      ['login']
    );
    assert.deepEqual(result.summary, { returnedCount: 1, truncated: false });
  });
  it('uses stored identity before legacy names and targets both storage formats', async () => {
    const f = history([
      login,
      { ...login, id: 'legacy', user: { username: 'ALICE' } },
      { ...login, id: 'other', user: { id: 'v', username: 'Alice' } },
      { ...login, id: 'blank', user: {} },
      { ...login, id: 'wrong', action: 'disable-user' },
    ]);
    const result = await f.service.getUserAudit('u');
    assert.deepEqual(
      result.records.map(x => x.id),
      ['login', 'legacy']
    );
    sinon.assert.calledTwice(f.list);
    assert.deepEqual(f.list.firstCall.args, [
      'useraudit',
      { action: ['login', 'logout'], or: [{ 'user.id': 'u' }, { 'user.username': 'Alice' }] },
    ]);
    assert.deepEqual(f.list.secondCall.args, [
      'useraudit',
      {
        action: ['disable-user', 'enable-user', 'link-accounts'],
        or: [
          ...['userId', 'primaryUserId', 'secondaryUserId'].map(key => ({
            additionalContext: { contains: '"' + key + '":"u"' },
          })),
          ...['userId', 'primaryUserId', 'secondaryUserId'].map(key => ({ ['additionalContext.' + key]: 'u' })),
        ],
      },
    ]);
  });
  it('deduplicates before taking the newest 100 with updatedAt fallback', async () => {
    const rows = Array.from({ length: 101 }, (_, i) => ({
      ...login,
      id: String(i),
      createdAt: 'bad',
      updatedAt: new Date(i),
    }));
    const result = await history([...rows, rows[100]]).service.getUserAudit('u');
    assert.deepEqual(result.summary, { returnedCount: 100, truncated: true });
    assert.deepEqual(
      result.records.map(x => x.id),
      rows
        .slice(1)
        .reverse()
        .map(x => x.id)
    );
    assert.equal(result.records[0].timestamp, new Date(100).toISOString());
  });
  it('matches exact admin subjects, describes link direction and sanitizes every action', async () => {
    const admin = (action: string, key: string, id = 'u') => ({
      id: action + key + id,
      action,
      user: { username: 'admin', name: 'Admin', email: 'a@example.invalid' },
      additionalContext: JSON.stringify({ ...credentials, [key]: id, brandId: 'b' }),
    });
    const f = history(
      [{ ...login, additionalContext: { ...credentials, brandId: 'b' } }],
      [
        admin('disable-user', 'userId'),
        admin('enable-user', 'userId'),
        admin('link-accounts', 'primaryUserId'),
        admin('link-accounts', 'secondaryUserId'),
        admin('disable-user', 'userId', 'uu'),
        admin('link-accounts', 'userId'),
      ]
    );
    const result = await f.service.getUserAudit('u', 'b');
    assert.equal(result.records.length, 5);
    assert.match(result.records[3].details, /primary account/);
    assert.match(result.records[4].details, /secondary alias/);
    assert.deepEqual(result.records[1].actor, { username: 'admin', name: 'Admin', email: 'a@example.invalid' });
    assert(!JSON.stringify(result).includes('private'));
    for (const row of result.records) {
      assert.equal(row.rawAdditionalContext, JSON.stringify(row.parsedAdditionalContext));
      assert.match(row.rawAdditionalContext ?? '', /Accept/);
      assert.match(row.rawAdditionalContext ?? '', /keep/);
    }
  });
  it('never returns malformed raw text or treats it as an admin subject', async () => {
    const f = history(
      [{ ...login, additionalContext: 'private' }],
      [{ ...login, id: 'admin', action: 'disable-user', additionalContext: '{"userId":"u","private"' }]
    );
    const result = await f.service.getUserAudit('u');
    assert.equal(result.records.length, 1);
    assert(result.records[0].parseError);
    assert.equal(result.records[0].parsedAdditionalContext, null);
    assert(!JSON.stringify(result).includes('private'));
  });
  it('rejects invalid scopes and missing users before listing and never retries unbounded', async () => {
    const f = fixture();
    await assert.rejects(f.service.getUserAudit(' '));
    await assert.rejects(f.service.getUserAudit('u', ''));
    sinon.assert.notCalled(f.one);
    await assert.rejects(f.service.getUserAudit('u'), /User not found/);
    sinon.assert.notCalled(f.list);
    f.one.resolves(user('u', { username: '' }));
    f.list.rejects(new Error('private'));
    await assert.rejects(f.service.getUserAudit('u'), /unbounded fallback/);
    sinon.assert.calledOnceWithExactly(f.list, 'useraudit', { action: ['login', 'logout'], or: [{ 'user.id': 'u' }] });
  });
  it('snapshots frozen profiles and class contexts before storage and binds the observer', async () => {
    class Details {
      brandId = 'b';
      portalId = 'portal';
      rolesMerged = false;
      recordsRewritten = 0;
      headers = credentials;
      path = '/login';
      extra = 'local';
    }
    const details = new Details();
    const attributes = { token: 'private', keep: 'before' };
    const actor = Object.freeze({ ...user('u'), password: 'private', additionalAttributes: attributes });
    const f = fixture();
    const emitSecurityEvent = sinon.stub().resolves();
    const input = { ...f.input, emitSecurityEvent };
    const add = new Services.Users(input).addUserAuditEvent;
    const saved = { id: 'saved' };
    f.create.resolves(saved);
    const pending = add(actor, 'login', details);
    sinon.assert.notCalled(emitSecurityEvent);
    attributes.keep = 'after';
    details.path = '/changed';
    assert.equal(await pending, saved);
    assert.equal(actor.password, 'private');
    sinon.assert.calledOn(emitSecurityEvent, input);
    sinon.assert.calledOnceWithExactly(
      emitSecurityEvent,
      { id: 'u', username: 'u', email: actor.email, additionalAttributes: { keep: 'before' } },
      'login',
      { brandId: 'b', portalId: 'portal', rolesMerged: false, recordsRewritten: 0, path: '/login' }
    );
    const [, row] = f.create.firstCall.args;
    assert.equal(row.user.additionalAttributes, '{"keep":"before"}');
    assert.equal(JSON.parse(row.additionalContext).extra, 'local');
    assert(!JSON.stringify(row).includes('private'));
  });
  it('skips absent users and never emits when persistence fails', async () => {
    const f = fixture(),
      emitSecurityEvent = sinon.stub();
    const service = new Services.Users({ ...f.input, emitSecurityEvent });
    assert.equal(await service.addUserAuditEvent(null, 'logout', {}), null);
    sinon.assert.notCalled(f.create);
    f.create.rejects(new Error('storage'));
    await assert.rejects(service.addUserAuditEvent(user('u'), 'login', {}), /storage/);
    sinon.assert.notCalled(emitSecurityEvent);
  });
  it('awaits the observer and isolates synchronous and asynchronous failures', async () => {
    const f = fixture(),
      emitSecurityEvent = sinon.stub();
    const service = new Services.Users({ ...f.input, emitSecurityEvent });
    const saved = { id: 'saved' };
    f.create.resolves(saved);
    emitSecurityEvent.onFirstCall().throws(new Error('private'));
    let finished = false;
    emitSecurityEvent.onSecondCall().callsFake(async () => {
      await new Promise(resolve => setImmediate(resolve));
      finished = true;
      throw new Error('private');
    });
    for (let i = 0; i < 2; i++) assert.equal(await service.addUserAuditEvent(user('u'), 'logout', {}), saved);
    assert(finished);
    sinon.assert.calledTwice(f.input.log.error);
    sinon.assert.alwaysCalledWithExactly(f.input.log.error, 'Failed to emit user audit security event');
  });
  it('sanitizes encoded attributes and malformed nested context without mutating input', async () => {
    const f = fixture(),
      emitSecurityEvent = sinon.stub().resolves();
    const service = new Services.Users({ ...f.input, emitSecurityEvent });
    const context = Object.freeze({ brandId: 'b', body: '{"token":"private"', method: ['GET'] });
    await service.addUserAuditEvent(
      { username: 'actor', additionalAttributes: JSON.stringify(credentials) },
      'enable-user',
      context
    );
    assert(!JSON.stringify([f.create.args, emitSecurityEvent.args]).includes('private'));
    assert.deepEqual(emitSecurityEvent.firstCall.args[2], { brandId: 'b' });
    assert.equal(context.body, '{"token":"private"');
  });

  class AuditRequest {
    brandId = 'b';
    portalId = 'portal';
    method = 'GET';
    url = '/login?access_token=private&language=en';
    originalUrl = '/login?id_token=private';
    path = '/site/portal/preview/private.css';
    headers = Object.freeze({ referer: 'https://example.invalid/login?code=private', host: 'example.invalid' });
    rawHeaders = Object.freeze(['ReFeReR', '/login?key=private', 'Accept', 'application/json']);
    query = Object.freeze({ code: 'private', KEY: 'private', language: 'en' });
    data = JSON.stringify({ url: '/login?api_key=private', code: 'public' });
  }

  it('sanitizes request URLs before storage and event dispatch without changing frozen request details', async () => {
    const f = fixture(),
      emitSecurityEvent = sinon.stub().resolves();
    const service = new Services.Users({ ...f.input, emitSecurityEvent });
    const request = Object.freeze(new AuditRequest());
    const before = JSON.stringify(request);
    await service.addUserAuditEvent(user('u'), 'login', request);
    assert.equal(JSON.stringify(request), before);
    assert(!JSON.stringify([f.create.args, emitSecurityEvent.args]).includes('private'));
    const stored = JSON.parse(f.create.firstCall.args[1].additionalContext);
    assert.equal(stored.url, '/login?access_token=REDACTED&language=en');
    assert.deepEqual(stored.query, { language: 'en' });
    assert.deepEqual(stored.rawHeaders, ['ReFeReR', '/login?key=REDACTED', 'Accept', 'application/json']);
    assert.deepEqual(JSON.parse(stored.data), { url: '/login?api_key=REDACTED', code: 'public' });
    assert.deepEqual(emitSecurityEvent.firstCall.args[2], {
      brandId: 'b',
      portalId: 'portal',
      method: 'GET',
      path: '/site/portal/preview/REDACTED.css',
    });
  });

  it('redacts historical request paths in raw and parsed direct and admin contexts while retaining subjects', async () => {
    const request = Object.freeze(new AuditRequest());
    const admin = {
      ...login,
      id: 'admin',
      action: 'link-accounts',
      additionalContext: { ...request, secondaryUserId: 'u' },
    };
    const f = history(
      [{ ...login, additionalContext: JSON.stringify(request) }],
      [admin, { ...admin, id: 'other', additionalContext: { ...request, secondaryUserId: 'other' } }]
    );
    const result = await f.service.getUserAudit('u', 'b');
    assert.deepEqual(
      result.records.map(row => row.id),
      ['login', 'admin']
    );
    assert.match(result.records[1].details, /secondary alias/);
    for (const row of result.records) {
      assert(!JSON.stringify(row).includes('private'));
      assert.equal(row.rawAdditionalContext, JSON.stringify(row.parsedAdditionalContext));
      assert.match(row.rawAdditionalContext ?? '', /example.invalid/);
      assert.match(row.rawAdditionalContext ?? '', /language/);
    }
    assert.equal(admin.additionalContext.path, '/site/portal/preview/private.css');
  });

  it('returns the committed audit even if the observer and its diagnostic both fail', async () => {
    const f = fixture();
    const saved = Object.freeze({ id: 'saved' });
    f.create.resolves(saved);
    f.input.log.error.throws(new Error('diagnostic failure'));
    const service = new Services.Users({ ...f.input, emitSecurityEvent: sinon.stub().rejects(new Error('private')) });
    assert.equal(await service.addUserAuditEvent(user('u'), 'logout', {}), saved);
    sinon.assert.calledOnce(f.create);
    sinon.assert.calledOnceWithExactly(f.input.log.error, 'Failed to emit user audit security event');
  });
});

for (const method of ['disableUser', 'enableUser'] as const) {
  describe('Injected ' + method, () => {
    const loginDisabled = method === 'disableUser';
    const action = loginDisabled ? 'disable-user' : 'enable-user';
    const before = user('u', { loginDisabled: !loginDisabled });
    const after = user('u', { loginDisabled });

    function statusFixture() {
      const f = fixture();
      f.one.resolves(before);
      f.update.resolves([after]);
      const emit = sinon.stub().resolves();
      const service = new Services.Users({ ...f.input, emitSecurityEvent: emit });
      return { ...f, emit, service, change: () => service[method]('u', 'operator', 'b') };
    }

    it('updates only the legacy target and awaits audit storage before notifying the observer', async () => {
      const f = statusFixture();
      const saved = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      f.create.callsFake(() => {
        started.resolve();
        return saved.promise;
      });
      f.emit.rejects(new Error('observer failed'));
      const pending = f.change();
      await started.promise;
      sinon.assert.notCalled(f.emit);
      sinon.assert.calledOnceWithExactly(f.one, 'user', { id: 'u' });
      sinon.assert.calledOnceWithExactly(
        f.update,
        'user',
        { id: 'u', accountLinkState: { '!=': 'linked-alias' } },
        {
          loginDisabled,
        }
      );
      assert.equal(before.loginDisabled, !loginDisabled);
      const [entity, row] = f.create.firstCall.args;
      assert.equal(entity, 'useraudit');
      assert.equal(row.user.username, 'operator');
      assert.equal(row.action, action);
      assert.deepEqual(JSON.parse(row.additionalContext), { userId: 'u', brandId: 'b' });
      saved.resolve();
      assert.equal(await pending, undefined);
      sinon.assert.callOrder(f.one, f.update, f.create, f.emit);
      sinon.assert.calledOnce(f.emit);
      assert.deepEqual(f.emit.firstCall.args.slice(1), [action, { userId: 'u', brandId: 'b' }]);
    });

    it('rejects malformed target, actor and brand before reading or writing', async () => {
      const f = statusFixture();
      for (const value of [undefined, null, '', '  ', 1, true, ['u'], { id: 'u' }]) {
        for (const args of [
          [value, 'actor', 'b'],
          ['u', value, 'b'],
          ['u', 'actor', value],
        ]) {
          await assert.rejects(Reflect.apply(f.service[method], f.service, args));
        }
      }
      for (const call of [f.one, f.update, f.create, f.emit]) sinon.assert.notCalled(call);
    });

    it('rejects a missing, mismatched or linked account before writing', async () => {
      const f = statusFixture();
      for (const row of [null, user('other')]) {
        f.one.resolves(row);
        await assert.rejects(f.change(), /User not found/);
      }
      f.one.resolves(user('u', { accountLinkState: 'linked-alias' }));
      await assert.rejects(f.change(), {
        message: loginDisabled
          ? 'Cannot disable a linked alias user. Disable the primary account instead.'
          : 'Cannot enable a linked alias user. Enable the primary account instead.',
      });
      for (const call of [f.update, f.create, f.emit]) sinon.assert.notCalled(call);
    });

    it('withholds success for a lost target, changed alias, wrong status, ID or count', async () => {
      const f = statusFixture();
      for (const rows of [
        [],
        [user('u', { loginDisabled, accountLinkState: 'linked-alias' })],
        [before],
        [user('other', { loginDisabled })],
        [after, after],
      ]) {
        f.update.resolves(rows);
        await assert.rejects(f.change(), /User not found/);
      }
      sinon.assert.notCalled(f.create);
      sinon.assert.notCalled(f.emit);
    });

    it('does not audit a failed write', async () => {
      const f = statusFixture();
      const failure = new Error('update failed');
      f.update.rejects(failure);
      await assert.rejects(f.change(), failure);
      sinon.assert.calledOnce(f.update);
      sinon.assert.notCalled(f.create);
      sinon.assert.notCalled(f.emit);
    });

    it('propagates audit failure without a retry, compensating write or notification', async () => {
      const f = statusFixture();
      const failure = new Error('audit failed');
      f.create.rejects(failure);
      await assert.rejects(f.change(), failure);
      sinon.assert.calledOnce(f.update);
      sinon.assert.calledOnce(f.create);
      sinon.assert.notCalled(f.emit);
    });
  });
}

describe('Injected pending record access', () => {
  const id = '0123456789abcdef01234567';
  const pending = ' Pending@example.invalid ';
  const rows = Object.freeze(['a', 'b', 'c'].map(redboxOid => Object.freeze({ redboxOid })));
  function setup() {
    const { one, input } = fixture();
    one.resolves(user(id, { username: 'direct', accountLinkState: 'active', linkedPrimaryUserId: '' }));
    const find = sinon.stub().resolves(rows);
    const grant = sinon.stub().resolves({ wasPersisted: () => true, requestId: 'saved' });
    const recordAccess = {
      storage: { records: { find } },
      records: { mutateMetaInternal: sinon.stub().throws(), provideUserAccessAndRemovePendingAccess: grant },
    };
    return { one, input, find, grant, recordAccess, service: new Services.Users({ ...input, recordAccess }) };
  }

  it('queries both exact pending paths and waits for each persisted grant including warnings', async () => {
    const { one, find, grant, service } = setup();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    grant.onFirstCall().callsFake(async () => {
      entered.resolve();
      await release.promise;
      return { wasPersisted: () => true, warnings: ['delayed'], requestId: 'saved' };
    });
    const result = service.findAndAssignAccessToRecords(pending, id);
    await Promise.race([entered.promise, result]);
    assert.equal(grant.callCount, 1);
    release.resolve();
    assert.equal(await result, 3);
    assert.deepEqual(one.args, [['user', { id }]]);
    assert.deepEqual(find.args, [
      [{ $or: [{ 'authorization.editPending': pending }, { 'authorization.viewPending': pending }] }],
    ]);
    assert.deepEqual(
      grant.args,
      rows.map(row => [row.redboxOid, 'direct', pending])
    );
  });

  it('resolves an ordinary username and returns zero for an empty search', async () => {
    const { service, one, find, grant } = setup();
    find.resolves([]);
    assert.equal(await service.findAndAssignAccessToRecords(pending, 'direct'), 0);
    assert.deepEqual(one.args, [['user', { username: 'direct' }]]);
    assert.equal(find.callCount, 1);
    assert.equal(grant.callCount, 0);
  });

  it('grants only to the resolved primary of a linked user', async () => {
    const { service, one, grant } = setup();
    one.onFirstCall().resolves(user(id, { accountLinkState: 'linked-alias', linkedPrimaryUserId: 'p' }));
    one.onSecondCall().resolves(user('p', { username: 'primary', linkedPrimaryUserId: '' }));
    assert.equal(await service.findAndAssignAccessToRecords(pending, id), 3);
    assert.deepEqual(one.secondCall.args, ['user', { id: 'p' }]);
    assert.deepEqual(
      grant.args,
      rows.map(row => [row.redboxOid, 'primary', pending])
    );
  });

  it('fails before lookup when either record dependency is unavailable', async () => {
    const { one, input, recordAccess, find } = setup();
    await assert.rejects(new Services.Users(input).findAndAssignAccessToRecords(pending, id), /mutation provider/);
    for (const key of ['storage', 'records']) {
      const partial = { ...recordAccess };
      Reflect.deleteProperty(partial, key);
      await assert.rejects(
        new Services.Users({ ...input, recordAccess: partial }).findAndAssignAccessToRecords(pending, id),
        /mutation provider/
      );
    }
    assert.equal(one.callCount + find.callCount, 0);
  });

  it('rejects blanks and nonscalars before any account lookup', async () => {
    const { one, service } = setup();
    for (const bad of [null, undefined, [], {}, 42, '', '  ']) {
      for (const args of [
        [bad, id],
        [pending, bad],
      ]) {
        await assert.rejects(Reflect.apply(service.findAndAssignAccessToRecords, service, args), /Invalid pending/);
      }
    }
    assert.equal(one.callCount, 0);
  });

  it('never substitutes a same-text username for an absent Mongo ID', async () => {
    const { service, one, find } = setup();
    one.withArgs('user', { id }).resolves(null);
    one.withArgs('user', { username: id }).resolves(user('other', { username: id }));
    await assert.rejects(service.findAndAssignAccessToRecords(pending, id), /User not found/);
    assert.deepEqual(one.args, [['user', { id }]]);
    assert.equal(find.callCount, 0);
  });

  it('rejects mismatched accounts, absent usernames and empty names', async () => {
    const { service, one, find } = setup();
    for (const row of [user('wrong'), { id }, user(id, { username: ' ' })]) {
      one.resolves(row);
      await assert.rejects(service.findAndAssignAccessToRecords(pending, id), /User not found/);
    }
    await assert.rejects(service.findAndAssignAccessToRecords(pending, 'missing'), /User not found/);
    assert.equal(find.callCount, 0);
  });

  it('rejects missing, self-referential and malformed primary references', async () => {
    const { service, one, find } = setup();
    for (const linkedPrimaryUserId of [undefined, null, id, '', ' ', ['p'], 42]) {
      one.resolves({ id, username: 'alias', accountLinkState: 'linked-alias', linkedPrimaryUserId });
      await assert.rejects(service.findAndAssignAccessToRecords(pending, id), /Invalid linked/);
    }
    assert.equal(one.callCount, 7);
    assert.equal(find.callCount, 0);
  });

  it('rejects unresolved, mismatched, unnamed and nested primary accounts', async () => {
    const { service, one, find } = setup();
    one.withArgs('user', { id }).resolves(user(id, { linkedPrimaryUserId: 'p' }));
    for (const primary of [
      null,
      user('wrong'),
      user('p', { username: ' ' }),
      user('p', { accountLinkState: 'linked-alias' }),
      user('p', { linkedPrimaryUserId: 'q' }),
    ]) {
      one.withArgs('user', { id: 'p' }).resolves(primary);
      await assert.rejects(service.findAndAssignAccessToRecords(pending, id), /Invalid linked/);
    }
    assert.equal(find.callCount, 0);
  });

  for (const kind of ['direct', 'linked']) {
    function withGrantee(username: string) {
      const f = setup();
      const target = kind === 'linked' ? 'primary' : id;
      if (kind === 'linked') {
        f.one
          .withArgs('user', { id })
          .resolves(user(id, { accountLinkState: 'linked-alias', linkedPrimaryUserId: target }));
      }
      f.one.withArgs('user', { id: target }).resolves(user(target, { username }));
      return f;
    }

    it(`rejects padded ${kind} grantees before the writer can trim their names`, async () => {
      for (const name of [' Member Name', 'Member Name\t']) {
        const { service, grant } = withGrantee(name);
        await assert.rejects(service.findAndAssignAccessToRecords(pending, id), {
          message: 'Invalid pending access username',
        });
        assert.equal(grant.callCount, 0);
      }
    });

    it(`returns zero for a padded ${kind} grantee without pending records`, async () => {
      const { service, find, grant } = withGrantee(' Member Name ');
      find.resolves([]);
      assert.equal(await service.findAndAssignAccessToRecords(pending, id), 0);
      assert.equal(grant.callCount, 0);
    });

    it(`preserves interior spaces in a ${kind} grantee's name`, async () => {
      const { service, grant } = withGrantee('Member Name');
      assert.equal(await service.findAndAssignAccessToRecords(pending, id), 3);
      assert.deepEqual(
        grant.args,
        rows.map(row => [row.redboxOid, 'Member Name', pending])
      );
    });
  }

  for (const gap of [0, 1]) {
    it(`rejects a sparse result at index ${gap} before granting any record`, async () => {
      const { service, find, grant } = setup();
      const sparse = [...rows];
      delete sparse[gap];
      find.resolves(Object.freeze(sparse));
      await assert.rejects(service.findAndAssignAccessToRecords(pending, id), /Invalid pending record oid/);
      assert.equal(grant.callCount, 0);
    });
  }

  it('snapshots every oid before the first grant can change the search results', async () => {
    const { service, find, grant } = setup();
    const results = rows.map(row => ({ ...row }));
    find.resolves(results);
    grant.onFirstCall().callsFake(async () => {
      results[1].redboxOid = 'changed';
      return { wasPersisted: () => true, requestId: 'saved' };
    });
    assert.equal(await service.findAndAssignAccessToRecords(pending, id), 3);
    assert.deepEqual(
      grant.args,
      rows.map(row => [row.redboxOid, 'direct', pending])
    );
  });

  it('checks every oid before starting the first grant', async () => {
    const { service, find, grant } = setup();
    for (const redboxOid of [undefined, null, 42, [], ' ']) {
      find.resolves([rows[0], { redboxOid }]);
      await assert.rejects(service.findAndAssignAccessToRecords(pending, id), /Invalid pending record oid/);
    }
    assert.equal(grant.callCount, 0);
  });

  it('stops on a nonpersisted result and reports only the request identifier', async () => {
    const { service, grant } = setup();
    grant.onSecondCall().resolves({ wasPersisted: () => false, requestId: 'request-2', message: pending });
    await assert.rejects(service.findAndAssignAccessToRecords(pending, id), {
      message: 'Pending record access mutation failed (request request-2).',
    });
    assert.equal(grant.callCount, 2);
  });

  it('propagates lookup, search and mutation errors without retry or further grants', async () => {
    for (const stage of ['one', 'find', 'grant'] as const) {
      const f = setup();
      const error = new Error(stage);
      f[stage].onCall(stage === 'grant' ? 1 : 0).rejects(error);
      await assert.rejects(f.service.findAndAssignAccessToRecords(pending, id), reason => reason === error);
      assert.equal(f.one.callCount, 1);
      assert.equal(f.find.callCount, stage === 'one' ? 0 : 1);
      assert.equal(f.grant.callCount, stage === 'grant' ? 2 : 0);
    }
  });
});

describe('scoped membership and primary identity', () => {
  const admin = { id: 'admin', name: 'Admin', branding: 'b' };
  const guest = { id: 'guest', name: 'Guest', branding: 'b' };

  it('blocks both scoped mutations when only the primary ID identifies the alias', async () => {
    const f = fixture();
    f.one.resolves(user('u', { linkedPrimaryUserId: 'p', roles: [admin] }));
    await assert.rejects(f.service.updateUserRolesForBrand(f.brand, 'u', ['Guest']), /linked account/);
    await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', 'admin'), /not found/);
    sinon.assert.notCalled(f.roles.getRolesWithBrand);
    sinon.assert.notCalled(f.changeMembership);
    sinon.assert.notCalled(f.addMemberships);
    sinon.assert.notCalled(f.removeMemberships);
  });

  it('requires another independent Admin even if an enabled primary has a secondary with Admin', async () => {
    const f = fixture();
    f.one.resolves(user('u', { roles: [admin] }));
    f.roles.getRolesWithBrand.returns(of([admin, guest]));
    f.roles.getDefUnathenticatedRole.returns(guest);
    f.list.withArgs('role', { branding: 'b' }).resolves([admin, guest]);
    const primary = { ...user('p'), loginDisabled: false, roles: [guest] };
    f.list.withArgs('user', { id: ['p'] }).resolves([primary]);
    sinon.stub(f.service, 'getUsersForBrand').returns(of([
      { ...user('u'), roles: [admin] }, primary, { ...user('alias'), roles: [admin], linkedPrimaryUserId: 'p' },
    ]));
    await assert.rejects(f.service.updateUserRolesForBrand(f.brand, 'u', ['Guest']), /last active Admin/);
    await assert.rejects(f.service.removeRoleForBrand(f.brand, 'u', 'admin'), /last active Admin/);
    sinon.assert.notCalled(f.changeMembership);
    sinon.assert.notCalled(f.addMemberships);
    sinon.assert.notCalled(f.removeMemberships);
  });

  it('allows independent active members with absent, null or empty primary IDs', async () => {
    for (const primary of [{}, { linkedPrimaryUserId: null }, { linkedPrimaryUserId: '' }]) {
      const f = fixture();
      f.one.resolves({ ...user('u', { roles: [guest, admin], accountLinkState: 'active' }), ...primary });
      f.roles.getRolesWithBrand.returns(of([admin, guest]));
      await f.service.removeRoleForBrand(f.brand, 'u', 'guest');
      assert.deepEqual(f.changeMembership.args, [['u', 'guest', undefined]]);
    }
  });
});
