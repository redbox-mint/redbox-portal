import { RBValidationError } from '../../src/model/RBValidationError';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import * as sinon from 'sinon';
import { firstValueFrom, isObservable, of } from 'rxjs';
import { RecordTriggers } from '../../src/records/RecordTriggers';
import { RequestChronicleHelper } from '../../src/utilities/RequestChronicle';
import { runWithRequestChronicle } from '../../src/utilities/RequestChronicleContext';
import { createSinonStubLogger } from '../logger.test';

function fixture() {
  const logger = createSinonStubLogger(sinon);
  const operations = new Map<string, unknown>();
  const now = sinon.stub().resolves();
  const list = sinon.stub().resolves([]);
  const incrementGlobal = sinon.stub().resolves(1);
  const effectiveUser = sinon.stub().callsFake(async (user: unknown) => user);
  const workspaces = { addWorkspaceToRecord: sinon.stub().resolves(), removeWorkspaceFromRecord: sinon.stub().resolves() };
  const translate = sinon.stub().callsFake((key: string) => key);
  const input = {
    config: { maxUploadSize: 100 },
    log: logger,
    identities: { list },
    counters: { incrementGlobal },
    queue: { now },
    effectiveUser,
    translate,
    interpolate: (message: string, values: Record<string, unknown>) => message + ' ' + values.maxUploadSize,
    resolveHook: (name: string) => operations.get(name),
    workspaces,
  };
  return { service: new RecordTriggers(input), input, logger, operations, now, list, incrementGlobal, effectiveUser, workspaces, translate };
}

