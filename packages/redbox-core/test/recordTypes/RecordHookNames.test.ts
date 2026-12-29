import { historicalRecordHooks as historical } from '../configuration/legacyInventoryTypes';
import assert from 'node:assert/strict';
import type { RecordHookDefinition } from '../../src/config/recordtype.config';
import { RecordTypeHooks } from '../../src/model/storage/RecordTypeModel';
import { RecordCreateAuthorization } from '../../src/records/RecordCreateAuthorization';
import {
  convertBuiltinRecordHook,
  convertBuiltinRecordHooks,
  convertBuiltinRecordTypeHooks,
} from '../../src/recordTypes/RecordHookNames';

function unexpected(): never {
  throw new Error('Creator permission projection must not call external providers.');
}

function creatorType(pre: readonly RecordHookDefinition[]) {
  const hooks = new RecordTypeHooks();
  hooks.onCreate.pre = pre.map(hook => ({ ...hook, options: hook.options ?? {} }));
  return { hooks };
}

function firstHook(value: unknown): RecordHookDefinition {
  assert(Array.isArray(value));
  const hook: unknown = value[0];
  assert(hook && typeof hook === 'object' && 'function' in hook && typeof hook.function === 'string');
  const options = 'options' in hook ? hook.options : undefined;
  if (options === undefined) return { function: hook.function };
  assert(options && typeof options === 'object' && !Array.isArray(options));
  return { function: hook.function, options: Object.fromEntries(Object.entries(options)) };
}

