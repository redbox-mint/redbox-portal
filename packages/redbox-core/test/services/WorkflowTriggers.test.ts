import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { EMPTY, firstValueFrom, of, throwError } from 'rxjs';
import * as sinon from 'sinon';
import { RBValidationError } from '../../src/model/RBValidationError';
import { Services } from '../../src/records/WorkflowTriggers';
import { RecordHookConfigurationError } from '../../src/services/record-hooks/coordinator';
import { createSinonStubLogger } from '../logger.test';
import { cleanupServiceTestGlobals, setupServiceTestGlobals } from './testHelper';

function fixture(prefix = 'T') {
  const log = createSinonStubLogger(sinon);
  const records = { getMeta: sinon.stub(), updateMetaInternal: sinon.stub() };
  const input = {
    log,
    records,
    translation: {
      prefix,
      t(key: string) {
        return this.prefix + key;
      },
      tInter(key: string) {
        return this.t(key);
      },
    },
    brand: sinon.stub(),
    operations: new Map<string, unknown>(),
    resolved: [] as string[],
    resolveHook(name: string) {
      this.resolved.push(name);
      return this.operations.get(name);
    },
  };
  return { service: new Services.Trigger(input), ...input };
}

describe('Owned workflow triggers', () => {
  it('only transitions on the exact rendered string and retains missing targets', async () => {
    const { service } = fixture();
    const record = {
      metadata: { ready: true },
      workflow: { stage: 'old', stageLabel: 'Old' },
      metaMetadata: { form: 'a' },
    };
    for (const triggerCondition of [' true ', 'TRUE', 'false', '<%= metadata.ready %>']) {
      const options = { triggerCondition, targetWorkflowStageName: 'new', targetForm: 'b' };
      assert.equal(await firstValueFrom(service.transitionWorkflow('id', record, options)), record);
      const changed = triggerCondition.startsWith('<');
      assert.deepEqual(record.workflow, { stage: changed ? 'new' : 'old', stageLabel: 'Old' });
      assert.equal(record.metaMetadata.form, changed ? 'b' : 'a');
    }
  });

  it('captures validated operations and serially invokes only direct hooks once per subscription', async () => {
    const { service, operations, resolved } = fixture();
    const record = {},
      user = {},
      response = {},
      context = Object.freeze({ operation: 'create' });
    const options = Object.freeze({ onNotifySuccess: [{ function: 'child' }] });
    const calls: string[] = [];
    operations.set('child', () => assert.fail('nested hook executed'));
    operations.set('first', async (...args: unknown[]) => {
      assert.equal(args.length, 6);
      ['id', record, options, user, response, context].forEach((value, index) => assert.equal(args[index], value));
      calls.push('start');
      await Promise.resolve();
      calls.push('end');
      return {};
    });
    operations.set('last', (_id: string, value: unknown, opts: unknown) => {
      assert.equal(value, record);
      assert.deepEqual(opts, {});
      calls.push('last');
      return of(1, 2);
    });
    const hooks = [{ function: 'first', options }, { function: 'last' }];
    const result = service.runHooksSync('id', record, { hooks }, user, response, context);
    operations.clear();
    assert.deepEqual(calls, []);
    for (let i = 0; i < 2; i++) assert.equal(await firstValueFrom(result), 2);
    assert.deepEqual(calls, ['start', 'end', 'last', 'start', 'end', 'last']);
    assert.deepEqual(resolved, ['first', 'child', 'last']);
  });

  it('keeps a single binding when a nested declaration is also a direct hook', async () => {
    const { service, operations, resolved } = fixture();
    const shared = Object.freeze({ function: 'shared' });
    const invoke = sinon.stub().returns(of('done'));
    operations.set('shared', invoke);
    operations.set('parent', () => of('parent'));
    const hooks = [{ function: 'parent', options: { triggerConfiguration: shared } }, shared];
    assert.equal(await firstValueFrom(service.runHooksSync('id', {}, { hooks }, {})), 'done');
    assert.deepEqual(resolved, ['parent', 'shared']);
    sinon.assert.calledOnce(invoke);
  });

  it('reads each permission value once without normalizing it', async () => {
    const { service, records } = fixture();
    const name = sinon.stub().returns('Curator');
    const roles = sinon.stub().returns([Object.defineProperty({}, 'name', { get: name })]);
    const rule = sinon.stub().returns('Curator');
    const actor = Object.defineProperty({}, 'roles', { get: roles });
    const options = Object.defineProperty({}, 'roleEditPermission', { get: rule });
    await service.applyFieldLevelPermissions('id', {}, options, actor);
    for (const read of [name, roles, rule]) sinon.assert.calledOnce(read);
    sinon.assert.notCalled(records.getMeta);
  });

  for (const kind of ['throw', 'reject', 'observable', 'empty']) {
    it('propagates ' + kind + ' from synchronous groups', async () => {
      const { service, operations } = fixture();
      const failure = new Error('failed');
      operations.set('bad', () => {
        if (kind === 'throw') throw failure;
        if (kind === 'reject') return Promise.reject(failure);
        return kind === 'empty' ? EMPTY : throwError(() => failure);
      });
      const result = service.runHooksSync('id', {}, { hooks: [{ function: 'bad' }] }, {});
      await assert.rejects(firstValueFrom(result), kind === 'empty' ? { name: 'EmptyError' } : failure);
    });
  }

  it('preserves the record when no hooks are declared', async () => {
    const { service } = fixture();
    const record = {};
    for (const options of [{}, { hooks: [] }]) {
      assert.equal(await firstValueFrom(service.runHooksSync('id', record, options, {})), record);
    }
  });

  it('rejects structural getters, duplicate IDs and malformed descendants before effects', () => {
    const { service, operations } = fixture();
    const get = sinon.stub().returns([]);
    const valid = { function: 'known', id: 'same' };
    const invoke = sinon.stub().returns(of(1));
    operations.set('known', invoke);
    const child = { function: 'missing' };
    const cyclic = { hooks: [] as unknown[] };
    cyclic.hooks.push({ function: 'known', options: cyclic });
    for (const options of [
      Object.defineProperty({}, 'hooks', { get }),
      Object.create({ hooks: [] }),
      { hooks: null },
      { hooks: Array(1) },
      { hooks: [valid, valid] },
      { hooks: Object.defineProperty([], '0', { get }) },
      ...[
        cyclic,
        [],
        { hooks: [child] },
        { onNotifySuccess: [child] },
        { triggerConfiguration: child },
        Object.defineProperty({}, 'onNotifySuccess', { get }),
      ].map(options => ({ hooks: [valid, { function: 'known', options }] })),
    ]) {
      assert.throws(() => service.runHooksSync('id', {}, options, {}), RecordHookConfigurationError);
    }
    sinon.assert.notCalled(get);
    sinon.assert.notCalled(invoke);
  });

  it('isolates translation receivers, templates and private diagnostics across instances', async () => {
    const options = Object.freeze({
      forceRun: true,
      template: `<% if (record.valid) return [];
        const errors = [];
        addError(errors, 'field', 'label', 'bad');
        return [...errors, { keys: Object.keys(TranslationService).sort(), text: TranslationService.tInter('detail') }];
      %>`,
    });
    for (const prefix of ['one', 'two']) {
      const { service, log } = fixture(prefix);
      const record = { valid: true, value: 'private-value' };
      assert.equal(await service.validateFieldsUsingTemplate('private-id', record, options), record);
      record.valid = false;
      await assert.rejects(service.validateFieldsUsingTemplate('private-id', record, options), (error: unknown) => {
        assert.ok(error instanceof RBValidationError);
        assert.deepEqual(error.displayErrors[0].meta, {
          errorFieldList: [
            { name: 'field', label: prefix + 'label', error: prefix + 'bad' },
            { keys: ['t', 'tInter'], text: prefix + 'detail' },
          ],
          altErrorMessage: [],
        });
        assert.doesNotMatch(error.message, /private|detail/);
        return true;
      });
      sinon.assert.called(log.debug);
      assert.doesNotMatch(inspect([log.debug.args, log.error.args], { depth: null }), /private|addError|detail/);
    }
  });

  it('distinguishes processing failures from translated field errors and escapes pointers', async () => {
    const { service } = fixture();
    const record = { metadata: { 'a/b~': 'bad' } };
    const options = {
      fieldDBName: 'metadata.a/b~',
      regexPattern: '^ok$',
      fieldLanguageCode: '@name',
      errorLanguageCode: '@bad',
    };
    const validate = (triggerCondition: string) =>
      service.validateFieldUsingRegex('id', record, { ...options, triggerCondition }, { username: 'actor' });
    assert.equal(await validate(' false '), record);
    for (const condition of ['', 'TRUE', '<%= missing.value %>']) {
      await assert.rejects(validate(condition), { problemKind: 'processing' });
    }
    await assert.rejects(validate('<%= user.username === "actor" %>'), (error: unknown) => {
      assert.ok(error instanceof RBValidationError);
      assert.equal(error.problemKind, 'validation');
      assert.deepEqual(error.displayErrors[0], {
        title: '@bad',
        detail: 'T@name T@bad',
        source: { pointer: '/metadata/a~1b~0' },
        code: 'field-validation',
        meta: { fieldLanguageCode: '@name', errorLanguageCode: '@bad' },
      });
      return true;
    });
  });

  it('trims strings, strips blank entries and enforces required arrays', async () => {
    const { service } = fixture();
    const options = {
      fieldDBName: 'codes',
      regexPattern: '^ok$',
      arrayOfStrings: true,
      stripBlankEntries: true,
      trimLeadingAndTrailingSpacesBeforeValidation: true,
      allowNulls: false,
      emptyErrorLanguageCode: '@empty',
    };
    const record = { codes: [null, ' ok ', ' '] };
    assert.equal(await service.validateFieldUsingRegex('id', record, options), record);
    assert.deepEqual(record.codes, ['ok']);
    await assert.rejects(service.validateFieldUsingRegex('id', { codes: [null, ' '] }, options), RBValidationError);
  });

  it('trims nested fields and aggregates translated map errors', async () => {
    const { service } = fixture();
    const record = { metadata: { rows: [{ code: ' ok ' }, { code: 'bad' }] } };
    const field = {
      name: 'rows',
      arrayObjFieldDBName: 'code',
      regexPattern: '^ok$',
      label: 'label',
      errorLabel: 'bad',
    };
    const options = { fieldObjectList: [field], altErrorMessage: ['alt'] };
    assert.equal(await service.validateFieldMapUsingRegex('id', record, options), record);
    await assert.rejects(
      service.validateFieldMapUsingRegex('id', record, { ...options, forceRun: true }),
      (error: unknown) => {
        assert.ok(error instanceof RBValidationError);
        assert.deepEqual(error.displayErrors[0].meta, {
          errorFieldList: [{ name: 'rows', label: 'Tlabel', error: 'Tbad' }],
          altErrorMessage: ['alt'],
        });
        return true;
      }
    );
    assert.equal(record.metadata.rows[0].code, 'ok');
  });
});

