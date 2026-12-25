import assert from 'node:assert/strict';
import { of, throwError } from 'rxjs';
import type { WorkflowDefinition } from '../../src/persistence/reference/ReferenceRepositories';
import type { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordTypeModel } from '../../src/model/storage/RecordTypeModel';
import { RecordCreateAuthorization, resolvedWorkflowTargetDiagnostic } from '../../src/records/RecordCreateAuthorization';
import { hasEditAccess, hasTransitionRoleAuthorization } from '../../src/records/access';
import { recordPipelineFixture } from '../helpers/recordPipelineFixture';
import { Services } from '../../src/records/Records';

const editor = { id: 'local', name: 'Editor' };
const reviewer = { id: 'reviewer', name: 'Reviewer' };
const brand = { id: 'active', roles: [editor, reviewer] } as BrandingModel;

for (const mode of ['owned', 'host']) {
  describe('Create authorization via ' + mode, () => {
    const restore: Array<() => void> = [];
    function forbidAmbient(name: string) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() { throw new Error('Ambient read of ' + name); },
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
      const first = {
        id: 'step-draft', name: 'draft', recordType: 'plan', starting: true, hidden: false, form: null,
        config: { workflow: { stage: ' draft ' }, authorization: { editRoles: ['Editor'], edit: ['Sam'] } },
      } satisfies WorkflowDefinition;
      const target = {
        id: 'step-release', name: 'release', recordType: 'plan', starting: false, hidden: false, form: null,
        config: { form: 'public', authorization: { editRoles: ['Reviewer'], transitionRoles: [] as string[] } },
      } satisfies WorkflowDefinition;
      const recordTypes = { get: () => of(type) };
      const workflows = { getFirst: () => of(first), get: () => of(target) };
      for (const key of ['RecordTypesService', 'WorkflowStepsService', 'RolesService']) forbidAmbient(key);
      const ports = recordPipelineFixture();
      ports.recordTypes.get.callsFake(recordTypes.get);
      ports.workflows.getFirst.callsFake(workflows.getFirst);
      ports.workflows.get.callsFake(() => workflows.get());
      ports.roles.getRole.callsFake((b: BrandingModel, name: string) => b.roles.find(role => role.name === name));
      const service = new Services.Records(ports);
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
        for (const namespace of ['record', 'institution']) {
          hook.function = namespace + '.' + name;
          hook.options.triggerCondition = '';
          assert.equal(await check([]), namespace === 'record');
          hook.options.triggerCondition = 'conditional';
          assert(!await check([]));
        }
      }
    });

    for (const allowed of [true, false]) {
      for (const field of ['name', 'config', 'authorization', 'starting config']) {
        it(`keeps the first ${field} value when access starts ${allowed ? 'allowed' : 'denied'}`, async () => {
          const { type, first, target, check } = fixture();
          type.workflowGuards = { managedRoles: ['Editor', 'Reviewer'] };
          let reads = 0;
          const choose = () => (++reads === 1) === allowed;
          const permit = { editRoles: ['Editor'], transitionRoles: ['Editor'] };
          const deny = { editRoles: ['Reviewer'], transitionRoles: ['Editor'] };
          const config = target.config;
          config.authorization = permit;
          const row = field === 'starting config' ? first : field === 'authorization' ? config : target;
          Object.defineProperty(row, field === 'starting config' ? 'config' : field, {
            enumerable: true,
            get() {
              assert.equal(this, row);
              if (field === 'name') return choose() ? 'release' : 'other';
              if (field === 'config') return choose() ? config : { form: 'public', authorization: deny };
              const authorization = choose() ? permit : deny;
              return field === 'authorization' ? authorization : { workflow: { stage: 'draft' }, authorization };
            },
          });
          Object.freeze(config);
          Object.freeze(target);
          Object.freeze(first);
          assert.equal(await check([editor], field === 'starting config' ? 'draft' : 'release'), allowed);
          assert.equal(reads, 1);
        });
      }
    }

    it('skips unrelated fields and stops before permissions when the form is missing', async () => {
      const { target, check } = fixture();
      const unexpected = () => { throw new Error('Unexpected getter'); };
      Object.defineProperty(target, 'unused', { enumerable: true, get: unexpected });
      Object.defineProperty(target.config, 'unused', { enumerable: true, get: unexpected });
      assert(await check([editor]));
      target.config.form = '';
      Object.defineProperty(target.config, 'authorization', { get: unexpected });
      assert(!await check([editor]));
    });

    it('propagates a failed target lookup unchanged', async () => {
      const { workflows, check } = fixture();
      const error = new Error('workflow lookup failed');
      workflows.get = () => throwError(() => error);
      await assert.rejects(check([editor]), reason => reason === error);
    });
  });
}

describe('Workflow target diagnostic', () => {
  it('checks the first name and config from the provider', () => {
    let names = 0;
    let configs = 0;
    const target = {
      get name() { return ++names === 1 ? 'release' : 'other'; },
      get config() { return ++configs === 1 ? { form: 'public' } : null; },
    };
    assert.equal(resolvedWorkflowTargetDiagnostic(target, 'release'), undefined);
    assert.equal(names, 1);
    assert.equal(configs, 1);
  });
});
