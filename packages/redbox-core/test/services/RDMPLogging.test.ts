import { repositoryFixtures } from '../helpers/repositoryFixtures.js';
import { installIdentityRepositoryMock } from '../helpers/identityMock.js';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import * as sinon from 'sinon';
import { firstValueFrom, of } from 'rxjs';
import { QueueService } from '../../src/QueueService.js';
import { RecordTriggers } from '../../src/services/RDMPService.js';
import { getIdentityRepositories } from '../../src/persistence/identity/runtime.js';
import { RequestChronicleHelper } from '../../src/utilities/RequestChronicle.js';
import { runWithRequestChronicle } from '../../src/utilities/RequestChronicleContext.js';
import { createSinonStubLogger } from '../logger.test.js';

let selectedQueue: QueueService | undefined;
class TestRDMP extends RecordTriggers {
  public useQueue(queue: QueueService): void {
    selectedQueue = queue;
  }
}

describe('RDMP logging privacy', () => {
  let logger: ReturnType<typeof createSinonStubLogger>;
  let service: TestRDMP;
  const operations = new Map<string, unknown>();
  const description = 'PRIVATE-RDMP-DESCRIPTION';
  const tokenHash = 'PRIVATE-STORED-TOKEN-HASH';
  const email = 'private-contributor@example.test';

  beforeEach(() => {
    installIdentityRepositoryMock();
    logger = createSinonStubLogger(sinon);
    Reflect.set(repositoryFixtures, 'User', {
      find: () => ({ exec: (callback: (error: null, users: unknown[]) => void) => callback(null, []) }),
    });
    selectedQueue = undefined;
    operations.clear();
    service = new TestRDMP({
      config: { processRecordCountersLogLevel: 'verbose', maxUploadSize: 100 } as any,
      log: logger,
      identities: getIdentityRepositories(),
      counters: {} as any,
      get queue() {
        return selectedQueue!;
      },
      effectiveUser: async user => user,
      translate: () => '',
      interpolate: value => value,
      resolveHook: name => operations.get(name),
      workspaces: {} as any,
    });
  });
  afterEach(() => {
    sinon.restore();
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
      const helper = context === 'http' ? RequestChronicleHelper.fromReq(logger, { options: {} } as any) : undefined;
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
      const now = sinon.stub().resolves();
      service.useQueue({ now, every: () => {}, schedule: async () => undefined });
      const user = { username: 'admin', token: tokenHash };
      operations.set('fixture-complete', (_oid: string, record: Record<string, any>) => Promise.resolve(record));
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
