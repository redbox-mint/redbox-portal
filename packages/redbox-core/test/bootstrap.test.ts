import { createSinonStubLogger } from './logger.test';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { captureGlobals } from './services/testHelper';
import { ApplicationRuntime } from '../src/application';
import { of } from 'rxjs';
import * as persistenceRuntime from '../src/persistence/runtime';
import { rejects } from 'node:assert/strict';

import { bootstrapRecordSchema, coreBootstrap, normalizeRefreshConfiguredDefinitions, preLiftSetup } from '../src/bootstrap';
import * as domSanitizerService from '../src/services/DomSanitizerService';
import { ApiRouteDefinition, resetResolvedApiRouteCache, resolveApiRouteForRequest } from '../src/api-routes';
import {
  CORE_RECORD_CONTRACT_COMPONENT_INVENTORY,
  createCoreRecordContractContributors,
  RecordContractContributorRegistry,
  RECORD_CONTRACT_REGISTRATION_CODES,
  RECORD_SCHEMA_PROBLEM_CODES,
  RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS,
  recordSchema,
  StorageServiceResponse,
  type RecordContractContributorRegistration,
} from '../src';
import {
  RecordSchemaLifecycleError,
  Services as RecordSchemaServices,
  type RecordSchemaServiceDependencies,
} from '../src/services/RecordSchemaService';

function createReq(overrides: Partial<Sails.Req> = {}): Sails.Req {
  return {
    method: 'GET',
    path: '/default/rdmp/api/hooks/late',
    originalUrl: '/default/rdmp/api/hooks/late',
    url: '/default/rdmp/api/hooks/late',
    route: { path: '/:branding/:portal/api/hooks/late' },
    params: { branding: 'default', portal: 'rdmp' },
    query: {},
    headers: {},
    session: { branding: 'default', portal: 'rdmp' } as Sails.Req['session'],
    isAuthenticated: (() => true) as Sails.Req['isAuthenticated'],
    ...overrides,
  } as Sails.Req;
}