for (const mode of ['owned', 'host']) {
  describe(mode + ' field edit permissions', () => {
    const fields = { fieldDBNames: ['a', 'b', 'c', 'd'] };
    const rules = { userWithPermissionToEdit: 'editor', roleEditPermission: 'Curator' };
    const role = { name: 'Curator' };
    const inherited = Array(1);
    Object.setPrototypeOf(inherited, Object.assign(Object.create(Array.prototype), { 0: role }));
    const cases: Array<[string, unknown, boolean, object?]> = [
      ['exact user', { username: 'editor' }, true],
      ['valid role after malformed entries', { roles: [null, {}, role] }, true],
      ['missing user', null, false],
      ['empty defaults', { username: '', roles: [{ name: '' }] }, false, {}],
      ['blank rule', { username: ' ' }, false, { userWithPermissionToEdit: ' ' }],
      ['coercible user', { username: ['editor'] }, false],
      ['coercible rule', { username: 'editor' }, false, { userWithPermissionToEdit: ['editor'] }],
      ['inherited rules', { username: 'editor', roles: [role] }, false, Object.create(rules)],
      ['inherited user', Object.create({ username: 'editor' }), false],
      ['inherited role name', { roles: [Object.create(role)] }, false],
      ['inherited slot', { roles: inherited }, false],
      ['padded name', { username: ' editor ' }, false],
      ['case mismatch', { roles: [{ name: 'curator' }] }, false],
    ];
    for (const [label, actor, permitted, config = rules] of cases) {
      it(label, async () => {
        const { service, records } = fixture();
        const previous = Object.getOwnPropertyDescriptor(globalThis, 'RecordsService');
        try {
          let trigger: Pick<Services.Trigger, 'applyFieldLevelPermissions'> = service;
          if (mode === 'host') {
            setupServiceTestGlobals();
            const host: typeof import('../../src/services/TriggerService') = require('../../src/services/TriggerService');
            trigger = new host.Services.Trigger();
            Object.defineProperty(globalThis, 'RecordsService', { configurable: true, value: records });
          }
          records.getMeta = sinon.stub().resolves({ a: 'saved', b: false, c: 0, d: ' ' });
          const record = { a: 1, b: 2, c: 3, d: 4 };
          const options = Object.assign(Object.create(Object.getPrototypeOf(config)), fields, config);
          assert.equal(
            await trigger.applyFieldLevelPermissions('id', record, options, actor as Record<string, unknown>),
            record
          );
          assert.deepEqual(record, permitted ? { a: 1, b: 2, c: 3, d: 4 } : { a: 'saved', b: false, c: 0, d: 4 });
          assert.deepEqual(records.getMeta.args, permitted ? [] : [['id']]);
        } finally {
          if (mode === 'host') {
            if (previous) Object.defineProperty(globalThis, 'RecordsService', previous);
            else Reflect.deleteProperty(globalThis, 'RecordsService');
            cleanupServiceTestGlobals();
          }
        }
      });
    }
  });
}
