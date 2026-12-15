import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as sinon from 'sinon';
import { bootstrapDefaultAdministrator, bootstrapPathRules } from '../../src/identity/bootstrap';
import type { IdentityRepositories } from '../../src/persistence/identity/IdentityRepositories';

describe('identity bootstrap', () => {
  const administrator = Object.freeze({ name: 'Admin', id: 'a'.repeat(24) });
  const guest = Object.freeze({ name: 'Guest', id: 'b'.repeat(24) });
  const roles = Object.freeze([administrator, guest]);
  const defaults = Object.freeze({ adminUser: 'seed', adminPw: 'synthetic', email: 'seed@example.invalid' });
  const auth = Object.freeze({ local: Object.freeze({ default: defaults }) });
  const user = { id: 'c'.repeat(24), username: defaults.adminUser };

  function fixture() {
    const one = sinon.stub().resolves(null);
    const create = sinon.stub().resolves(user);
    const addMemberships = sinon.stub().resolves();
    const unexpected = (): never => assert.fail('unexpected repository operation');
    const repository: IdentityRepositories = {
      one,
      create,
      addMemberships,
      update: unexpected,
      list: unexpected,
      remove: unexpected,
      findOrCreateWorkspace: unexpected,
      memberships: unexpected,
      changeMembership: unexpected,
      removeMemberships: unexpected,
      replaceMemberships: unexpected,
      assignBrandRoles: unexpected,
      verifyPassword: unexpected,
      findByApiTokenHash: unexpected,
    };
    return { one, create, addMemberships, input: { repository, auth, administrator, roles } };
  }

  it('uses canonical storage keys even when form keys collide with other fields', async () => {
    const { input, one, create } = fixture();
    const token = 'synthetic-token';
    await bootstrapDefaultAdministrator({
      ...input,
      auth: { local: { usernameField: 'email', passwordField: 'name', default: { ...defaults, token } } },
    });
    sinon.assert.calledOnceWithExactly(one, 'user', { username: defaults.adminUser });
    sinon.assert.calledOnceWithExactly(create, 'user', {
      name: 'Local Admin',
      type: 'local',
      username: defaults.adminUser,
      password: defaults.adminPw,
      email: defaults.email,
      token: createHash('sha256').update(token).digest('base64'),
    });
  });

  it('waits for the single membership write and omits an unconfigured token', async () => {
    const { input, create, addMemberships } = fixture();
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    addMemberships.callsFake(() => {
      entered.resolve();
      return gate.promise;
    });
    let ready = false;
    const result = bootstrapDefaultAdministrator(input).then(row => {
      ready = true;
      return row;
    });
    await Promise.race([entered.promise, result]);
    assert.equal(ready, false);
    sinon.assert.calledOnceWithExactly(addMemberships, 'user', user.id, [administrator.id, guest.id]);
    assert.equal('token' in create.firstCall.args[1], false);
    gate.resolve();
    assert.equal(await result, user);
  });

  it('retains an existing administrator without requiring creation credentials or expanding roles', async () => {
    const { input, one, create, addMemberships } = fixture();
    one.onFirstCall().resolves(user);
    one.onSecondCall().resolves({ users: [user] });
    assert.equal(
      await bootstrapDefaultAdministrator({ ...input, auth: { local: { default: { adminUser: user.username } } } }),
      user
    );
    sinon.assert.calledWithExactly(one, 'role', { id: administrator.id }, { populate: ['users'] });
    sinon.assert.notCalled(create);
    sinon.assert.notCalled(addMemberships);
  });

  it('refuses to grant privileges to an unrelated account', async () => {
    const { input, one, create, addMemberships } = fixture();
    one.onFirstCall().resolves(user);
    one.onSecondCall().resolves({ users: [{ id: guest.id }] });
    await assert.rejects(bootstrapDefaultAdministrator(input), /without its administrator role/);
    sinon.assert.notCalled(create);
    sinon.assert.notCalled(addMemberships);
  });

  it('rejects incomplete credentials and invalid selected role IDs before any write', async () => {
    const { input, create, addMemberships } = fixture();
    for (const field of ['adminUser', 'adminPw', 'email']) {
      await assert.rejects(
        bootstrapDefaultAdministrator({ ...input, auth: { local: { default: { ...defaults, [field]: '' } } } }),
        /required/
      );
    }
    await assert.rejects(bootstrapDefaultAdministrator({ ...input, roles: [guest] }), /must belong/);
    for (const id of ['', 'invalid']) {
      await assert.rejects(
        bootstrapDefaultAdministrator({ ...input, roles: [administrator, { ...guest, id }] }),
        /valid role IDs/
      );
    }
    sinon.assert.notCalled(create);
    sinon.assert.notCalled(addMemberships);
  });

  it('rejects a sparse role selection before creating the account', async () => {
    const { input, create, addMemberships } = fixture();
    const selected = [...roles];
    selected[3] = guest;
    await assert.rejects(bootstrapDefaultAdministrator({ ...input, roles: Object.freeze(selected) }), /valid role IDs/);
    sinon.assert.notCalled(create);
    sinon.assert.notCalled(addMemberships);
  });

  for (const step of ['one', 'create', 'addMemberships'] as const) {
    it(`propagates ${step} failure without retrying or continuing`, async () => {
      const f = fixture();
      const failure = new Error(step);
      f[step].rejects(failure);
      await assert.rejects(bootstrapDefaultAdministrator(f.input), failure);
      assert.equal(f.create.callCount, step === 'one' ? 0 : 1);
      assert.equal(f.addMemberships.callCount, step === 'addMemberships' ? 1 : 0);
    });
  }

  const rules = Object.freeze([
    Object.freeze({ path: '/admin', role: 'Admin', can_read: true }),
    Object.freeze({ path: '/', role: 'Guest' }),
  ]);
  function policy() {
    const { input, create } = fixture();
    const roleId = sinon.spy((name: string) => roles.find(role => role.name === name)?.id);
    return {
      create,
      roleId,
      seed: { repository: input.repository, brandId: 'brand', rules, roleId, readRules: async () => [] },
    };
  }

  it('leaves stored policy alone and propagates read errors', async () => {
    const { create, roleId, seed } = policy();
    await bootstrapPathRules({ ...seed, readRules: async () => [{}] });
    await assert.rejects(
      bootstrapPathRules({
        ...seed,
        readRules: async () => {
          throw new Error('read failed');
        },
      }),
      /read failed/
    );
    sinon.assert.notCalled(roleId);
    sinon.assert.notCalled(create);
  });

  it('rejects a sparse policy before inserting its valid prefix', async () => {
    const { seed, create } = policy();
    const sparse = [...rules];
    sparse[3] = rules[1];
    await assert.rejects(bootstrapPathRules({ ...seed, rules: Object.freeze(sparse) }), /unavailable role/);
    sinon.assert.notCalled(create);
  });

  it('rejects a malformed later role ID before inserting any policy', async () => {
    const { seed, create } = policy();
    const roleId = (name: string) => (name === 'Admin' ? administrator.id : 'z'.repeat(24));
    await assert.rejects(bootstrapPathRules({ ...seed, roleId }), /unavailable role/);
    sinon.assert.notCalled(create);
  });

  it('resolves the complete frozen policy before inserting branded copies', async () => {
    const { create, seed } = policy();
    await assert.rejects(
      bootstrapPathRules({ ...seed, rules: [...rules, { path: '/unknown', role: 'Missing' }] }),
      /unavailable role/
    );
    sinon.assert.notCalled(create);
    await bootstrapPathRules(seed);
    assert.deepEqual(
      create.args,
      rules.map((rule, i) => ['pathrule', { ...rule, branding: seed.brandId, role: roles[i].id }])
    );
    assert.equal(rules[0].role, 'Admin');
  });

  it('stops on the first policy write failure', async () => {
    const { create, seed } = policy();
    create.rejects(new Error('write failed'));
    await assert.rejects(bootstrapPathRules(seed), /write failed/);
    sinon.assert.calledOnce(create);
  });
});