describe('Built-in record hook conversion', () => {
  it('explicit built-in hook conversion preserves nested options and authoritative creator permissions', () => {
    const authorization = new RecordCreateAuthorization({
      recordTypes: { get: unexpected },
      workflows: { get: unexpected, getFirst: unexpected },
      hasEditAccess: unexpected,
      hasTransitionRoleAuthorization: unexpected,
    });
    const source = Object.freeze({
      onCreate: Object.freeze({
        pre: Object.freeze([
          Object.freeze({
            function: historical.assignPermissions,
            options: Object.freeze({ recordCreatorPermissions: 'view&edit' }),
          }),
          Object.freeze({
            function: historical.runHooksSync,
            options: Object.freeze({
              hooks: Object.freeze([
                { function: historical.notify, options: { subject: 'unchanged' } },
              ]),
              template: historical.opaqueLiteral,
            }),
          }),
          Object.freeze({
            function: 'institution.approvedOperation',
            execution: Object.freeze({ completion: 'await' }),
          }),
        ] as const),
      }),
    });
    // The legacy completion field is opaque to the typed creator and record type inputs.
    const pre: Pick<RecordHookDefinition, 'function' | 'options'>[] = [...source.onCreate.pre];
    const converted = convertBuiltinRecordHooks(source);
    assert(converted.onCreate?.pre);
    assert.equal(converted.onCreate.pre[0].function, 'record.assignPermissions');
    assert.equal(converted.onCreate.pre[1].function, 'workflow.runHooksSync');
    assert.equal(firstHook(converted.onCreate.pre[1].options?.hooks).function, 'email.sendRecordNotification');
    assert.equal(converted.onCreate.pre[1].options?.template, source.onCreate.pre[1].options.template);
    assert.equal(converted.onCreate.pre[2].function, 'institution.approvedOperation');
    assert.deepEqual(converted.onCreate.pre[2], source.onCreate.pre[2]);
    assert.equal(source.onCreate.pre[0].function, historical.assignPermissions);
    assert.deepEqual(convertBuiltinRecordHooks(converted), converted);
    assert.equal(authorization.hasConfiguredRecordCreatorEditPermission(creatorType(pre)), false);
    assert.equal(authorization.hasConfiguredRecordCreatorEditPermission(creatorType(converted.onCreate.pre)), true);
    assert.equal(
      authorization.hasConfiguredRecordCreatorEditPermission(
        creatorType([
          {
            function: 'record.assignPermissions',
            options: { recordCreatorPermissions: 'edit', triggerCondition: 'conditional' },
          },
        ])
      ),
      false
    );
    assert.throws(
      () => convertBuiltinRecordHooks({ onCreate: { pre: [{ function: historical.unknownPrivate }] } }),
      /unsupported record hook expression/
    );
    assert.throws(() => convertBuiltinRecordHooks({ onCreate: { privatePhase: [] } }), /Unsupported record hook phase/);
    assert.throws(() => convertBuiltinRecordHooks({ privateMode: {} }), /Unsupported record hook mode/);
    const definitions = convertBuiltinRecordTypeHooks({
      example: { packageType: 'example', searchable: true, hooks: { onCreate: { pre } } },
    });
    assert.equal(definitions.example.searchable, true);
    assert.deepEqual(definitions.example.hooks, converted);
  });

  it('queued PDF declarations convert explicit trigger configuration without interpreting templates', () => {
    const source = {
      onCreate: {
        post: [
          {
            function: historical.queueTrigger,
            options: {
              triggerConfiguration: {
                function: historical.createPdf,
                options: { filename: '<%= record.metadata.title %>' },
              },
              template: historical.createPdf,
            },
          },
        ],
      },
    };
    const converted = convertBuiltinRecordHooks(source);
    assert(converted.onCreate?.post);
    assert.deepEqual(converted.onCreate.post[0].options?.triggerConfiguration, {
      function: 'pdf.create',
      options: { filename: '<%= record.metadata.title %>' },
    });
    assert.equal(converted.onCreate.post[0].options?.template, source.onCreate.post[0].options.template);
    assert.deepEqual(convertBuiltinRecordHooks(converted), converted);
    assert.throws(
      () =>
        convertBuiltinRecordHooks({
          onUpdate: {
            post: [
              {
                function: 'record.queueTriggerCall',
                options: { triggerConfiguration: { function: historical.unknownNested } },
              },
            ],
          },
        }),
      /unsupported record hook expression/
    );
  });

  it('notification success callbacks convert recursively and reject invalid declarations before effects', () => {
    const source = {
      onUpdate: {
        post: [
          {
            function: historical.notify,
            options: {
              onNotifySuccess: [
                {
                  function: historical.notify,
                  options: {
                    onNotifySuccess: [{ function: historical.updateLog }],
                    template: historical.opaqueTemplate,
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const converted = convertBuiltinRecordHooks(source);
    const nested = firstHook(converted.onUpdate?.post?.[0].options?.onNotifySuccess);
    assert.equal(nested.function, 'email.sendRecordNotification');
    assert.equal(firstHook(nested.options?.onNotifySuccess).function, 'record.updateNotificationLog');
    assert.equal(nested.options?.template, historical.opaqueTemplate);
    assert.equal(
      source.onUpdate.post[0].options.onNotifySuccess[0].function,
      historical.notify
    );
    assert.deepEqual(convertBuiltinRecordHooks(converted), converted);
    for (const callbacks of [
      { function: 'record.updateNotificationLog' },
      [null],
      [{ function: historical.unknownPrivate }],
    ]) {
      assert.throws(() =>
        convertBuiltinRecordHooks({
          onCreate: { post: [{ function: 'email.sendRecordNotification', options: { onNotifySuccess: callbacks } }] },
        })
      );
    }
  });

  const triggers = {
    transitionWorkflow: 'workflow.transition',
    runHooksSync: 'workflow.runHooksSync',
    applyFieldLevelPermissions: 'workflow.applyFieldLevelPermissions',
    validateFieldUsingRegex: 'workflow.validateFieldUsingRegex',
    validateFieldsUsingTemplate: 'workflow.validateFieldsUsingTemplate',
    validateFieldMapUsingRegex: 'workflow.validateFieldMapUsingRegex',
    runTemplatesOnRelatedRecord: 'workflow.runTemplatesOnRelatedRecord',
    requireRelatedRecordEditAccess: 'workflow.requireRelatedRecordEditAccess',
    linkChildToParentRecord: 'workflow.linkChildToParentRecord',
    preserveSavedFields: 'workflow.preserveSavedFields',
    hydrateFromRelatedRecord: 'workflow.hydrateFromRelatedRecord',
    patchRecordFields: 'workflow.patchRecordFields',
    rejectOperation: 'workflow.rejectOperation',
    normalizeDateOnlyFields: 'workflow.normalizeDateOnlyFields',
    validateRelatedRecordAccess: 'workflow.validateRelatedRecordAccess',
  };

  for (const [method, operation] of Object.entries(triggers)) {
    it(`converts both exact trigger spellings for ${method}`, () => {
      for (const prefix of [historical.triggerPrefix, 'TriggerService']) {
        const hook = Object.freeze({ function: `${prefix}.${method}` });
        assert.deepEqual(convertBuiltinRecordHook(hook), { function: operation });
      }
    });
  }

  it('converts shared frozen callbacks and queues without traversing unrelated options', () => {
    const leaf = Object.freeze({ function: 'TriggerService.patchRecordFields' });
    const callbacks = Object.freeze([leaf, leaf]);
    const opaque = Object.freeze({ hooks: callbacks, triggerConfiguration: leaf });
    const queue = Object.freeze({
      function: historical.queueTrigger,
      options: Object.freeze({ triggerConfiguration: leaf }),
    });
    const source = Object.freeze({
      function: 'institution.approvedOperation',
      options: Object.freeze({
        hooks: Object.freeze([queue, leaf]),
        onNotifySuccess: callbacks,
        template: leaf.function,
        opaque,
      }),
    });
    const converted = convertBuiltinRecordHook(source);
    const named = { function: 'workflow.patchRecordFields' };
    assert.deepEqual(converted.options?.hooks, [
      { function: 'record.queueTriggerCall', options: { triggerConfiguration: named } },
      named,
    ]);
    assert.deepEqual(converted.options?.onNotifySuccess, [named, named]);
    assert.equal(converted.options?.opaque, opaque);
    assert.equal(converted.options?.template, 'TriggerService.patchRecordFields');
    assert.equal(leaf.function, 'TriggerService.patchRecordFields');
    assert.deepEqual(convertBuiltinRecordHook(converted), converted);
  });

  it('preserves registered operation names with unrelated service suffixes', () => {
    for (const operation of ['CampusService.approved', 'OtherService.patchRecordFields']) {
      assert.deepEqual(convertBuiltinRecordHook({ function: operation }), { function: operation });
    }
  });

  it('treats an undefined optional mode as omitted', () => {
    assert.deepEqual(convertBuiltinRecordHooks({ onCreate: undefined }), {});
  });

  it('treats an undefined optional phase as omitted', () => {
    assert.deepEqual(convertBuiltinRecordHooks({ onCreate: { pre: undefined } }), { onCreate: {} });
  });

  for (const key of ['hooks', 'onNotifySuccess', 'triggerConfiguration']) {
    it(`preserves undefined optional ${key} without converting a declaration`, () => {
      const hook = { function: 'TriggerService.runHooksSync', options: { [key]: undefined } };
      assert.deepEqual(convertBuiltinRecordHook(hook), { function: 'workflow.runHooksSync', options: hook.options });
      assert.throws(() => convertBuiltinRecordHook({ ...hook, options: { [key]: null } }), /named declarations/);
    });
  }

  it('rejects missing and sparse phase entries and nested declarations', () => {
    const sparse = new Array<unknown>(2);
    sparse[1] = { function: 'institution.approvedOperation' };
    for (const list of [sparse, [undefined], [null], [{}]]) {
      assert.throws(() => convertBuiltinRecordHooks({ onDelete: { postSync: list } }), /declaration/);
      for (const key of ['hooks', 'onNotifySuccess']) {
        assert.throws(
          () => convertBuiltinRecordHook({ function: 'workflow.runHooksSync', options: { [key]: list } }),
          /declaration/
        );
      }
    }
    for (const triggerConfiguration of [null, {}, sparse]) {
      assert.throws(
        () => convertBuiltinRecordHook({ function: 'record.queueTriggerCall', options: { triggerConfiguration } }),
        /named declarations/
      );
    }
  });

  it('rejects structural cycles with a fixed configuration error', () => {
    for (const key of ['hooks', 'onNotifySuccess', 'triggerConfiguration']) {
      const options: Record<string, unknown> = {};
      const root = { function: 'institution.approvedOperation', options };
      const child = { function: 'record.queueTriggerCall', options: { triggerConfiguration: root } };
      options[key] = key === 'triggerConfiguration' ? child : [child];
      assert.throws(() => convertBuiltinRecordHook(root), {
        name: 'Error',
        message: 'Cyclic record hook declaration.',
      });
    }
  });

  it('requires exact service expressions and preserves registered operations and execution checks', () => {
    for (const expression of [
      'TriggerService.unknown',
      'TriggerService.constructor',
      'TriggerService.transitionWorkflow.extra',
      'TriggerService.runHooksSync()',
      historical.inheritedTrigger,
    ]) {
      assert.throws(() => convertBuiltinRecordHook({ function: expression }), /unsupported record hook expression/);
    }
    const operation = { function: 'institution.custom:operation', id: 'custom', execution: { timeoutMs: 100 } };
    assert.deepEqual(convertBuiltinRecordHook(operation), operation);
    assert.throws(() => convertBuiltinRecordHook({ ...operation, id: '' }), /Action id/);
    assert.throws(() => convertBuiltinRecordHook({ ...operation, execution: { timeoutMs: 0 } }), /timeoutMs/);
  });
});
