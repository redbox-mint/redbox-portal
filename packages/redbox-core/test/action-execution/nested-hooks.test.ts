import assert from 'node:assert/strict';
import { createActionExecutionOperation, createActionExecutionSupervisor } from '../../src/action-execution';
import { ActionConfigurationError } from '../../src/action-execution/failure';
import { recordPipelineFixture } from '../helpers/recordPipelineFixture';
import { Services } from '../../src/records/Records';
import {
  RecordHookConfigurationError,
  RecordHookCoordinator,
  type RecordHookResolver,
  validateRecordHookConfiguration,
} from '../../src/services/record-hooks/coordinator';

const hook = (name: string, options: Record<string, unknown> = {}) => ({ function: name, options });
const config = (pre: unknown[]) => ({ hooks: { onUpdate: { pre, postSync: pre, post: pre } } });

function fixture() {
  const resolved: string[] = [];
  const called: string[] = [];
  const warnings: unknown[][] = [];
  const resolveHook: RecordHookResolver = definition => {
    const name = (definition as { function: string }).function;
    resolved.push(name);
    if (name === 'missing') throw new RecordHookConfigurationError('private lookup details');
    return (_oid, record) => {
      called.push(name);
      return record;
    };
  };
  const operation = createActionExecutionOperation('onUpdate');
  const supervisor = createActionExecutionSupervisor();
  const dependencies = { supervisor, logger: { warn: (...args: unknown[]) => { warnings.push(args); } } };
  const coordinator = new RecordHookCoordinator({ operation, resolveHook, dependencies });
  return { coordinator, resolveHook, operation, dependencies, supervisor, resolved, called, warnings };
}