describe('bootstrap pre-lift setup', function () {
  let restoreGlobals: () => void;

  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  beforeEach(function () {
    restoreGlobals = captureGlobals('sails', '_');
    resetResolvedApiRouteCache();
    // These route/schema-order tests do not supply a database; adapter behavior
    // is covered by the focused transition fixtures.
    sinon.stub(persistenceRuntime, 'initializePersistence').resolves();
sinon.stub(require('../src/persistence/cache/runtime'), 'initializeCachePersistence').resolves();
sinon.stub(require('../src/persistence/migration/runtime'), 'initializeMigrationPersistence').resolves();
sinon.stub(require('../src/persistence/reference/runtime'), 'initializeReferencePersistence').resolves();
sinon.stub(require('../src/persistence/configuration/runtime'), 'initializeConfigurationPersistence').resolves();
sinon.stub(require('../src/persistence/progress/runtime'), 'initializeProgressPersistence').resolves();
sinon.stub(require('../src/persistence/harvest/runtime'), 'initializeHarvestPersistence').resolves();
sinon.stub(require('../src/persistence/storage/runtime'), 'initializeStoragePersistence').resolves();
sinon.stub(require('../src/persistence/vocabulary/runtime'), 'initializeVocabularyPersistence').resolves();
sinon.stub(require('../src/persistence/email/runtime'), 'initializeEmailPersistence').resolves();
sinon.stub(require('../src/persistence/generation-profile/runtime'), 'initializeGenerationProfilePersistence').resolves();
sinon.stub(require('../src/persistence/generation-run/runtime'), 'initializeGenerationRunPersistence').resolves();
sinon.stub(require('../src/persistence/generation-provenance/runtime'), 'initializeGenerationProvenancePersistence').resolves();
sinon.stub(require('../src/persistence/knowledge/runtime'), 'initializeKnowledgePersistence').resolves();
sinon.stub(require('../src/persistence/generation-model/runtime'), 'initializeGenerationModelPersistence').resolves();
sinon.stub(require('../src/persistence/rendition-job/runtime'), 'initializeRenditionJobPersistence').resolves();
sinon.stub(require('../src/persistence/export-job/runtime'), 'initializeExportJobPersistence').resolves();
sinon.stub(require('../src/persistence/saved-grid/runtime'), 'initializeSavedGridPersistence').resolves();
sinon.stub(require('../src/persistence/branding/runtime'), 'initializeBrandingPersistence').resolves();
sinon.stub(require('../src/persistence/siem/runtime'), 'initializeSiemPersistence').resolves();
    sinon.stub(require('../src/persistence/identity/runtime'), 'initializeIdentityPersistence').resolves();
    sinon.stub(require('../src/persistence/figshare/runtime'), 'initializeFigsharePersistence').resolves();
  });

  afterEach(function () {
    sinon.restore();
    resetResolvedApiRouteCache();
    restoreGlobals();
  });

  it('disables refresh before running generated bootstrap when the switch is the string "false"', async function () {
    const { createGeneratedBootstrap } = require('../src/loader/bootstrapShimRuntime');
    const appmode: Record<string, unknown> = { refreshConfiguredDefinitions: 'false' };
    const core = sinon.stub().resolves();
    Reflect.set(globalThis, 'sails', {
      config: { appmode, security: {}, ng2: {}, bootstrap: {}, log: {} },
      services: {}, _actions: {},
      log: { verbose: sinon.stub(), error: sinon.stub(), warn: sinon.stub(), debug: sinon.stub(), info: sinon.stub() },
    });
    Reflect.set(globalThis, '_', require('lodash'));
    const failure = await new Promise<unknown>(resolve =>
      createGeneratedBootstrap(preLiftSetup, core, [], [])(resolve)
    );
    expect(failure).to.equal(undefined);
    expect(appmode.refreshConfiguredDefinitions).to.equal(false);
    expect(core.calledOnce).to.equal(true);
  });

  it('rejects definition refresh without managed reference persistence in pre-lift setup, before data migrations run', async function () {
    const { createGeneratedBootstrap } = require('../src/loader/bootstrapShimRuntime');
    const migration = { name: 'test:never-runs', up: sinon.stub().resolves() };
    const core = sinon.stub().resolves();
    const error = sinon.stub();
    Reflect.set(globalThis, 'sails', {
      config: { appmode: { refreshConfiguredDefinitions: 'true' }, security: {}, ng2: {}, bootstrap: {}, log: {} },
      log: { verbose: sinon.stub(), error, warn: sinon.stub(), debug: sinon.stub(), info: sinon.stub() },
    });

    Reflect.set(globalThis, '_', require('lodash'));
    const reference = require('../src/persistence/reference/runtime');
    reference.initializeReferencePersistence.callsFake(async () => {
      expect(sails.config.appmode.refreshConfiguredDefinitions).to.equal(true);
      throw new Error('invalid Mongo datastore');
    });
    const failure = await new Promise<unknown>(resolve => createGeneratedBootstrap(preLiftSetup, core, [], [migration])(resolve));
    expect(String((failure as Error)?.message)).to.equal(
      'invalid Mongo datastore'
    );
    expect(migration.up.called).to.equal(false);
    expect(core.called).to.equal(false);
  });

  it('awaits service initialization before clearing the resolved route cache', async function () {
    const lateHookRoute: ApiRouteDefinition = {
      method: 'get',
      path: '/:branding/:portal/api/hooks/late',
      controller: 'hook/LateController',
      action: 'show',
      summary: 'Late hook route',
    };
    const lateHookReq = createReq();

    const sailsConfig: Record<string, unknown> = {

      security: { csrf: true },
      bootstrap: {},
      environment: 'development',
      ng2: { force_bundle: false, use_bundled: false },
      log: { customLogger: { level: 'info' }, level: 'info' },
      appmode: { bootstrapAlways: false },
      apiRoutesHooks: [],
    };

    const init = sinon.stub().callsFake(async () => {
      await Promise.resolve();
      expect(resolveApiRouteForRequest(lateHookReq)).to.equal(undefined);
      sailsConfig.apiRoutesHooks = [() => [lateHookRoute]];
    });

    (global as Record<string, unknown>).sails = {
      config: sailsConfig,
      log: createSinonStubLogger(sinon),

      services: {
        laterouteservice: { init },
      },
      _actions: {},
    };
    (global as Record<string, unknown>)._ = require('lodash');

    await preLiftSetup();

    const resolvedRoute = resolveApiRouteForRequest(lateHookReq);

    expect(init.calledOnce).to.equal(true);
    expect(resolvedRoute?.path).to.equal(lateHookRoute.path);
    expect(resolvedRoute?.controller).to.equal(lateHookRoute.controller);
    expect(resolvedRoute?.action).to.equal(lateHookRoute.action);
  });

  it('warms the shared sanitizer once, before service initialisation', async function () {
    const warm = sinon.stub(domSanitizerService, 'warmSanitizer').returns('warm');
    const init = sinon.stub().callsFake(async () => {
      expect(warm.calledOnce).to.equal(true);
    });
    (global as Record<string, unknown>).sails = {
      config: {
        security: { csrf: true },
        bootstrap: {},
        environment: 'development',
        ng2: { force_bundle: false, use_bundled: false },
        log: { customLogger: { level: 'info' }, level: 'info' },
        appmode: { bootstrapAlways: false },
        apiRoutesHooks: [],
      },
      log: createSinonStubLogger(sinon),
      services: { firstservice: { init } },
      _actions: {},
    };
    (global as Record<string, unknown>)._ = require('lodash');

    await preLiftSetup();

    expect(warm.calledOnce).to.equal(true);
    expect(init.calledOnce).to.equal(true);
  });

  it('defers record-schema validation to the post-storage readiness gate', async function () {
    const storageInit = sinon.stub().resolves();
    const recordSchemaInit = sinon.stub().throws(new Error('record schema validation ran too early'));
    (global as Record<string, unknown>).sails = {
      config: {

        security: { csrf: true },
        bootstrap: {},
        environment: 'development',
        ng2: { force_bundle: false, use_bundled: false },
        log: { customLogger: { level: 'info' }, level: 'info' },
        appmode: { bootstrapAlways: false },
        apiRoutesHooks: [],
      },
      log: createSinonStubLogger(sinon),

      services: {
        mongostorageservice: { init: storageInit },
        recordschemaservice: { init: recordSchemaInit },
      },
      _actions: {},
    };
    (global as Record<string, unknown>)._ = require('lodash');

    await preLiftSetup();

    expect(storageInit.calledOnce).to.equal(true);
    expect(recordSchemaInit.notCalled).to.equal(true);
  });
});