describe('Owned record trigger diagnostics', () => {
  let logger: ReturnType<typeof createSinonStubLogger>;
  let service: RecordTriggers;
  let operations: Map<string, unknown>;
  let now: sinon.SinonStub;
  const description = 'PRIVATE-RDMP-DESCRIPTION';
  const tokenHash = 'PRIVATE-STORED-TOKEN-HASH';
  const email = 'private-contributor@example.test';

  beforeEach(() => {
    ({ logger, service, operations, now } = fixture());
  });

  function record() {
    return {
      metaMetadata: { createdBy: 'creator', brandId: 'default' },
      metadata: { description, contributors: [{ email, name: description, token: tokenHash }] },
    };
  }

  function assertPrivateDataExcluded(helper?: RequestChronicleHelper): void {
    const calls = [logger.error, logger.warn, logger.info, logger.debug, logger.verbose, logger.log, logger.trace];
    const output = inspect([helper?.data, calls.flatMap(log => log.getCalls().map(call => call.args))], {
      depth: null,
    });
    for (const marker of [description, tokenHash, email]) {
      assert.ok(!output.includes(marker), 'RDMP logs must exclude record, user, and contributor content');
    }
  }

  for (const context of ['http', 'background'] as const) {
    function run<T>(work: () => T): { result: T; helper?: RequestChronicleHelper } {
      const helper =
        context === 'http' ? RequestChronicleHelper.fromReq(logger, {} as Parameters<typeof RequestChronicleHelper.fromReq>[1]) : undefined;
      helper?.start();
      return { result: runWithRequestChronicle(helper, work), helper };
    }

    it(`excludes full records, template content, and stored token hashes during ${context} template execution`, async () => {
      const input = record();
      const { result, helper } = run(() =>
        firstValueFrom(
          service.runTemplates(
            'rdmp-oid',
            input,
            {
              templates: [{ field: 'metadata.copied', template: '<%= record.metadata.description %>' }],
            },
            { username: 'admin', token: tokenHash }
          )
        )
      );
      assert.equal(await result, input);
      assert.equal(Reflect.get(input.metadata, 'copied'), description);
      assertPrivateDataExcluded(helper);
      if (helper) {
        assert.equal(helper.data.rdmpTemplateOid, 'rdmp-oid');
        assert.equal(helper.data.rdmpTemplateCount, 1);
        assert.equal(helper.data.rdmpTemplateOutcome, 'success');
      } else {
        sinon.assert.calledWithMatch(logger.debug, { info: { rdmpTemplateCount: 1 } });
      }
    });

    it(`excludes template source and exception excerpts from ${context} template failures`, async () => {
      const { result, helper } = run(() =>
        firstValueFrom(
          service.runTemplates(
            'rdmp-oid',
            record(),
            {
              templates: [
                {
                  field: 'metadata.copy',
                  privateTemplate: description,
                  template: () => {
                    throw new Error(tokenHash);
                  },
                },
              ],
            },
            { token: tokenHash }
          )
        )
      );
      await assert.rejects(result, error => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, 'Failed to run one of the string templates.');
        helper?.addError(error);
        return true;
      });
      assertPrivateDataExcluded(helper);
      if (helper) {
        assert.equal(helper.data.rdmpTemplateOutcome, 'failed');
        assert.equal(helper.data.errors?.length, 1);
      } else sinon.assert.calledOnce(logger.error);
    });

    it(`keeps the completing record and count together after nested ${context} templates`, async () => {
      const input = record();
      const { result, helper } = run(() =>
        firstValueFrom(
          service.runTemplates(
            'outer-oid',
            input,
            {
              templates: [
                {
                  field: 'metadata.copy',
                  template: () => {
                    service.runTemplates('inner-oid', record(), { templates: [] }, {}).subscribe();
                    return 'completed';
                  },
                },
              ],
            },
            {}
          )
        )
      );
      assert.equal(await result, input);
      if (helper) {
        assert.equal(helper.data.rdmpTemplateOid, 'outer-oid');
        assert.equal(helper.data.rdmpTemplateCount, 1);
        assert.equal(helper.data.rdmpTemplateOutcome, 'success');
      } else {
        sinon.assert.calledWithMatch(logger.debug, {
          info: { rdmpTemplateOid: 'outer-oid', rdmpTemplateCount: 1, rdmpTemplateOutcome: 'success' },
        });
      }
      assertPrivateDataExcluded(helper);
    });

    for (const method of ['assignPermissions', 'complexAssignPermissions'] as const) {
      it(`excludes record and contributor content during ${context} ${method}`, async () => {
        const input = record();
        const options = {
          editContributorProperties: ['metadata.contributors'],
          viewContributorProperties: ['metadata.contributors'],
          userProperties: ['metadata.contributors'],
          editPermissionRule: 'true',
          viewPermissionRule: 'true',
          recordCreatorPermissions: 'view&edit',
          privateOption: description,
        };
        const { result, helper } = run(() =>
          firstValueFrom(
            method === 'assignPermissions'
              ? service.assignPermissions('rdmp-oid', input, options, { username: 'admin', token: tokenHash })
              : service.complexAssignPermissions('rdmp-oid', input, options)
          )
        );
        assert.equal(await result, input);
        const authorization = Reflect.get(input, 'authorization');
        assert.deepEqual(authorization.editPending, [email]);
        assert.deepEqual(authorization.viewPending, [email]);
        assertPrivateDataExcluded(helper);
        if (helper) {
          assert.equal(helper.data.rdmpPermissionOid, 'rdmp-oid');
          assert.equal(helper.data.rdmpEditorCount, 1);
          assert.equal(helper.data.rdmpViewerCount, 1);
        }
      });
    }

    it(`excludes job payloads during ${context} trigger queueing and consumption`, async () => {
      const input = record();
      const user = { username: 'admin', token: tokenHash };
      operations.set('fixture-complete', (_oid: unknown, record: unknown) => Promise.resolve(record));
      const triggerConfiguration = { function: 'fixture-complete', options: { description } };
      const { result, helper } = run(async () => {
        await firstValueFrom(
          service.queueTriggerCall('rdmp-oid', input, { jobName: 'test-job', triggerConfiguration }, user)
        );
        const data = { oid: 'rdmp-oid', record: input, user, triggerConfiguration };
        sinon.assert.calledOnceWithExactly(now, 'test-job', data);
        return service.queuedTriggerSubscriptionHandler({ attrs: { data } });
      });
      assert.equal(await result, input);
      assertPrivateDataExcluded(helper);
    });

    it(`rejects invalid queued hook bindings without exposing their ${context} private data`, async () => {
      const input = record();
      const data = {
        oid: 'rdmp-oid',
        record: input,
        user: { token: tokenHash },
        triggerConfiguration: {
          function: 'fixture-invalid',
        },
      };
      operations.set('fixture-invalid', { description, tokenHash, email });
      const { result, helper } = run(async () =>
        service.queuedTriggerSubscriptionHandler({ attrs: { name: 'configured-trigger-job', data } })
      );
      await assert.rejects(result, {
        name: 'RecordHookConfigurationError',
        message: 'Unregistered queued record operation',
      });
      assertPrivateDataExcluded(helper);
      if (helper) assert.equal(helper.data.rdmpTriggerJobName, 'configured-trigger-job');
      else sinon.assert.calledWithMatch(logger.debug, { info: { rdmpTriggerJobName: 'configured-trigger-job' } });
    });

    it(`excludes counter templates and generated values from ${context} diagnostics`, async () => {
      const input = record();
      const { result, helper } = run(() =>
        service.processRecordCounters(
          'rdmp-oid',
          input,
          {
            counters: [
              {
                field_name: 'number',
                strategy: 'field',
                template: description,
                add_value_to_array: 'metadata.numbers',
              },
            ],
          },
          {}
        )
      );
      assert.equal(await result, input);
      assert.equal(Reflect.get(input.metadata, 'number'), description);
      assertPrivateDataExcluded(helper);
    });

    it(`excludes attachment content from ${context} size checks`, () => {
      const input = {
        ...record(),
        metadata: { dataLocations: [{ type: 'attachment', size: 5, filename: description }] },
      };
      const { result, helper } = run(() => service.checkTotalSizeOfFilesInRecord('rdmp-oid', input, {}, {}));
      assert.equal(result, input);
      assertPrivateDataExcluded(helper);
    });

    for (const method of ['addWorkspaceToRecord', 'removeWorkspaceFromRecord'] as const) {
      it(`excludes workspace data from ${context} ${method} warnings`, async () => {
        const input = record();
        const { result, helper } = run(() => service[method]('workspace-oid', input, {}, { token: tokenHash }, {}));
        assert.equal(await result, input);
        assertPrivateDataExcluded(helper);
      });
    }
  }
});

