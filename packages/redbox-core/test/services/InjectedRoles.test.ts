import assert from 'node:assert/strict';
import { firstValueFrom, Observable, of } from 'rxjs';
import * as sinon from 'sinon';
import { Services } from '../../src/identity/Roles';
import { Services as Host } from '../../src/services/RolesService';
import { assertJsonValue } from '../../src/persistence/cache/validation';
import * as identity from '../../src/persistence/identity/runtime';
import { captureGlobals } from './testHelper';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { UserModel } from '../../src/model/storage/UserModel';
import { createSinonStubLogger } from '../logger.test';

function fixture() {
  const log = createSinonStubLogger(sinon);
  const brand = Object.assign(new BrandingModel(), { id: 'one', name: 'example' });
  const user = Object.assign(new UserModel(), { email: 'private@example.invalid' });
  brand.roles = ['Admin', 'Researcher', 'Guest', 'Custom'].map(name =>
    Object.assign(new RoleModel(), { id: name.toLowerCase(), name, users: [user] })
  );
  const repository = {
    list: sinon.stub().resolves(brand.roles),
    create: sinon.stub().resolves({ id: 'created' }),
    assignBrandRoles: sinon.stub().resolves(),
    update: sinon.stub().resolves([brand.roles[0]]),
    one: sinon.stub(), remove: sinon.stub(), findOrCreateWorkspace: sinon.stub(),
    memberships: sinon.stub(), changeMembership: sinon.stub(), addMemberships: sinon.stub(),
    removeMemberships: sinon.stub(), replaceMemberships: sinon.stub(), verifyPassword: sinon.stub(),
    findByApiTokenHash: sinon.stub(),
  };
  const refreshBrand = sinon.stub().resolves();
  const loadBrands = sinon.stub().returns(of(brand));
  const roles = new Services.Roles({
    repository, log, refreshBrand, loadBrands,
    defaultBrand: () => brand,
    roles: () => [{ name: 'Admin' }, { name: 'Guest' }],
    auth: name => {
      assert.equal(name, brand.name);
      return { active: ['oidc', 'hidden', 'local', 'oidc'], aaf: { defaultRole: 'Custom' }, defaultRole: 'Guest' };
    },
  });
  return { roles, brand, repository, refreshBrand, loadBrands, log, user };
}