describe('record schema bootstrap lifecycle', function () {
  let restoreGlobals: () => void;

  before(async function () {
    const chai = await import('chai');
    expect = chai.expect;
  });

  beforeEach(function () {
    restoreGlobals = captureGlobals('sails', '_', 'AppConfigService');
  });

  afterEach(function () {
    sinon.restore();
    restoreGlobals();
  });

  function enabledRecordSchemaConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      ...structuredClone(recordSchema),
      enabled: true,
      ...overrides,
    };
  }

  function successfulStorageResponse(): StorageServiceResponse {
    const response = new StorageServiceResponse();
    response.success = true;
    return response;
  }

  function validIntegrationPin(): Record<string, unknown> {
    return {
      digest: 'a'.repeat(64),
      brand: 'default',
      portal: 'rdmp',
      schemaKind: 'create',
      recordType: 'rdmp',
      operation: 'strict-all',
      owner: 'integration-owner',
      purpose: 'Retain the integration contract.',
      expiresAt: '2027-01-01T00:00:00.000Z',
    };
  }

  function completeRecordSchemaStorage(): Record<string, sinon.SinonStub> {
    return Object.fromEntries(
      RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS.map(method => [
        method,
        sinon.stub().resolves(successfulStorageResponse()),
      ])
    );
  }

  function coreContributorRegistry(excluded: readonly string[] = []): RecordContractContributorRegistry {
    const registrations: RecordContractContributorRegistration[] = createCoreRecordContractContributors()
      .filter(contributor => !excluded.includes(contributor.componentType))
      .map(contributor => ({ contributor, source: 'core' }));
    return new RecordContractContributorRegistry(registrations);
  }

  function registeredComponentTypes(registry: RecordContractContributorRegistry): readonly string[] {
    return registry
      .registrations()
      .flatMap(registration =>
        registration.contributor.kind === 'component' ? [registration.contributor.componentType] : []
      );
  }

  function recordSchemaLiftService(
    overrides: Partial<RecordSchemaServiceDependencies> = {}
  ): RecordSchemaServices.RecordSchema {
    const registry = coreContributorRegistry();
    return new RecordSchemaServices.RecordSchema({
      getConfig: () => enabledRecordSchemaConfig(),
      getStorageProvider: () => completeRecordSchemaStorage(),
      getContributorRegistry: () => registry,
      getContributorRegistrationIssues: () => [],
      getContributorComponentTypes: () => registeredComponentTypes(registry),
      getConfiguredFormCandidates: () => [],
      ...overrides,
    });
  }

  async function runSailsLift(service: RecordSchemaServices.RecordSchema): Promise<void> {
    (global as Record<string, unknown>).sails = {
      services: {
        recordschemaservice: {
          bootstrap: service.bootstrap.bind(service),
        },
      },
    };
    await bootstrapRecordSchema();
  }

  it('awaits record-schema startup and propagates startup failure', async function () {
    let complete: (() => void) | undefined;
    const pending = new Promise<void>(resolve => {
      complete = resolve;
    });
    const bootstrap = sinon.stub().returns(pending);
    (global as Record<string, unknown>).sails = {
      services: { recordschemaservice: { bootstrap } },
    };
    let settled = false;
    const startup = bootstrapRecordSchema().then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).to.equal(false);
    complete?.();
    await startup;
    expect(bootstrap.calledOnce).to.equal(true);

    const failure = new Error('configured form compilation failed');
    bootstrap.rejects(failure);
    let caught: unknown;
    try {
      await bootstrapRecordSchema();
    } catch (error) {
      caught = error;
    }
    expect(caught).to.equal(failure);
  });

  registerSchemaCases(runSailsLift);
  describe('owned initialization', function () {
    registerSchemaCases(async service => {
      const app = new ApplicationRuntime({ config: {}, log: createSinonStubLogger(sinon) }, [], {
        postBootstrap: [{ name: 'record-schema', run: () => service.bootstrap() }],
      });
      try {
        await app.initialize();
      } finally {
        await app.stop();
      }
    });
  });

  function registerSchemaCases(runRecordSchemaLift: (service: RecordSchemaServices.RecordSchema) => Promise<void>) {
    async function captureLiftFailure(service: RecordSchemaServices.RecordSchema): Promise<RecordSchemaLifecycleError> {
      try {
        await runRecordSchemaLift(service);
      } catch (error) {
        if (error instanceof RecordSchemaLifecycleError) return error;
        throw error;
      }
      throw new Error('Expected record-schema lift validation to fail.');
    }

    it('allows disabled record schemas to lift with legacy storage', async function () {
      const getStorageProvider = sinon.stub().throws(new Error('legacy storage must remain untouched'));
      const service = recordSchemaLiftService({
        getConfig: () => ({ enabled: false }),
        getStorageProvider,
        getContributorRegistry: () => {
          throw new Error('contributors must remain untouched');
        },
      });

      await runRecordSchemaLift(service);

      expect(getStorageProvider.notCalled).to.equal(true);
    });

    it('allows enabled record schemas to lift with complete startup dependencies', async function () {
      const storage = completeRecordSchemaStorage();
      await runRecordSchemaLift(
        recordSchemaLiftService({
          getConfig: () => enabledRecordSchemaConfig({ integrationPins: [validIntegrationPin()] }),
          getStorageProvider: () => storage,
        })
      );

      expect(storage.putRecordSchemaReference.calledOnce).to.equal(true);
    });

    it('blocks lift when enabled storage lacks a required capability', async function () {
      const storage = completeRecordSchemaStorage();
      delete storage.putRecordSchemaArtifact;

      const error = await captureLiftFailure(
        recordSchemaLiftService({
          getStorageProvider: () => storage,
        })
      );

      expect(error.findings).to.deep.include({
        category: 'storage',
        code: RECORD_SCHEMA_PROBLEM_CODES.STORAGE_UNAVAILABLE,
        method: 'putRecordSchemaArtifact',
      });
    });

    it('blocks lift for duplicate contributor registration', async function () {
      const error = await captureLiftFailure(
        recordSchemaLiftService({
          getContributorRegistry: () => undefined,
          getContributorRegistrationIssues: () => [
            {
              code: RECORD_CONTRACT_REGISTRATION_CODES.DUPLICATE_COMPONENT,
              key: 'DuplicateHookComponent',
              detail: 'Component type is already registered.',
            },
          ],
        })
      );

      expect(error.findings).to.deep.include({
        category: 'contributor',
        code: RECORD_SCHEMA_PROBLEM_CODES.CONTRIBUTOR_DUPLICATE,
        registrationCode: RECORD_CONTRACT_REGISTRATION_CODES.DUPLICATE_COMPONENT,
        key: 'DuplicateHookComponent',
      });
    });

    it('blocks lift for an uncovered persisted core component', async function () {
      const uncovered = Object.keys(CORE_RECORD_CONTRACT_COMPONENT_INVENTORY)[0];
      const registry = coreContributorRegistry([uncovered]);

      const error = await captureLiftFailure(
        recordSchemaLiftService({
          getContributorRegistry: () => registry,
          getContributorComponentTypes: () => registeredComponentTypes(registry),
        })
      );

      expect(error.findings).to.deep.include({
        category: 'coverage',
        code: RECORD_SCHEMA_PROBLEM_CODES.UNSUPPORTED_COMPONENT,
        componentType: uncovered,
      });
    });

    it('blocks lift for a malformed configured integration pin', async function () {
      const error = await captureLiftFailure(
        recordSchemaLiftService({
          getConfig: () =>
            enabledRecordSchemaConfig({
              integrationPins: [
                {
                  digest: 'malformed',
                  brand: 'default',
                  portal: 'rdmp',
                  schemaKind: 'create',
                  recordType: 'rdmp',
                  operation: 'strict-all',
                  owner: 'integration-owner',
                  purpose: 'Retain the integration contract.',
                },
              ],
            }),
        })
      );

      expect(error.findings).to.deep.include({
        category: 'pin',
        code: RECORD_SCHEMA_PROBLEM_CODES.CONFIG_INVALID,
        path: 'recordSchema.integrationPins.0.digest',
        reason: 'digest',
      });
    });

    it('allows a partial custom component contract to lift', async function () {
      const service = recordSchemaLiftService({
        getConfiguredFormCandidates: () => [
          {
            name: 'custom-form',
            reusableFormDefinitions: {},
            form: {
              name: 'custom-form',
              componentDefinitions: [
                {
                  name: 'custom_value',
                  module: '@example/redbox-hook-custom',
                  component: { class: 'ExampleHookComponent' },
                  model: { class: 'ExampleHookModel', config: {} },
                },
              ],
            },
          },
        ],
      });

      await runRecordSchemaLift(service);
    });

    it('aggregates and stably sorts fatal lift diagnostics across available checks', async function () {
      const storage = completeRecordSchemaStorage();
      delete storage.putRecordSchemaArtifact;
      const uncovered = Object.keys(CORE_RECORD_CONTRACT_COMPONENT_INVENTORY)[0];
      const registry = coreContributorRegistry([uncovered]);
      const service = recordSchemaLiftService({
        getConfig: () => enabledRecordSchemaConfig({ integrationPins: [{ ...validIntegrationPin(), digest: 'bad' }] }),
        getStorageProvider: () => storage,
        getContributorRegistry: () => registry,
        getContributorComponentTypes: () => registeredComponentTypes(registry),
        getConfiguredFormCandidates: () => [
          {
            name: 'broken-form',
            reusableFormDefinitions: {},
            form: {
              name: 'broken-form',
              componentDefinitions: [{ name: 'broken', component: {}, model: {} }],
            },
          },
        ],
      });

      const first = await captureLiftFailure(service);
      const second = await captureLiftFailure(service);

      expect(first.findings.map(finding => finding.category)).to.deep.equal(['storage', 'coverage', 'form', 'pin']);
      expect(first.message).to.equal(second.message);
    });
  }

  it('rejects definition refresh without managed reference persistence before running service bootstraps', async function () {
    const bootstrap = sinon.stub().resolves();
    Reflect.set(globalThis, 'sails', {
      config: { appmode: { refreshConfiguredDefinitions: true } },
      services: { emailtemplateservice: { bootstrap }, recordtypesservice: { bootstrap } },
    });

    await rejects(coreBootstrap(), {
      message: 'reference persistence has not been initialized. Await persistence initialization before accessing repositories.',
    });
    expect(bootstrap.called).to.equal(false);
  });

  it('treats string environment values for the refresh switch as booleans', function () {
    for (const value of [true, 'true', ' TRUE ', '1', 'yes']) expect(normalizeRefreshConfiguredDefinitions(value)).to.equal(true);
    for (const value of [false, 'false', '0', 'no', '', undefined, null, 1]) expect(normalizeRefreshConfiguredDefinitions(value)).to.equal(false);
  });

  it('passes populated roles to user bootstrap without logging member data', async function () {
    const email = 'private-marker@example.invalid';
    const rows = [{ id: 'admin', name: 'Admin', users: [{ id: 'member', email }] }];
    const stop = new Error('stop at user bootstrap');
    const bootstrap = sinon.stub().throws(stop);
    const log = createSinonStubLogger(sinon);
    Reflect.set(globalThis, 'sails', {
      config: {},
      log,
      services: {
        emailtemplateservice: { bootstrap: async () => undefined },
        emailservice: { validateExposedConfig: () => undefined },
        brandingservice: { bootstrap: () => of({ id: 'one' }), getDefault: () => ({ id: 'one' }) },
        rolesservice: { bootstrap: () => of([]), getRolesWithBrand: () => of(rows) },
        reportsservice: { bootstrapData: async () => undefined },
        usersservice: { bootstrap },
      },
    });

    await rejects(coreBootstrap(), error => error === stop);
    sinon.assert.calledOnceWithExactly(bootstrap, sinon.match.same(rows));
    expect(JSON.stringify(log.verbose.args)).not.to.include(email);
  });

  it('keeps the real core bootstrap pending until record-schema startup finishes after storage readiness', async function () {
    sinon.stub(require('../src/persistence/reference/runtime'), 'getReferenceRepositories').returns({});
    const events: string[] = [];
    let finishPins: (() => void) | undefined;
    const pinWrite = new Promise<void>(resolve => {
      finishPins = resolve;
    });
    const immediate = async () => undefined;
    const brandingservice = {
      bootstrap: () => of({ id: 'default' }),
      getDefault: () => ({ id: 'default' }),
    };
    const log = {
      verbose: sinon.stub().callsFake((message: string) => {
        if (message === 'Bootstrap complete!') events.push('ready');
      }),
      debug: sinon.stub(),
      info: sinon.stub(),
      error: sinon.stub(),
    };
    (global as Record<string, unknown>)._ = require('lodash');
    (global as Record<string, unknown>).AppConfigService = {
      getAppConfigurationForBrand: sinon.stub(),
    };
    (global as Record<string, unknown>).sails = {
      config: { crontab: { enabled: false }, appmode: { refreshConfiguredDefinitions: true } },
      log,
      services: {
        emailtemplateservice: { bootstrap: immediate },
        emailservice: { validateExposedConfig: () => undefined },
        brandingservice,
        rolesservice: { bootstrap: () => of([]), getRolesWithBrand: () => of([]) },
        reportsservice: { bootstrapData: immediate },
        namedqueryservice: { bootstrapData: async () => { events.push('named-queries'); } },
        usersservice: { bootstrap: () => of({ defUser: {}, defRoles: [] }) },
        pathrulesservice: { bootstrap: () => of(undefined) },
        recordtypesservice: { bootstrap: async () => [] },
        dashboardtypesservice: { bootstrap: immediate },
        workflowstepsservice: { bootstrap: async () => [{ config: { form: 'linked-form' } }] },
        formsservice: {
          bootstrap: async () => { events.push('linked-forms'); },
          bootstrapConfiguredForms: async (brandId: string, linked: string[]) => {
            expect(brandId).to.equal('default');
            expect(linked).to.deep.equal(['linked-form']);
            events.push('standalone-forms');
          },
        },
        recordsservice: {
          auditRecordValidationRollout: immediate,
          bootstrapData: immediate,
          checkRedboxRunning: async () => {
            events.push('storage-ready');
            return true;
          },
        },
        vocabularyservice: { bootstrapData: immediate },
        generationpersistenceservice: { bootstrap: immediate },
        generationbootstrapservice: { bootstrap: immediate },
        i18nentriesservice: { bootstrap: immediate },
        translationservice: { bootstrap: immediate },
        appconfigservice: { bootstrap: immediate },
        figsharevocabularyservice: { bootstrapData: immediate },
        agendaqueueservice: { init: immediate },
        workspacetypesservice: { bootstrap: () => of(undefined) },
        cacheservice: { bootstrap: immediate },
        recordschemaservice: {
          bootstrap: async () => {
            events.push('record-schema-started');
            await pinWrite;
            events.push('record-schema-finished');
          },
        },
      },
    };

    let settled = false;
    const startup = coreBootstrap().then(() => {
      settled = true;
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(events).to.deep.equal(['standalone-forms', 'linked-forms', 'named-queries', 'storage-ready', 'record-schema-started']);
    expect(settled).to.equal(false);
    finishPins?.();
    await startup;
    expect(events).to.deep.equal([
      'standalone-forms', 'linked-forms', 'named-queries', 'storage-ready',
      'record-schema-started', 'record-schema-finished', 'ready',
    ]);
  });
});