describe('Owned record trigger operations', () => {
  const user = Object.freeze({ username: 'creator' });
  const record = () => ({
    metaMetadata: { brandId: 'brand' },
    metadata: {} as Record<string, unknown>,
    authorization: {} as Record<string, unknown>,
  });

  for (const field of ['hooks', 'onNotifySuccess', 'triggerConfiguration']) {
    it(`rejects an unknown nested ${field} operation before calling its parent`, () => {
      const { service, operations } = fixture();
      const parent = sinon.stub().returns(of(record()));
      operations.set('parent', parent);
      const child = { function: 'unregistered' };
      const options = { [field]: field === 'triggerConfiguration' ? child : [child] };
      const triggerConfiguration = { function: 'parent', options };
      assert.throws(() => service.queuedTriggerSubscriptionHandler({ attrs: { data: { triggerConfiguration } } }),
        { name: 'RecordHookConfigurationError' });
      sinon.assert.notCalled(parent);
    });
  }

  it('dispatches the validated binding once and passes through jobs without a declaration', async () => {
    const { service, input } = fixture();
    const target = record();
    const operation = sinon.stub().returns(of(target));
    const resolver = sinon.stub().onFirstCall().returns(operation);
    input.resolveHook = resolver;
    const data = { oid: 'id', record: target, user };
    const triggerConfiguration = { function: 'persist', options: Object.freeze({ key: 1 }) };
    assert.equal(await service.queuedTriggerSubscriptionHandler({ attrs: { ...data, triggerConfiguration } }), target);
    sinon.assert.calledOnceWithExactly(operation, 'id', target, triggerConfiguration.options, user);
    sinon.assert.calledOnceWithExactly(resolver, 'persist');
    const skipped = service.queuedTriggerSubscriptionHandler({ attrs: { data } });
    assert(isObservable(skipped));
    assert.equal(await firstValueFrom(skipped), target);
  });

  it('waits for a single cold submission per request, independent of other owners and subscriptions', async () => {
    const a = fixture();
    const b = fixture();
    const target = record();
    const gate = Promise.withResolvers<void>();
    a.now.returns(gate.promise);
    const submit = (service: RecordTriggers) => service.queueTriggerCall('id', target, { jobName: 'job' }, user);
    const queued = submit(a.service);
    sinon.assert.notCalled(a.now);
    sinon.assert.notCalled(a.logger.debug);
    const pending = Promise.all([firstValueFrom(queued), firstValueFrom(queued)]);
    assert.equal(await firstValueFrom(submit(b.service)), target);
    sinon.assert.calledOnce(b.now);
    sinon.assert.calledOnce(a.now);
    sinon.assert.calledOnceWithMatch(a.logger.debug, { info: { rdmpTriggerPhase: 'enqueueing' } });
    gate.resolve();
    assert.deepEqual(await pending, [target, target]);
    assert.equal(await firstValueFrom(queued), target);
    sinon.assert.calledTwice(a.logger.debug);
    sinon.assert.calledWithMatch(a.logger.debug.lastCall, { info: { rdmpTriggerPhase: 'enqueued' } });
    sinon.assert.calledOnce(a.now);
    await firstValueFrom(submit(a.service));
    sinon.assert.calledTwice(a.now);
  });

  for (const sync of [true, false]) {
    it(`shares a ${sync ? 'synchronous' : 'rejected'} queue error until the next request`, async () => {
      const { service, now, logger } = fixture();
      const error = new Error('synthetic submission failure');
      if (sync) now.throws(error);
      else now.rejects(error);
      const submit = () => service.queueTriggerCall('id', record(), { jobName: 'job' }, user);
      const queued = submit();
      for (let i = 0; i < 2; i++) await assert.rejects(firstValueFrom(queued), e => e === error);
      sinon.assert.calledOnce(now);
      sinon.assert.calledOnceWithMatch(logger.debug, { info: { rdmpTriggerPhase: 'enqueueing' } });
      sinon.assert.calledOnceWithMatch(logger.error, { info: { rdmpTriggerPhase: 'enqueue-failed' } });
      await assert.rejects(firstValueFrom(submit()), e => e === error);
      sinon.assert.calledTwice(now);
    });
  }

  it('checks conditions before accessing a missing queue', async () => {
    const { service, input } = fixture();
    const lookup = sinon.stub().returns(undefined);
    Object.defineProperty(input, 'queue', { get: lookup });
    const target = record();
    const submit = (triggerCondition: string) =>
      firstValueFrom(service.queueTriggerCall('id', target, { triggerCondition }, user));
    assert.equal(await submit('false'), target);
    sinon.assert.notCalled(lookup);
    await assert.rejects(submit('true'), /Record trigger queue is unavailable/);
    sinon.assert.calledOnce(lookup);
  });

  it('reuses frozen counter and template declarations without exposing providers', async () => {
    const { service, incrementGlobal, input } = fixture();
    const target = record();
    const counters = Object.freeze([
      Object.freeze({ field_name: 'seq', strategy: 'global', template: '<%= numeral(newVal).format("000") %>' }),
      Object.freeze({ field_name: 'next', strategy: 'field', source_field: 'seq', add_value_to_array: 'metadata.history' }),
    ]);
    const templates = Object.freeze([Object.freeze({
      field: 'metadata.result',
      template: '["<%= record.metadata.seq %>","<%= typeof input %>","<%= typeof queue %>","<%= typeof identities %>"]',
    })]);
    incrementGlobal.onSecondCall().resolves(2);
    for (const seq of ['001', '002']) {
      await service.processRecordCounters('id', target, Object.freeze({ counters }), user);
      await firstValueFrom(service.runTemplates('id', target, Object.freeze({ templates, parseObject: true }), user));
      assert.deepEqual(target.metadata.result, [seq, 'undefined', 'undefined', 'undefined']);
    }
    assert.deepEqual(target.metadata.history, ['2', '3']);
    sinon.assert.alwaysCalledWithExactly(incrementGlobal, 'seq', 'brand');
    sinon.assert.alwaysCalledOn(incrementGlobal, input.counters);
  });

  it('uses the configured translation and interpolated upload limit only above the threshold', () => {
    const { service, translate } = fixture();
    const target = record();
    const file = { type: 'attachment', size: 100 };
    target.metadata.dataLocations = [file];
    const options = { maxUploadSizeMessageCode: 'alternate', replaceOrAppend: 'replace' };
    assert.equal(service.checkTotalSizeOfFilesInRecord('id', target, options, user), target);
    file.size++;
    assert.throws(() => service.checkTotalSizeOfFilesInRecord('id', target, options, user),
      e => e instanceof RBValidationError && e.displayErrors[0].detail === 'alternate 100 Bytes');
    sinon.assert.calledWith(translate, 'alternate');
  });

  for (const method of ['stripUserBasedPermissions', 'restoreUserBasedPermissions'] as const) {
    it(`does not promote or mutate inherited authorization in ${method}`, async () => {
      const { service } = fixture();
      const grants = { edit: ['outsider'], view: ['outsider'], editPending: ['pending'], viewPending: ['pending'] };
      const shared = method === 'restoreUserBasedPermissions' ? { stored: grants } : grants;
      const original = structuredClone(shared);
      const target = { metaMetadata: {}, metadata: {} };
      Object.setPrototypeOf(target, { authorization: shared });
      const options = { forceRun: true, permissionTypes: 'view&edit' };
      await firstValueFrom(service[method]('id', target, options, user));
      assert.deepEqual(shared, original);
      assert(Object.hasOwn(target, 'authorization'));
      assert(!JSON.stringify(target).includes('outsider'));
      assert(!JSON.stringify(target).includes('pending'));
    });
  }

  for (const linked of [true, false]) {
    it(`keeps submitted grants with ${linked ? 'converged' : 'ambiguous'} identities and pending addresses`, async () => {
      const { service, list, effectiveUser, input } = fixture();
      const target = record();
      const email = 'person@example.invalid';
      target.metadata.people = [email, 'pending@example.invalid'];
      target.authorization = { edit: 'explicit', editPending: 'later@example.invalid', view: ['viewer'] };
      list.withArgs('user', { email }).resolves([{ username: 'a', email }, { username: 'b', email }]);
      if (linked) effectiveUser.resolves({ username: 'primary', email });
      const options = { preserveSubmittedGrants: true, recordCreatorPermissions: 'view&edit',
        editContributorProperties: ['metadata.people'] };
      await firstValueFrom(service.assignPermissions('id', target, options, user));
      assert.deepEqual(target.authorization.edit, linked ? ['explicit', 'primary', 'creator'] : ['explicit', 'creator']);
      assert.deepEqual(target.authorization.editPending,
        ['later@example.invalid', ...(linked ? [] : [email]), 'pending@example.invalid']);
      assert.deepEqual(target.authorization.view, ['viewer', 'creator']);
      sinon.assert.alwaysCalledOn(list, input.identities);
      const snapshot = structuredClone(target.authorization);
      const run = { forceRun: true, permissionTypes: 'view&edit' };
      await firstValueFrom(service.stripUserBasedPermissions('id', target, run, user));
      assert.deepEqual(target.authorization.edit, []);
      await firstValueFrom(service.restoreUserBasedPermissions('id', target, run, user));
      assert.deepEqual(target.authorization, snapshot);
    });
  }

  for (const method of ['addWorkspaceToRecord', 'removeWorkspaceFromRecord'] as const) {
    it(`forwards the actor and trimmed custom record identifier to ${method}`, async () => {
      const { service, workspaces } = fixture();
      const target = record();
      target.metadata.custom = ' origin ';
      const response = {};
      assert.equal(await service[method]('ws', target, { rdmpOidField: 'custom' }, user, response), target);
      sinon.assert.calledOnceWithExactly(workspaces[method], 'origin', 'ws', {}, undefined, user);
      sinon.assert.calledOn(workspaces[method], workspaces);
      assert.deepEqual(response, { workspaceOid: 'ws', workspaceData: target });
    });
  }
});
