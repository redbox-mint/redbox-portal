const require = createRequire(import.meta.url);

const collaborators: any = {};
const hooks = new Map<string, (...args: any[]) => unknown>();
import { createRequire } from 'node:module';
import { repositoryFixtures } from '../helpers/repositoryFixtures.js';
import { createQueryObject } from './testHelper.js';
import { installIdentityRepositoryMock } from '../helpers/identityMock.js';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect } from 'node:util';
import * as sinon from 'sinon';
import { defer, firstValueFrom, from, map, of } from 'rxjs';
import { portalDataPlan } from '../../src/application/portal/data.js';
import { portalDefaults, type PortalConfiguration } from '../../src/configuration/portal.js';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry.js';
import { recordServiceChronicle } from '../../src/utilities/serviceChronicle.js';
import { AuthenticationAccounts, AuthenticationRejected } from '../../src/authentication/Accounts.js';
import { getIdentityRepositories } from '../../src/persistence/identity/runtime.js';
import type { FastifyRequest as Request } from 'fastify';
import { RBValidationError } from '../../src/model/RBValidationError.js';
import { Services as EmailServices } from '../../src/services/EmailService.js';
import { Services as TriggerServices } from '../../src/services/TriggerService.js';
import { Services as RecordsServices } from '../../src/services/RecordsService.js';
import { Services as SolrServices } from '../../src/services/SolrSearchService.js';
import { RequestChronicleHelper, RequestChronicleOptions } from '../../src/utilities/RequestChronicle.js';
import { currentRequestChronicle, runWithRequestChronicle } from '../../src/utilities/RequestChronicleContext.js';
import { createSinonStubLogger } from '../logger.test.js';

class TestService {
  constructor(private readonly log: ReturnType<typeof createSinonStubLogger>) {}
  public record(
    info: Record<string, unknown>,
    errors: unknown[] = [],
    level: 'debug' | 'info' | 'warn' = 'debug'
  ): void {
    recordServiceChronicle(this.log, info, errors, level);
  }
}