describe('injected roles', () => {
  it('resolves configured and missing roles and keeps hierarchy slots in order', () => {
    const { roles, brand } = fixture();
    const [admin, researcher, guest, custom] = brand.roles;
    assert.equal(roles.getAdminFromBrand(brand), admin);
    assert.equal(roles.getAdminFromRoles(brand.roles), admin);
    assert.equal(roles.getRoleByName(brand, 'Custom'), custom);
    assert.equal(roles.getRole(brand, 'Missing'), undefined);
    assert.equal(roles.getDefAuthenticatedRole(brand), custom);
    assert.equal(roles.getDefUnathenticatedRole(brand), guest);
    assert.deepEqual(roles.getNestedRoles('Admin', brand.roles), [admin, undefined, researcher, guest]);
    assert.deepEqual(roles.getNestedRoles('Custom', brand.roles), []);
    assert.deepEqual(roles.getRoleIds(brand.roles, ['Guest', 'Admin']), ['admin', 'guest']);
  });

  it('defers the populated query and shares its first result or error per call', async () => {
    const { roles, brand, repository } = fixture();
    const query = roles.getRolesWithBrand(brand);
    sinon.assert.notCalled(repository.list);
    const [a, b] = await Promise.all([firstValueFrom(query), firstValueFrom(query)]);
    assert.equal(a, b);
    sinon.assert.calledOnceWithExactly(repository.list, 'role', { branding: brand.id }, { populate: ['users'] });
    const failure = new Error('list failed');
    repository.list.rejects(failure);
    const failed = roles.getRolesWithBrand(brand);
    for (let i = 0; i < 2; i++) await assert.rejects(firstValueFrom(failed), error => error === failure);
    sinon.assert.calledTwice(repository.list);
  });

  it('assigns once and waits for cache refresh without logging populated user details', async () => {
    const { roles, brand, repository, refreshBrand, log, user } = fixture();
    roles.getDefAuthenticatedRole(brand);
    const existing = await roles.createRoleWithBrand(brand, 'Guest');
    assert.ok(existing);
    assert.equal(await firstValueFrom(existing), brand);
    const gate = Promise.withResolvers<void>();
    refreshBrand.returns(gate.promise);
    let done = false;
    const pending = roles.createRoleWithBrand(brand, 'New').then(() => { done = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(done, false);
    sinon.assert.calledOnceWithExactly(repository.create, 'role', { name: 'New', branding: brand.id });
    sinon.assert.calledOnceWithExactly(repository.assignBrandRoles, brand.id, ['created']);
    sinon.assert.calledOnceWithExactly(refreshBrand, brand.id);
    sinon.assert.callOrder(repository.create, repository.assignBrandRoles, refreshBrand);
    gate.resolve();
    await pending;
    assert.ok(!JSON.stringify(log.verbose.args).includes(user.email));
  });

  it('skips existing admins and reloads brands after all configured roles are assigned', async () => {
    const { roles, brand, repository, loadBrands } = fixture();
    assert.equal(await firstValueFrom(roles.bootstrap(brand)), brand);
    sinon.assert.notCalled(repository.create);
    repository.create.onFirstCall().resolves({ id: 'admin' }).onSecondCall().resolves({ id: 'guest' });
    assert.equal(await firstValueFrom(roles.bootstrap({ ...brand, id: 'other', roles: [] })), brand);
    assert.deepEqual(repository.create.args, [['role', { name: 'Admin' }], ['role', { name: 'Guest' }]]);
    assert.deepEqual(repository.assignBrandRoles.args, [[brand.id, ['admin']], [brand.id, ['guest']]]);
    sinon.assert.calledOnce(loadBrands);
    assert.ok(loadBrands.firstCall.calledAfter(repository.assignBrandRoles.lastCall));
  });

  it('filters sign-in methods and projects only admin-facing role fields', () => {
    const { roles, brand, user } = fixture();
    assert.deepEqual(roles.getSignInMethods(brand), ['oidc', 'local']);
    const summary = roles.adminRoleSummary(brand, brand.roles);
    assert.deepEqual(summary.filter(role => role.isDefault), [{
      id: 'guest', name: 'Guest', description: '', descriptionKey: 'admin-roles-description-guest', isDefault: true,
    }]);
    assert.equal(summary[3].descriptionKey, null);
    assert.ok(!JSON.stringify(summary).includes(user.email));
  });

  it('validates before writing, trims, clears and rejects another brand’s role', async () => {
    const { roles, brand, repository } = fixture();
    for (const invalid of ['x'.repeat(501), 'a\0b', 'a\x7fb']) {
      await assert.rejects(roles.updateDescription(brand, 'admin', invalid), /plain text/);
    }
    sinon.assert.notCalled(repository.update);
    for (const text of ['x'.repeat(500), '  example  ', '']) {
      await roles.updateDescription(brand, 'admin', text);
      assert.deepEqual(repository.update.lastCall.args, ['role', { id: 'admin', branding: brand.id }, { description: text.trim() }]);
    }
    repository.update.resolves([]);
    await assert.rejects(roles.updateDescription(brand, 'foreign', 'change'), /not found/);
  });
});

describe('role service compatibility', () => {
  it('passes the original populated JSON rows through both services', async () => {
    const { roles, brand, repository } = fixture();
    const rows = [{ id: 'r', name: 'Admin', branding: brand.id, users: [{ id: 'u', name: 'Example' }] }];
    repository.list.resolves(rows);
    const getRepository = sinon.stub(identity, 'getIdentityRepositories').returns(repository);
    try {
      for (const service of [roles, new Host.Roles()]) {
        const result = await firstValueFrom(service.getRolesWithBrand(brand));
        assertJsonValue(result);
        assert.equal(result, rows);
        assert.equal(result[0], rows[0]);
        assert.equal(Object.hasOwn(result[0], 'description'), false);
      }
    } finally {
      getRepository.restore();
    }
  });

  it('keeps hook config extensions and resolves new host roles to the brand after refresh', async () => {
    class Hook extends Host.Roles {
      description() {
        return this.getConfigRole('Admin')['description'];
      }
    }
    const { brand, repository, refreshBrand } = fixture();
    const restore = captureGlobals('sails', 'BrandingService');
    const getRepository = sinon.stub(identity, 'getIdentityRepositories').returns(repository);
    try {
      Reflect.set(globalThis, 'sails', { log: createSinonStubLogger(sinon), config: { auth: { roles: [{ name: 'Admin', description: 'Extended' }] } } });
      Reflect.set(globalThis, 'BrandingService', { refreshBrandingCache: refreshBrand });
      const hook = new Hook();
      assert.equal(hook.description(), 'Extended');
      const refresh = Promise.withResolvers<void>();
      refreshBrand.returns(refresh.promise);
      const creation: Promise<BrandingModel | Observable<BrandingModel>> = hook.createRoleWithBrand(brand, 'New');
      let finished = false;
      const completion = creation.then(result => { finished = true; return result; });
      await new Promise(resolve => setImmediate(resolve));
      sinon.assert.calledOnceWithExactly(refreshBrand, brand.id);
      assert.equal(finished, false);
      refresh.resolve();
      assert.equal(await completion, brand);
      const existing = await hook.createRoleWithBrand(brand, 'Guest');
      assert.ok(existing instanceof Observable);
      assert.equal(await firstValueFrom(existing), brand);
      sinon.assert.calledOnce(refreshBrand);
    } finally {
      getRepository.restore();
      restore();
    }
  });
});
