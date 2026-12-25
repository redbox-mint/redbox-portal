import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { firstValueFrom } from 'rxjs';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { ApplicationRuntime } from '../../src/application';
import { portalReferencePlan } from '../../src/application/portal/reference';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry';
import { loadPortalConfiguration, portalSchema } from '../../src/configuration/portal';
import { bootstrapDefaultAdministrator } from '../../src/identity/bootstrap';
import { Services as Roles } from '../../src/identity/Roles';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import type { IdentityRepositories } from '../../src/persistence/identity/IdentityRepositories';
import { referenceIndexes } from '../../src/persistence/reference/preflight';
import { createRefreshManagedDefinition } from '../../src/services/createRefreshManagedDefinition';
import { Services, warmSanitizer } from '../../src/services/DomSanitizerService';
import { createSinonStubLogger } from '../logger.test';

describe('native portal startup contracts', () => {
  it('accepts explicit refresh booleans and rejects textual switches without truthiness coercion', () => {
    const mode = portalSchema.shape.appmode;
    const base = { bootstrapAlways: false, hidePlaceholderPages: false };
    for (const refreshConfiguredDefinitions of [true, false]) {
      assert.equal(mode.parse({ ...base, refreshConfiguredDefinitions }).refreshConfiguredDefinitions, refreshConfiguredDefinitions);
    }
    for (const value of ['false', 'true', '0', '1']) {
      assert.equal(mode.safeParse({ ...base, refreshConfiguredDefinitions: value }).success, false);
    }
  });

  it('restricts refresh uniqueness to managed rows for each definition identity', () => {
    const managed = referenceIndexes.filter(index => index.name === 'refresh_managed_definition');
    assert.deepEqual(managed.map(index => [index.collection, Object.keys(index.keys)]), [
      ['recordtype', ['branding', 'name']],
      ['workflowstep', ['recordType', 'name']],
      ['form', ['name', 'branding']],
    ]);
    for (const index of managed) {
      assert.equal(index.unique, true);
      assert.deepEqual(index.partialFilter, { refreshManaged: true });
    }
  });

  it('rejects a conflicting unmanaged form and recovers only a managed winner', async () => {
    const collision = Object.assign(new Error('duplicate'), { code: 'E_UNIQUE' });
    const identity = { name: 'linked', branding: 'default' };
    const repository = {
      async createDefinition(values: Record<string, unknown>): Promise<never> {
        assert.deepEqual(values, { ...identity, refreshManaged: true });
        throw collision;
      },
    };
    const attempt = (refreshManaged: boolean) => createRefreshManagedDefinition<{ id: string; refreshManaged: boolean }>(
      repository, identity, { name: 'wrong', refreshManaged: false }, async () => ({ id: 'winner', refreshManaged })
    );
    await assert.rejects(attempt(false), error => error === collision);
    assert.deepEqual(await attempt(true), { id: 'winner', refreshManaged: true });
  });

  it('stops before storage acquisition and migrations when persistence preparation rejects', async () => {
    const failure = new Error('reference indexes unavailable');
    const acquired = sinon.stub().throws(new Error('unexpected storage acquisition'));
    const migrations = sinon.stub().resolves();
    const app = new ApplicationRuntime({ config: {}, log: nothingLogger }, [{ name: 'storage', create: acquired }], {
      preparePersistence: async () => { throw failure; },
      migrations,
    });
    try {
      await assert.rejects(app.initialize(), error => error === failure);
      assert.equal(app.status().ready, false);
      sinon.assert.notCalled(acquired);
      sinon.assert.notCalled(migrations);
    } finally {
      await app.stop();
    }
  });

  it('holds migrations and core startup until storage initialization resolves', async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [];
    const app = new ApplicationRuntime({ config: {}, log: nothingLogger }, [{
      name: 'storage',
      create: () => ({
        initialize: async () => {
          events.push('opening');
          await pending;
          events.push('open');
        },
        close: async () => { events.push('closed'); },
      }),
    }], {
      migrations: async () => { events.push('migrations'); },
      coreBootstrap: [{ name: 'reference', run: async () => { events.push('reference'); } }],
    });
    const startup = app.initialize();
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.deepEqual(events, ['opening']);
      assert.equal(app.status().ready, false);
      release();
      await startup;
      assert.deepEqual(events, ['opening', 'open', 'migrations', 'reference']);
    } finally {
      release();
      await app.stop();
    }
    assert.equal(events.at(-1), 'closed');
  });

  it('warms once per sanitizer owner and releases its purifier on close', async () => {
    const freshPurifier = sinon.stub().returns({ sanitize: sinon.stub(), addHook: sinon.stub(), removeHook: sinon.stub() });
    const owner = new Services.DomSanitizer({ config: {}, log: nothingLogger, freshPurifier });
    try {
      assert.equal(owner.getSanitizerState(), 'cold');
      assert.equal(warmSanitizer(owner), 'warm');
      assert.equal(warmSanitizer(owner), 'warm');
      sinon.assert.calledOnce(freshPurifier);
    } finally {
      await owner.close();
    }
    assert.equal(owner.getSanitizerState(), 'cold');
  });

  it('passes populated roles to administrator bootstrap without logging member data', async () => {
    const log = createSinonStubLogger(sinon);
    const brand = Object.assign(new BrandingModel(), { id: 'default', name: 'default' });
    const admin = { id: 'a'.repeat(24), name: 'Admin', users: [{ email: 'private-member@example.invalid' }] };
    const guest = { id: 'b'.repeat(24), name: 'Guest', users: [] };
    const list = sinon.stub().resolves([guest, admin]);
    const addMemberships = sinon.stub().resolves();
    const unexpected = (): never => assert.fail('unexpected identity operation');
    const repository: IdentityRepositories = {
      list, addMemberships, one: sinon.stub().resolves(null), create: sinon.stub().resolves({ id: 'seed-user' }),
      update: unexpected, remove: unexpected, findOrCreateWorkspace: unexpected, memberships: unexpected,
      changeMembership: unexpected, removeMemberships: unexpected, replaceMemberships: unexpected,
      assignBrandRoles: unexpected, verifyPassword: unexpected, findByApiTokenHash: unexpected,
    };
    const service = new Roles.RoleOperations({
      repository, log, auth: () => ({}), roles: () => [{ name: 'Admin' }],
      defaultBrand: () => brand, refreshBrand: unexpected, loadBrands: unexpected,
    });
    const roles = await firstValueFrom(service.getRolesWithBrand(brand));
    sinon.assert.calledOnceWithExactly(list, 'role', { branding: brand.id }, { populate: ['users'] });
    const administrator = service.getAdminFromRoles(roles);
    assert.ok(administrator);
    assert.equal(administrator, admin);
    await bootstrapDefaultAdministrator({
      repository, roles, administrator,
      auth: { local: { default: { adminUser: 'seed', adminPw: 'synthetic', email: 'seed@example.invalid' } } },
    });
    sinon.assert.calledOnceWithExactly(addMemberships, 'user', 'seed-user', [guest.id, admin.id]);
    for (const method of Object.values(log)) {
      if ('args' in method) assert.doesNotMatch(JSON.stringify(method.args), /private-member/);
    }
  });

  it('orders the production reference plan from roles through linked forms and queries to schema validation', async () => {
    const config = await loadPortalConfiguration({
      env: { REDBOX_SESSION_SECRET: 'offline-startup-parity-session-fixture-only' },
      argv: [],
    });
    const unused = (): never => assert.fail('planning must not acquire domain resources');
    const plan = portalReferencePlan({ config: {}, log: nothingLogger }, config, nothingLogger, {
      formVocabulary: unused, storage: unused, disks: unused, records: unused, search: unused,
      rva: undefined, localesDirectory: '.', formRegistry: {}, models: new ConfigModelRegistry(),
    });
    const names = plan.bootstrap.map(work => work.name);
    const ordered = ['branding', 'roles', 'administrator-and-policies', 'record-types', 'workflows-and-forms', 'named-queries'];
    assert.deepEqual(names.filter(name => ordered.includes(name)), ordered);
    assert.equal(plan.postBootstrap[0].name, 'record-schema');
  });
});