describe('nested record hook planning', () => {
  it('resolves frozen shared children in separate id scopes without invoking them or reading templates', async () => {
    const child = Object.freeze({ ...hook('child'), id: 'same' });
    const children = Object.freeze([child]);
    const options = Object.freeze({
      hooks: children, onNotifySuccess: children, triggerConfiguration: child,
      get template(): never { throw new Error('unrelated template'); },
    });
    const type = config([{ ...hook('parent', options), id: 'same' }]);
    const { coordinator, resolveHook, resolved, called } = fixture();
    validateRecordHookConfiguration(type, ['onUpdate'], resolveHook);
    assert.deepEqual(resolved, ['parent', 'child', 'child', 'child']);
    assert.deepEqual(called, []);
    await coordinator.runPre('oid', {}, type, 'onUpdate', {});
    assert.deepEqual(called, ['parent']);
    assert.equal(resolved.filter(name => name === 'child').length, 6);
  });

  it('limits standalone validation to pre hooks of selected modes', () => {
    const { resolveHook, resolved } = fixture();
    const invalid = [hook('parent', { hooks: [hook('missing')] })];
    validateRecordHookConfiguration({ hooks: {
      onUpdate: { pre: [hook('ok')], postSync: invalid, post: invalid }, onCreate: { pre: invalid },
    } }, ['onUpdate'], resolveHook);
    assert.deepEqual(resolved, ['ok']);
  });

  const cycle = hook('loop');
  cycle.options.triggerConfiguration = hook('next', { hooks: [cycle] });
  const repeated = { ...hook('child'), id: 'same' };
  const invalid: Record<string, unknown[]> = {
    'unknown grandchild': [hook('parent', { triggerConfiguration: hook('child', { onNotifySuccess: [hook('missing')] }) })],
    'duplicate siblings': [hook('parent', { hooks: [repeated, repeated] })],
    'invalid policy': [hook('parent', { hooks: [{ ...repeated, execution: { timeoutMs: -1 } }] })],
    'non-string name': [hook('parent', { triggerConfiguration: { function: 1 } })],
    'null root options': [{ function: 'parent', options: null }],
    'array child options': [hook('parent', { hooks: [{ function: 'child', options: [] }] })],
    'null notification options': [hook('parent', { onNotifySuccess: [{ function: 'child', options: null }] })],
    'scalar grandchild options': [hook('parent', {
      triggerConfiguration: hook('child', { hooks: [{ function: 'other', options: 'bad' }] }),
    })],
    'null trigger': [hook('parent', { triggerConfiguration: null })],
    'non-array children': [hook('parent', { hooks: repeated })],
    'sparse children': [hook('parent', { onNotifySuccess: new Array(1) })],
    'sparse roots': new Array(1),
    cycle: [cycle],
  };
  for (const [name, roots] of Object.entries(invalid)) {
    it(`rejects ${name} before any selected root runs`, async () => {
      const { coordinator, resolveHook, called } = fixture();
      const type = config(([hook('first')] as unknown[]).concat(roots));
      const error = name === 'invalid policy' ? ActionConfigurationError : RecordHookConfigurationError;
      assert.throws(() => validateRecordHookConfiguration(type, ['onUpdate'], resolveHook), error);
      await assert.rejects(coordinator.runPre('oid', {}, type, 'onUpdate', {}), error);
      await assert.rejects(coordinator.runPostSync('oid', {}, type, 'onUpdate', {}, {}), error);
      assert.deepEqual(called, []);
    });
  }

  it('preserves static options identity and allows omitted options on named hooks', async () => {
    const options = Object.freeze({ hooks: Object.freeze([Object.freeze({ function: 'child' })]) });
    const delivered: unknown[] = [];
    const coordinator = new RecordHookCoordinator({
      operation: createActionExecutionOperation('onUpdate'),
      resolveHook: () => (_oid, record, value) => {
        delivered.push(value);
        return record;
      },
    });
    await coordinator.runPre('oid', {}, config([hook('parent', options), { function: 'later' }]), 'onUpdate', {});
    assert.equal(delivered[0], options);
    assert.deepEqual(delivered[1], {});
  });

  for (const field of ['options', 'hooks', 'onNotifySuccess', 'triggerConfiguration', 'index', 'function']) {
    it(`rejects a changing ${field} accessor without reading it or running a parent`, async () => {
      const { coordinator, resolveHook, called } = fixture();
      const child = hook('child');
      const children = [child];
      const parent = hook('parent', { hooks: children });
      let reads = 0;
      function changing(target: object, key: string, first: unknown, next: unknown) {
        Object.defineProperty(target, key, { get: () => reads++ === 0 ? first : next });
      }
      const missing = hook('missing');
      switch (field) {
        case 'options': changing(parent, field, parent.options, { hooks: [missing] }); break;
        case 'index': changing(children, '0', child, missing); break;
        case 'function': changing(child, field, 'child', 'missing'); break;
        case 'triggerConfiguration': changing(parent.options, field, child, missing); break;
        default: changing(parent.options, field, children, [missing]);
      }
      const type = config([hook('first'), parent]);
      assert.throws(() => validateRecordHookConfiguration(type, ['onUpdate'], resolveHook), RecordHookConfigurationError);
      await assert.rejects(coordinator.runPre('oid', {}, type, 'onUpdate', {}), RecordHookConfigurationError);
      await assert.rejects(coordinator.runPostSync('oid', {}, type, 'onUpdate', {}, {}), RecordHookConfigurationError);
      assert.equal(reads, 0);
      assert.deepEqual(called, []);
    });
  }

  for (const recover of [false, true]) {
    it(`skips only invalid selected entries during ${recover ? 'recovery' : 'detached dispatch'}`, async () => {
      const { coordinator, called, warnings, supervisor, resolved } = fixture();
      const type = config([
        hook('excluded', { includeSavedRevision: !recover, hooks: [hook('missing')] }),
        { ...hook('bad', { includeSavedRevision: recover, hooks: [hook('missing')] }), id: 'reuse' },
        { ...hook('later', { includeSavedRevision: recover }), id: 'reuse' },
      ]);
      if (recover) await coordinator.recoverSavedRevisionPost('oid', {}, type, 'onUpdate', {}, 4);
      else {
        coordinator.dispatchPost('oid', {}, type, 'onUpdate', {}, 4, true);
        await supervisor.drain();
      }
      assert.deepEqual(called, ['later']);
      assert.ok(!resolved.includes('excluded'));
      assert.deepEqual(warnings.map(args => args[0]), ['record_hook_detached_action_skipped']);
      assert.ok(!JSON.stringify(warnings).includes('private lookup details'));
    });
  }

  it('keeps legacy expression lookup at the top level in both coordinator paths', async () => {
    const { resolveHook, operation, dependencies, resolved, called } = fixture();
    const type = config([hook('parent', { hooks: [hook('missing')] })]);
    validateRecordHookConfiguration(type, ['onUpdate'], resolveHook, 'legacy-expression');
    const coordinator = new RecordHookCoordinator({ operation, dependencies, resolveHook, resolutionMode: 'legacy-expression' });
    await coordinator.runPre('oid', {}, type, 'onUpdate', {});
    assert.deepEqual(resolved, ['parent', 'parent', 'parent']);
    assert.deepEqual(called, ['parent']);
  });

  it('rejects unresolved nested named hooks before invoking the parent', () => {
    const { resolveHook, resolved, called } = fixture();
    class Owner extends Services.Records {
      validate(type: unknown) { this.validateHookConfiguration(type, ['onUpdate']); }
    }
    const service = new Owner({
      ...recordPipelineFixture(),
      resolveHook: name => resolveHook({ function: name }, 'onUpdate', 'pre'),
    });
    assert.throws(() => service.validate(config([hook('parent', { hooks: [hook('missing')] })])), /Invalid record hook configuration/);
    assert.deepEqual(resolved, ['parent', 'missing']);
    assert.deepEqual(called, []);
  });
});
