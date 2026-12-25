import assert from 'node:assert/strict';
import { RoleModel } from '../../src/model/storage/RoleModel';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import * as access from '../../src/records/access';
import { recordPipelineFixture } from '../helpers/recordPipelineFixture';
import { Services } from '../../src/records/Records';

const editor = { name: 'Editor', id: 'one' };
const other = { ...new RoleModel(), name: 'Editor', id: 'two' } satisfies RoleModel & Record<string, unknown>;
const brand = { id: 'active', roles: [editor, other] } as BrandingModel;
const step = (transitionRoles: unknown) => ({ config: { authorization: { transitionRoles } } });
const record = { authorization: { editRoles: ['Editor'] } };

function replaceGlobal(name: string, descriptor: PropertyDescriptor) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
  return () => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  };
}

for (const mode of ['owned', 'host']) {
  describe('Record access via ' + mode, () => {
    const ports = recordPipelineFixture();
    const roles = ports.roles;
    let rolesOwner = roles;
    const service = new Services.Records({ ...ports, get roles() { return rolesOwner; } });
    const api = mode === 'owned' ? access : service;
    const restore: Array<() => void> = [];

    beforeEach(() => {
      rolesOwner = roles;
      roles.getRole.callsFake((b: BrandingModel, name: string) => b.roles.find(role => role.name === name));
      for (const key of ['RolesService', 'sails']) {
        restore.push(replaceGlobal(key, { get() { throw new Error('Unexpected read of ' + key); } }));
      }
    });

    afterEach(() => {
      while (restore.length) restore.pop()?.();
    });

    it('uses exact usernames, ignores pending grants and gives nested grants precedence', () => {
      const user = { username: 'Sam' };
      assert(api.hasViewAccess(brand, user, [], { authorization_edit: 'Sam' }));
      assert(!api.hasEditAccess(brand, user, [], { authorization_view: 'Sam' }));
      assert(!api.hasViewAccess(brand, user, [], {
        authorization_edit: 'Sam',
        authorization: { view: ['sam', ' Sam ', ['Sam']], editPending: ['Sam'], viewPending: ['Sam'] },
      }));
      for (const username of [undefined, '', ' ', ['Sam'], {}, 1]) {
        assert(!api.hasViewAccess(brand, { username }, [], { authorization_edit: String(username ?? '') }));
      }
    });

    it('ignores malformed identities without losing independent grants', () => {
      for (const id of [undefined, null, '', ' ', {}, Infinity, NaN]) {
        const active = { id: 'active', roles: [{ name: 'Editor', id }] };
        assert(!api.hasEditAccess(active, {}, [{ id }], record));
      }
      const roles = [null, {}, editor] as object[];
      assert(api.hasViewAccess(brand, {}, roles, record));
      assert(!api.hasViewAccess(brand, {}, roles, { authorization_editRoles: [['Editor']] }));
      assert(!api.hasViewAccess(brand, {}, [other], record));
      assert(api.hasEditAccess(brand, { username: 'Sam' }, [{}], { authorization_edit: 'Sam' }));
    });

    it('accepts scalar role names and equivalent numeric IDs only for record grants', () => {
      for (const value of [true, false, 5]) {
        const active = { id: 'active', roles: [{ name: String(value), id: 0 }] };
        assert(api.hasEditAccess(active, {}, [{ id: '0' }], { authorization_editRoles: value }));
      }
    });

    it('requires canonical transition IDs and rejects malformed restrictions', () => {
      const allowed = step(['Editor']);
      for (const role of ['Editor', { name: 'Editor' }, other, { id: ' ' }]) {
        assert(!api.hasTransitionRoleAuthorization(allowed, { roles: [role] }, brand));
      }
      const user = { roles: [editor] };
      for (const value of ['Editor', [editor], ['Editor', null], ['Editor', ' ']]) {
        assert(!api.hasTransitionRoleAuthorization(step(value), user, brand));
      }
      assert(api.hasTransitionRoleAuthorization(allowed, { roles: [null, { id: 'one' }] }, brand));
      assert(api.hasTransitionRoleAuthorization(step([]), null, brand));
      assert(api.hasTransitionRoleAuthorization({}, null, brand));
      const numeric = { id: 'active', roles: [{ name: 'Editor', id: 7 }] } as unknown as BrandingModel;
      assert(!api.hasTransitionRoleAuthorization(allowed, { roles: [{ id: '7' }] }, numeric));
      assert(api.hasTransitionRoleAuthorization(allowed, { roles: [{ id: 7 }] }, numeric));
    });

    for (const initialMatch of [false, true]) {
      const outcome = initialMatch ? 'grants' : 'denies';
      it(outcome + ' using the same canonical role list for validation and lookup', () => {
        const user = { roles: [editor] };
        for (const method of ['hasViewAccess', 'hasEditAccess', 'hasTransitionRoleAuthorization'] as const) {
          let reads = 0;
          const active = {
            id: brand.id,
            get roles() {
              const first = ++reads === 1;
              return first === initialMatch ? [editor, other] : [other, editor];
            },
          } as BrandingModel;
          const granted = method === 'hasTransitionRoleAuthorization'
            ? api[method](step(['Editor']), user, active)
            : api[method](active, user, user.roles, record);
          assert.equal(granted, initialMatch);
          assert.equal(reads, 1);
        }
      });

      it(outcome + ' using the first nested authorization even when flat grants differ', () => {
        for (const method of ['hasViewAccess', 'hasEditAccess'] as const) {
          let reads = 0;
          const source = {
            authorization_edit: initialMatch ? 'other' : 'Sam',
            get authorization() {
              const first = ++reads === 1;
              return { edit: first === initialMatch ? 'Sam' : 'other' };
            },
          };
          assert.equal(api[method](brand, { username: 'Sam' }, [], source), initialMatch);
          assert.equal(reads, 1);
        }
      });

      it(outcome + ' view and edit using the first membership ID across grants', () => {
        for (const method of ['hasViewAccess', 'hasEditAccess'] as const) {
          let reads = 0;
          const membership = Object.freeze({
            get id() {
              return (++reads === 1) === initialMatch ? editor.id : other.id;
            },
          });
          const grants = { authorization: { editRoles: ['Editor', 'Editor'] } };
          assert.equal(api[method](brand, {}, [membership], grants), initialMatch);
          assert.equal(reads, 1);
        }
      });

      it(outcome + ' transitions using the validated name without rereading the list', () => {
        let reads = 0;
        const names = Object.freeze(Object.defineProperty([], '0', {
          get() {
            return (++reads === 1) === initialMatch ? 'Editor' : 'Viewer';
          },
        }));
        assert.equal(api.hasTransitionRoleAuthorization(step(names), { roles: [editor] }, brand), initialMatch);
        assert.equal(reads, 1);
      });

      it(outcome + ' transitions using the first membership ID across grants', () => {
        let reads = 0;
        const membership = {
          get id() {
            return (++reads === 1) === initialMatch ? editor.id : other.id;
          },
        };
        const user = { roles: [membership] };
        assert.equal(api.hasTransitionRoleAuthorization(step(['Editor', 'Editor']), user, brand), initialMatch);
        assert.equal(reads, 1);
      });
    }

    it('skips membership reads for direct grants and rejects sparse transition lists', () => {
      const unused = { get id(): string { throw new Error('Unexpected membership read'); } };
      const direct = { authorization: { edit: 'Sam', editRoles: ['Editor'] } };
      assert(api.hasEditAccess(brand, { username: 'Sam' }, [unused], direct));
      assert(api.hasViewAccess(brand, { username: 'Sam' }, [unused], direct));
      const sparse = ['Editor'];
      sparse.length = 2;
      assert(!api.hasTransitionRoleAuthorization(step(sparse), { roles: [editor] }, brand));
    });

    it('honours injected lookups and resolves the current host receiver at call time', () => {
      const hook = {
        getRole(active: BrandingModel, name: string) {
          assert.equal(this, hook);
          assert.equal(active, brand);
          assert.equal(name, 'Editor');
          return other;
        },
      };
      const user = { roles: [other] };
      assert(!api.hasEditAccess(brand, user, [other], record));
      if (mode === 'host') rolesOwner = Object.assign(hook, { getRole: recordPipelineFixture().roles.getRole.callsFake(hook.getRole) });
      const lookup = mode === 'owned' ? hook.getRole.bind(hook) : undefined;
      assert(api.hasEditAccess(brand, user, [other], record, lookup));
      assert(api.hasViewAccess(brand, user, [other], record, lookup));
      assert(api.hasTransitionRoleAuthorization(step(['Editor']), user, brand, lookup));
    });
  });
}