describe('Request chronicles in services', () => {
  let logger: ReturnType<typeof createSinonStubLogger>;
  let service: TestService;

  beforeEach(async () => {
    installIdentityRepositoryMock();
    logger = createSinonStubLogger(sinon);
    collaborators.environment = { log: logger, config: {} };
    collaborators.RecordsService = {};
    collaborators.BrandingService = {};
    hooks.clear();
    service = new TestService(logger);
    await delay(0);
    logger.verbose.resetHistory();
  });

  afterEach(() => {
    sinon.restore();
  });

  it('bounds account hook failures through the production data composition', async () => {
    const owner = { config: {}, log: logger };
    const plan = portalDataPlan(owner, portalDefaults().values as unknown as PortalConfiguration, logger, {
      models: new ConfigModelRegistry(),
      forms: {},
      localesDirectory: '',
      resolveHook: () => undefined,
      resolveAccountHook: () => () => undefined,
      resolveWorkspaceOperation: () => () => of(undefined),
      resolveVocabularyLookup: () => undefined,
      job: () => undefined,
      securityEvent: async () => {},
      userAudit: async () => {},
      retainFollowup: async (work: () => any) => work,
    } as any);
    let event!: (info: Record<string, unknown>, errors: unknown[]) => void;
    const declaration = plan.accounts.declaration;
    const module = plan.accounts.bind({
      provider: 'core',
      declaration: {
        ...declaration,
        create: (input: any) => {
          event = input.event;
          return declaration.create(input);
        },
      },
    })();
    try {
      const error = Object.assign(new Error('connect ECONNREFUSED'), {
        config: { headers: { Authorization: 'Bearer account-provider-secret' } },
      });
      event({ operation: 'account-hook', password: 'account-provider-secret' }, [error]);
      assert.equal(logger.error.callCount, 1);
      assert(!JSON.stringify(logger.error.args).includes('account-provider-secret'));
    } finally {
      await module.close();
    }
  });

  function createAccounts() {
    return new AuthenticationAccounts({
      repository: getIdentityRepositories(),
      log: logger,
      defaultBrand: () => ({ id: 'brand', name: 'default', roles: [] }) as any,
      getBrand: name => ({ id: 'brand', name, roles: [] }) as any,
      authConfig: () => collaborators.authConfig ?? {},
      defaultAuthenticatedRole: () => ({ name: 'Researcher' }) as any,
      nestedRoles: () => [],
      authorizedEmails: () => ({ enabled: true, domainsOidc: ['allowed.edu'], domainsAaf: ['allowed.edu'] }),
      resolveHook: name => {
        const operation = hooks.get(name);
        if (!operation) throw new Error('Unknown account hook');
        return operation;
      },
      event: (info, errors, level) => recordServiceChronicle(logger, info, errors, level),
    });
  }
  function helper(id: string, options: RequestChronicleOptions = {}): RequestChronicleHelper {
    const item = RequestChronicleHelper.fromReq(logger, { options: {} } as unknown as Request, {
      generateRequestId: () => id,
      ...options,
    });
    item.start();
    return item;
  }

  it('isolates interleaved promises, timers, nested calls, and RxJS subscriptions on one service instance', async () => {
    const first = helper('first');
    const second = helper('second');
    const work = (item: RequestChronicleHelper, name: string, wait: number) =>
      runWithRequestChronicle(item, async () => {
        service.record({ serviceOwner: name });
        await delay(wait);
        await firstValueFrom(
          defer(() =>
            from(delay(1)).pipe(
              map(() => {
                service.record({ serviceAsyncOwner: name });
                assert.equal(currentRequestChronicle(), item);
              })
            )
          )
        );
        runWithRequestChronicle(undefined, () => {
          assert.equal(currentRequestChronicle(), undefined);
        });
        assert.equal(currentRequestChronicle(), item);
      });
    await Promise.all([work(first, 'first', 5), work(second, 'second', 1)]);
    assert.equal(first.data.serviceOwner, 'first');
    assert.equal(first.data.serviceAsyncOwner, 'first');
    assert.equal(second.data.serviceOwner, 'second');
    assert.equal(second.data.serviceAsyncOwner, 'second');
    assert.equal(currentRequestChronicle(), undefined);
    sinon.assert.notCalled(logger.debug);
    sinon.assert.notCalled(logger.error);
  });

  it('records a rethrown error once across service and controller boundaries and retains failed HTTP 200 responses', () => {
    const item = helper('failed');
    const error = new Error('provider failed');
    runWithRequestChronicle(item, () => service.record({ serviceOutcome: 'failed' }, [error]));
    item.addError(error);
    item.finish({ statusCode: 200, writableFinished: true, headersSent: true });
    item.log();
    assert.equal(item.data.errors?.length, 1);
    assert.equal(item.data.result?.outcome, 'failure');
    sinon.assert.calledOnce(logger.error);
  });

  for (const testCase of [
    { statusCode: 200, completed: true, classification: 'warning', severity: 'warn', outcome: 'success' },
    { statusCode: 404, completed: true, classification: 'client-error', severity: 'warn', outcome: 'failure' },
    { statusCode: 500, completed: true, classification: 'error', severity: 'error', outcome: 'failure' },
    { statusCode: 200, completed: false, classification: 'aborted', severity: 'warn', outcome: 'aborted' },
  ] as const) {
    it(`retains a service warning with sampling disabled for a ${testCase.statusCode} ${testCase.outcome} response`, () => {
      const item = helper('warning', { settings: { successSampleRate: 0 } });
      item.updateReq({ method: 'GET', url: '/excluded.css' } as Request);
      runWithRequestChronicle(item, () => service.record({ solrJobExecution: 'inline' }, [], 'warn'));
      item.finish({ statusCode: testCase.statusCode, headersSent: true, writableFinished: testCase.completed });
      item.log();
      assert.equal(item.data.result?.classification, testCase.classification);
      assert.equal(item.data.result?.severity, testCase.severity);
      assert.equal(item.data.result?.outcome, testCase.outcome);
      assert.equal(item.data.solrJobExecution, 'inline');
      sinon.assert.calledOnce(logger[testCase.severity]);
      sinon.assert.notCalled(logger.debug);
    });
  }

  it('logs late service warnings at warn with the request ID', () => {
    const item = helper('late-warning', { settings: { successSampleRate: 0 } });
    item.finish();
    item.log();
    runWithRequestChronicle(item, () => service.record({ solrJobExecution: 'inline' }, [], 'warn'));
    sinon.assert.calledOnceWithMatch(logger.warn, { requestId: 'late-warning', info: { solrJobExecution: 'inline' } });
    sinon.assert.notCalled(logger.debug);
  });

  it('logs late failures with the original request ID while another request is running', async () => {
    const first = helper('first');
    const second = helper('second');
    const late = runWithRequestChronicle(first, async () => {
      await delay(1);
      service.record({ serviceOutcome: 'failed' }, [new Error('late failure')]);
    });
    first.finish();
    await runWithRequestChronicle(second, () => late);
    assert.equal(second.data.errors, undefined);
    sinon.assert.calledOnce(logger.error);
    sinon.assert.calledWithMatch(logger.error, { requestId: 'first', info: { serviceOutcome: 'failed' } });
    sinon.assert.notCalled(logger.debug);
  });

  it('preserves sanitized summaries through the namespace logger without HTTP context', () => {
    service.record({ serviceOid: 'oid', password: 'private' });
    sinon.assert.calledOnceWithMatch(logger.debug, { info: { serviceOid: 'oid', password: 'REDACTED' } });
    sinon.assert.notCalled(logger.error);
  });

  it('preserves sanitized namespace logging without HTTP context', () => {
    service.record({ serviceOid: 'oid', password: 'private', text: 'x'.repeat(10_000) }, [
      new Error('Bearer private-key'),
    ]);
    sinon.assert.notCalled(logger.debug);
    sinon.assert.calledOnce(logger.error);
    sinon.assert.calledWithMatch(logger.error, { info: { serviceOid: 'oid' } });
    const output = JSON.stringify(logger.error.firstCall.args);
    assert.ok(!output.includes('private'));
    assert.ok(output.length < 6000);
    assert.equal(currentRequestChronicle(), undefined);
  });

  it('does not throw when a fallback logger or a capture getter fails', () => {
    logger.debug.throws(new Error('transport failed'));
    logger.error.throws(new Error('transport failed'));
    assert.doesNotThrow(() => service.record({ serviceOutcome: 'failed' }, [new Error('failure')]));
    const item = helper('hostile');
    runWithRequestChronicle(item, () =>
      assert.doesNotThrow(() =>
        service.record({
          get serviceValue() {
            throw new Error('getter failed');
          },
        })
      )
    );
  });

  for (const late of [false, true]) {
    it(`retains ${late ? 'late' : 'background'} errors when sanitizing details fails`, () => {
      const item = late ? helper('hostile-late') : undefined;
      item?.finish();
      runWithRequestChronicle(item, () =>
        service.record(
          {
            get serviceValue() {
              throw new Error('getter failed');
            },
          },
          [new Error('operation failed')]
        )
      );
      sinon.assert.calledOnceWithMatch(logger.error, { error: { message: 'operation failed' } });
    });
  }

  it('shares context with a separately loaded module copy', async () => {
    const url = new URL('../../src/utilities/RequestChronicleContext.js?copy', import.meta.url);
    const copy: typeof import('../../src/utilities/RequestChronicleContext.js') = await import(url.href);
    assert.notEqual(copy.runWithRequestChronicle, runWithRequestChronicle);
    const item = helper('module-copy');
    runWithRequestChronicle(item, () => assert.equal(copy.currentRequestChronicle(), item));
  });

  it('captures email rendering failures without logging template data or changing the result', async () => {
    // Force the filesystem boundary to fail without sending mail or touching real templates.
    Reflect.set(collaborators, 'environment', {
      log: logger,
      config: {
        emailnotification: { settings: { templateDir: '/missing-service-test/' } },
      },
    });
    const email = new EmailServices.Email({
      config: collaborators.environment.config.emailnotification,
      log: logger,
      templateContext: {} as any,
      resolveHook: name => hooks.get(name)!,
      retainFollowup: () => {},
    });
    const item = helper('email');
    const response = await runWithRequestChronicle(item, () =>
      email.buildFromTemplateAsync('missing', {
        subject: 'PRIVATE SUBJECT',
        body: 'PRIVATE BODY',
        record: { title: 'PRIVATE TITLE' },
      })
    );
    assert.equal(response.status, 500);
    assert.equal(response.body, 'Templating error.');
    assert.ok(response.ex instanceof Error);
    assert.equal(item.data.emailTemplate, 'missing');
    assert.equal(item.data.emailTemplateOutcome, 'failed');
    assert.equal(item.data.errors?.length, 1);
    assert.ok(!JSON.stringify(item.data).includes('PRIVATE'));
    sinon.assert.notCalled(logger.error);
  });

  it('captures denied email authorization without retaining the email address', () => {
    Reflect.set(collaborators, 'environment', {
      log: logger,
      config: {
        brandingAware: () => ({ authorizedDomainsEmails: { enabled: true, domainsOidc: ['allowed.edu'] } }),
      },
    });
    const users = createAccounts();
    const item = helper('users');
    const allowed = runWithRequestChronicle(item, () =>
      users.checkAuthorizedEmail('private@other.edu', 'default', 'oidc')
    );
    assert.equal(allowed, false);
    assert.equal(item.data.usersEmailAccessOutcome, 'denied');
    assert.equal(item.data.errors, undefined);
    item.finish({ statusCode: 200, headersSent: true, writableFinished: true });
    assert.equal(item.data.result?.classification, 'warning');
    assert.ok(!JSON.stringify(item.data).includes('private@other.edu'));
  });

  it('retains email notification failures even when a caller catches the thrown error', async () => {
    Reflect.set(collaborators, 'environment', {
      log: logger,
      config: { emailnotification: { defaults: {}, templates: {} } },
    });
    const email = new EmailServices.Email({
      config: collaborators.environment.config.emailnotification ?? { defaults: {}, templates: {} },
      log: logger,
      templateContext: {} as any,
      resolveHook: name => hooks.get(name)!,
      retainFollowup: () => {},
    });
    const item = helper('notification');
    await runWithRequestChronicle(item, () =>
      assert.rejects(email.sendRecordNotification('oid', {}, { forceRun: true }, {}, {}), /Invalid email address/)
    );
    assert.equal(item.data.emailNotificationOutcome, 'invalid-recipient');
    assert.equal(item.data.errors?.length, 1);
    item.finish({ statusCode: 200, headersSent: true, writableFinished: true });
    assert.equal(item.data.result?.classification, 'error');
  });

  it('keeps invalid trigger behavior while capturing safe configuration failures', async () => {
    const trigger = new TriggerServices.Trigger({
      log: logger,
      get records() {
        return collaborators.RecordsService;
      },
      translation: { t: key => key, tInter: key => key },
      brand: id => collaborators.BrandingService.getBrandById(id),
      resolveHook: name => hooks.get(name)!,
    });
    const item = helper('trigger');
    const record = { metadata: { title: 'PRIVATE TITLE' } };
    const result = await runWithRequestChronicle(item, () =>
      firstValueFrom(
        trigger.runHooksSync(
          'oid',
          record,
          {
            hooks: [{ options: { secret: 'PRIVATE OPTION' } }],
          },
          {}
        )
      )
    );
    assert.equal(result, record);
    assert.equal(item.data.triggerHookCount, 1);
    assert.equal(item.data.triggerHookOutcome, 'missing-function');
    assert.equal(item.data.errors?.length, 1);
    assert.ok(!JSON.stringify(item.data).includes('PRIVATE'));
  });

  it('keeps a null synchronous hook list as a no-op and records a zero count', async () => {
    const trigger = new TriggerServices.Trigger({
      log: logger,
      get records() {
        return collaborators.RecordsService;
      },
      translation: { t: key => key, tInter: key => key },
      brand: id => collaborators.BrandingService.getBrandById(id),
      resolveHook: name => hooks.get(name)!,
    });
    const item = helper('null-hooks');
    const record = { metadata: { title: 'PRIVATE TITLE' } };
    const result = await runWithRequestChronicle(item, () =>
      firstValueFrom(trigger.runHooksSync('oid', record, { hooks: null }, {}))
    );
    assert.equal(result, record);
    assert.equal(item.data.triggerHookCount, 0);
    assert.equal(item.data.errors, undefined);
  });

  it('keeps a null related-record template list unchanged and records a zero count', async () => {
    const names = ['RecordsService', 'BrandingService'];
    const originals = names.map(name => Reflect.get(collaborators, name));
    const record = { metaMetadata: { brandId: 'brand-1' }, metadata: { title: 'PRIVATE TITLE' } };
    const update = sinon.stub().resolves({ wasPersisted: () => true });
    Reflect.set(collaborators, 'RecordsService', { getMeta: async () => record, updateMetaInternal: update });
    Reflect.set(collaborators, 'BrandingService', { getBrandById: () => ({ id: 'brand-1' }) });
    try {
      const trigger = new TriggerServices.Trigger({
        log: logger,
        get records() {
          return collaborators.RecordsService;
        },
        translation: { t: key => key, tInter: key => key },
        brand: id => collaborators.BrandingService.getBrandById(id),
        resolveHook: name => hooks.get(name)!,
      });
      const item = helper('null-templates');
      const related = { metadata: { relatedOid: 'related-oid' } };
      const result = await runWithRequestChronicle(item, () =>
        trigger.runTemplatesOnRelatedRecord(
          'oid',
          related,
          { forceRun: true, pathToRelatedOid: 'metadata.relatedOid', templates: null },
          {}
        )
      );
      assert.equal(result, related);
      assert.deepEqual(record.metadata, { title: 'PRIVATE TITLE' });
      sinon.assert.calledOnceWithMatch(update, {
        oid: 'related-oid',
        record,
        metadata: {},
        metadataMode: 'pre-applied',
      });
      assert.equal(item.data.triggerTemplateCount, 0);
      assert.equal(item.data.errors, undefined);
    } finally {
      names.forEach((name, index) => Reflect.set(collaborators, name, originals[index]));
    }
  });

  for (const context of ['http', 'background'] as const) {
    it(`excludes related-template configuration and exception excerpts during ${context} failures`, async () => {
      const original = Reflect.get(collaborators, 'RecordsService');
      const marker = 'PRIVATE RELATED TEMPLATE CONTENT';
      const update = sinon.stub();
      Reflect.set(collaborators, 'RecordsService', {
        getMeta: async () => ({ metaMetadata: { brandId: 'brand' }, metadata: {} }),
        updateMetaInternal: update,
      });
      try {
        const trigger = new TriggerServices.Trigger({
          log: logger,
          get records() {
            return collaborators.RecordsService;
          },
          translation: { t: key => key, tInter: key => key },
          brand: id => collaborators.BrandingService.getBrandById(id),
          resolveHook: name => hooks.get(name)!,
        });
        const item = context === 'http' ? helper('related-template-failure') : undefined;
        await assert.rejects(
          runWithRequestChronicle(item, () =>
            trigger.runTemplatesOnRelatedRecord(
              'source-oid',
              { metadata: { relatedOid: 'target-oid' } },
              {
                forceRun: true,
                pathToRelatedOid: 'metadata.relatedOid',
                parseObject: true,
                templates: [{ field: 'metadata.copy', privateConfig: marker, template: () => marker }],
              },
              {}
            )
          ),
          error => {
            assert.ok(error instanceof RBValidationError);
            item?.addError(error);
            assert.ok(
              !inspect(error, { depth: null }).includes(marker),
              'Propagated template failures must exclude private config and parser excerpts'
            );
            return true;
          }
        );
        sinon.assert.notCalled(update);
        const output = inspect([item?.data, logger.error.getCalls().map(call => call.args)], { depth: null });
        assert.ok(!output.includes(marker));
        if (item) {
          assert.equal(item.data.errors?.length, 1);
          assert.equal(item.data.triggerTemplatePhase, 'template');
          assert.equal(item.data.triggerTemplateIndex, 0);
          assert.equal(item.data.triggerTemplateErrorType, 'SyntaxError');
        } else sinon.assert.calledOnceWithMatch(logger.error, { info: { triggerRelatedRecordOid: 'target-oid' } });
      } finally {
        Reflect.set(collaborators, 'RecordsService', original);
      }
    });

    for (const failure of [
      { kind: 'lookup', phase: 'lookup', errorType: 'TypeError' },
      { kind: 'missing-brand', phase: 'brand', errorType: 'RBValidationError' },
      { kind: 'save-error', phase: 'save', errorType: 'Error' },
      { kind: 'not-persisted', phase: 'save', errorType: 'Error' },
    ]) {
      it(`keeps safe ${context} diagnostics for a related-record ${failure.kind} failure`, async () => {
        const names = ['RecordsService', 'BrandingService'];
        const originals = names.map(name => Reflect.get(collaborators, name));
        const marker = 'PRIVATE RELATED RECORD FAILURE';
        Reflect.set(collaborators, 'RecordsService', {
          getMeta: async () => {
            if (failure.kind === 'lookup') throw new TypeError(marker);
            return { metaMetadata: failure.kind === 'missing-brand' ? {} : { brandId: 'brand' }, metadata: {} };
          },
          updateMetaInternal: async () => {
            if (failure.kind === 'save-error') throw new Error(marker);
            return { wasPersisted: () => false, outcome: 'not-saved', message: marker };
          },
        });
        Reflect.set(collaborators, 'BrandingService', { getBrandById: () => ({ id: 'brand' }) });
        try {
          const trigger = new TriggerServices.Trigger({
            log: logger,
            get records() {
              return collaborators.RecordsService;
            },
            translation: { t: key => key, tInter: key => key },
            brand: id => collaborators.BrandingService.getBrandById(id),
            resolveHook: name => hooks.get(name)!,
          });
          const item = context === 'http' ? helper('related-record-failure') : undefined;
          await assert.rejects(
            runWithRequestChronicle(item, () =>
              trigger.runTemplatesOnRelatedRecord(
                'source-oid',
                { metadata: { relatedOid: 'target-oid' } },
                {
                  forceRun: true,
                  pathToRelatedOid: 'metadata.relatedOid',
                  templates: [{ field: 'metadata.copy', template: () => marker }],
                },
                {}
              )
            ),
            error => {
              assert.ok(error instanceof RBValidationError);
              assert.match(error.message, new RegExp(`during ${failure.phase}`));
              assert.ok(!inspect(error, { depth: null }).includes(marker));
              item?.addError(error);
              return true;
            }
          );
          const expected = {
            triggerRelatedRecordOid: 'target-oid',
            triggerTemplatePhase: failure.phase,
            triggerTemplateErrorType: failure.errorType,
            ...(failure.kind === 'not-persisted' ? { triggerTemplateSaveOutcome: 'not-saved' } : {}),
          };
          if (item) {
            for (const [key, value] of Object.entries(expected)) assert.equal(item.data[key], value);
            assert.equal(item.data.triggerTemplateIndex, undefined, 'Non-template failures must not blame a template');
            assert.equal(item.data.errors?.length, 1);
          } else sinon.assert.calledOnceWithMatch(logger.error, { info: expected });
          assert.ok(
            !inspect([item?.data, logger.error.getCalls().map(call => call.args)], { depth: null }).includes(marker)
          );
        } finally {
          names.forEach((name, index) => Reflect.set(collaborators, name, originals[index]));
        }
      });
    }
  }

  it('preserves datastream results without capturing their contents', async () => {
    const originalStorageManager = Reflect.get(collaborators, 'StorageManagerService');
    Reflect.set(collaborators, 'StorageManagerService', { stagingDisk: () => ({}) });
    try {
      const records = new RecordsServices.Records({
        log: logger,
        config: {},
        storageService: {} as any,
        datastreamService: {} as any,
        stagingDisk: () => collaborators.StorageManagerService.stagingDisk(),
      } as any);
      const result = { title: 'PRIVATE TITLE', body: 'PRIVATE BODY' };
      Reflect.set(records, 'datastreamService', { updateDatastream: () => of([Promise.resolve(result)]) });
      const item = helper('datastream');
      const response = await runWithRequestChronicle(item, () =>
        firstValueFrom(records.handleUpdateDataStream('oid', {}, {}))
      );
      assert.equal(response, result);
      assert.equal(item.data.recordsDatastreamOid, 'oid');
      assert.equal(item.data.recordsDatastreamCount, 1);
      assert.equal(item.data.recordsDatastreamOutcome, 'updated');
      assert.ok(!JSON.stringify(item.data).includes('PRIVATE'));
    } finally {
      Reflect.set(collaborators, 'StorageManagerService', originalStorageManager);
    }
  });

  it('preserves Solr query and response contents without capturing them', async () => {
    Reflect.set(collaborators, 'environment', {
      log: logger,
      config: {
        solr: {
          cores: { default: { options: { core: 'redbox', host: 'localhost', port: 8983 } } },
        },
      },
    });
    const response = { title: 'PRIVATE TITLE' };
    const request = sinon.stub(require('axios'), 'get').resolves({ data: response });
    const solr = new SolrServices.SolrSearchService({
      config: collaborators.environment.config.solr,
      log: logger,
      queue: {} as any,
      retainFollowup: work => work,
    });
    const item = helper('solr');
    const result = await runWithRequestChronicle(item, () => solr.searchAdvanced('default', 'dataset', 'q=PRIVATE'));
    assert.equal(result, response);
    assert.equal(request.firstCall.args[1].params.get('q'), 'PRIVATE');
    assert.equal(item.data.solrCore, 'default');
    assert.equal(item.data.solrSearchMode, 'advanced');
    assert.ok(!JSON.stringify(item.data).includes('PRIVATE'));
  });

  it('retains a user hook failure after response completion through its owned promise', async () => {
    let rejectWork: (error: Error) => void = () => {};
    const work = new Promise<void>((_resolve, reject) => {
      rejectWork = reject;
    });
    hooks.set('chronicleUserHook', () => work);
    try {
      const users = createAccounts();
      const item = helper('detached-user-hook');
      const result = runWithRequestChronicle(item, () =>
        users.triggerPostSaveTriggers(
          {},
          {
            hooks: { onUpdate: { post: [{ function: 'chronicleUserHook', options: { secret: 'PRIVATE' } }] } },
          }
        )
      );
      assert.ok(result instanceof Promise);
      item.finish();
      rejectWork(new Error('detached hook failed'));
      await result;
      sinon.assert.calledWithMatch(logger.error, {
        requestId: 'detached-user-hook',
        info: { usersOperation: 'triggerPostSaveTriggers', usersOutcome: 'failed' },
      });
      sinon.assert.notCalled(logger.debug);
      assert.ok(!JSON.stringify(item.data).includes('PRIVATE'));
    } finally {
      hooks.delete('chronicleUserHook');
    }
  });

  describe('account provider rejections', () => {
    const oidcConfig = { claimMappings: { username: 'sub' } };

    it('rejects a missing OIDC username before account persistence', async () => {
      await assert.rejects(createAccounts().authenticateOidc(oidcConfig, {}, { session: {} }, {}, {}), {
        name: 'Error',
        message: 'Rejected as username does not have a value',
      });
    });

    for (const provider of ['oidc', 'aaf'] as const) {
      for (const withPreSaveHook of [false, true]) {
        it(`propagates ${provider} user-not-found ${withPreSaveHook ? 'with' : 'without'} a pre-save hook`, async () => {
          Reflect.set(repositoryFixtures, 'User', {
            findOne: () => createQueryObject({ id: 'user-1', username: 'test' }),
            update: () => ({
              set: () => ({ exec: (callback: (error: unknown, user: unknown) => void) => callback(null, []) }),
            }),
          });
          hooks.set('test.preSave', user => Promise.resolve(user));
          const config = {
            ...oidcConfig,
            ...(withPreSaveHook ? { hooks: { onUpdate: { pre: [{ function: 'test.preSave', options: {} }] } } } : {}),
          };
          collaborators.authConfig = { aaf: { ...config, attributesField: 'attributes' } };
          const users = createAccounts();
          const operation =
            provider === 'oidc'
              ? users.authenticateOidc(config, {}, { session: {} }, {}, { sub: 'test' })
              : users.authenticateAaf({ id: 'brand', name: 'default', roles: [] } as any, {
                  sub: 'test',
                  attributes: {},
                });
          await assert.rejects(
            operation,
            error => error instanceof AuthenticationRejected && error.message === 'No user found'
          );
        });
      }
      for (const rejection of [
        { email: '', outcome: 'missing-email' },
        { email: 'invalid', outcome: 'invalid-address' },
        { email: 'private@other.edu', outcome: 'denied' },
      ]) {
        it(`records ${provider} ${rejection.outcome} without capturing the rejected address`, async () => {
          Reflect.set(repositoryFixtures, 'User', { findOne: () => createQueryObject(null) });
          collaborators.authConfig = { aaf: { attributesField: 'attributes' } };
          const users = createAccounts();
          const item = helper(`${provider}-${rejection.outcome}`);
          await runWithRequestChronicle(item, () =>
            assert.rejects(
              provider === 'oidc'
                ? users.authenticateOidc(
                    { claimMappings: { username: 'sub', email: 'email' } },
                    {},
                    { session: {} },
                    {},
                    { sub: 'test', email: rejection.email }
                  )
                : users.authenticateAaf({ id: 'brand', name: 'default', roles: [] } as any, {
                    sub: 'test',
                    attributes: { mail: rejection.email },
                  }),
              error => error instanceof AuthenticationRejected && error.message === 'authorized-email-denied'
            )
          );
          assert.equal(item.data.usersEmailAccessOutcome, rejection.outcome);
          assert.ok(!JSON.stringify(item.data).includes('private@other.edu'));
        });
      }
    }
  });
});
