import assert from 'node:assert/strict';
import { of, throwError } from 'rxjs';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel';
import { RecordCreateAuthorization } from '../../src/records/RecordCreateAuthorization';
import { hasEditAccess, hasTransitionRoleAuthorization } from '../../src/records/access';
import { Services } from '../../src/services/RecordsService';

const editor = { id: 'local', name: 'Editor' };
const reviewer = { id: 'reviewer', name: 'Reviewer' };
const brand = { id: 'active', roles: [editor, reviewer] } as BrandingModel;

for (const mode of ['owned', 'host']) {
  describe('Create authorization via ' + mode, () => {
    const restore: Array<() => void> = [];
    function provide(name: string, value: unknown) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, {
        configurable: true,
        ...(mode === 'host' ? { value } : { get() { throw new Error('Ambient read of ' + name); } }),
      });
      restore.push(() => {
        if (previous) Object.defineProperty(globalThis, name, previous);
        else Reflect.deleteProperty(globalThis, name);
      });
    }

    afterEach(() => {
      while (restore.length) restore.pop()?.();
    });

    function fixture() {
      const type = new RecordTypeModel();
      const first = { config: { workflow: { stage: ' draft ' }, authorization: { editRoles: ['Editor'], edit: ['Sam'] } } };
      const target = {
        name: 'release',
        config: { form: 'public', authorization: { editRoles: ['Reviewer'], transitionRoles: [] as string[] } },
      };
      const recordTypes = { get: () => of(type) };
      const workflows = { getFirst: () => of(first), get: () => of(target) };
      provide('RecordTypesService', recordTypes);
      provide('WorkflowStepsService', workflows);
      provide('RolesService', { getRole: (b: BrandingModel, name: string) => b.roles.find(role => role.name === name) });
      const service: Services.Records = Object.create(Services.Records.prototype);
      const auth = mode === 'host' ? service : new RecordCreateAuthorization({
        recordTypes, workflows, hasEditAccess, hasTransitionRoleAuthorization,
      });
      const check = (roles: typeof editor[], stage = 'release') =>
        auth.hasCreateAccess(brand, { username: 'Sam', roles }, roles, 'plan', stage);
      return { type, first, target, workflows, check };
    }

    it('replaces only managed roles and preserves initial precedence on unconfigured types', async () => {
      const { type, check } = fixture();
      assert(await check([editor]));
      assert(!await check([reviewer]));
      type.workflowGuards = { managedRoles: ['Editor', 'Reviewer'] };
      assert(!await check([editor]));
      assert(await check([reviewer]));
      assert(await check([editor], 'draft'));
      type.workflowGuards.initialStages = ['draft'];
      assert(!await check([reviewer]));
    });

    it('requires canonical membership for both the target ACL and the guard before editing', async () => {
      const { type, target, check } = fixture();
      const foreign = { ...reviewer, id: 'foreign' };
      const rule = { roles: ['Reviewer'], get condition(): string { throw new Error('No candidate yet'); } };
      type.workflowGuards = { transitions: { draft: { release: rule } } };
      assert(!await check([editor, foreign]));
      assert(await check([editor, reviewer]));
      type.workflowGuards.transitions = { draft: { release: true } };
      target.config.authorization.transitionRoles = ['Reviewer'];
      assert(!await check([editor, foreign]));
      assert(await check([editor, reviewer]));
    });

    it('rejects inherited transitions, missing forms and untrusted username grants', async () => {
      const { type, target, check } = fixture();
      assert(!await check([]));
      type.workflowGuards = { transitions: { draft: Object.create({ release: true }) } };
      assert(!await check([editor]));
      type.workflowGuards.transitions = Object.create({ draft: { release: true } });
      assert(!await check([editor]));
      type.workflowGuards.transitions = { draft: { release: true } };
      target.config.form = '';
      assert(!await check([editor]));
    });

    it('recognizes only unconditional creator grants in its own namespace', async () => {
      const { type, check } = fixture();
      const hook = { function: '', options: { recordCreatorPermissions: 'edit', triggerCondition: '' } };
      type.hooks!.onCreate.pre = [hook];
      for (const name of ['assignPermissions', 'complexAssignPermissions']) {
        for (const namespace of ['record', 'sails.services.rdmpservice']) {
          hook.function = namespace + '.' + name;
          hook.options.triggerCondition = '';
          assert.equal(await check([]), (mode === 'owned') === (namespace === 'record'));
          hook.options.triggerCondition = 'conditional';
          assert(!await check([]));
        }
      }
    });

    it('propagates a failed target lookup unchanged', async () => {
      const { workflows, check } = fixture();
      const error = new Error('workflow lookup failed');
      workflows.get = () => throwError(() => error);
      await assert.rejects(check([editor]), reason => reason === error);
    });
  });
}
