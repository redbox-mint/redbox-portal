import { FormProjection } from '../../src/forms/FormProjection';
import { ContextVariables } from '../../src/forms/ContextVariables';
import { FigshareSourceIntents } from '../../src/records/FigshareSourceIntents';
import { attachmentFixture } from '../helpers/attachmentFixture';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { Services as DomSanitizerServices } from '../../src/forms/DomSanitizer';
import { repositoryFixtures } from '../helpers/repositoryFixtures';

import assert from 'node:assert/strict';
import { RecordAuditActionType, RecordAuditModel } from '../../src/model/storage/RecordAuditModel';
import { RecordWriteConflict } from '../../src/RecordWriteOptions';
import { agendaQueue } from '../../src/config/agendaQueue.config';
import { PermanentAuditWriteError } from '../../src/services/record-audit/writer';
import { UserModel } from '../../src/model/storage/UserModel';
import { createSinonStubLogger } from '../logger.test';

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { Services as SecurityServices } from '../../src/services/SecurityEventService';
import { Services as DatastreamServices } from '../../src/services/StandardDatastreamService';

import { Datastream } from '../../src/Datastream';
import { routeFormFingerprint } from '../../src/RecordRouteForm';
import { Settings } from 'luxon';
import _ from 'lodash';
import { of, firstValueFrom } from 'rxjs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { rejects } from 'node:assert/strict';
import {
  buildLineagePaths,
  formValidatorsSharedDefinitions,
  type FormConfigFrame,
  type RecordSaveIssue,
  type RecordSaveProblem,
} from '@researchdatabox/sails-ng-common';
import {
  createRecordSaveContext,
  type RecordSaveContext,
  recordSaveFailureStatus,
  recordSaveDisplayErrors,
} from '../../src/RecordSaveResponse';
import { Services as TriggerServices } from '../../src/services/TriggerService';
import {
  RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS,
  type RecordSchemaStorageCapabilityMethod,
  type StorageService,
} from '../../src/StorageService';
import { RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION } from '../../src/RecordStorageConcurrency';
import { formatRecordEntityTag } from '../../src/RecordEntityTag';
import { StorageServiceResponse } from '../../src/StorageServiceResponse';
import { recordSchema } from '../../src/config/recordSchema.config';
import type { FormAttributes } from '../../src/persistence/rows';
import type {
  RecordValidationCandidate,
  RecordValidationRequest,
  RecordValidationResult,
  RecordValidationServiceDependencies,
  ResolvedRecordValidationResult,
  UnresolvedRecordValidationResult,
} from '../../src/services/RecordValidationService';
import type { Services as FormsServiceTypes } from '../../src/services/FormsService';
import type {
  PersistRecordSchemaSaveUsageRequest,
  PersistRecordSchemaSaveUsageResult,
} from '../../src/services/RecordSchemaService';
import { isInternalRecordSchemaAuthorizationCapability } from '../../src/services/internal-record-schema-authorization';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { ValidatorFormConfigVisitor } from '../../src/visitor/validator.visitor';
import {
  createCoreRecordContractContributors,
  RecordContractContributorRegistry,
  serializeRedboxCanonicalJsonV1,
} from '../../src/record-contract';
import { buildResolvedRecordValidationResult } from '../fixtures/record-validation.fixtures';
import {
  createDomainFixture,
  createQueryObject,
  configureModelMethod,
} from './testHelper';

const { Services: RecordValidationServices } =
  require('../../src/services/RecordValidationService') as typeof import('../../src/services/RecordValidationService');
const { Services: RecordSchemaServices } =
  require('../../src/services/RecordSchemaService') as typeof import('../../src/services/RecordSchemaService');

type FormsServiceStub = {
  getForm: sinon.SinonStub<
    Parameters<FormsServiceTypes.Forms['getForm']>,
    ReturnType<FormsServiceTypes.Forms['getForm']>
  >;
  // These tests deliberately supply partial and malformed stored form rows.
  getFormByName: sinon.SinonStub<Parameters<FormsServiceTypes.Forms['getFormByName']>, import('rxjs').Observable<unknown>>;
};

type StorageUpdateCandidate = Record<string, unknown> & { revision?: number };

function assertUnknownRecord(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected a captured record object.');
  }
}

describe('RecordsService', function () {
  let domain: any;
  let collaborators: any;
  let inputs: any;
  const hookRegistry = new Map<string, (...args: any[]) => unknown>();
  function defineHook(fn: (...args: any[]) => unknown) {
    const name = 'test.hook' + hookRegistry.size;
    hookRegistry.set(name, fn);
    return name;
  }
  function resolveHook(name: string): unknown {
    if (name === 'test.reuse') {
      collaborators.hookExpressionEvaluations++;
      return (_oid: unknown, record: unknown) => record;
    }
    if (hookRegistry.has(name)) return hookRegistry.get(name);
    const [owner, method] = name.split('.');
    if (!['trigger', 'recovery', 'FigshareService', '__w05Hooks'].includes(owner)) return undefined;
    const receiver = owner === 'trigger' ? domain.services.triggerservice :
      owner === 'recovery' ? domain.services.recovery : collaborators[owner];
    return receiver?.[method]?.bind(receiver);
  }
  function triggers() {
    return new TriggerServices.Trigger({
      log: domain.log, records: RecordsService, resolveHook,
      get integrationAudit() { return domain.services.integrationauditservice; },
      brand: id => collaborators.BrandingService.getBrandById(id),
      translation: { t: (...args) => collaborators.TranslationService.t(...args),
        tInter: (...args) => collaborators.TranslationService.t(...args) },
    });
  }

  function htmlInput() {
    return {
      sanitizeWithProfile: (value: string, profile: 'html') => collaborators.DomSanitizerService.sanitizeWithProfile(value, profile),
      htmlSanitizationMode: () => domain.config.record?.form?.htmlSanitizationMode ?? 'sanitize',
    };
  }
  function createValidation(dependencies: Partial<RecordValidationServiceDependencies>) {
    return new RecordValidationServices.RecordValidation({ log: domain.log, config: domain.config, readers: dependencies as any, html: htmlInput() }, dependencies);
  }
  function securityInput() {
    return { repository: {} as any, log: domain.log,
      brand: (id: string) => collaborators.BrandingService.getBrandById(id),
      configuration: () => ({ enabled: true }),
      enqueue: (name: string, data: any) => collaborators.AgendaQueueService.now(name, data),
      record: (oid: string) => mockStorageService.getMeta(oid) };
  }
  let RecordsService: any;
  let mockRecord: any;
  let mockStorageService: any;
  let mockSearchService: any;
  let mockQueueService: any;
  let mockDatastreamService: any;
  let mockFormsService: FormsServiceStub;
  let mockRecordValidationService: {
    resolve: sinon.SinonStub<[request: RecordValidationRequest], Promise<RecordValidationResult>>;
  };

  beforeEach(function () {

    collaborators = {};
    hookRegistry.clear();
    mockStorageService = {
      create: sinon.stub().resolves({ success: true, oid: 'new-record-123', isSuccessful: () => true }),
      updateMeta: sinon.stub().resolves({ success: true, oid: 'record-123', isSuccessful: () => true }),
      getMeta: sinon.stub().resolves({
        redboxOid: 'record-123',
        metadata: { title: 'Test' },
        metaMetadata: { type: 'rdmp' },
      }),
      getDeletedRecordMeta: sinon.stub().resolves({ redboxOid: 'deleted-record-123' }),
      createTombstone: sinon.stub().callsFake(async (_brand: any, oid: string, tombstone: any) => ({
        success: true,
        oid,
        applicationState: 'applied',
        committedRevision: tombstone.revision,
        committedRecord: structuredClone(tombstone),
      })),
      removeActiveRecord: sinon.stub().callsFake(async (_brand: any, oid: string, options: any) => ({
        success: true,
        oid,
        applicationState: 'applied',
        committedRevision: options.precondition.expectedRevision + 1,
        removedRecord: structuredClone(await mockStorageService.getMeta(oid)),
      })),
      updateTombstone: sinon.stub().callsFake(async (_brand: any, oid: string, mutation: any) => ({
        success: true,
        oid,
        applicationState: 'applied',
        committedRevision: mutation.lifecycleOperation?.targetRevision,
        committedRecord: structuredClone(mutation),
      })),
      removeTombstone: sinon.stub().callsFake(async (_brand: any, oid: string) => ({
        success: true,
        oid,
        applicationState: 'applied',
      })),
      createActiveRecordFromTombstone: sinon
        .stub()
        .callsFake(async (_brand: any, oid: string, record: any, options: any) => ({
          success: true,
          oid,
          applicationState: 'applied',
          committedRevision: options.precondition.expectedRevision + 1,
          committedRecord: { ...structuredClone(record), revision: options.precondition.expectedRevision + 1 },
        })),
      delete: sinon.stub().resolves({ success: true, isSuccessful: () => true }),
      getRecords: sinon.stub().resolves({ items: [] }),
      getRecordAudit: sinon.stub().resolves([]),
      createBatch: sinon.stub().resolves({}),
      getRelatedRecords: sinon.stub().resolves([]),
      provideUserAccessAndRemovePendingAccess: sinon.stub(),
      updateNotificationLog: sinon.stub().resolves({}),
      exportAllPlans: sinon.stub().returns({}),
      createRecordAudit: sinon.stub().resolves({ success: true, isSuccessful: () => true }),
      restoreRecord: sinon.stub().resolves({}),
      destroyDeletedRecord: sinon.stub().resolves({}),
    };

    mockSearchService = {
      index: sinon.stub().resolves(true),
      remove: sinon.stub(),
    };

    mockQueueService = {
      now: sinon.stub().resolves({ attrs: { name: 'RecordsService-RecoverRecordAudit' } }),
    };

    mockDatastreamService = {
      listDatastreams: sinon.stub().resolves([]),
      removeDatastream: sinon.stub().resolves({ success: true }),
    };

    domain = createDomainFixture({
      config: {
        appPath: '/app',
        record: {
          baseUrl: {
            redbox: 'http://localhost:9000',
          },
          api: {
            info: { url: '/info', method: 'GET' },
            search: { url: '/search', method: 'GET' },
          },
          auditing: {
            enabled: true,
            writeAttempts: 1,
            recordAuditJobName: 'RecordAudit',
          },
          datastreamService: 'datastreamservice',
        },
        storage: {
          serviceName: 'mongostorageservice',
        },
        search: {
          serviceName: 'solrsearchservice',
        },
        queue: {
          serviceName: 'agendaqueueservice',
        },
        redbox: {
          apiKey: 'test-api-key',
        },
        jsonld: {
          addJsonLdContext: false,
          contexts: {},
        },
      },
      log: createSinonStubLogger(sinon),
      services: {
        brandingservice: {
          getDefault: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
          getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
          getBrandById: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
        },
        mongostorageservice: mockStorageService,
        solrsearchservice: mockSearchService,
        agendaqueueservice: mockQueueService,
        datastreamservice: mockDatastreamService,
      },
    });

    mockRecord = {
      find: sinon.stub(),
      findOne: sinon.stub(),
      create: sinon.stub(),
      update: sinon.stub(),
      destroy: sinon.stub(),
    };

    repositoryFixtures.Record = mockRecord;
    repositoryFixtures.RecordType = {
      findOne: sinon.stub().resolves({ name: 'rdmp', packageType: 'rdmp' }),
    };
    repositoryFixtures.WorkflowStep = {
      findOne: sinon.stub().resolves({ name: 'draft', config: {} }),
    };
    collaborators.BrandingService = {
      getDefault: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
      getBrand: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
      getBrandById: sinon.stub().returns({ id: 'brand-1', name: 'default' }),
    };
    const defaultForm: FormAttributes = {
      id: 'form-default-form',
      name: 'default-form',
      branding: 'brand-1',
      attachmentFields: [],
    };
    mockFormsService = {
      getForm: sinon
        .stub<Parameters<FormsServiceTypes.Forms['getForm']>, ReturnType<FormsServiceTypes.Forms['getForm']>>()
        .resolves(defaultForm),
      getFormByName: sinon.stub<Parameters<FormsServiceTypes.Forms['getFormByName']>, import('rxjs').Observable<unknown>>()
        .returns(of(defaultForm)),
    };
    Object.assign(collaborators, { FormsService: mockFormsService });
    collaborators.RolesService = {
      getAdminFromBrand: sinon.stub().returns({ id: 'role-admin', name: 'Admin' }),
      getRole: sinon.stub().callsFake((brand: any, name: string) =>
        brand?.id === 'brand-1' && ['Publisher', 'Archivist', 'Approver'].includes(name)
          ? { id: `role-${name.toLowerCase()}`, name }
          : null
      ),
    };
    collaborators.UsersService = {
      hasRole: sinon.stub().returns(true),
      getUserWithUsername: sinon.stub().returns(of(null)),
    };
    collaborators.WorkflowStepsService = {
      getAllForRecordType: sinon.stub().returns(
        of([
          { name: 'draft', starting: true, config: { form: 'default-form' } },
          { name: 'published', config: { form: 'published-form' } },
        ])
      ),
      getFirst: sinon.stub().returns(
        of({
          name: 'draft',
          config: {
            form: 'default-form',
            addJsonLdContext: false,
            authorization: { viewRoles: [], editRoles: [] },
          },
        })
      ),
      get: sinon.stub().callsFake((_recordType: unknown, step: string) =>
        of({
          name: step,
          config: {
            form: step === 'draft' ? 'default-form' : `${step}-form`,
            workflow: { stage: step },
            authorization: { transitionRoles: [], viewRoles: [], editRoles: [] },
          },
        })
      ),
    };
    collaborators.WorkflowStepsService.getAllForRecordTypeIncludingHidden = sinon
      .stub()
      .callsFake((...args) => collaborators.WorkflowStepsService.getAllForRecordType(...args));
    collaborators.RecordTypesService = {
      get: sinon.stub().returns(of({ name: 'rdmp', hooks: {} })),
    };
    const recordValidationResolve = sinon.stub<[request: RecordValidationRequest], Promise<RecordValidationResult>>();
    recordValidationResolve.resolves({
      status: 'unresolved',
      shouldBlock: false,
      mode: 'shadow',
      diagnostics: [],
    });
    mockRecordValidationService = {
      resolve: recordValidationResolve,
    };
    collaborators.RecordValidationService = mockRecordValidationService;
    domain.services.recordvalidationservice = mockRecordValidationService;
    collaborators.TranslationService = {
      t: sinon.stub().callsFake((key: string) => key),
    };
    collaborators.SecurityEventService = {
      emitFromRecordAudit: sinon.stub().resolves(undefined)
    };

    const { Services } = require('../../src/records/Records');
    const intents = new FigshareSourceIntents({
      log: domain.log,
      config: candidate => {
        const id = _.get(candidate, 'metaMetadata.brandId');
        const brand = collaborators.BrandingService.getBrandById(id);
        return brand ? collaborators.AppConfigService?.getAppConfigurationForBrand(brand.name)?.figsharePublishing ?? null : null;
      },
    });
    const translate = (value: any): any =>
      Array.isArray(value)
        ? value.map(translate)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value).map(([key, item]) => [
                { $or: 'or', $and: 'and', $in: 'in' }[key] ?? key,
                translate(item),
              ])
            )
          : value;
    const records = {
      async find(where: object, options?: { limit?: number }) {
        const model = repositoryFixtures.Record;
        let query = model?.find(translate(where));
        if (options?.limit && query?.limit) query = query.limit(options.limit);
        if (query?.meta) query = query.meta({ enableExperimentalDeepTargets: true });
        const result = await query;
        return result ?? [];
      },
    };
    inputs = {
      get config() { return domain.config; }, get log() { return domain.log; },
      repository: { records },
      consistency: new FormProjection(domain.log, domain.config.record),
      evaluateContextVariables: (request: Parameters<ContextVariables['evaluateContextVariables']>[0], record: Parameters<ContextVariables['evaluateContextVariables']>[1]) =>
        new ContextVariables(domain.config.record.contextVariables ?? {}, domain.log).evaluateContextVariables(request, record),
      storageService: mockStorageService, datastreamService: mockDatastreamService,
      searchService: mockSearchService, get queueService() { return domain.services.agendaqueueservice; },
      get branding() { return collaborators.BrandingService; },
      get recordTypes() { return collaborators.RecordTypesService; },
      get workflows() { return collaborators.WorkflowStepsService; },
      get forms() { return collaborators.FormsService; },
      get users() { return collaborators.UsersService; },
      get roles() { return collaborators.RolesService; },
      get schema() { return domain.services.recordschemaservice; },
      get validation() { return domain.services.recordvalidationservice ?? collaborators.RecordValidationService; },
      get attachments() { return domain.services.attachmentmetadataservice; },
      get translation() { return collaborators.TranslationService; },
      stagingDisk: () => collaborators.StorageManagerService.stagingDisk(),
      evaluateWorkflowCondition: (condition: string, context: Record<string, unknown>) => _.template(condition)(context),
      resolveHook, prepareSourceIntent: intents.prepareSourceIntent.bind(intents),
      wakeFigshareRecord: (oid: string) => collaborators.FigshareService.wakeFigshareRecord(oid),
      emitSecurityEvent: (record: unknown) => collaborators.SecurityEventService.emitFromRecordAudit(record),
    };
    RecordsService = new Services.Records(inputs);
  });

  afterEach(function () {
    delete repositoryFixtures.Record;
    delete repositoryFixtures.RecordType;
    delete repositoryFixtures.WorkflowStep;
    delete repositoryFixtures.AttachmentMetadata;
    delete repositoryFixtures.AttachmentAccessAudit;
    delete collaborators.BrandingService;
    delete collaborators.FormsService;
    delete collaborators.RolesService;
    delete collaborators.UsersService;
    delete collaborators.WorkflowStepsService;
    delete collaborators.RecordTypesService;
    delete collaborators.RecordValidationService;
    delete collaborators.DomSanitizerService;
    delete collaborators.TranslationService;
    delete collaborators.SecurityEventService;
    delete collaborators.__w05Hooks;
    sinon.restore();
  });

  describe('initialization', function () {
    for (const queueState of ['configured', 'missing configuration', 'unavailable service']) {
      it(`initializes storage and persists audits with the queue ${queueState}`, async function () {
        if (queueState === 'missing configuration') {
          delete domain.config.queue;
          delete domain.services.agendaqueueservice;
        } else if (queueState === 'unavailable service') {
          delete domain.services.agendaqueueservice;
        }
        expect(RecordsService.storageService).to.equal(inputs.storageService);
        expect(RecordsService.datastreamService).to.equal(inputs.datastreamService);

        expect(RecordsService.storageService).to.equal(mockStorageService);
        expect(RecordsService.datastreamService).to.equal(mockDatastreamService);
        expect(RecordsService.searchService).to.equal(mockSearchService);
        expect(RecordsService.queueService).to.equal(queueState === 'configured' ? mockQueueService : undefined);

        await RecordsService.auditRecord(
          'record-123',
          { metadata: { title: 'Initialized audit' } },
          { username: 'admin' }
        );

        sinon.assert.calledOnce(mockStorageService.createRecordAudit);
        sinon.assert.notCalled(mockQueueService.now);
      });
    }
  });

  function enableLifecycleStorage() {
    mockStorageService.getCapabilities = sinon.stub().returns({
      recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
    });
    mockStorageService.getTombstone = sinon.stub().resolves(null);
    mockStorageService.getLifecycleTombstones = sinon.stub().resolves([]);
    mockStorageService.getMeta.resolves({
      redboxOid: 'record-123',
      revision: 1,
      metadata: { title: 'Test' },
      metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
      authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
      workflow: { stage: 'draft' },
    });
  }

  describe('notification log mutation', function () {
    it('clears the requested flag and appends a UTC log on the authoritative snapshot', async function () {
      const zone = Settings.defaultZone;
      Settings.defaultZone = 'Australia/Brisbane';
      sinon.stub(Date, 'now').returns(Date.parse('2026-10-22T16:11:12Z'));
      try {
        const snapshot = {
          metadata: { title: 'Newest stored title', flagSendNotification: { e09: 'e09', e12: 'e12' } },
          notification: { log: { e09: [{ date: '2026-01-01T00:00:00' }] } },
        };
        sinon.stub(RecordsService, 'metTriggerCondition').returns('true');
        const mutate = sinon
          .stub(RecordsService, 'mutateMetaInternal')
          .callsFake(async (...args: unknown[]) => {
            const request = args[0] as { mutate: (record: typeof snapshot) => unknown };
            request.mutate(snapshot);
            return { wasPersisted: () => true, outcome: 'saved' };
          });
        sinon.stub(RecordsService, 'getMeta').resolves(snapshot);
        await RecordsService.updateNotificationLog(
          'notification-1',
          { metadata: { title: 'Stale caller' } },
          {
            logName: 'notification.log.e09',
            flagName: 'metadata.flagSendNotification.e09',
            unsetFlag: true,
            saveRecord: true,
          }
        );
        expect(mutate.calledOnce).to.equal(true);
        expect(snapshot.metadata).to.deep.equal({ title: 'Newest stored title', flagSendNotification: { e12: 'e12' } });
        expect(snapshot.notification.log.e09).to.deep.equal([
          { date: '2026-01-01T00:00:00' },
          { date: '2026-10-22T16:11:12' },
        ]);
      } finally {
        Settings.defaultZone = zone;
      }
    });

    it('preserves flag assignment compatibility and does not change a record when the condition fails', async function () {
      const condition = sinon.stub(RecordsService, 'metTriggerCondition').returns('true');
      const record = { metadata: { flag: 'old' } };
      await RecordsService.updateNotificationLog('notification-2', record, {
        flagName: 'metadata.flag',
        flagVal: false,
      });
      expect(record.metadata.flag).to.equal(false);
      condition.returns('false');
      await RecordsService.updateNotificationLog('notification-2', record, {
        flagName: 'metadata.flag',
        unsetFlag: true,
        logName: 'notification.log.e09',
      });
      expect(record).to.deep.equal({ metadata: { flag: false } });
    });
  });

  describe('UTC metadata timestamps', function () {
    let originalZone: typeof Settings.defaultZone;

    beforeEach(function () {
      originalZone = Settings.defaultZone;
      Settings.defaultZone = 'Australia/Brisbane';
      sinon.stub(Date, 'now').returns(Date.parse('2026-09-24T04:30:00Z'));
    });

    afterEach(function () {
      Settings.defaultZone = originalZone;
    });

    for (const [name, recordType] of [
      ['configured', { name: 'rdmp', hooks: {}, searchable: false }],
      ['bootstrap', {}],
    ] as const) {
      it(`creates ${name} records with UTC creation and save timestamps`, async function () {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'UTC record' } },
          recordType,
          { username: 'user-1' },
          false,
          false
        );

        expect(result.wasPersisted()).to.equal(true);
        expect(mockStorageService.create.calledOnce).to.equal(true);
        expect(mockStorageService.create.firstCall.args[1].metaMetadata).to.include({
          createdOn: '2026-09-24T04:30:00.000Z',
          lastSaveDate: '2026-09-24T04:30:00.000Z',
        });
      });
    }

    it('preserves supplied bootstrap timestamps', async function () {
      const metaMetadata = {
        createdOn: '2026-09-01T10:00:00+10:00',
        lastSaveDate: '2026-09-02T10:00:00+10:00',
      };

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Imported record' }, metaMetadata },
        {},
        { username: 'user-1' },
        false,
        false
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.create.firstCall.args[1].metaMetadata).to.include({
        createdOn: '2026-09-01T10:00:00+10:00',
        lastSaveDate: '2026-09-02T10:00:00+10:00',
      });
    });

    it('updates the save timestamp in UTC while preserving the creation timestamp', async function () {
      const record = {
        redboxOid: 'record-123',
        metaMetadata: {
          type: 'rdmp',
          form: 'default-form',
          brandId: 'brand-1',
          createdOn: '2026-09-01T10:00:00+10:00',
          lastSaveDate: '2026-09-02T10:00:00+10:00',
        },
        metadata: { title: 'Test record' },
        authorization: {},
      };
      mockStorageService.getMeta.resolves(_.cloneDeep(record));
      collaborators.RecordTypesService.get.returns(of({ name: 'rdmp', hooks: {}, searchable: false }));

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        record,
        { username: 'user-1' },
        false,
        false
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metaMetadata).to.include({
        createdOn: '2026-09-01T10:00:00+10:00',
        lastSaveDate: '2026-09-24T04:30:00.000Z',
        lastSavedBy: 'user-1',
      });
    });
  });

  describe('constructor', function () {
    it('should set logHeader', function () {
      expect(RecordsService.logHeader).to.equal('RecordsService::');
    });

    it('drains detached work on owner close', async function () {
      const gate = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const name = defineHook(() => { started.resolve(); return gate.promise; });
      RecordsService.triggerPostSaveTriggers('record-123', {}, { hooks: { onUpdate: { post: [{ function: name }] } } });
      await started.promise;
      let closed = false;
      const closing = RecordsService.close().then(() => { closed = true; });
      try {
        await new Promise(resolve => setImmediate(resolve));
        expect(closed).to.equal(false);
      } finally {
        gate.resolve();
        await closing;
      }
      expect(closed).to.equal(true);
    });
  });

  describe('getDeletedRecordMeta', function () {
    it('returns deleted record metadata from storage', async function () {
      const result = await RecordsService.getDeletedRecordMeta('deleted-record-123');

      expect(mockStorageService.getDeletedRecordMeta.calledOnceWithExactly('deleted-record-123')).to.be.true;
      expect(result).to.deep.equal({ redboxOid: 'deleted-record-123' });
    });

    it('does not query storage for an empty oid', async function () {
      const result = await RecordsService.getDeletedRecordMeta('');

      expect(mockStorageService.getDeletedRecordMeta.called).to.be.false;
      expect(result).to.equal(null);
    });

    it('propagates storage lookup failures', async function () {
      mockStorageService.getDeletedRecordMeta.rejects(new Error('storage unavailable'));

      let caught: unknown;
      try {
        await RecordsService.getDeletedRecordMeta('deleted-record-123');
      } catch (error) {
        caught = error;
      }

      expect(caught).to.be.an('error').with.property('message', 'storage unavailable');
    });
  });

  describe('describeError', function () {
    it('should truncate circular cause chains', function () {
      const error = Object.assign(new Error('upload failed'), { name: 'UploadError' }) as Error & { cause?: unknown };
      error.cause = error;

      const result = RecordsService.describeError(error);

      expect(result).to.include('UploadError: upload failed');
      expect(result).to.include('[cause chain truncated]');
    });
  });

  describe('getStorageService', function () {
    it('should use configured storage service', function () {
      expect(RecordsService.storageService).to.equal(inputs.storageService);

      expect(RecordsService.storageService).to.exist;
    });

    it('keeps the injected storage service without host configuration', function () {
      domain.config.storage = {};

      expect(RecordsService.storageService).to.equal(inputs.storageService);

      expect(RecordsService.storageService).to.equal(mockStorageService);
    });
  });

  describe('getDatastreamService', function () {
    it('should use configured datastream service', function () {
      expect(RecordsService.datastreamService).to.equal(inputs.datastreamService);

      expect(RecordsService.datastreamService).to.exist;
    });
  });

  describe('getMeta', function () {
    it('should get record metadata', async function () {
      const oid = 'record-123';

      const result = await RecordsService.getMeta(oid);

      expect(mockStorageService.getMeta.calledWith(oid)).to.be.true;
      expect(result).to.have.property('metadata');
    });
  });

  describe('getRecordAudit', function () {
    it('should get record audit', async function () {
      const params = { oid: 'record-123' };

      await RecordsService.getRecordAudit(params);

      expect(mockStorageService.getRecordAudit.calledWith(params)).to.be.true;
    });
  });

  describe('getResolvedPermissionsSummary', function () {
    it('resolves edit and view users while preserving roles and pending lists', async function () {
      mockStorageService.getMeta.resolves({
        redboxOid: 'record-123',
        authorization: {
          edit: ['editor'],
          view: ['viewer'],
          editPending: ['pending-editor'],
          viewPending: ['pending-viewer'],
          editRoles: ['Admin'],
          viewRoles: ['Researcher'],
        },
      });
      collaborators.UsersService.getUserWithUsername
        .withArgs('editor')
        .returns(of({ name: 'Editor', email: 'editor@example.com' }));
      collaborators.UsersService.getUserWithUsername
        .withArgs('viewer')
        .returns(of({ name: 'Viewer', email: 'viewer@example.com' }));

      const result = await RecordsService.getResolvedPermissionsSummary('record-123');

      expect(result).to.deep.equal({
        edit: [{ username: 'editor', name: 'Editor', email: 'editor@example.com' }],
        view: [{ username: 'viewer', name: 'Viewer', email: 'viewer@example.com' }],
        editPending: ['pending-editor'],
        viewPending: ['pending-viewer'],
        editRoles: ['Admin'],
        viewRoles: ['Researcher'],
      });
    });

    it('falls back to blank user details when a username cannot be resolved', async function () {
      mockStorageService.getMeta.resolves({
        redboxOid: 'record-123',
        authorization: {
          edit: ['missing-user'],
          view: [],
          editPending: [],
          viewPending: [],
          editRoles: [],
          viewRoles: [],
        },
      });
      collaborators.UsersService.getUserWithUsername.withArgs('missing-user').returns(of(null));

      const result = await RecordsService.getResolvedPermissionsSummary('record-123');

      expect(result.edit).to.deep.equal([{ username: 'missing-user', name: '', email: '' }]);
      expect(result.view).to.deep.equal([]);
    });
  });

  describe('getRecords', function () {
    it('should get records with parameters', async function () {
      const result = await RecordsService.getRecords('draft', 'rdmp', 0, 10, 'user1', [], {});

      expect(mockStorageService.getRecords.called).to.be.true;
    });
  });

  describe('getAttachments', function () {
    it('should return empty array when no datastreams', async function () {
      mockDatastreamService.listDatastreams.resolves([]);

      const result = await RecordsService.getAttachments('record-123');

      expect(result).to.be.an('array').that.is.empty;
    });

    it('should format datastreams as attachments', async function () {
      mockDatastreamService.listDatastreams.resolves([
        {
          uploadDate: new Date().toISOString(),
          metadata: { name: 'file.pdf', mimeType: 'application/pdf' },
        },
      ]);

      const result = await RecordsService.getAttachments('record-123');

      expect(result).to.have.length(1);
      expect(result[0]).to.have.property('label', 'file.pdf');
      expect(result[0]).to.have.property('contentType', 'application/pdf');
    });

    it('should preserve the normalized dateUpdated when metadata also provides a dateUpdated value', async function () {
      mockDatastreamService.listDatastreams.resolves([
        {
          uploadDate: '2026-05-13T07:01:32.533Z',
          metadata: {
            name: 'file.pdf',
            mimeType: 'application/pdf',
            dateUpdated: '2001-01-01T00:00:00.000Z',
          },
        },
      ]);

      const result = await RecordsService.getAttachments('record-123');

      expect(result).to.have.length(1);
      expect(result[0]).to.have.property('dateUpdated', '2026-05-13T07:01:32.533Z');
    });

    it('should use lastModified when a datastream does not provide uploadDate', async function () {
      mockDatastreamService.listDatastreams.resolves([
        {
          lastModified: '2026-05-13T07:01:32.533Z',
          metadata: { name: 'file.pdf', mimeType: 'application/pdf' },
        },
      ]);

      const result = await RecordsService.getAttachments('record-123');

      expect(result).to.have.length(1);
      expect(new Date(result[0].dateUpdated as string).toISOString()).to.equal('2026-05-13T07:01:32.533Z');
    });

    it('should filter by label when provided', async function () {
      mockDatastreamService.listDatastreams.resolves([
        { label: 'matched-file.pdf', uploadDate: new Date().toISOString(), metadata: { name: 'matched-file.pdf' } },
        { label: 'other-file.txt', uploadDate: new Date().toISOString(), metadata: { name: 'other-file.txt' } },
      ]);

      const result = await RecordsService.getAttachments('record-123', 'matched');

      expect(result).to.have.length(1);
    });
  });

  describe('hasEditAccess', function () {
    it('should return true for record owner', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'testuser', roles: [] };
      const record = {
        authorization: {
          edit: ['testuser'],
          view: ['testuser'],
        },
      };

      const result = RecordsService.hasEditAccess(brand, user, [], record);

      expect(result).to.be.true;
    });

    it('should return true for user with edit role', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const adminRole = { id: 'role-admin', name: 'Admin' };
      const user = { username: 'adminuser', roles: [adminRole] };
      const record = {
        authorization: {
          edit: ['otheruser'],
          view: ['otheruser'],
          editRoles: ['Admin'],
        },
      };

      // Mock RolesService.getRole to return the admin role
      collaborators.RolesService.getRole = sinon.stub().returns(adminRole);

      const result = RecordsService.hasEditAccess(brand, user, [adminRole], record);

      expect(result).to.be.true;
    });

    it('should return false for unauthorized user', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'regularuser', roles: [] };
      const record = {
        authorization: {
          edit: ['otheruser'],
          view: ['otheruser'],
        },
      };

      const result = RecordsService.hasEditAccess(brand, user, [], record);

      expect(result).to.be.false;
    });

    it('should handle flat authorization structure (Solr format)', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'testuser', roles: [] };
      const record = {
        authorization_edit: ['testuser'],
        authorization_view: ['testuser'],
      };

      const result = RecordsService.hasEditAccess(brand, user, [], record);

      expect(result).to.be.true;
    });
  });

  describe('hasCreateAccess', function () {
    it('denies a form-visible role that is absent from the normal starting-step create projection', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const viewerRole = { id: 'role-viewer', name: 'Viewer' };
      const creatorRole = { id: 'role-creator', name: 'Creator' };
      const user = { username: 'viewer', roles: [viewerRole] };
      collaborators.RolesService.getRole = sinon
        .stub()
        .callsFake((_brand: unknown, name: string) => (name === 'Creator' ? creatorRole : viewerRole));
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({
          name: 'draft',
          starting: true,
          config: { authorization: { viewRoles: ['Viewer'], editRoles: ['Creator'] } },
        })
      );

      const result = await RecordsService.hasCreateAccess(brand, user, [viewerRole], 'rdmp', 'draft');

      expect(result).to.equal(false);
    });

    it('honours an unconditional built-in creator edit permission without trusting submitted authorization', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'researcher', roles: [] };
      collaborators.RecordTypesService.get = sinon.stub().returns(
        of({
          name: 'rdmp',
          hooks: {
            onCreate: {
              pre: [
                {
                  function: 'record.assignPermissions',
                  options: { recordCreatorPermissions: 'view&edit' },
                },
              ],
            },
          },
        })
      );
      collaborators.RolesService.getRole = sinon.stub().returns(null);
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({
          name: 'draft',
          starting: true,
          config: { authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] } },
        })
      );

      const result = await RecordsService.hasCreateAccess(brand, user, [], 'rdmp', 'draft');

      expect(result).to.equal(true);
    });

    it('does not infer creator access from a conditional permission hook', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'researcher', roles: [] };
      collaborators.RecordTypesService.get = sinon.stub().returns(
        of({
          name: 'rdmp',
          hooks: {
            onCreate: {
              pre: [
                {
                  function: 'record.assignPermissions',
                  options: {
                    recordCreatorPermissions: 'view&edit',
                    triggerCondition: '<%= record.workflow.stage == "draft" %>',
                  },
                },
              ],
            },
          },
        })
      );
      collaborators.RolesService.getRole = sinon.stub().returns(null);
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({
          name: 'draft',
          starting: true,
          config: { authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] } },
        })
      );

      const result = await RecordsService.hasCreateAccess(brand, user, [], 'rdmp', 'draft');

      expect(result).to.equal(false);
    });

    it('preserves starting-step ACL precedence when authorizing a targeted create', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const adminRole = { id: 'role-admin', name: 'Admin' };
      const publisherRole = { id: 'role-publisher', name: 'Publisher' };
      const user = { username: 'admin', roles: [adminRole] };
      collaborators.RolesService.getRole = sinon
        .stub()
        .callsFake((_brand: unknown, name: string) => (name === 'Admin' ? adminRole : publisherRole));
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({
          name: 'draft',
          starting: true,
          config: { authorization: { editRoles: ['Admin'] } },
        })
      );
      collaborators.WorkflowStepsService.get = sinon.stub().returns(
        of({
          name: 'published',
          config: {
            form: 'published-form',
            workflow: { stage: 'published' },
            authorization: { editRoles: ['Publisher'] },
          },
        })
      );

      const result = await RecordsService.hasCreateAccess(brand, user, [adminRole], 'rdmp', 'published');

      expect(result).to.equal(true);
    });

    it('denies targeted create discovery when the caller lacks the target transition role', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const adminRole = { id: 'role-admin', name: 'Admin' };
      const publisherRole = { id: 'role-publisher', name: 'Publisher' };
      const user = { username: 'admin', roles: [adminRole] };
      collaborators.RolesService.getRole = sinon
        .stub()
        .callsFake((_brand: unknown, name: string) => (name === 'Admin' ? adminRole : publisherRole));
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({
          name: 'draft',
          starting: true,
          config: { authorization: { editRoles: ['Admin'] } },
        })
      );
      collaborators.WorkflowStepsService.get = sinon.stub().returns(
        of({
          name: 'published',
          config: {
            form: 'published-form',
            workflow: { stage: 'published' },
            authorization: { editRoles: ['Admin'], transitionRoles: ['Publisher'] },
          },
        })
      );

      const result = await RecordsService.hasCreateAccess(brand, user, [adminRole], 'rdmp', 'published');

      expect(result).to.equal(false);
    });
  });

  describe('hasViewAccess', function () {
    it('should return true for record viewer', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'viewer', roles: [] };
      const record = {
        authorization: {
          edit: ['owner'],
          view: ['owner', 'viewer'],
        },
      };

      const result = RecordsService.hasViewAccess(brand, user, [], record);

      expect(result).to.be.true;
    });

    it('should return true for editors (editors can also view)', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'editor', roles: [] };
      const record = {
        authorization: {
          edit: ['editor'],
          view: ['viewer'],
        },
      };

      const result = RecordsService.hasViewAccess(brand, user, [], record);

      expect(result).to.be.true;
    });

    it('should return false for unauthorized user', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'stranger', roles: [] };
      const record = {
        authorization: {
          edit: ['owner'],
          view: ['viewer'],
        },
      };

      const result = RecordsService.hasViewAccess(brand, user, [], record);

      expect(result).to.be.false;
    });

    it('should handle flat authorization structure (Solr format)', function () {
      const brand = { id: 'brand-1', name: 'default' };
      const user = { username: 'viewer', roles: [] };
      const record = {
        authorization_edit: ['owner'],
        authorization_view: ['owner', 'viewer'],
      };

      const result = RecordsService.hasViewAccess(brand, user, [], record);

      expect(result).to.be.true;
    });
  });

  describe('auditRecord', function () {
    for (const environment of ['development', 'production', 'integrationtest']) {
      it(`persists directly in ${environment} without enqueuing`, async function () {
        domain.config.environment = environment;
        const record = {
          metadata: { title: 'Test' },
          metaMetadata: { lastSaveDate: '2026-03-01T12:00:00Z' },
          authorization: { edit: ['testuser'] },
          workflow: { stage: 'draft' },
        };
        const user = { username: 'testuser' };

        await RecordsService.auditRecord('record-123', record, user);

        sinon.assert.calledOnce(mockStorageService.createRecordAudit);
        const data = mockStorageService.createRecordAudit.firstCall.args[0];
        expect(data).to.be.instanceOf(RecordAuditModel);
        expect(data).to.include({ redboxOid: 'record-123', action: 'updated', occurredAt: '2026-03-01T12:00:00Z' });
        expect(data.record).to.deep.equal(record);
        expect(data.user).to.deep.equal(user);
        sinon.assert.notCalled(mockQueueService.now);
      });
    }

    it('persists without a queue service or queue configuration', async function () {
      RecordsService.queueService = null;
      delete domain.config.queue;
      delete domain.services.agendaqueueservice;
      delete domain.config.record.auditing.recordAuditJobName;

      await RecordsService.auditRecord('record-123', {}, {});

      sinon.assert.calledOnce(mockStorageService.createRecordAudit);
      sinon.assert.notCalled(mockQueueService.now);
    });

    it('awaits storage completion before resolving', async function () {
      let finish!: (response: StorageServiceResponse) => void;
      mockStorageService.createRecordAudit.returns(
        new Promise<StorageServiceResponse>(resolve => {
          finish = resolve;
        })
      );
      let completed = false;

      const auditing = RecordsService.auditRecord('record-123', {}, {}).then(() => {
        completed = true;
      });
      await Promise.resolve();
      expect(completed).to.equal(false);

      const response = new StorageServiceResponse();
      response.success = true;
      finish(response);
      await auditing;
      expect(completed).to.equal(true);
    });

    it('bounds a stalled audit write and logs structured failure data', async function () {
      const clock = sinon.useFakeTimers();
      domain.config.record.auditing.writeTimeoutMs = 50;
      mockStorageService.createRecordAudit.returns(new Promise<StorageServiceResponse>(() => {}));
      let completed = false;
      const auditing = RecordsService.auditRecord('record-123', {}, {}).then(() => {
        completed = true;
      });

      await clock.tickAsync(49);
      expect(completed).to.equal(false);
      await clock.tickAsync(1);
      expect(completed).to.equal(true);
      await auditing;

      sinon.assert.calledWithMatch(domain.log.error, 'Failed to persist record audit', {
        event: 'record_audit_write_failed',
        redboxOid: 'record-123',
        action: 'updated',
        timedOut: true,
        timeoutMs: 50,
        error: 'Error: Record audit write timed out after 50ms',
      });
      expect(clock.countTimers()).to.equal(0);
      sinon.assert.calledOnceWithMatch(mockQueueService.now, 'RecordsService-RecoverRecordAudit', {
        redboxOid: 'record-123',
        auditId: sinon.match(/^[a-f0-9]{24}$/),
      });
    });

    for (const configuredTimeout of [undefined, 0, -1, 1.5, '50', NaN, Infinity, 2147483648]) {
      it(`uses the default audit deadline for an absent or invalid timeout (${configuredTimeout})`, async function () {
        const clock = sinon.useFakeTimers();
        domain.config.record.auditing.writeTimeoutMs = configuredTimeout;
        mockStorageService.createRecordAudit.returns(new Promise<StorageServiceResponse>(() => {}));
        let completed = false;
        const auditing = RecordsService.auditRecord('record-123', {}, {}).then(() => {
          completed = true;
        });

        await clock.tickAsync(4999);
        expect(completed).to.equal(false);
        await clock.tickAsync(1);
        expect(completed).to.equal(true);
        await auditing;
        sinon.assert.calledWithMatch(domain.log.error, 'Failed to persist record audit', {
          timedOut: true,
          timeoutMs: 5000,
        });
      });
    }

    for (const fails of [false, true]) {
      it(`clears the audit deadline after a ${fails ? 'rejected' : 'successful'} write`, async function () {
        const clock = sinon.useFakeTimers();
        if (fails) mockStorageService.createRecordAudit.rejects(new Error('audit storage unavailable'));

        await RecordsService.auditRecord('record-123', {}, {});

        expect(clock.countTimers()).to.equal(0);
        await clock.tickAsync(5000);
        expect(domain.log.error.callCount).to.equal(fails ? 1 : 0);
      });
    }

    it('handles late storage rejection after retaining the same event for durable recovery', async function () {
      const clock = sinon.useFakeTimers();
      domain.config.record.auditing.writeTimeoutMs = 50;
      let rejectWrite!: (error: Error) => void;
      mockStorageService.createRecordAudit.returns(
        new Promise<StorageServiceResponse>((_resolve, reject) => {
          rejectWrite = reject;
        })
      );

      const auditing = RecordsService.auditRecord('record-123', {}, {});
      await clock.tickAsync(50);
      await auditing;
      rejectWrite(new Error('late storage rejection'));
      await clock.tickAsync(0);

      sinon.assert.calledOnce(domain.log.error);
      sinon.assert.calledOnce(mockStorageService.createRecordAudit);
      sinon.assert.calledOnce(mockQueueService.now);
      expect(mockQueueService.now.firstCall.args[1]).to.equal(mockStorageService.createRecordAudit.firstCall.args[0]);
    });

    it('accepts the string true auditing setting', async function () {
      domain.config.record.auditing.enabled = 'true';
      await RecordsService.auditRecord('record-123', {}, {});
      sinon.assert.calledOnce(mockStorageService.createRecordAudit);
    });

    for (const enabled of [false, 'false', undefined]) {
      it(`skips storage and queue when auditing is ${enabled}`, async function () {
        domain.config.record.auditing.enabled = enabled;
        await RecordsService.auditRecord('record-123', {}, {});
        sinon.assert.notCalled(mockStorageService.createRecordAudit);
        sinon.assert.notCalled(mockQueueService.now);
      });
    }

    it('removes password and token before storage and logging', async function () {
      const user = { username: 'testuser', password: 'secret', token: 'token123' };

      await RecordsService.auditRecord('record-123', {}, user);

      expect(user.password).to.be.undefined;
      expect(user.token).to.be.undefined;
      expect(mockStorageService.createRecordAudit.firstCall.args[0].user).to.deep.equal({ username: 'testuser' });
      const logs = domain.log.verbose
        .getCalls()
        .map((call: sinon.SinonSpyCall) => call.args.join(' '))
        .join('\n');
      expect(logs).not.to.include('secret');
      expect(logs).not.to.include('token123');
    });

    it('normalizes class-backed snapshots without changing their serialized shape', async function () {
      const snapshot = new StorageServiceResponse();
      snapshot.success = true;
      snapshot.metadata = { redboxOid: 'record-123', metadata: { title: 'Restored record' } };

      await RecordsService.auditRecord('record-123', snapshot, {}, RecordAuditActionType.restored);

      const data = mockStorageService.createRecordAudit.firstCall.args[0];
      expect(Object.getPrototypeOf(data.record)).to.equal(Object.prototype);
      expect(JSON.stringify(data.record)).to.equal(JSON.stringify(snapshot));
      expect(data.action).to.equal('restored');
    });

    it('normalizes class-backed actors after redaction', async function () {
      const actor = new UserModel();
      actor.username = 'admin';
      actor.password = 'actor-password';
      actor.token = 'actor-token';
      actor.lastLogin = new Date('2026-03-01T12:00:00Z');

      await RecordsService.auditRecord('record-123', {}, actor);

      const data = mockStorageService.createRecordAudit.firstCall.args[0];
      expect(Object.getPrototypeOf(data.user)).to.equal(Object.prototype);
      expect(data.user.username).to.equal('admin');
      expect(data.user).not.to.have.property('password');
      expect(data.user).not.to.have.property('token');
      expect(JSON.stringify(data.user)).to.equal(JSON.stringify(actor));
    });

    it('preserves a null actor when normalizing audit data', async function () {
      await RecordsService.auditRecord('record-123', {}, null);
      expect(mockStorageService.createRecordAudit.firstCall.args[0].user).to.equal(null);
    });

    it('logs unserializable snapshots without failing the persisted record operation', async function () {
      const record: { self?: unknown } = {};
      record.self = record;

      await RecordsService.auditRecord('record-123', record, {});

      sinon.assert.notCalled(mockStorageService.createRecordAudit);
      sinon.assert.calledWithMatch(domain.log.error, 'Failed to persist record audit for record-123');
      sinon.assert.notCalled(mockQueueService.now);
    });

    for (const action of Object.values(RecordAuditActionType)) {
      it(`preserves the ${action} action and its event timestamp`, async function () {
        sinon.useFakeTimers(new Date('2026-03-03T12:00:00Z'));
        const record = { metaMetadata: { createdOn: '2026-03-01T12:00:00Z', lastSaveDate: '2026-03-02T12:00:00Z' } };

        await RecordsService.auditRecord('record-123', record, {}, action);

        const data = mockStorageService.createRecordAudit.firstCall.args[0];
        expect(data.action).to.equal(action);
        const expectedTime =
          action === RecordAuditActionType.created
            ? record.metaMetadata.createdOn
            : action === RecordAuditActionType.updated
              ? record.metaMetadata.lastSaveDate
              : '2026-03-03T12:00:00.000Z';
        expect(data.occurredAt).to.equal(expectedTime);
      });
    }

    for (const failure of [new Error('audit database unavailable'), new RecordWriteConflict()]) {
      it(`logs a rejected audit write without rejecting the saved record operation (${failure.name})`, async function () {
        mockStorageService.createRecordAudit.rejects(failure);

        await RecordsService.auditRecord('record-123', {}, {});

        sinon.assert.calledWithMatch(domain.log.error, 'Failed to persist record audit for record-123 (updated)');
        sinon.assert.calledWithMatch(domain.log.error, failure.message);
        sinon.assert.calledWithMatch(domain.log.error, sinon.match.string, {
          event: 'record_audit_write_failed',
          redboxOid: 'record-123',
          action: 'updated',
          timedOut: false,
        });
        sinon.assert.calledOnce(mockQueueService.now);
      });
    }

    for (const message of ['audit insert failed', '']) {
      it(`logs an unsuccessful storage response without rejecting (${message || 'no message'})`, async function () {
        const response = new StorageServiceResponse();
        response.message = message;
        mockStorageService.createRecordAudit.resolves(response);

        await RecordsService.auditRecord('record-123', {}, {});

        sinon.assert.calledWithMatch(domain.log.error, message || 'unsuccessful record audit response');
        sinon.assert.calledOnce(mockQueueService.now);
      });
    }

    it('logs missing storage capability without rejecting', async function () {
      delete mockStorageService.createRecordAudit;

      await RecordsService.auditRecord('record-123', {}, {});

      sinon.assert.calledWithMatch(domain.log.error, 'Storage service does not support createRecordAudit');
      sinon.assert.calledOnce(mockQueueService.now);
    });

    it('keeps a persisted partial record update successful when its audit fails', async function () {
      mockStorageService.setRecordFields = sinon.stub().resolves({ updated: true, recordVersion: 2 });
      mockStorageService.createRecordAudit.rejects(new Error('audit insert failed'));

      const result = await RecordsService.setRecordFields(
        'record-123',
        { 'metadata.title': 'Saved' },
        1,
        ['metadata.title'],
        {}
      );

      expect(result).to.deep.equal({ updated: true, recordVersion: 2 });
      sinon.assert.calledOnce(mockStorageService.createRecordAudit);
      sinon.assert.calledWithMatch(domain.log.error, 'audit insert failed');
    });

    it('retries the same immutable redacted event before falling back to Agenda', async function () {
      const clock = sinon.useFakeTimers();
      domain.config.record.auditing.writeAttempts = 3;
      mockStorageService.createRecordAudit.rejects(new Error('temporary outage'));
      const record = { metadata: { title: 'Original' }, lastSaveDate: '2026-03-01T12:00:00Z' };
      const user = { username: 'original', password: 'secret', token: 'secret-token' };
      const auditing = RecordsService.auditRecord('record-123', record, user);
      record.metadata.title = 'Changed';
      user.username = 'changed';
      await clock.tickAsync(500);
      await auditing;

      sinon.assert.calledThrice(mockStorageService.createRecordAudit);
      sinon.assert.calledOnce(mockQueueService.now);
      const event = mockQueueService.now.firstCall.args[1];
      expect(event.auditId).to.match(/^[a-f0-9]{24}$/);
      expect(event.record.metadata.title).to.equal('Original');
      expect(event.user).to.deep.equal({ username: 'original' });
      expect(event.occurredAt).to.equal('2026-03-01T12:00:00Z');
      for (const call of mockStorageService.createRecordAudit.getCalls()) expect(call.args[0]).to.equal(event);
      sinon.assert.calledWithMatch(domain.log.warn, 'retained for durable recovery', {
        event: 'record_audit_recovery_queued',
        auditId: event.auditId,
      });
    });

    it('does not enqueue when a short retry succeeds', async function () {
      const clock = sinon.useFakeTimers();
      domain.config.record.auditing.writeAttempts = 3;
      mockStorageService.createRecordAudit.onFirstCall().rejects(new Error('temporary failure'));
      const auditing = RecordsService.auditRecord('record-123', {}, {});
      await clock.tickAsync(200);
      await auditing;
      sinon.assert.calledTwice(mockStorageService.createRecordAudit);
      sinon.assert.notCalled(mockQueueService.now);
      sinon.assert.notCalled(domain.log.error);
    });

    it('retains a permanently rejected direct payload once for operator recovery', async function () {
      domain.config.record.auditing.writeAttempts = 3;
      mockStorageService.createRecordAudit.resolves({
        success: false,
        retryable: false,
        message: 'Invalid audit document',
      });
      await RecordsService.auditRecord(
        'record-123',
        { metadata: { title: 'Retain this snapshot' } },
        { username: 'original' }
      );
      sinon.assert.calledOnce(mockStorageService.createRecordAudit);
      sinon.assert.calledOnce(mockQueueService.now);
      expect(mockQueueService.now.firstCall.args[1]).to.equal(mockStorageService.createRecordAudit.firstCall.args[0]);
    });

    for (const queueState of ['missing', 'rejected', 'stalled']) {
      it(`reports recovery failure without failing the saved record when the queue is ${queueState}`, async function () {
        const clock = sinon.useFakeTimers();
        domain.config.record.auditing.writeTimeoutMs = 50;
        mockStorageService.createRecordAudit.rejects(new Error('audit insert failed'));
        if (queueState === 'missing') RecordsService.queueService = null;
        else if (queueState === 'rejected') mockQueueService.now.rejects(new Error('queue insert failed'));
        else mockQueueService.now.returns(new Promise(() => {}));

        const auditing = RecordsService.auditRecord('record-123', {}, {});
        await clock.tickAsync(50);
        await auditing;
        sinon.assert.calledWithMatch(domain.log.error, 'Unable to retain record audit', {
          event: 'record_audit_recovery_failed',
          auditId: sinon.match(/^[a-f0-9]{24}$/),
          redboxOid: 'record-123',
        });
        sinon.assert.notCalled(domain.log.warn);
      });
    }

    it('honours a configured failure-only recovery job name', async function () {
      domain.config.record.auditing.recordAuditRecoveryJobName = 'CustomAuditRecovery';
      mockStorageService.createRecordAudit.rejects(new Error('audit insert failed'));
      await RecordsService.auditRecord('record-123', {}, {});
      sinon.assert.calledOnceWithMatch(mockQueueService.now, 'CustomAuditRecovery');
    });
  });

  describe('recoverRecordAudit', function () {
    const data = {
      auditId: '0123456789abcdef01234567',
      redboxOid: 'record-123',
      action: RecordAuditActionType.updated,
      occurredAt: '2026-03-01T12:00:00Z',
      record: { metadata: { title: 'Original snapshot' } },
      user: { username: 'original' },
    };

    it('delivers a serialized retained event through a fresh service instance even when new audits are disabled', async function () {
      domain.config.record.auditing.enabled = false;
      const recovered = JSON.parse(JSON.stringify({ attrs: { data } }));
      await RecordsService.recoverRecordAudit(recovered);
      sinon.assert.calledOnceWithExactly(mockStorageService.createRecordAudit, recovered.attrs.data);
      sinon.assert.notCalled(mockQueueService.now);
      sinon.assert.calledWithMatch(domain.log.info, 'Recovered record audit', {
        event: 'record_audit_recovered',
        auditId: data.auditId,
      });
    });

    it('rejects failed recovery so Agenda schedules durable backoff instead of acknowledging it', async function () {
      const failure = new Error('audit database unavailable');
      mockStorageService.createRecordAudit.rejects(failure);
      await assert.rejects(RecordsService.recoverRecordAudit({ attrs: { data } }), error => error === failure);
      sinon.assert.calledWithMatch(domain.log.error, 'Record audit recovery will retry', {
        event: 'record_audit_recovery_retry',
      });
      sinon.assert.notCalled(mockQueueService.now);
    });

    it('bounds a stalled queued write below its Agenda lock lifetime', async function () {
      const clock = sinon.useFakeTimers();
      domain.config.record.auditing.writeTimeoutMs = 120000;
      mockStorageService.createRecordAudit.returns(new Promise(() => {}));
      const recovered = RecordsService.recoverRecordAudit({ attrs: { data } }).catch((error: unknown) => error);
      await clock.tickAsync(10000);
      expect(await recovered).to.be.instanceOf(Error);
      sinon.assert.calledWithMatch(domain.log.error, 'Record audit recovery will retry');
    });

    it('pauses a permanent storage failure durably before stopping Agenda retries', async function () {
      domain.config.record.auditing.writeAttempts = 3;
      mockStorageService.createRecordAudit.resolves({
        success: false,
        retryable: false,
        message: 'Invalid audit document',
      });
      const job = { attrs: { data }, disable: sinon.stub().returnsThis(), save: sinon.stub().resolves() };
      let failure: Error | undefined;
      await assert.rejects(RecordsService.recoverRecordAudit(job), error => {
        failure = error as Error;
        return error instanceof PermanentAuditWriteError;
      });
      sinon.assert.calledOnce(mockStorageService.createRecordAudit);
      sinon.assert.calledOnce(job.disable);
      sinon.assert.calledOnce(job.save);
      sinon.assert.calledWithMatch(domain.log.error, 'paused for operator inspection', {
        event: 'record_audit_recovery_quarantined',
        auditId: data.auditId,
      });
      const backoff = agendaQueue.jobs['RecordsService-RecoverRecordAudit'].options!.backoff!;
      expect(backoff({ attempt: 1, error: failure!, jobName: '', jobData: data })).to.equal(null);
      expect(backoff({ attempt: 100, error: new Error('Mongo unavailable'), jobName: '', jobData: data })).to.equal(
        300000
      );
      expect(job.attrs.data).to.equal(data);
    });

    it('keeps the recovery retryable if persisting its paused state fails', async function () {
      mockStorageService.createRecordAudit.resolves({ success: false, retryable: false });
      const failure = new Error('Queue unavailable');
      const job = { attrs: { data }, disable: sinon.stub().returnsThis(), save: sinon.stub().rejects(failure) };
      await assert.rejects(RecordsService.recoverRecordAudit(job), error => error === failure);
      sinon.assert.neverCalledWithMatch(domain.log.error, sinon.match.string, {
        event: 'record_audit_recovery_quarantined',
      });
      sinon.assert.calledWithMatch(domain.log.error, 'delivery will retry', {
        event: 'record_audit_recovery_retry',
      });
    });

    it('leaves permanent SQS failures unacknowledged for the backend dead-letter policy', async function () {
      domain.config.agendaQueue = { options: { backend: 'sqs' }, jobs: {} };
      mockStorageService.createRecordAudit.resolves({ success: false, retryable: false });
      const job = { attrs: { data }, disable: sinon.stub().returnsThis(), save: sinon.stub().resolves() };
      await assert.rejects(RecordsService.recoverRecordAudit(job), PermanentAuditWriteError);
      sinon.assert.notCalled(job.disable);
      sinon.assert.notCalled(job.save);
      sinon.assert.calledWithMatch(domain.log.error, 'requires operator inspection', {
        event: 'record_audit_recovery_permanent_failure',
        auditId: data.auditId,
      });
    });

    for (const shape of ['map', 'array']) {
      it(`honours a Mongo recovery override with ${shape} job definitions`, async function () {
        const name = 'CustomAuditRecovery';
        const definition = { name, fnName: 'recordsservice.recoverRecordAudit', backend: 'mongodb' };
        domain.config.agendaQueue = {
          options: { backend: 'sqs' },
          jobs: shape === 'array' ? [definition] : { [name]: definition },
        };
        mockStorageService.createRecordAudit.resolves({ success: false, retryable: false });
        const job = { attrs: { name, data }, disable: sinon.stub().returnsThis(), save: sinon.stub().resolves() };
        await assert.rejects(RecordsService.recoverRecordAudit(job), PermanentAuditWriteError);
        sinon.assert.calledOnce(job.disable);
        sinon.assert.calledOnce(job.save);
        sinon.assert.calledWithMatch(domain.log.error, 'paused for operator inspection', {
          event: 'record_audit_recovery_quarantined',
        });
      });

      it(`honours an SQS recovery override with ${shape} job definitions`, async function () {
        const name = 'CustomAuditRecovery';
        const definition = { name, fnName: 'recordsservice.recoverRecordAudit', backend: 'sqs' };
        domain.config.agendaQueue = {
          options: { backend: 'mongodb' },
          jobs: shape === 'array' ? [definition] : { [name]: definition },
        };
        mockStorageService.createRecordAudit.resolves({ success: false, retryable: false });
        const job = { attrs: { name, data }, disable: sinon.stub().returnsThis(), save: sinon.stub().resolves() };
        await assert.rejects(RecordsService.recoverRecordAudit(job), PermanentAuditWriteError);
        sinon.assert.notCalled(job.disable);
        sinon.assert.notCalled(job.save);
      });
    }

    it('uses the last array definition for a duplicate recovery job name, as the dispatcher does', async function () {
      const name = 'CustomAuditRecovery';
      domain.config.agendaQueue = {
        options: { backend: 'sqs' },
        jobs: [
          { name, fnName: 'recordsservice.recoverRecordAudit', backend: 'sqs' },
          { name, fnName: 'recordsservice.recoverRecordAudit', backend: 'mongodb' },
        ],
      };
      mockStorageService.createRecordAudit.resolves({ success: false, retryable: false });
      const job = { attrs: { name, data }, disable: sinon.stub().returnsThis(), save: sinon.stub().resolves() };
      await assert.rejects(RecordsService.recoverRecordAudit(job), PermanentAuditWriteError);
      sinon.assert.calledOnce(job.save);
    });

    for (const auditId of [undefined, '', 'not-an-event-id']) {
      it(`rejects an invalid recovery identity (${auditId}) before inserting`, async function () {
        await assert.rejects(
          RecordsService.recoverRecordAudit({ attrs: { data: { ...data, auditId } } }),
          /stable audit ID/
        );
        sinon.assert.notCalled(mockStorageService.createRecordAudit);
      });
    }
  });

  it('persists partial-write audits with the newer top-level save time', async function () {
    mockStorageService.setRecordFields = sinon.stub().resolves({ updated: true, recordVersion: 2 });
    mockStorageService.getMeta.resolves({
      redboxOid: 'record-123',
      metaMetadata: { lastSaveDate: '2026-03-01T12:00:00Z' },
      lastSaveDate: '2026-03-02T12:00:00Z',
      metadata: { title: 'Updated by Figshare' },
    });

    await RecordsService.setRecordFields(
      'record-123',
      { 'metadata.title': 'Updated by Figshare' },
      1,
      ['metadata.title'],
      {}
    );

    sinon.assert.calledOnce(mockStorageService.createRecordAudit);
    expect(mockStorageService.createRecordAudit.firstCall.args[0].occurredAt).to.equal('2026-03-02T12:00:00Z');
    sinon.assert.notCalled(mockQueueService.now);
  });

  describe('storeRecordAudit', function () {
    for (const wrapped of [true, false]) {
      it(`persists a legacy ${wrapped ? 'attrs.data' : 'attrs'} payload unchanged even when new audits are disabled`, async function () {
        domain.config.record.auditing.enabled = false;
        const data = {
          redboxOid: 'record-123',
          action: 'updated',
          user: { username: 'testuser' },
          record: { lastSaveDate: '2026-03-01T12:00:00Z' },
        };

        await RecordsService.storeRecordAudit({ attrs: wrapped ? { data } : data });

        sinon.assert.calledOnceWithExactly(mockStorageService.createRecordAudit, data);
        expect(data).not.to.have.property('occurredAt');
      });
    }

    it('does not complete the job until persistence finishes', async function () {
      let finish!: (response: StorageServiceResponse) => void;
      mockStorageService.createRecordAudit.returns(
        new Promise<StorageServiceResponse>(resolve => {
          finish = resolve;
        })
      );
      let completed = false;

      const storing = Promise.resolve(
        RecordsService.storeRecordAudit({ attrs: { data: { redboxOid: 'record-123' } } })
      ).then(() => {
        completed = true;
      });
      await Promise.resolve();
      expect(completed).to.equal(false);

      const response = new StorageServiceResponse();
      response.success = true;
      finish(response);
      await storing;
      expect(completed).to.equal(true);
    });

    it('preserves explicit event time in queued snapshots', async function () {
      const data = {
        redboxOid: 'record-123',
        occurredAt: '2026-03-01T12:00:00Z',
        action: 'deleted',
        record: { lastSaveDate: '2026-02-01T12:00:00Z' },
      };
      await RecordsService.storeRecordAudit({ attrs: { data } });
      sinon.assert.calledOnceWithExactly(mockStorageService.createRecordAudit, data);
    });

    it('rejects and logs storage rejections so Agenda can fail the job', async function () {
      const failure = new Error('audit database unavailable');
      mockStorageService.createRecordAudit.rejects(failure);

      await assert.rejects(
        RecordsService.storeRecordAudit({ attrs: { data: { redboxOid: 'record-123' } } }),
        error => error === failure
      );

      sinon.assert.calledWithMatch(domain.log.error, 'Failed to store legacy record audit for record-123');
      sinon.assert.calledWithMatch(domain.log.error, failure.message);
    });

    for (const message of ['audit insert failed', '']) {
      it(`rejects unsuccessful storage responses so Agenda can fail the job (${message || 'no message'})`, async function () {
        const response = new StorageServiceResponse();
        response.message = message;
        mockStorageService.createRecordAudit.resolves(response);

        await assert.rejects(
          RecordsService.storeRecordAudit({ attrs: { data: { redboxOid: 'record-123' } } }),
          /audit insert failed|unsuccessful record audit response/
        );

        sinon.assert.calledWithMatch(domain.log.error, 'Failed to store legacy record audit for record-123');
      });
    }

    it('rejects missing storage capability so Agenda can fail the job', async function () {
      delete mockStorageService.createRecordAudit;

      await assert.rejects(
        RecordsService.storeRecordAudit({ attrs: { data: { redboxOid: 'record-123' } } }),
        /does not support createRecordAudit/
      );

      sinon.assert.calledWithMatch(domain.log.error, 'Failed to store legacy record audit for record-123');
    });
  });

  describe('createRecordAudit', function () {
    it('should emit a record audit security event after successful storage', async function () {
      const recordAudit = { id: 'record-123', action: 'updated' };

      const response = await RecordsService.createRecordAudit(recordAudit);

      expect((response as any).success).to.equal(true);
      expect(collaborators.SecurityEventService.emitFromRecordAudit.calledOnceWith(recordAudit)).to.be.true;
    });

    it('should not emit a record audit security event after soft-failed storage', async function () {
      const failedResponse = {
        success: false,
        message: 'storage failed',
        isSuccessful: () => false
      };
      mockStorageService.createRecordAudit.resolves(failedResponse);
      const recordAudit = { id: 'record-123', action: 'updated' };

      const response = await RecordsService.createRecordAudit(recordAudit);

      expect(response).to.equal(failedResponse);
      expect(collaborators.SecurityEventService.emitFromRecordAudit.called).to.be.false;
    });
  });

  describe('hasPostSaveSyncHooks', function () {
    it('should return true when hooks are configured', function () {
      const recordType = {
        hooks: {
          onUpdate: {
            postSync: [{ function: 'someFunction' }],
          },
        },
      };

      const result = RecordsService.hasPostSaveSyncHooks(recordType, 'onUpdate');

      expect(result).to.be.true;
    });

    it('should return false when no hooks configured', function () {
      const recordType = {
        hooks: {},
      };

      const result = RecordsService.hasPostSaveSyncHooks(recordType, 'onUpdate');

      expect(result).to.be.false;
    });

    it('should return false for empty hooks array', function () {
      const recordType = {
        hooks: {
          onUpdate: {
            postSync: [],
          },
        },
      };

      const result = RecordsService.hasPostSaveSyncHooks(recordType, 'onUpdate');

      expect(result).to.be.false;
    });
  });

  describe('addAuthFilter', function () {
    it('should add username-based authorization filter', function () {
      const url = 'http://localhost:8983/solr/redbox/select?q=*:*';
      const username = 'testuser';
      const roles = [{ name: 'Admin', branding: 'brand-1' }];
      const brand = { id: 'brand-1' };

      const result = (RecordsService as any).addAuthFilter(url, username, roles, brand);

      expect(result).to.include('authorization_edit:testuser');
      expect(result).to.include('authorization_view:testuser');
    });

    it('should exclude view when editAccessOnly is true', function () {
      const url = 'http://localhost:8983/solr/redbox/select?q=*:*';
      const username = 'testuser';
      const roles: any[] = [];
      const brand = { id: 'brand-1' };

      const result = (RecordsService as any).addAuthFilter(url, username, roles, brand, true);

      expect(result).to.include('authorization_edit:testuser');
      expect(result).to.not.include('authorization_view:testuser');
    });
  });

  describe('getOptions', function () {
    it('should build request options', function () {
      const result = (RecordsService as any).getOptions('http://localhost/api', 'GET');

      expect(result).to.have.property('method', 'GET');
      expect(result).to.have.property('url', 'http://localhost/api');
      expect(result.headers).to.have.property('Authorization');
    });

    it('should replace $oid placeholder', function () {
      const result = (RecordsService as any).getOptions('http://localhost/api/$oid', 'GET', 'record-123');

      expect(result.url).to.include('record-123');
      expect(result.url).to.not.include('$oid');
    });

    it('should replace $packageType placeholder', function () {
      const result = (RecordsService as any).getOptions('http://localhost/api/$packageType', 'GET', null, 'rdmp');

      expect(result.url).to.include('rdmp');
      expect(result.url).to.not.include('$packageType');
    });
  });

  describe('luceneEscape', function () {
    it('should escape special characters', function () {
      const result = (RecordsService as any).luceneEscape('test+query');

      expect(result).to.include('\\');
    });
  });

  describe('initRecordMetaMetadata', function () {
    it('should initialize meta metadata with required fields', function () {
      const recordType = {
        name: 'rdmp',
        packageType: 'rdmp',
        packageName: 'RDMP',
        searchCore: 'default',
      };
      const workflowStep = {
        config: { form: 'default-form' },
      };
      const form = {
        configuration: {
          attachmentFields: ['dataLocations'],
        },
      };

      const result = (RecordsService as any).initRecordMetaMetadata(
        'brand-1',
        'testuser',
        recordType,
        workflowStep,
        form,
        '2024-01-01T00:00:00Z'
      );

      expect(result).to.have.property('brandId', 'brand-1');
      expect(result).to.have.property('createdBy', 'testuser');
      expect(result).to.have.property('type', 'rdmp');
      expect(result).to.have.property('packageType', 'rdmp');
      expect(result).to.have.property('form', 'default-form');
      expect(result).to.have.property('attachmentFields', form.configuration.attachmentFields);
    });

    it('falls back to top-level attachmentFields when configuration is absent', function () {
      const recordType = {
        name: 'rdmp',
        packageType: 'rdmp',
        packageName: 'RDMP',
        searchCore: 'default',
      };
      const workflowStep = {
        config: { form: 'default-form' },
      };
      const form = {
        attachmentFields: ['dataLocations'],
      };

      const result = (RecordsService as any).initRecordMetaMetadata(
        'brand-1',
        'testuser',
        recordType,
        workflowStep,
        form,
        '2024-01-01T00:00:00Z'
      );

      expect(result).to.have.property('attachmentFields', form.attachmentFields);
    });
  });

  describe('bindPendingAttachmentOids', function () {
    it('rebinds pending attachment URLs and clears the pending flag', function () {
      const metadata = {
        attachments: [
          {
            pending: true,
            location: '/record/pending-oid/attach/file-123',
            uploadUrl: 'http://localhost/record/pending-oid/attach/file-123',
            fileId: 'file-123',
          },
        ],
      };

      (RecordsService as any).bindPendingAttachmentOids(metadata, ['attachments'], 'oid-100');

      expect(metadata.attachments[0]).to.deep.include({
        pending: false,
        location: '/record/oid-100/attach/file-123',
        uploadUrl: 'http://localhost/record/oid-100/attach/file-123',
      });
    });
  });

  describe('attachment save helpers', function () {
    it('assigns stable attachment IDs and rejects invalid or duplicate IDs', function () {
      const record = {
        metadata: {
          attachments: [{ fileId: 'file-1' }, { attachmentId: 'valid-2', fileId: 'file-2' }],
        },
      };

      (RecordsService as any).ensureAttachmentIds(record, ['attachments']);

      expect(record.metadata.attachments[0].attachmentId).to.match(/^[0-9a-f-]{36}$/i);
      expect(record.metadata.attachments[1].attachmentId).to.equal('valid-2');
      expect(() =>
        (RecordsService as any).ensureAttachmentIds(
          { metadata: { attachments: [{ attachmentId: 'bad id', fileId: 'file-1' }] } },
          ['attachments']
        )
      ).to.throw('Invalid attachment identity');
      expect(() =>
        (RecordsService as any).ensureAttachmentIds(
          {
            metadata: {
              attachments: [
                { attachmentId: 'same', fileId: 'file-1' },
                { attachmentId: 'same', fileId: 'file-2' },
              ],
            },
          },
          ['attachments']
        )
      ).to.throw('Duplicate attachment identity');
    });

    it('plans unresolved work before replacements and deletions', function () {
      const plan = (RecordsService as any).attachmentMutationPlan(
        { metadata: { attachments: [{ attachmentId: 'old', fileId: 'old-file' }] } },
        {
          metadata: {
            attachments: [
              { attachmentId: 'new', fileId: 'new-file', pending: true },
              { attachmentId: 'old', fileId: 'replacement-file' },
            ],
          },
        },
        ['attachments'],
        'generation-1',
        [
          {
            attachmentId: 'retry',
            mutationFileId: 'retry-file',
            operation: 'finalize',
            mutationState: 'unknown',
            generation: 'retry-generation',
            attachmentField: 'attachments',
          },
        ]
      );

      expect(plan.map((item: any) => `${item.operation}:${item.fileId}`)).to.deep.equal([
        'finalize:retry-file',
        'finalize:new-file',
        'add:replacement-file',
        'delete:old-file',
      ]);
    });

    it('journals and executes add/delete attachment operations', async function () {
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      const plan = [
        {
          field: 'attachments',
          attachmentId: 'a',
          fileId: 'new-file',
          operation: 'add',
          generation: 'g',
          entry: { fileId: 'new-file' },
        },
        {
          field: 'attachments',
          attachmentId: 'a',
          fileId: 'old-file',
          operation: 'delete',
          generation: 'g',
          entry: { fileId: 'old-file' },
        },
      ];

      await (RecordsService as any).prepareAttachmentJournal('record-1', plan);
      const result = await (RecordsService as any).executeAttachmentPlan('record-1', plan);

      expect(journal.prepareMutations.calledOnce).to.equal(true);
      expect(result.map((item: any) => item.status)).to.deep.equal(['completed', 'completed']);
      expect(mockDatastreamService.addDatastream.calledOnce).to.equal(true);
      expect(mockDatastreamService.removeDatastream.calledOnce).to.equal(true);
      expect(journal.markMutation.callCount).to.equal(4);
    });

    it('reports unknown attachment work and tracks incomplete references', async function () {
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().rejects(new Error('journal unavailable')),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().rejects(new Error('upload failed'));
      const plan = [
        {
          field: 'attachments',
          attachmentId: 'a',
          fileId: 'file-1',
          operation: 'add',
          generation: 'g',
          entry: { fileId: 'file-1' },
        },
      ];

      const result = await (RecordsService as any).executeAttachmentPlan('record-1', plan);

      expect(result[0].status).to.equal('incomplete');
      expect(result[0].code).to.equal('attachment-generation-not-current');
      expect(domain.log.error.called).to.equal(true);
      expect(
        (RecordsService as any).incompleteAttachmentItems(
          [{ field: 'attachments', attachmentId: 'a', operation: 'add', status: 'completed' }],
          'reference-failed'
        )
      ).to.deep.equal([
        { field: 'attachments', attachmentId: 'a', operation: 'add', status: 'incomplete', code: 'reference-failed' },
      ]);
    });
  });

  describe('checkRedboxRunning', function () {
    it('should return true when storage plugin is configured', async function () {
      domain.config.storage = { serviceName: 'mongostorageservice' };

      const result = await RecordsService.checkRedboxRunning();

      expect(result).to.be.true;
    });
  });

  describe('bootstrapData', function () {
    it('should return without create when bootstrap directory is missing', async function () {
      const missingBootstrapPath = path.join(
        os.tmpdir(),
        `records-bootstrap-missing-${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      domain.config.bootstrap = { bootstrapDataPath: missingBootstrapPath };
      const createStub = sinon.stub(RecordsService, 'create');

      await RecordsService.bootstrapData();

      expect(createStub.called).to.be.false;
      expect(domain.log.verbose.called).to.be.true;
    });

    it('should create records from record-type named file arrays', async function () {
      const bootstrapPath = await fs.mkdtemp(path.join(os.tmpdir(), 'records-bootstrap-'));
      const recordsPath = path.join(bootstrapPath, 'records');
      await fs.mkdir(recordsPath, { recursive: true });
      await fs.writeFile(
        path.join(recordsPath, 'party.json'),
        JSON.stringify([{ title: 'Party one' }, { title: 'Party two' }])
      );
      domain.config.bootstrap = { bootstrapDataPath: bootstrapPath };

      mockRecord.find.onFirstCall().returns(createQueryObject([]));
      mockRecord.find.onSecondCall().returns(createQueryObject([]));
      const createStub = sinon.stub(RecordsService, 'create').resolves({ isSuccessful: () => true });
      collaborators.RecordTypesService.get = sinon.stub().returns(of({ name: 'party', hooks: {} }));
      try {
        await RecordsService.bootstrapData();

        expect(createStub.callCount).to.equal(2);
        const firstCreateArgs = createStub.firstCall.args;
        expect(firstCreateArgs[1].metadata.title).to.equal('Party one');
        expect(firstCreateArgs[1].redboxOid).to.equal('bootstrap-party-1');
        expect(firstCreateArgs[2].name).to.equal('party');
        expect(firstCreateArgs[7]).to.deep.include({ routeFamily: 'internal', operation: 'create' });
        expect(firstCreateArgs[7].validationBypass).to.deep.equal({
          mode: 'bypass',
          reason: 'trusted-data-migration',
          actor: { kind: 'service', id: 'RecordsService.bootstrapData' },
        });
      } finally {
        await fs.rm(bootstrapPath, { recursive: true, force: true });
      }
    });

    it('seeds in shadow and enforce schema modes through a direct durable internal bypass audit', async function () {
      domain.config.recordSchema = { enabled: true };
      domain.config.record.auditing.enabled = false;
      collaborators.RecordTypesService.get = sinon
        .stub()
        .returns(of({ name: 'party', hooks: {}, searchable: false }));
      collaborators.RecordValidationService.resolve.resolves({
        status: 'unresolved',
        shouldBlock: true,
        mode: 'enforce',
        diagnostics: [],
      });
      const resolveCreate = sinon.stub().rejects(new Error('structural schema resolution must be bypassed'));
      const validateResolvedArtifact = sinon.stub();
      domain.services.recordschemaservice = { resolveCreate, validateResolvedArtifact };

      for (const mode of ['shadow', 'enforce'] as const) {
        const bootstrapPath = await fs.mkdtemp(path.join(os.tmpdir(), `records-bootstrap-${mode}-`));
        const recordsPath = path.join(bootstrapPath, 'records');
        await fs.mkdir(recordsPath, { recursive: true });
        await fs.writeFile(path.join(recordsPath, 'party.json'), JSON.stringify([{ title: `${mode} seed` }]));
        domain.config.bootstrap = { bootstrapDataPath: bootstrapPath };
        domain.config.recordValidation = { mode };
        mockRecord.find.reset();
        mockRecord.find.returns(createQueryObject([]));
        mockStorageService.create.resetHistory();
        mockStorageService.createRecordAudit.resetHistory();

        try {
          await RecordsService.bootstrapData();

          expect(mockStorageService.create.calledOnce, mode).to.equal(true);
          expect(collaborators.RecordValidationService.resolve.notCalled, mode).to.equal(true);
          expect(resolveCreate.notCalled, mode).to.equal(true);
          expect(validateResolvedArtifact.notCalled, mode).to.equal(true);
          expect(mockStorageService.createRecordAudit.calledOnce, mode).to.equal(true);
          const audit = mockStorageService.createRecordAudit.firstCall.args[0];
          expect(audit.action).to.equal('validation-bypassed');
          expect(audit.record.validationBypass).to.deep.include({
            reason: 'trusted-data-migration',
            operation: 'create',
          });
          expect(audit.record.validationBypass.actor).to.deep.equal({
            kind: 'service',
            id: 'RecordsService.bootstrapData',
          });
        } finally {
          await fs.rm(bootstrapPath, { recursive: true, force: true });
        }
      }
    });

    it('should skip existing records by redboxOid', async function () {
      const bootstrapPath = await fs.mkdtemp(path.join(os.tmpdir(), 'records-bootstrap-'));
      const recordsPath = path.join(bootstrapPath, 'records');
      await fs.mkdir(recordsPath, { recursive: true });
      await fs.writeFile(path.join(recordsPath, 'grant.json'), JSON.stringify([{ title: 'Grant one' }]));
      domain.config.bootstrap = { bootstrapDataPath: bootstrapPath };

      mockRecord.find.returns(createQueryObject([{ redboxOid: 'bootstrap-grant-1' }]));
      const createStub = sinon.stub(RecordsService, 'create');
      try {
        await RecordsService.bootstrapData();

        expect(createStub.called).to.be.false;
      } finally {
        await fs.rm(bootstrapPath, { recursive: true, force: true });
      }
    });
  });

  describe('delete', function () {
    beforeEach(function () {
      enableLifecycleStorage();
    });

    it('should delete record if user has access', async function () {
      const user = { id: 'admin-id', username: 'admin' };
      const record = {
        metaMetadata: { brandId: 'brand-1' },
        metadata: {},
      };

      sinon.stub(RecordsService, 'getMeta').resolves(record);
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);

      const result = await RecordsService.delete('record-123', user);

      expect(mockStorageService.createTombstone.calledOnce).to.be.true;
      expect(mockStorageService.createTombstone.firstCall.args[2].deletedBy).to.deep.equal({ brandId: 'brand-1', id: 'admin-id', username: 'admin' });
      expect(mockStorageService.removeActiveRecord.calledOnce).to.be.true;
      expect(mockStorageService.updateTombstone.calledOnce).to.be.true;
      expect(mockStorageService.delete.notCalled).to.be.true;
      expect(mockStorageService.createTombstone.firstCall.args[3].precondition).to.deep.equal({
        requireRevision: true,
        expectedRevision: 1,
      });
      expect(mockStorageService.removeActiveRecord.firstCall.args[2].precondition).to.deep.equal({
        requireRevision: true,
        expectedRevision: 1,
      });
      expect(mockSearchService.remove.calledWith('record-123')).to.be.true;
      expect(result).to.have.property('success', true);

      (RecordsService.getMeta as any).restore();
      (RecordsService.hasEditAccess as any).restore();
    });

    it('does not reject malformed detached delete hooks before deleting the record', async function () {
      const result = await RecordsService.delete(
        'record-123',
        false,
        { metadata: {} },
        { hooks: { onDelete: { post: [{ function: '({ invalid: true })' }] } } },
        { username: 'admin' }
      );

      expect(result.success).to.equal(true);
      expect(mockStorageService.removeActiveRecord.calledWithMatch({ id: 'brand-1' }, 'record-123')).to.equal(true);
    });

    it('never throws malformed configuration from fire-and-forget post hooks', function () {
      expect(() =>
        RecordsService.triggerPostSaveTriggers(
          'record-123',
          { metadata: {} },
          { hooks: { onDelete: { post: [{ function: '({ invalid: true })' }] } } },
          'onDelete',
          { username: 'admin' }
        )
      ).not.to.throw();
    });
  });

  describe('W07 lifecycle concurrency', function () {
    beforeEach(function () {
      enableLifecycleStorage();
    });

    const lifecycleRecord = (revision = 7, brandId = 'brand-1') => ({
      redboxOid: 'record-123',
      revision,
      metadata: { title: 'Lifecycle record' },
      metaMetadata: { type: 'rdmp', form: 'default-form', brandId },
      authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
      workflow: { stage: 'draft' },
    });

    const publicContext = (
      operation: 'delete' | 'restore' | 'purge',
      expectedRevision?: number,
      resolution: 'direct' | 'client-manually-resolved' = 'direct'
    ) =>
      createRecordSaveContext({
        routeFamily: 'api',
        operation,
        concurrency: {
          entityTagSupplied: expectedRevision !== undefined,
          expectedRevision,
          resolution,
        },
      });

    const setMode = (mode: 'strict' | 'observe' | 'last-write-wins') => {
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      collaborators.RecordTypesService.get.returns(
        of({ name: 'rdmp', hooks: {}, searchable: false, concurrentModification: { mode } })
      );
    };

    for (const operation of ['soft-delete', 'permanent-delete', 'destroy-deleted'] as const) {
      it(`captures ${operation} ownership through direct audit persistence after record removal`, async function () {
        setMode('observe');
        sinon.stub(RecordsService, 'hasEditAccess').returns(true);
        domain.config.environment = 'production';
        const active = lifecycleRecord(7);
        mockStorageService.getMeta.resolves(active);
        mockStorageService.getTombstone.resolves({
          redboxOid: 'record-123', revision: 9, brandId: 'brand-1',
          lifecycleState: 'deleted', deletedRecordMetadata: active,
        });
        mockStorageService.removeActiveRecord.callsFake(async () => {
          mockStorageService.getMeta.resolves(null);
          return { success: true, oid: 'record-123', applicationState: 'applied', committedRevision: 8, removedRecord: active };
        });
        mockStorageService.removeTombstone.callsFake(async () => {
          mockStorageService.getTombstone.resolves(null);
          return { success: true, oid: 'record-123', applicationState: 'applied' };
        });
        const originalCollaborators = new Map([
          'SecurityEventService', 'AppConfigService', 'AgendaQueueService',
          'StorageManagerService', 'AttachmentMetadata', 'AttachmentAccessAudit',
        ].map(key => [key, Reflect.get(collaborators, key)]));
        const emitted: Array<{ event: Record<string, unknown> }> = [];
        const attachmentAudits: Record<string, unknown>[] = [];
        const deleteFile = sinon.stub().callsFake(async () => {
          expect(await mockStorageService.getMeta('record-123')).to.equal(null);
        });
        (Object.assign(repositoryFixtures, {AttachmentMetadata: { findOne: async () => null, destroy: async () => [] },AttachmentAccessAudit: {
            create: (data: Record<string, unknown>) => ({
              fetch: async () => {
                attachmentAudits.push(data);
                return data;
              },
            }),
          }}), Object.assign(collaborators, {SecurityEventService: new SecurityServices.SecurityEventService(securityInput()),AppConfigService: { getAppConfigurationForBrand: () => ({ siem: { enabled: true } }) },AgendaQueueService: { now: async (_name: string, data: { event: Record<string, unknown> }) => { emitted.push(data); } },StorageManagerService: {
            primaryDisk: () => ({ delete: deleteFile }),
            getMergedStorageConfig: () => ({ keyPrefix: 'attachments/' }),
          }}));
        if (operation !== 'soft-delete') {
          if (operation === 'destroy-deleted') mockStorageService.getMeta.resolves(null);
          mockRecord.findOne.returns(createQueryObject(null));
          domain.services.attachmentmetadataservice = attachmentFixture({ log: domain.log, emitAccessEvent: event => collaborators.SecurityEventService.emitSecurityEvent({ ...event, eventType: `attachment.${event.action}`, category: 'attachment', source: 'AttachmentMetadataService' }) });
          const datastreams = new DatastreamServices.StandardDatastream({ disks: collaborators.StorageManagerService, forms: collaborators.FormsService, attachments: domain.services.attachmentmetadataservice, log: domain.log });
          mockDatastreamService.listDatastreams.onFirstCall().resolves([{ fileId: 'file-1' }]);
          mockDatastreamService.listDatastreams.onSecondCall().resolves([]);
          mockDatastreamService.removeDatastream.callsFake(
            (oid: string, stream: Datastream, brandId?: string) => datastreams.removeDatastream(oid, stream, brandId)
          );
        }
        try {
          const result = operation === 'destroy-deleted'
            ? await RecordsService.destroyDeletedRecord('record-123', { username: 'user-1' }, { id: 'brand-1' }, publicContext('purge', 9))
            : await RecordsService.delete('record-123', operation === 'permanent-delete', active, undefined, { username: 'user-1' }, publicContext(operation === 'permanent-delete' ? 'purge' : 'delete', 7));
          expect(result.outcome).to.equal('saved');
          mockStorageService.getMeta.resolves(null);
          mockRecord.findOne.returns(createQueryObject(null));
          if (operation !== 'soft-delete') expect(await mockStorageService.getTombstone()).to.equal(null);
          expect(mockQueueService.now.called).to.equal(false);
          const audit = mockStorageService.createRecordAudit.firstCall.args[0];
          expect(audit.record.metaMetadata).to.deep.equal({ brandId: 'brand-1' });
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(mockStorageService.createRecordAudit.calledOnce).to.equal(true);
          expect(emitted.map(row => row.event.eventType)).to.deep.equal(
            operation === 'soft-delete' ? ['record.deleted'] : ['attachment.remove', 'record.destroyed']
          );
          expect(emitted.every(row => row.event.brandId === 'brand-1')).to.equal(true);
          expect(attachmentAudits).to.have.length(operation === 'soft-delete' ? 0 : 1);
          expect(deleteFile.callCount).to.equal(operation === 'soft-delete' ? 0 : 1);
        } finally {
          originalCollaborators.forEach((value, key) => value === undefined ? Reflect.deleteProperty(collaborators, key) : Reflect.set(collaborators, key, value));
        }
      });
    }

    it('captures restore ownership through direct audit persistence after record removal', async function () {
      setMode('observe');
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      sinon.stub(RecordsService, 'hasViewAccess').returns(true);
      domain.config.environment = 'production';
      const restored = lifecycleRecord(10);
      mockStorageService.getTombstone.resolves({
        redboxOid: 'record-123',
        revision: 9,
        brandId: 'brand-1',
        lifecycleState: 'deleted',
        deletedRecordMetadata: lifecycleRecord(7),
      });
      mockStorageService.getMeta.resolves(restored);
      mockStorageService.removeTombstone.callsFake(async () => {
        mockStorageService.getTombstone.resolves(null);
        return { success: true, oid: 'record-123', applicationState: 'applied' };
      });
      const originalCollaborators = new Map(
        ['SecurityEventService', 'AppConfigService', 'AgendaQueueService'].map(key => [key, Reflect.get(collaborators, key)])
      );
      const emitted: Array<{ event: Record<string, unknown> }> = [];
      Object.assign(collaborators, {
        SecurityEventService: new SecurityServices.SecurityEventService(securityInput()),
        AppConfigService: { getAppConfigurationForBrand: () => ({ siem: { enabled: true } }) },
        AgendaQueueService: {
          now: async (_name: string, data: { event: Record<string, unknown> }) => { emitted.push(data); },
        },
      });
      try {
        const result = await RecordsService.restoreRecord(
          'record-123', { username: 'user-1' }, { id: 'brand-1' }, publicContext('restore', 9)
        );
        expect(result.outcome).to.equal('saved');
        expect(mockStorageService.createActiveRecordFromTombstone.calledOnce).to.equal(true);
        expect(mockStorageService.removeTombstone.calledOnce).to.equal(true);
        expect(mockQueueService.now.called).to.equal(false);
        const audit = mockStorageService.createRecordAudit.firstCall.args[0];
        expect(audit.record).to.deep.equal({
          metaMetadata: { brandId: 'brand-1' }, revision: 10, resolution: result.concurrency.resolution,
        });

        // A subsequent delete cannot change the already persisted restore audit.
        mockStorageService.getMeta.resolves(null);
        mockRecord.findOne.returns(createQueryObject(null));
        expect(await mockStorageService.getTombstone()).to.equal(null);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(mockStorageService.createRecordAudit.calledOnce).to.equal(true);
        expect(mockStorageService.createRecordAudit.firstCall.args[0]).to.deep.equal({ ...audit });
        const storageResult = await mockStorageService.createRecordAudit.firstCall.returnValue;
        expect(storageResult.isSuccessful()).to.equal(true);
        expect(emitted).to.have.length(1);
        expect(emitted[0].event.brandId).to.equal('brand-1');
        expect(emitted[0].event.eventType).to.equal('record.restored');
      } finally {
        originalCollaborators.forEach((value, key) =>
          value === undefined ? Reflect.deleteProperty(collaborators, key) : Reflect.set(collaborators, key, value)
        );
      }
    });

    it('requires strict lifecycle tags while tokenless observe and last-write-wins derive an authoritative CAS', async function () {
      mockStorageService.getMeta.resolves(lifecycleRecord());
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);

      setMode('strict');
      const strictMissing = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(),
        undefined,
        { username: 'user-1' },
        publicContext('delete')
      );
      expect(strictMissing.outcome).to.equal('not-saved');
      expect(strictMissing.problems[0].issues[0].code).to.equal('record-precondition-required');
      expect(mockStorageService.createTombstone.notCalled).to.equal(true);

      for (const mode of ['observe', 'last-write-wins'] as const) {
        mockStorageService.createTombstone.resetHistory();
        mockStorageService.removeActiveRecord.resetHistory();
        mockStorageService.updateTombstone.resetHistory();
        setMode(mode);
        const tokenless = await RecordsService.delete(
          'record-123',
          false,
          lifecycleRecord(),
          undefined,
          { username: 'user-1' },
          publicContext('delete')
        );
        expect(tokenless.outcome, mode).to.equal('saved');
        expect(mockStorageService.createTombstone.calledOnce, mode).to.equal(true);
        expect(mockStorageService.createTombstone.firstCall.args[3].precondition, mode).to.deep.equal({
          requireRevision: true,
          expectedRevision: 7,
        });
        expect(mockStorageService.removeActiveRecord.firstCall.args[2].precondition, mode).to.deep.equal({
          requireRevision: true,
          expectedRevision: 7,
        });
      }

      mockStorageService.createTombstone.resetHistory();
      setMode('last-write-wins');
      const staleExplicit = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(),
        undefined,
        { username: 'user-1' },
        publicContext('delete', 6)
      );
      expect(staleExplicit.outcome).to.equal('not-saved');
      expect(staleExplicit.problems[0].issues[0].code).to.equal('record-revision-stale');
      expect(mockStorageService.createTombstone.notCalled).to.equal(true);
    });

    it('allows exactly one winner in a delete/delete intent race', async function () {
      setMode('observe');
      mockStorageService.getMeta.resolves(lifecycleRecord());
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      let claimed = false;
      mockStorageService.createTombstone.callsFake(async (_brand: any, oid: string, tombstone: any) => {
        if (claimed) {
          return { oid, applicationState: 'not-applied', nonApplicationReason: 'lifecycle-conflict' };
        }
        claimed = true;
        return {
          success: true,
          oid,
          applicationState: 'applied',
          committedRevision: tombstone.revision,
          committedRecord: tombstone,
        };
      });

      const [first, second] = await Promise.all(
        [0, 1].map(() =>
          RecordsService.delete(
            'record-123',
            false,
            lifecycleRecord(),
            undefined,
            { username: 'user-1' },
            publicContext('delete', 7)
          )
        )
      );

      expect([first.outcome, second.outcome].sort()).to.deep.equal(['not-saved', 'saved']);
      const loser = [first, second].find(result => result.outcome === 'not-saved');
      expect(loser.problems[0].issues[0].code).to.equal('record-lifecycle-operation-conflict');
      expect(mockStorageService.removeActiveRecord.calledOnce).to.equal(true);
    });

    it('serializes incompatible restore/purge claims against the tombstone state and revision', async function () {
      setMode('observe');
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      const tombstone = {
        redboxOid: 'record-123',
        revision: 9,
        brandId: 'brand-1',
        lifecycleState: 'deleted',
        deletedRecordMetadata: lifecycleRecord(7),
      };
      mockStorageService.getTombstone.resolves(tombstone);
      let claimed = false;
      mockStorageService.updateTombstone.callsFake(async (_brand: any, oid: string, mutation: any) => {
        if (claimed) {
          return { oid, applicationState: 'not-applied', nonApplicationReason: 'lifecycle-conflict' };
        }
        claimed = true;
        return {
          success: true,
          oid,
          applicationState: 'applied',
          committedRevision: mutation.lifecycleOperation.targetRevision,
        };
      });

      const [restore, purge] = await Promise.all([
        RecordsService.restoreRecord(
          'record-123',
          { username: 'user-1' },
          { id: 'brand-1' },
          publicContext('restore', 9)
        ),
        RecordsService.destroyDeletedRecord(
          'record-123',
          { username: 'user-1' },
          { id: 'brand-1' },
          publicContext('purge', 9)
        ),
      ]);

      expect([restore.outcome, purge.outcome].sort()).to.deep.equal(['not-saved', 'saved']);
      expect(mockStorageService.createActiveRecordFromTombstone.calledOnce).to.equal(true);
      expect(mockDatastreamService.listDatastreams.notCalled).to.equal(true);
    });

    it('reloads and reauthorizes the winning state before projecting a lifecycle CAS loss', async function () {
      setMode('observe');
      const initial = lifecycleRecord(7);
      const accessLost = {
        ...lifecycleRecord(12),
        authorization: { edit: ['other-user'], view: ['other-user'], editRoles: [], viewRoles: [] },
      };
      mockStorageService.getMeta.onFirstCall().resolves(initial);
      mockStorageService.getMeta.onSecondCall().resolves(accessLost);
      mockStorageService.createTombstone.resolves({
        oid: 'record-123',
        applicationState: 'not-applied',
        nonApplicationReason: 'lifecycle-conflict',
      });
      const editAccess = sinon.stub(RecordsService, 'hasEditAccess');
      editAccess.onFirstCall().returns(true);
      editAccess.onSecondCall().returns(false);

      const result = await RecordsService.delete(
        'record-123',
        false,
        initial,
        undefined,
        { username: 'user-1' },
        publicContext('delete', 7)
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-validation-edit-unauthorized');
      expect(result.concurrency).to.equal(undefined);
      expect(result.metadata).to.equal(null);
      expect(mockStorageService.getMeta.calledTwice).to.equal(true);
      expect(mockStorageService.removeActiveRecord.notCalled).to.equal(true);
    });

    it('uses the final authoritative active reload for restore response metadata and indexing', async function () {
      setMode('observe');
      collaborators.RecordTypesService.get.returns(
        of({ name: 'rdmp', hooks: {}, searchable: true, concurrentModification: { mode: 'observe' } })
      );
      const tombstone = {
        redboxOid: 'record-123',
        revision: 9,
        brandId: 'brand-1',
        lifecycleState: 'deleted',
        deletedRecordMetadata: lifecycleRecord(7),
      };
      const finalActive = {
        ...lifecycleRecord(12),
        metadata: { title: 'Advanced immediately after restore' },
      };
      mockStorageService.getTombstone.resolves(tombstone);
      mockStorageService.getMeta.resolves(finalActive);
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      sinon.stub(RecordsService, 'hasViewAccess').returns(true);

      const result = await RecordsService.restoreRecord(
        'record-123',
        { username: 'user-1' },
        { id: 'brand-1' },
        publicContext('restore', 9)
      );

      expect(result.outcome).to.equal('saved');
      expect(result.concurrency?.revision).to.equal(12);
      expect(result.metadata).to.deep.equal(finalActive.metadata);
      expect(result.data).to.deep.equal(finalActive);
      expect(mockSearchService.index.calledOnceWithExactly('record-123', finalActive)).to.equal(true);
    });

    it('keeps missing, cross-brand, and access-denied lifecycle failures private', async function () {
      setMode('observe');
      const editAccess = sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      mockStorageService.getMeta.rejects(new Error('not found'));
      const missing = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(),
        undefined,
        { username: 'user-1' },
        publicContext('delete', 7)
      );

      mockStorageService.getMeta.resolves(lifecycleRecord(7, 'brand-2'));
      const crossBrand = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(7, 'brand-1'),
        undefined,
        { username: 'user-1' },
        publicContext('delete', 7)
      );

      mockStorageService.getMeta.resolves(lifecycleRecord());
      editAccess.returns(false);
      const denied = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(),
        undefined,
        { username: 'other-user' },
        publicContext('delete', 7)
      );

      const codes = [missing, crossBrand, denied].map(result => result.problems[0].issues[0].code);
      expect(new Set(codes).size).to.equal(1);
      for (const result of [missing, crossBrand, denied]) {
        expect(result.outcome).to.equal('not-saved');
        expect(result.concurrency).to.equal(undefined);
      }
      expect(mockStorageService.createTombstone.notCalled).to.equal(true);
    });

    it('retains an ambiguous delete for recovery and returns a typed unknown outcome', async function () {
      setMode('observe');
      mockStorageService.getMeta.resolves(lifecycleRecord());
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      mockStorageService.removeActiveRecord.rejects(new Error('connection reset after dispatch'));

      const result = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(),
        undefined,
        { username: 'user-1' },
        publicContext('delete', 7)
      );

      expect(result.outcome).to.equal('unknown');
      expect(result.problems[0].issues[0].code).to.equal('record-lifecycle-unknown');
      expect(mockStorageService.updateTombstone.calledOnce).to.equal(true);
      expect(mockStorageService.updateTombstone.firstCall.args[2].lifecycleState).to.equal('recovery-required');
      expect(mockStorageService.removeTombstone.notCalled).to.equal(true);
    });

    it('preserves fresh resolution linkage in durable intent but omits request identifiers from tombstone reads', async function () {
      setMode('observe');
      mockStorageService.getMeta.resolves(lifecycleRecord());
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      const requestId = '11111111-1111-4111-8111-111111111111';
      const conflictRequestId = '22222222-2222-4222-8222-222222222222';
      const context = createRecordSaveContext({
        requestId,
        routeFamily: 'api',
        operation: 'delete',
        concurrency: {
          entityTagSupplied: true,
          expectedRevision: 7,
          resolution: 'client-manually-resolved',
          resolutionOfRequestId: conflictRequestId,
        },
      });

      const result = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(),
        undefined,
        { username: 'user-1' },
        context
      );
      expect(result.outcome).to.equal('saved');
      const durableIntent = mockStorageService.createTombstone.firstCall.args[2];
      expect(durableIntent.lifecycleOperation).to.include({
        requestId,
        resolutionOfRequestId: conflictRequestId,
        resolution: 'client-manually-resolved',
      });
      expect(durableIntent.lifecycleOperation.operationId).to.be.a('string').and.not.equal(requestId);

      mockStorageService.getTombstone.resolves({
        ...durableIntent,
        lifecycleState: 'deleted',
        revision: 9,
      });
      const read = await RecordsService.getDeletedRecordMeta('record-123', { id: 'brand-1' });
      expect(read.lifecycle).to.deep.include({ kind: 'delete', attempts: 1 });
      expect(JSON.stringify(read.lifecycle)).not.to.include(requestId);
      expect(JSON.stringify(read.lifecycle)).not.to.include(conflictRequestId);
      expect(JSON.stringify(read.lifecycle)).not.to.include(durableIntent.lifecycleOperation.operationId);
    });

    it('fails closed before dispatch when lifecycle CAS is unsupported', async function () {
      setMode('last-write-wins');
      mockStorageService.getMeta.resolves(lifecycleRecord());
      mockStorageService.getCapabilities.returns({
        recordConcurrency: 2,
      });

      const result = await RecordsService.delete(
        'record-123',
        false,
        lifecycleRecord(),
        undefined,
        { username: 'user-1' },
        publicContext('delete')
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-concurrency-capability-unavailable');
      expect(mockStorageService.createTombstone.notCalled).to.equal(true);
    });

    it('recovers a completed restore idempotently without creating another active record', async function () {
      const operation = {
        operationId: '33333333-3333-4333-8333-333333333333',
        kind: 'restore',
        requestId: '44444444-4444-4444-8444-444444444444',
        sourceRevision: 9,
        targetRevision: 10,
        startedAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:00:01.000Z',
        attempts: 1,
        resolution: 'direct',
      };
      const tombstone = {
        redboxOid: 'record-123',
        revision: 10,
        brandId: 'brand-1',
        lifecycleState: 'restore-pending',
        lifecycleOperation: operation,
        deletedRecordMetadata: lifecycleRecord(7),
      };
      let present = true;
      mockStorageService.getTombstone.callsFake(async () => (present ? tombstone : null));
      mockStorageService.getMeta.resolves({
        ...lifecycleRecord(11),
        lifecycleOperationId: operation.operationId,
      });
      mockStorageService.removeTombstone.callsFake(async () => {
        present = false;
        return { success: true, oid: 'record-123', applicationState: 'applied' };
      });

      const first = await RecordsService.recoverLifecycleOperation(tombstone);
      const retry = await RecordsService.recoverLifecycleOperation(tombstone);

      expect(first).to.equal('completed');
      expect(retry).to.equal('cancelled');
      expect(mockStorageService.createActiveRecordFromTombstone.notCalled).to.equal(true);
      expect(mockStorageService.removeTombstone.calledOnce).to.equal(true);
    });

    it('never lets delete recovery remove an active record from a newer lineage', async function () {
      const operation = {
        operationId: '55555555-5555-4555-8555-555555555555',
        kind: 'delete',
        requestId: '66666666-6666-4666-8666-666666666666',
        sourceRevision: 7,
        targetRevision: 8,
        startedAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:00:01.000Z',
        attempts: 1,
        resolution: 'direct',
      };
      const tombstone = {
        redboxOid: 'record-123',
        revision: 8,
        brandId: 'brand-1',
        lifecycleState: 'delete-pending',
        lifecycleOperation: operation,
        deletedRecordMetadata: lifecycleRecord(7),
      };
      mockStorageService.getTombstone.resolves(tombstone);
      mockStorageService.getMeta.resolves(lifecycleRecord(9));

      const recovered = await RecordsService.recoverLifecycleOperation(tombstone);

      expect(recovered).to.equal('cancelled');
      expect(mockStorageService.removeActiveRecord.notCalled).to.equal(true);
      expect(mockStorageService.removeTombstone.calledOnce).to.equal(true);
      expect(mockStorageService.removeTombstone.firstCall.args[2].lifecycle).to.deep.equal({
        expectedState: 'delete-pending',
        operationId: operation.operationId,
      });
    });

    it('retains recovery without lifecycle mutations when incarnation identity is unsafe', async function () {
      const operation = {
        operationId: '77777777-7777-4777-8777-777777777777',
        kind: 'delete',
        requestId: '88888888-8888-4888-8888-888888888888',
        sourceRevision: 7,
        targetRevision: 8,
        startedAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:00:01.000Z',
        attempts: 1,
        resolution: 'direct',
      };
      const incarnationId = '99999999-9999-4999-8999-999999999999';
      const differentIncarnationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const baseTombstone = {
        redboxOid: 'record-123',
        revision: 8,
        incarnationId,
        brandId: 'brand-1',
        lifecycleState: 'delete-pending',
        lifecycleOperation: operation,
        deletedRecordMetadata: { ...lifecycleRecord(7), incarnationId },
      };

      const unsafeObservations = [
        { inputId: undefined, wrapperId: undefined, snapshotId: undefined, activeId: incarnationId },
        { inputId: incarnationId, wrapperId: incarnationId, snapshotId: incarnationId, activeId: undefined },
        {
          inputId: incarnationId,
          wrapperId: incarnationId,
          snapshotId: incarnationId,
          activeId: differentIncarnationId,
        },
        {
          inputId: differentIncarnationId,
          wrapperId: incarnationId,
          snapshotId: incarnationId,
          activeId: incarnationId,
        },
        {
          inputId: incarnationId,
          wrapperId: differentIncarnationId,
          snapshotId: incarnationId,
          activeId: incarnationId,
        },
        {
          inputId: incarnationId,
          wrapperId: incarnationId,
          snapshotId: differentIncarnationId,
          activeId: incarnationId,
        },
      ];

      for (const observation of unsafeObservations) {
        const input = { ...baseTombstone, incarnationId: observation.inputId };
        const reloaded = {
          ...baseTombstone,
          incarnationId: observation.wrapperId,
          deletedRecordMetadata: {
            ...baseTombstone.deletedRecordMetadata,
            incarnationId: observation.snapshotId,
          },
        };
        mockStorageService.getTombstone.resolves(structuredClone(reloaded));
        mockStorageService.getMeta.resolves({ ...lifecycleRecord(9), incarnationId: observation.activeId });
        mockStorageService.updateTombstone.resetHistory();

        const recovered = await RecordsService.recoverLifecycleOperation(input);

        expect(recovered).to.equal('retained');
        expect(mockStorageService.updateTombstone.calledOnce).to.equal(true);
        expect(mockStorageService.updateTombstone.firstCall.args[2]).to.deep.include({
          lifecycleState: 'recovery-required',
        });
        expect(mockStorageService.updateTombstone.firstCall.args[2].lifecycleOperation.errorCode).to.equal(
          'lifecycle-incarnation-inconsistent'
        );
        expect(mockStorageService.removeActiveRecord.notCalled).to.equal(true);
        expect(mockStorageService.removeTombstone.notCalled).to.equal(true);
        expect(mockStorageService.createActiveRecordFromTombstone.notCalled).to.equal(true);
      }
    });

    it('validates finalized-delete incarnation lineage before returning completed', async function () {
      const operation = {
        operationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        kind: 'delete',
        requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        sourceRevision: 7,
        targetRevision: 8,
        startedAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:00:01.000Z',
        attempts: 1,
        resolution: 'direct',
      };
      const incarnationId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const differentIncarnationId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      const finalized = {
        redboxOid: 'record-123',
        revision: 8,
        brandId: 'brand-1',
        lifecycleState: 'deleted',
        lifecycleOperation: operation,
        deletedRecordMetadata: lifecycleRecord(7),
      };

      for (const lineage of [
        { tombstoneId: undefined, activeId: incarnationId },
        { tombstoneId: incarnationId, activeId: undefined },
        { tombstoneId: incarnationId, activeId: differentIncarnationId },
      ]) {
        const tombstone = {
          ...finalized,
          incarnationId: lineage.tombstoneId,
          deletedRecordMetadata: { ...finalized.deletedRecordMetadata, incarnationId: lineage.tombstoneId },
        };
        mockStorageService.getTombstone.resolves(structuredClone(tombstone));
        mockStorageService.getMeta.resolves({ ...lifecycleRecord(9), incarnationId: lineage.activeId });
        mockStorageService.updateTombstone.resetHistory();

        const recovered = await RecordsService.recoverLifecycleOperation(tombstone);

        expect(recovered).to.equal('retained');
        expect(mockStorageService.updateTombstone.calledOnce).to.equal(true);
        expect(mockStorageService.updateTombstone.firstCall.args[2].lifecycleOperation.errorCode).to.equal(
          'lifecycle-incarnation-inconsistent'
        );
      }

      mockStorageService.getTombstone.resolves(structuredClone(finalized));
      mockStorageService.getMeta.resolves(null);
      mockStorageService.updateTombstone.resetHistory();

      expect(await RecordsService.recoverLifecycleOperation(finalized)).to.equal('completed');
      expect(mockStorageService.updateTombstone.notCalled).to.equal(true);
      expect(mockStorageService.removeActiveRecord.notCalled).to.equal(true);
      expect(mockStorageService.removeTombstone.notCalled).to.equal(true);
    });

    it('resumes an interruption after active removal but before tombstone finalization', async function () {
      setMode('observe');
      const active = lifecycleRecord(7);
      let tombstone: any;
      mockStorageService.getMeta.resolves(active);
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      mockStorageService.createTombstone.callsFake(async (_brand: any, oid: string, candidate: any) => {
        tombstone = structuredClone(candidate);
        return {
          success: true,
          oid,
          applicationState: 'applied',
          committedRevision: candidate.revision,
          committedRecord: candidate,
        };
      });
      mockStorageService.removeActiveRecord.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 7,
        removedRecord: active,
      });
      mockStorageService.updateTombstone.onFirstCall().resolves({
        oid: 'record-123',
        applicationState: 'unknown',
      });

      const interrupted = await RecordsService.delete(
        'record-123',
        false,
        active,
        undefined,
        { username: 'user-1' },
        publicContext('delete', 7)
      );
      expect(interrupted.outcome).to.equal('saved-with-warnings');

      mockStorageService.getTombstone.resolves(tombstone);
      mockStorageService.getMeta.resolves(null);
      mockStorageService.updateTombstone.onSecondCall().callsFake(async (_brand: any, oid: string, mutation: any) => {
        tombstone = {
          ...tombstone,
          ...mutation,
          revision: mutation.lifecycleOperation.targetRevision,
        };
        return {
          success: true,
          oid,
          applicationState: 'applied',
          committedRevision: tombstone.revision,
          committedRecord: tombstone,
        };
      });

      const recovered = await RecordsService.recoverLifecycleOperation(tombstone);
      expect(recovered).to.equal('completed');
      expect(tombstone.lifecycleState).to.equal('deleted');
      expect(tombstone.revision).to.equal(9);
      expect(mockStorageService.removeActiveRecord.calledOnce).to.equal(true);
    });

    it('removes a purge tombstone only after every physical datastream is confirmed absent', async function () {
      setMode('observe');
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      const tombstone = {
        redboxOid: 'record-123',
        revision: 9,
        brandId: 'brand-1',
        lifecycleState: 'deleted',
        deletedRecordMetadata: lifecycleRecord(7),
      };
      mockStorageService.getTombstone.resolves(tombstone);
      mockDatastreamService.listDatastreams.onFirstCall().resolves([{ fileId: 'one' }, { fileId: 'two' }]);
      mockDatastreamService.listDatastreams.onSecondCall().resolves([]);

      const result = await RecordsService.destroyDeletedRecord(
        'record-123',
        { username: 'user-1' },
        { id: 'brand-1' },
        publicContext('purge', 9)
      );

      expect(result.outcome).to.equal('saved');
      expect(mockDatastreamService.removeDatastream.callCount).to.equal(2);
      expect(mockStorageService.removeTombstone.calledOnce).to.equal(true);
      expect(mockStorageService.removeTombstone.firstCall.args[2].lifecycle.expectedState).to.equal('purge-pending');
      expect(result.concurrency.revision).to.equal(undefined);
      expect(result.concurrency.entityTag).to.equal(undefined);
    });

    it('retains recoverable purge state for incomplete and unknown physical outcomes', async function () {
      setMode('observe');
      sinon.stub(RecordsService, 'hasEditAccess').returns(true);
      const baseTombstone = {
        redboxOid: 'record-123',
        revision: 9,
        brandId: 'brand-1',
        lifecycleState: 'deleted',
        deletedRecordMetadata: lifecycleRecord(7),
      };

      for (const physical of ['incomplete', 'unknown'] as const) {
        mockStorageService.getTombstone.resolves(structuredClone(baseTombstone));
        mockStorageService.updateTombstone.resetHistory();
        mockStorageService.removeTombstone.resetHistory();
        mockDatastreamService.listDatastreams.reset();
        mockDatastreamService.removeDatastream.reset();
        mockDatastreamService.removeDatastream.resolves({ success: true });
        if (physical === 'incomplete') {
          mockDatastreamService.listDatastreams.onFirstCall().resolves([{ fileId: 'remaining' }]);
          mockDatastreamService.listDatastreams.onSecondCall().resolves([{ fileId: 'remaining' }]);
        } else {
          mockDatastreamService.listDatastreams.rejects(new Error('observation unavailable'));
        }

        const result = await RecordsService.destroyDeletedRecord(
          'record-123',
          { username: 'user-1' },
          { id: 'brand-1' },
          publicContext('purge', 9)
        );

        expect(result.outcome, physical).to.equal('saved-with-warnings');
        expect(mockStorageService.removeTombstone.notCalled, physical).to.equal(true);
        expect(mockStorageService.updateTombstone.calledTwice, physical).to.equal(true);
        expect(mockStorageService.updateTombstone.secondCall.args[2]).to.deep.include({
          lifecycleState: 'recovery-required',
        });
        expect(mockStorageService.updateTombstone.secondCall.args[2].lifecycleOperation.errorCode).to.equal(
          physical === 'unknown' ? 'physical-purge-unknown' : 'physical-purge-incomplete'
        );
      }
    });
  });

  describe('triggerPreSaveTriggers', function () {
    it('should handle undefined triggers', async function () {
      const recordType = { hooks: {} };
      const record = { metadata: { title: 'Test' } };

      const result = await RecordsService.triggerPreSaveTriggers('oid-1', record, recordType, 'onCreate', {});

      expect(result).to.deep.equal(record);
    });

    it('reuses the callable resolved during hook configuration validation', async function () {
      collaborators.hookExpressionEvaluations = 0;
      const recordType = {
        hooks: {
          onUpdate: {
            pre: [
              {
                function: 'test.reuse',
              },
            ],
          },
        },
      };
      try {
        (RecordsService as any).validateHookConfiguration(recordType, ['onUpdate']);
        await RecordsService.triggerPreSaveTriggers('record-123', { metadata: {} }, recordType, 'onUpdate', {});
        expect(collaborators.hookExpressionEvaluations).to.equal(1);
      } finally {
        delete collaborators.hookExpressionEvaluations;
      }
    });
  });

  describe('triggerPostSaveSyncTriggers', function () {
    it('retains whitelisted legacy fields mutated on the isolated hook response', async function () {
      const record = { metadata: { title: 'Test' }, callerOwned: true };
      const originalRecord = structuredClone(record);
      const recordType = {
        hooks: {
          onCreate: {
            postSync: [
              {
                function: defineHook((_oid, hookRecord, _options, _user, response) => {
                response.workspaceOid = 'workspace-1';
                response.workspaceData = { linked: true };
                response.oid = 'tampered';
                return { ...hookRecord, hookOnly: true };
              }),
              },
            ],
          },
        },
      };

      const result = await RecordsService.triggerPostSaveSyncTriggers(
        'record-123',
        record,
        recordType,
        'onCreate',
        {},
        { oid: 'record-123', success: true }
      );

      expect(result.workspaceOid).to.equal('workspace-1');
      expect(result.workspaceData).to.deep.equal({ linked: true });
      expect(result.oid).to.equal('record-123');
      expect(record).to.deep.equal(originalRecord);
    });

    it('preserves standalone transition pre/postSync/post ordering and response projection', async function () {
      const events: string[] = [];
      collaborators.__effectTransitionEvents = events;
      const recordType = {
        hooks: {
          onTransitionWorkflow: {
            pre: [
              { function: defineHook((_oid, record) => { collaborators.__effectTransitionEvents.push("pre"); return record; }) },
            ],
            postSync: [
              {
                function: defineHook((_oid, record) => { collaborators.__effectTransitionEvents.push("postSync"); return record; }),
              },
            ],
            post: [{ function: defineHook(() => { collaborators.__effectTransitionEvents.push("post"); }) }],
          },
        },
      };

      try {
        const transitioned = await RecordsService.triggerPreSaveTransitionWorkflowTriggers(
          'record-123',
          { metadata: {} },
          recordType,
          { name: 'published' },
          { username: 'user-1' }
        );
        const response = await RecordsService.triggerPostSaveTransitionWorkflowTriggers(
          'record-123',
          transitioned,
          recordType,
          { name: 'published' },
          { username: 'user-1' },
          { oid: 'record-123', success: true }
        );
        await new Promise(resolve => setImmediate(resolve));

        expect(response.oid).to.equal('record-123');
        expect(events).to.deep.equal(['pre', 'postSync', 'post']);
      } finally {
        delete collaborators.__effectTransitionEvents;
      }
    });

    it('dispatches standalone transition post hooks after a postSync soft-failure response', async function () {
      const events: string[] = [];
      collaborators.__softTransitionEvents = events;
      const recordType = {
        hooks: {
          onTransitionWorkflow: {
            postSync: [
              {
                options: { returnType: 'response' },
                function:
                  defineHook(() => { collaborators.__softTransitionEvents.push("postSync"); return { success: false, message: "soft failure" }; }),
              },
            ],
            post: [{ function: defineHook(() => { collaborators.__softTransitionEvents.push("post"); }) }],
          },
        },
      };

      try {
        const response = await RecordsService.triggerPostSaveTransitionWorkflowTriggers(
          'record-123',
          { metadata: {} },
          recordType,
          { name: 'published' },
          { username: 'user-1' },
          { oid: 'record-123', success: true }
        );
        await new Promise(resolve => setImmediate(resolve));

        expect(response.success).to.equal(false);
        expect(events).to.deep.equal(['postSync', 'post']);
      } finally {
        delete collaborators.__softTransitionEvents;
      }
    });
  });

  describe('updateMeta save pipeline', function () {
    it('derives and executes attachment additions from replacement metadata', async function () {
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
        rebindOid: sinon.stub().resolves(),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
      });
      mockStorageService.getMeta.resolves({
        redboxOid: 'record-123',
        metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
        metadata: { attachments: [] },
      });
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      collaborators.RecordTypesService.get.returns(of({ name: 'rdmp', hooks: {}, searchable: false }));

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        {
          metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
          metadata: { attachments: [] },
          authorization: {},
        },
        { username: 'user-1' },
        true,
        true,
        {},
        {
          metadata: { attachments: [{ attachmentId: 'attachment-1', fileId: 'file-1', pending: true }] },
          mode: 'replace',
        }
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(journal.prepareMutations.calledOnce).to.equal(true);
      expect(mockDatastreamService.addDatastream.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.callCount).to.equal(2);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata.attachments[0].pending).to.equal(true);
      expect(mockStorageService.updateMeta.secondCall.args[2].metadata.attachments[0].pending).to.equal(false);
    });

    it('keeps add and delete journal identities separate for attachment replacements', async function () {
      const preparedRows: any[] = [];
      const journal = {
        prepareMutations: sinon.stub().callsFake(async (rows: any[]) => preparedRows.push(...rows)),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
        rebindOid: sinon.stub().resolves(),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
      });
      mockStorageService.getMeta.resolves({
        redboxOid: 'record-123',
        metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
        metadata: { attachments: [{ attachmentId: 'attachment-1', fileId: 'old-file', pending: false }] },
      });
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      collaborators.RecordTypesService.get.returns(of({ name: 'rdmp', hooks: {}, searchable: false }));

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        {
          metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
          metadata: { attachments: [{ attachmentId: 'attachment-1', fileId: 'old-file' }] },
          authorization: {},
        },
        { username: 'user-1' },
        true,
        true,
        {},
        {
          metadata: { attachments: [{ attachmentId: 'attachment-1', fileId: 'new-file' }] },
          mode: 'replace',
        }
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(preparedRows).to.have.length(2);
      expect(preparedRows.map(row => row.operation)).to.deep.equal(['add', 'delete']);
      expect(preparedRows.map(row => row.fileId)).to.deep.equal(['new-file', 'old-file']);
      expect(preparedRows[0].storageKey).to.not.equal(preparedRows[1].storageKey);
      expect(journal.markMutation.callCount).to.equal(4);
      expect(journal.markMutation.getCall(0).args[4]).to.equal('new-file');
      expect(journal.markMutation.getCall(2).args[4]).to.equal('old-file');
      expect(mockDatastreamService.addDatastream.calledOnce).to.equal(true);
      expect(mockDatastreamService.removeDatastream.calledOnce).to.equal(true);
    });

    it('reconciles attachments against the independently loaded storage snapshot', async function () {
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
        rebindOid: sinon.stub().resolves(),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
      });
      const replacement = { attachmentId: 'attachment-1', fileId: 'new-file', pending: true };
      mockStorageService.getMeta.resolves({
        redboxOid: 'record-123',
        metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
        metadata: {
          attachments: [{ attachmentId: 'attachment-1', fileId: 'old-file', pending: false }],
        },
      });
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      collaborators.RecordTypesService.get.returns(of({ name: 'rdmp', hooks: {}, searchable: false }));

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        {
          redboxOid: 'record-123',
          metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
          // Deliberately stale caller "original": it already contains the
          // replacement and therefore cannot be attachment authority.
          metadata: { attachments: [replacement] },
          authorization: {},
        },
        { username: 'user-1' },
        false,
        false,
        {},
        { metadata: { attachments: [replacement] }, mode: 'replace' }
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(mockDatastreamService.removeDatastream.calledOnce).to.equal(true);
      expect(mockDatastreamService.addDatastream.calledOnce).to.equal(true);
      expect(journal.prepareMutations.firstCall.args[0].map((item: any) => item.operation).sort()).to.deep.equal([
        'delete',
        'finalize',
      ]);
    });
  });

  describe('record concurrency save pipeline', function () {
    const requestId = '11111111-1111-4111-8111-111111111111';
    const resolutionOfRequestId = '22222222-2222-4222-8222-222222222222';
    const record = (revision = 4, title = 'Original', canEdit = true) => ({
      redboxOid: 'record-123',
      revision,
      metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
      metadata: { title },
      workflow: { stage: 'draft' },
      authorization: {
        edit: canEdit ? ['user-1'] : [],
        view: [],
        editRoles: [],
        viewRoles: [],
      },
    });
    const allowValidation = () => ({
      status: 'resolved',
      shouldBlock: false,
      mode: 'shadow',
      formName: 'default-form',
      effectiveGroups: [],
      resolved: {},
      blockingErrors: [],
      advisoryErrors: [],
      advisoryGroups: [],
      diagnostics: [],
    });
    const installMode = (mode: 'strict' | 'observe' | 'last-write-wins', hooks: Record<string, unknown> = {}) => {
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks,
          searchable: false,
          concurrentModification: { mode },
        })
      );
    };
    const update = (
      candidate: any,
      concurrency: Record<string, unknown>,
      triggerPostSaveTriggers = false,
      saveRequestId = requestId
    ) =>
      RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        candidate,
        { username: 'user-1' },
        false,
        triggerPostSaveTriggers,
        {},
        undefined,
        createRecordSaveContext({
          requestId: saveRequestId,
          routeFamily: 'browser',
          operation: 'update',
          concurrency: { entityTagSupplied: false, ...concurrency },
        })
      );

    it('preserves retained references during in-place workflow normalization', function () {
      for (const enriched of [false, true]) {
        const candidate = {
          ...record(),
          ...(enriched ? { relatedMetadata: {} } : {}),
        };
        const metadata = candidate.metadata;
        const metaMetadata = candidate.metaMetadata;
        const authorization = candidate.authorization;
        const workflow = candidate.workflow;
        const nextWorkflow = { stage: 'published' };
        RecordsService.transitionWorkflowStepMetadata(candidate, {
          config: { form: 'published-form', workflow: nextWorkflow, authorization: {} },
        });
        expect(candidate.metadata).to.equal(metadata);
        expect(candidate.metaMetadata).to.equal(metaMetadata);
        expect(metaMetadata.form).to.equal('published-form');
        metadata.title = 'Written through retained metadata';
        expect(candidate.metadata.title).to.equal('Written through retained metadata');
        expect(candidate.authorization).to.equal(authorization);
        expect((candidate as any).previousWorkflow).to.equal(workflow);
        expect(candidate.workflow).to.equal(nextWorkflow);
        expect(candidate).not.to.have.property('relatedMetadata');
      }
    });

    it('excludes runtime enrichment from incidental index and queued audit snapshots', async function () {
      const candidate = {
        ...record(),
        metadata: { title: 'Local', relatedMetadata: { local: true } },
        relatedMetadata: { activities: { status: 'empty', records: [], issues: [] } },
      };
      domain.config.record.auditing.enabled = true;
      mockStorageService.setRecordFields = sinon.stub().resolves({ updated: true });
      mockStorageService.getMeta.resolves(candidate);
      await RecordsService.setRecordFields('record-123', { 'metadata.title': 'Local' }, 4, ['metadata.title'], {});
      const indexed = mockSearchService.index.firstCall.args[1];
      // Audits persist directly; the queue is used only for failure recovery.
      const audited = mockStorageService.createRecordAudit.firstCall.args[0].record;
      for (const snapshot of [indexed, audited]) {
        expect(snapshot).not.to.have.property('relatedMetadata');
        expect(snapshot.metadata.relatedMetadata).to.deep.equal({ local: true });
        snapshot.metadata.title = 'Detached';
      }
      expect(candidate.metadata.title).to.equal('Local');
      expect(candidate).to.have.property('relatedMetadata');
    });

    it('excludes runtime enrichment from canonical and storage snapshots during a real local save', async function () {
      installMode('observe');
      const candidate = {
        ...record(4, 'Local edit'),
        relatedMetadata: { activities: { status: 'empty', records: [], issues: [] } },
      };
      const committed = { ...candidate, revision: 5 };
      mockStorageService.getMeta.onFirstCall().resolves(record());
      mockStorageService.getMeta.onSecondCall().resolves(committed);
      mockStorageService.updateMeta.resolves({
        success: true, oid: 'record-123', applicationState: 'applied',
        committedRevision: 5, committedRecord: committed,
      });
      const result = await update(candidate, {});
      expect(result.outcome).to.equal('saved');
      expect(mockStorageService.updateMeta.firstCall.args[2]).not.to.have.property('relatedMetadata');
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata.title).to.equal('Local edit');
      expect(candidate).to.have.property('relatedMetadata');
      const normalized = (RecordsService as any).cloneValidationCandidate(candidate);
      expect(normalized).not.to.have.property('relatedMetadata');
      normalized.metadata.title = 'Detached';
      expect(candidate.metadata.title).to.equal('Local edit');
    });

    it('enforces strict missing while observe and last-write-wins accept tokenless writes', async function () {
      const validator = collaborators.RecordValidationService.resolve as sinon.SinonStub;

      installMode('strict');
      mockStorageService.getMeta.resolves(record());
      const strictResult = await update(record(4, 'Strict edit'), {});
      expect(strictResult.outcome).to.equal('not-saved');
      expect(strictResult.problems[0].issues[0].code).to.equal('record-precondition-required');
      expect(strictResult.concurrency).to.include({ mode: 'strict', currentRevision: 4 });
      expect(validator.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);

      for (const mode of ['observe', 'last-write-wins'] as const) {
        validator.resetHistory();
        mockStorageService.getMeta.reset();
        mockStorageService.updateMeta.reset();
        installMode(mode);
        mockStorageService.getMeta.onFirstCall().resolves(record());
        mockStorageService.getMeta.onSecondCall().resolves(record(5, `${mode} edit`));
        mockStorageService.updateMeta.resolves({
          success: true,
          oid: 'record-123',
          applicationState: 'applied',
          committedRevision: 5,
          committedRecord: record(5, `${mode} edit`),
        });

        const result = await update(record(4, `${mode} edit`), {});
        expect(result.outcome, mode).to.equal('saved');
        expect(result.concurrency, mode).to.include({ mode, revision: 5, currentRevision: 5 });
        expect(mockStorageService.updateMeta.firstCall.args[4]).to.deep.include({
          precondition: { requireRevision: false },
          requestId,
          resolution: 'direct',
        });
      }
    });

    it('rejects a tokenless draft edit racing publication when only save guards are configured', async function () {
      installMode('last-write-wins');
      collaborators.RecordTypesService.get.returns(of({
        name: 'rdmp',
        workflowGuards: { saves: { published: { roles: ['Publisher'] } } },
      }));
      mockStorageService.getMeta.onFirstCall().resolves(record(4));
      mockStorageService.getMeta.onSecondCall().resolves({ ...record(5), workflow: { stage: 'published' } });
      mockStorageService.updateMeta.resolves({
        success: false,
        applicationState: 'not-applied',
        nonApplicationReason: 'stale-revision',
      });

      const result = await update(record(4, 'Draft edit'), {});

      expect(mockStorageService.updateMeta.firstCall.args[4].precondition).to.deep.equal({
        requireRevision: true,
        expectedRevision: 4,
      });
      expect(result.wasPersisted()).to.equal(false);
      expect(result.problems[0].issues[0].code).to.equal('record-revision-stale');
      expect(result.concurrency.currentRevision).to.equal(5);
    });

    it('orders authorization before revision disclosure and all candidate work', async function () {
      installMode('strict');
      mockStorageService.getMeta.resolves(record(9, 'Private', false));
      const journal = {
        findUnresolvedByOid: sinon.stub(),
        prepareMutations: sinon.stub(),
        markMutation: sinon.stub(),
      };
      domain.services.attachmentmetadataservice = journal;

      const result = await update(record(3, 'Unauthorized', false), { expectedRevision: 3 });

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].kind).to.equal('authorization');
      expect(result.concurrency).to.equal(undefined);
      expect(JSON.stringify(result)).not.to.contain('Private');
      expect(collaborators.RecordTypesService.get.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(journal.findUnresolvedByOid.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('rejects stale revisions and form drift before validation or attachment planning', async function () {
      const journal = {
        findUnresolvedByOid: sinon.stub(),
        prepareMutations: sinon.stub(),
        markMutation: sinon.stub(),
      };
      domain.services.attachmentmetadataservice = journal;
      installMode('strict');
      mockStorageService.getMeta.resolves(record());
      mockDatastreamService.addDatastream = sinon.stub().resolves();

      const staleCandidate = {
        ...record(4, 'Stale'),
        redboxOid: 'different-record',
        metadata: {
          attachments: [{ attachmentId: 'attachment-1', fileId: 'staged-1', pending: true }],
        },
      };
      const issuedFingerprint = await RecordsService.getRecordFormFingerprint(record(), { name: 'rdmp' });
      const stale = await update(staleCandidate, {
        expectedRevision: 3,
        formFingerprint: issuedFingerprint!,
      });
      expect(stale.oid).to.equal('record-123');
      expect(stale.problems[0].issues[0].code).to.equal('record-revision-stale');
      expect(stale.concurrency).to.include({ expectedRevision: 3, currentRevision: 4 });
      expect(stale.concurrency?.formFingerprint).to.equal(issuedFingerprint);

      const fingerprint = await update(record(4, 'Form drift'), {
        expectedRevision: 4,
        formFingerprint: `sha256:${'0'.repeat(64)}`,
      });
      expect(fingerprint.problems[0].issues[0].code).to.equal('form-definition-changed');
      expect(fingerprint.concurrency?.formFingerprint).to.match(/^sha256:[0-9a-f]{64}$/);
      expect(fingerprint.concurrency?.formFingerprint).not.to.equal(`sha256:${'0'.repeat(64)}`);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(journal.findUnresolvedByOid.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(mockDatastreamService.addDatastream.notCalled).to.equal(true);
      expect(JSON.stringify(fingerprint)).not.to.contain('attachmentFields');
    });

    it('accepts the fingerprint a generated form issued and resolves the form authoritatively', async function () {
      installMode('strict');
      const stored = record();
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 5,
        committedRecord: record(5, 'Fingerprinted edit'),
      });
      const recordType = { name: 'rdmp', hooks: {}, searchable: false, concurrentModification: { mode: 'strict' } };

      // What the browser form route now emits for this record.
      const deliveredForm = {
        id: 'default-form-id',
        name: 'default-form',
        branding: 'brand-1',
        configuration: { componentDefinitions: [] },
      };
      collaborators.FormsService.getFormByName.returns(of(deliveredForm));
      const issued = await RecordsService.getRecordFormFingerprint(stored, recordType, deliveredForm);
      expect(issued).to.match(/^sha256:[0-9a-f]{64}$/);

      // Save recomputation resolves the same authoritative form identity and
      // contract again, producing exactly the value issued at delivery.
      collaborators.FormsService.getFormByName.resetHistory();
      const result = await update(record(4, 'Fingerprinted edit'), {
        expectedRevision: 4,
        formFingerprint: issued,
      });

      expect(result.outcome).to.equal('saved');
      expect(result.concurrency?.formFingerprint).to.equal(issued);
      expect(collaborators.FormsService.getFormByName.getCall(0).args.slice(0, 3)).to.deep.equal([
        'default-form',
        true,
        'brand-1',
      ]);
    });

    describe('route-authorised finalise saves', () => {
      let stored: ReturnType<typeof record> & { metadata: { primaryActivity?: string } };
      let sourceForm: any;
      let recordType: any;
      let steps: Array<{ name: string; hidden?: boolean; config: any }>;
      type MutableGrant = { -readonly [K in keyof import('../../src/RecordRouteForm').RecordRouteForm]: import('../../src/RecordRouteForm').RecordRouteForm[K] };
      let grant: MutableGrant;
      let issued: string;
      let writes: any[];

      beforeEach(async () => {
        installMode('strict');
        stored = record();
        sourceForm = {
          id: 'transition-id',
          name: 'rdmp-transition',
          branding: 'brand-1',
          configuration: { type: 'rdmp', componentDefinitions: [] },
        };
        recordType = {
          id: 'rt-1',
          name: 'rdmp',
          hooks: {},
          searchable: false,
          concurrentModification: { mode: 'strict' },
        };
        steps = [
          { name: 'draft', config: { form: 'default-form', workflow: { stage: 'draft' } } },
          {
            name: 'transition-finalised',
            hidden: true,
            config: { form: sourceForm.name, workflow: { stage: 'transition-finalised' } },
          },
          {
            name: 'finalised',
            config: {
              form: 'rdmp-finalised',
              workflow: { stage: 'finalised' },
              authorization: { viewRoles: [], editRoles: [] },
            },
          },
        ];
        collaborators.RecordTypesService.get.returns(of(recordType));
        collaborators.WorkflowStepsService.get.callsFake((_type: unknown, name: string) => of(steps.find(step => step.name === name)));
        collaborators.WorkflowStepsService.getAllForRecordType.returns(of(steps.filter(step => !step.hidden)));
        collaborators.WorkflowStepsService.getAllForRecordTypeIncludingHidden = sinon
          .stub()
          .callsFake(() => of(steps));
        collaborators.FormsService.getFormByName.callsFake((name: string) =>
          of(
            name === sourceForm.name
              ? sourceForm
              : {
                  name,
                  branding: 'brand-1',
                  configuration: { type: 'rdmp', componentDefinitions: [] },
                }
          )
        );
        mockStorageService.getMeta.callsFake(async () => _.cloneDeep(stored));
        writes = [];
        mockStorageService.updateMeta.callsFake(async (_brand: any, oid: string, candidate: any, _user: any, options: any) => {
          expect(options.precondition).to.deep.equal({ requireRevision: true, expectedRevision: stored.revision });
          stored = { ..._.cloneDeep(candidate), redboxOid: oid, revision: stored.revision + 1 };
          writes.push(_.cloneDeep(stored));
          return {
            success: true,
            oid,
            applicationState: 'applied',
            committedRevision: stored.revision,
            committedRecord: _.cloneDeep(stored),
          };
        });
        issued = routeFormFingerprint(
          (await RecordsService.getRecordFormFingerprint(
            { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
            recordType,
            sourceForm
          ))!
        );
        grant = {
          oid: stored.redboxOid,
          brandId: 'brand-1',
          username: 'user-1',
          recordType: 'rdmp',
          storedForm: 'default-form',
          stage: 'draft',
          formName: sourceForm.name,
          fingerprint: issued,
        };
      });

      const save = (
        revision = 4,
        fingerprint = issued,
        routeForm: MutableGrant | null = grant,
        routeFamily: RecordSaveContext['routeFamily'] = 'browser',
        targetStep = 'finalised',
        metadata: Record<string, unknown> = { title: 'Finalised title' },
        options: { recordToSave?: ReturnType<typeof record>; saveRequestId?: string } = {}
      ) =>
        RecordsService.updateMeta(
          { id: 'brand-1' },
          options.recordToSave?.redboxOid ?? stored.redboxOid,
          _.cloneDeep(options.recordToSave ?? stored),
          { username: 'user-1', roles: [] },
          true,
          false,
          steps.find(step => step.name === targetStep),
          { metadata, mode: 'replace' },
          createRecordSaveContext({
            requestId: options.saveRequestId,
            routeFamily,
            operation: 'transition',
            targetStep,
            routeForm: routeForm ?? undefined,
            concurrency: { entityTagSupplied: true, expectedRevision: revision, formFingerprint: fingerprint },
          })
        );

      it('applies the destination form write policy when transitioning to a historical stage', async () => {
        recordType.definitionSettings = { enforceFormWritePolicy: true };
        // The destination stage still resolves from storage but is gone from configuration.
        (domain.config as any).workflow = { rdmp: { draft: { config: { form: 'default-form' } } } };
        collaborators.FormsService.getFormByName.callsFake((name: string) => of(name === sourceForm.name ? sourceForm : {
          name, branding: 'brand-1', configuration: { type: 'rdmp', componentDefinitions: [],
            ...(name === 'rdmp-finalised' ? { metadataWritePolicy: { scratch: { transient: true } } } : {}) },
        }));
        try {
          const result = await save(4, issued, grant, 'browser', 'finalised', { title: 'Finalised title', scratch: 'view state' });
          expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
          expect(writes).to.have.length(1);
          expect(writes[0].workflow.stage).to.equal('finalised');
          expect(writes[0].metadata).to.not.have.property('scratch');
          expect(writes[0].metadata.title).to.equal('Finalised title');
        } finally {
          delete (domain.config as any).workflow;
        }
      });

      for (const source of ['route', 'stored']) {
        for (const compatible of [false, true]) {
          it(`enforces ${source} display declarations on alternate-form transitions with ${compatible ? 'compatible' : 'incompatible'} destinations`, async () => {
            recordType.relatedTo = [{ id: 'activity', recordType: 'activity',
              localField: 'metadata.primaryActivity', foreignField: 'redboxOid',
              resolution: { metadataFields: ['/title'] } }];
            const definitions = [
              { name: 'title', relatedDisplay: { relationId: 'activity' }, component: { class: 'SimpleInputComponent' } },
              { name: 'source', component: { class: 'RelatedObjectDataComponent', config: { relationId: 'activity' } } },
            ];
            sourceForm.configuration.componentDefinitions = source === 'route' ? definitions : [];
            collaborators.FormsService.getFormByName.callsFake((name: string) => of(name === sourceForm.name ? sourceForm : {
              name, branding: 'brand-1', configuration: { type: 'rdmp', componentDefinitions:
                (name === 'default-form' && source === 'stored') || (name === 'rdmp-finalised' && compatible)
                  ? definitions : [] },
            }));
            stored.metadata.primaryActivity = 'source-id';
            issued = routeFormFingerprint((await RecordsService.getRecordFormFingerprint(
              { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } }, recordType, sourceForm
            ))!);
            grant.fingerprint = issued;

            const result = await save(4, issued, grant, 'browser', 'finalised', {
              title: 'Finalised title', primaryActivity: 'source-id',
            });

            expect(result.outcome).to.equal('not-saved');
            expect(JSON.stringify(result)).to.contain(compatible
              ? 'related-display-field-not-writable' : 'related-display-contract-invalid');
            expect(writes).to.deep.equal([]);
          });
        }
      }

      it('saves the allowed transition form directly to finalised and permits a later strict normal edit', async () => {
        const result = await save();
        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(stored.workflow.stage).to.equal('finalised');
        expect(stored.metaMetadata.form).to.equal('rdmp-finalised');
        expect(stored.metadata.title).to.equal('Finalised title');
        expect(stored.revision).to.equal(5);
        const fingerprint = result.concurrency?.formFingerprint;
        expect(fingerprint).not.to.equal(issued);
        expect(fingerprint).to.equal(await RecordsService.getRecordFormFingerprint(stored, recordType));
        const normal = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          _.cloneDeep(stored),
          { username: 'user-1' },
          false,
          false,
          {},
          { metadata: { title: 'Later edit' }, mode: 'merge' },
          createRecordSaveContext({
            routeFamily: 'browser',
            operation: 'update',
            concurrency: { expectedRevision: 5, formFingerprint: fingerprint },
          })
        );
        expect(normal.outcome, JSON.stringify(normal)).to.equal('saved');
        expect(stored.metaMetadata.form).to.equal('rdmp-finalised');
      });

      describe('transitions between stages with the same form', () => {
        beforeEach(async () => {
          steps[2].config.form = stored.metaMetadata.form;
          issued = await RecordsService.getRecordFormFingerprint(stored, recordType);
        });

        for (const scenario of ['lookup throws', 'lookup returns undefined', 'lookup returns the source fingerprint']) {
          it(`requires reload for a committed stage transition when the destination ${scenario}`, async () => {
            const fingerprintLookup = sinon.stub(RecordsService, 'getRecordFormFingerprint').callThrough();
            const destination = fingerprintLookup.withArgs(sinon.match({ workflow: { stage: 'finalised' } }));
            if (scenario === 'lookup throws') {
              destination.rejects(new Error('committed form unavailable'));
            } else {
              destination.resolves(scenario === 'lookup returns undefined' ? undefined : issued);
            }

            const result = await save(4, issued, null);

            expect(result.outcome, JSON.stringify(result)).to.equal('saved');
            expect(result.wasPersisted()).to.equal(true);
            expect(result.concurrency).to.include({
              revision: 5,
              entityTag: formatRecordEntityTag(stored.redboxOid, 5),
              formReloadRequired: true,
            });
            expect(result.concurrency).not.to.have.property('formFingerprint');
            expect(destination.calledOnce).to.equal(true);
            expect(writes).to.have.length(1);
            expect(stored.workflow.stage).to.equal('finalised');
            expect(stored.metaMetadata.form).to.equal('default-form');
          });
        }

        it('requires reload when the committed snapshot is unavailable and only the source fingerprint is known', async () => {
          mockStorageService.getMeta.callsFake(async () => {
            if (writes.length > 0) throw new Error('committed snapshot unavailable');
            return _.cloneDeep(stored);
          });

          const result = await save(4, issued, null);

          expect(result.outcome, JSON.stringify(result)).to.equal('saved-with-warnings');
          expect(result.wasPersisted()).to.equal(true);
          expect(result.problems[0].issues[0].code).to.equal('record-post-commit-reconciliation-deferred');
          expect(result.concurrency).to.include({
            revision: 5,
            entityTag: formatRecordEntityTag(stored.redboxOid, 5),
            formReloadRequired: true,
          });
          expect(result.concurrency).not.to.have.property('formFingerprint');
          expect(writes).to.have.length(1);
          expect(stored.workflow.stage).to.equal('finalised');
        });

        it('keeps form contracts separate for interleaved saves sharing a request id', async () => {
          const second = { ...record(8), redboxOid: 'record-456', workflow: { stage: 'finalised' } };
          const secondIssued = await RecordsService.getRecordFormFingerprint(second, recordType);
          expect(secondIssued).not.to.equal(issued);

          const records = new Map<string, ReturnType<typeof record>>([
            [stored.redboxOid, stored],
            [second.redboxOid, second],
          ]);
          mockStorageService.getMeta.callsFake(async (oid: string) => _.cloneDeep(records.get(oid)));
          const firstWriteReached = Promise.withResolvers<void>();
          const releaseFirstWrite = Promise.withResolvers<void>();
          mockStorageService.updateMeta.callsFake(async (_brand: any, oid: string, candidate: any, _user: any, options: any) => {
            if (oid === stored.redboxOid) {
              firstWriteReached.resolve();
              await releaseFirstWrite.promise;
            }
            const current = records.get(oid);
            assert(current);
            expect(options.precondition.expectedRevision).to.equal(current.revision);
            const committed = { ..._.cloneDeep(candidate), redboxOid: oid, revision: current.revision + 1 };
            records.set(oid, committed);
            return {
              success: true,
              oid,
              applicationState: 'applied',
              committedRevision: committed.revision,
              committedRecord: _.cloneDeep(committed),
            };
          });

          const firstSave = save(4, issued, null, 'browser', 'finalised', { title: 'First' }, {
            recordToSave: stored,
            saveRequestId: requestId,
          });
          let secondResult;
          try {
            await Promise.race([
              firstWriteReached.promise,
              firstSave.then((result: { outcome: string }) => assert.fail(`First save completed before the write barrier: ${result.outcome}`)),
            ]);
            secondResult = await save(8, secondIssued, null, 'browser', 'draft', { title: 'Second' }, {
              recordToSave: second,
              saveRequestId: requestId,
            });
          } finally {
            releaseFirstWrite.resolve();
          }
          const firstResult = await firstSave;

          expect(firstResult.outcome, JSON.stringify(firstResult)).to.equal('saved');
          expect(secondResult.outcome, JSON.stringify(secondResult)).to.equal('saved');
          expect(firstResult.requestId).to.equal(requestId);
          expect(secondResult.requestId).to.equal(requestId);
          expect(firstResult.concurrency).to.include({ revision: 5, formFingerprint: secondIssued });
          expect(secondResult.concurrency).to.include({ revision: 9, formFingerprint: issued });
          expect(firstResult.concurrency).not.to.have.property('formReloadRequired');
          expect(secondResult.concurrency).not.to.have.property('formReloadRequired');
          expect(records.get(stored.redboxOid)?.workflow.stage).to.equal('finalised');
          expect(records.get(second.redboxOid)?.workflow.stage).to.equal('draft');
        });
      });

      it('preserves stale revision rejection through the finalise route', async () => {
        const result = await save(3);
        expect(recordSaveFailureStatus(result)).to.equal(412);
        expect(result.problems[0].issues[0].code).to.equal('record-revision-stale');
        expect(writes).to.have.length(0);
      });

      it('persists the configured destination stage while authorizing its canonical step name', async () => {
        steps[2].config.workflow.stage = 'completed';
        issued = grant.fingerprint = routeFormFingerprint(
          (await RecordsService.getRecordFormFingerprint(
            { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
            recordType,
            sourceForm
          ))!
        );
        const result = await save();
        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(stored.workflow.stage).to.equal('completed');
        expect(stored.metaMetadata.form).to.equal('rdmp-finalised');
      });

      it('validates a no-target named save through its authorized source form without changing stored identity', async () => {
        domain.config.recordValidation = { mode: 'enforce', timeoutMs: 5_000 };
        domain.config.validators = { definitions: formValidatorsSharedDefinitions };
        sourceForm.configuration.name = sourceForm.name;
        sourceForm.configuration.validationOperations = { submit: { enabledValidationGroups: [] } };
        domain.services.recordvalidationservice = createValidation({
          loadRecordType: async () => recordType,
          loadWorkflowSteps: async () => steps,
          loadForm: async name => firstValueFrom<FormAttributes>(collaborators.FormsService.getFormByName(name, true, 'brand-1')),
        });
        issued = grant.fingerprint = routeFormFingerprint(
          (await RecordsService.getRecordFormFingerprint(
            { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
            recordType,
            sourceForm
          ))!
        );
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          stored.redboxOid,
          _.cloneDeep(stored),
          { username: 'user-1', roles: [] },
          false,
          false,
          {},
          { metadata: { title: 'Saved without a transition' }, mode: 'merge' },
          createRecordSaveContext({
            routeFamily: 'browser',
            operation: 'update',
            validationOperation: 'submit',
            routeForm: grant,
            concurrency: { expectedRevision: 4, formFingerprint: issued },
          })
        );
        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(stored.workflow.stage).to.equal('draft');
        expect(stored.metaMetadata.form).to.equal('default-form');
        expect(stored.metadata.title).to.equal('Saved without a transition');
      });

      for (const next of [['finalised'], ['private']]) {
        it(`${next[0] === 'finalised' ? 'saves' : 'rejects'} a transition from a stage differing from its step name`, async () => {
          stored.workflow.stage = steps[0].config.workflow.stage = grant.stage = 'under-review';
          steps[0].name = 'review-step';
          steps[0].config.workflow.next = next;
          sourceForm.configuration.componentDefinitions = [
            { name: 'finalise', component: { class: 'SaveButtonComponent', config: { targetStep: 'finalised' } } },
          ];
          issued = grant.fingerprint = routeFormFingerprint(
            (await RecordsService.getRecordFormFingerprint(
              { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
              recordType,
              sourceForm
            ))!
          );

          const result = await save();

          if (next[0] === 'finalised') {
            expect(result.outcome, JSON.stringify(result)).to.equal('saved');
            expect(stored.workflow.stage).to.equal('finalised');
            expect(stored.metaMetadata.form).to.equal('rdmp-finalised');
          } else {
            expect(recordSaveFailureStatus(result)).to.equal(409);
            expect(result.problems[0].issues[0].code).to.equal('form-definition-changed');
            expect(writes).to.have.length(0);
          }
        });
      }

      it('permits another reachable destination for a reachable owner form regardless of its UI buttons', async () => {
        steps[0].config.workflow.next = ['transition-finalised', 'finalised'];
        sourceForm.configuration.componentDefinitions = [
          {
            name: 'review',
            component: { class: 'SaveButtonComponent', config: { targetStep: 'transition-finalised' } },
          },
        ];
        issued = grant.fingerprint = routeFormFingerprint(
          (await RecordsService.getRecordFormFingerprint(
            { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
            recordType,
            sourceForm
          ))!
        );

        const result = await save();

        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(stored.workflow.stage).to.equal('finalised');
        expect(stored.metaMetadata.form).to.equal('rdmp-finalised');
      });

      it('rejects removing the route marker to avoid grant lookup', async () => {
        const result = await save(4, issued.replace(/^route:/, ''), null);
        expect(recordSaveFailureStatus(result)).to.equal(409);
        expect(result.problems[0].issues[0].code).to.equal('form-definition-changed');
        expect(writes).to.have.length(0);
      });

      it('rejects a route marker on a stored-form fingerprint without a grant', async () => {
        const fingerprint = await RecordsService.getRecordFormFingerprint(stored, recordType);
        const result = await save(4, routeFormFingerprint(fingerprint!), null);
        expect(recordSaveFailureStatus(result)).to.equal(409);
        expect(result.problems[0].issues[0].code).to.equal('form-definition-changed');
        expect(writes).to.have.length(0);
      });

      it('saves directly to an explicit next stage using a distinct hidden transition form', async () => {
        steps[0].config.workflow.next = ['finalised'];
        sourceForm.configuration.componentDefinitions = [
          {
            name: 'finalise',
            component: { class: 'SaveButtonComponent', config: { targetStep: 'finalised' } },
          },
        ];
        issued = grant.fingerprint = routeFormFingerprint(
          (await RecordsService.getRecordFormFingerprint(
            { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
            recordType,
            sourceForm
          ))!
        );
        const result = await save();
        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(stored.workflow.stage).to.equal('finalised');
        expect(stored.metaMetadata.form).to.equal('rdmp-finalised');
      });

      it('rejects a tampered target even when the hidden form has an authorised direct destination', async () => {
        steps[0].config.workflow.next = ['finalised'];
        sourceForm.configuration.componentDefinitions = [
          {
            name: 'finalise',
            component: { class: 'SaveButtonComponent', config: { targetStep: 'finalised' } },
          },
        ];
        issued = grant.fingerprint = routeFormFingerprint(
          (await RecordsService.getRecordFormFingerprint(
            { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
            recordType,
            sourceForm
          ))!
        );
        const result = await save(4, issued, grant, 'browser', 'transition-finalised');
        expect(recordSaveFailureStatus(result), JSON.stringify(result)).to.equal(409);
        expect(result.problems[0].issues[0].code).to.equal('form-definition-changed');
        expect(writes).to.have.length(0);
      });

      it('rejects hidden workflow configuration changes since form delivery', async () => {
        steps[1].config.workflow.stageLabel = 'Changed finalisation policy';
        const result = await save();
        expect(recordSaveFailureStatus(result), JSON.stringify(result)).to.equal(409);
        expect(result.problems[0].issues[0].code).to.equal('form-definition-changed');
        expect(writes).to.have.length(0);
      });

      it('fingerprints type-enriched delivery and raw legacy configuration consistently', async () => {
        delete sourceForm.configuration.type;
        issued = grant.fingerprint = routeFormFingerprint(
          (await RecordsService.getRecordFormFingerprint(
            { ...stored, metaMetadata: { ...stored.metaMetadata, form: sourceForm.name } },
            recordType,
            { ...sourceForm, configuration: { ...sourceForm.configuration, type: 'rdmp' } }
          ))!
        );
        const result = await save();
        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(stored.workflow.stage).to.equal('finalised');
        expect(stored.metaMetadata.form).to.equal('rdmp-finalised');
        expect(sourceForm.configuration.type).to.equal(undefined);
      });

      it('retains the transition form fingerprint when a final compare-and-swap loses a race', async () => {
        mockStorageService.updateMeta.callsFake(async () => {
          stored.revision = 5;
          stored.metadata.title = 'Concurrent winner';
          return {
            success: false,
            oid: stored.redboxOid,
            applicationState: 'not-applied',
            nonApplicationReason: 'stale-revision',
          };
        });
        const result = await save();
        expect(recordSaveFailureStatus(result)).to.equal(412);
        expect(result.problems[0].issues[0].code).to.equal('record-revision-stale');
        expect(result.concurrency).to.include({ currentRevision: 5, formFingerprint: issued });
        expect(stored.metadata.title).to.equal('Concurrent winner');
        expect(stored.metaMetadata.form).to.equal('default-form');
      });

      it('rechecks record edit access even with a valid route grant', async () => {
        sinon.stub(RecordsService, 'hasEditAccess').returns(false);
        const result = await save();
        expect(recordSaveFailureStatus(result)).to.equal(403);
        expect(writes).to.have.length(0);
      });

      for (const scenario of [
        'tampered-fingerprint',
        'no-grant',
        'changed-form',
        'changed-workflow',
        'wrong-type',
        'changed-stage',
        'changed-user',
        'api-grant',
      ]) {
        it(`rejects ${scenario} on a finalise save`, async () => {
          if (scenario === 'changed-form') sourceForm.configuration.componentDefinitions.push({ name: 'new-field' });
          if (scenario === 'changed-workflow') steps[1].config.form = 'different-transition';
          if (scenario === 'wrong-type') sourceForm.configuration.type = 'dataPublication';
          if (scenario === 'changed-stage') stored.workflow.stage = 'finalised';
          if (scenario === 'changed-user') grant.username = 'someone-else';
          const result = await save(
            4,
            scenario === 'tampered-fingerprint' ? `sha256:${'0'.repeat(64)}` : issued,
            scenario === 'no-grant' ? null : grant,
            scenario === 'api-grant' ? 'api' : 'browser'
          );
          expect(recordSaveFailureStatus(result), JSON.stringify(result)).to.equal(409);
          expect(result.problems[0].issues[0].code).to.equal('form-definition-changed');
          expect(writes).to.have.length(0);
        });
      }
    });

    it('refuses to fingerprint a delivered form outside the authoritative stored form identity', async function () {
      const stored = record();
      const fingerprint = await RecordsService.getRecordFormFingerprint(
        stored,
        { name: 'rdmp' },
        {
          id: 'other-id',
          name: 'other-form',
          branding: 'brand-1',
          configuration: {},
        }
      );

      expect(fingerprint).to.equal(undefined);
      expect(collaborators.FormsService.getFormByName.notCalled).to.equal(true);
    });

    it('binds centralized opted-in relations only for forms that declare them', async function () {
      const stored = record();
      const deliveredForm = { id: 'default-form-id', name: 'default-form', branding: 'brand-1',
        configuration: { name: 'default-form', componentDefinitions: [] as any[] } };
      const relatedTo = [{ id: 'activities', recordType: 'activity', localField: 'metadata.activities',
        foreignField: 'redboxOid', resolution: { metadataFields: ['/title'] } }];
      const recordType = { name: 'rdmp', relatedTo };
      const legacy = await RecordsService.getRecordFormFingerprint(stored, recordType, deliveredForm);
      // Forms without related display declarations hash the configuration contract directly.
      const { formatRecordFormFingerprint } = require('../../src/RecordFormFingerprint');
      const steps = await (await import('rxjs')).firstValueFrom(collaborators.WorkflowStepsService.getAllForRecordTypeIncludingHidden(recordType)) as any[];
      const expected = formatRecordFormFingerprint({
        recordType: 'rdmp', recordValidation: undefined,
        currentWorkflow: { stage: stored.workflow.stage, form: 'default-form' },
        workflowFormContract: steps.map(step => ({ name: String(step.name ?? '').trim(), starting: step.starting === true,
          hidden: step.hidden === true, config: step.config ?? {} })).sort((a, b) => a.name.localeCompare(b.name)),
        form: { name: deliveredForm.name, branding: deliveredForm.branding,
          configuration: { ...deliveredForm.configuration, type: String(stored.metaMetadata.type ?? recordType.name).trim() } },
        reusableFormDefinitions: domain.config.reusableFormDefinitions ?? {},
        validatorDefinitions: domain.config.validators?.definitions ?? [],
      });
      expect(legacy).to.equal(expected);
      relatedTo[0].resolution.metadataFields = ['/startDate'];
      expect(await RecordsService.getRecordFormFingerprint(stored, recordType, deliveredForm)).to.equal(legacy);
      deliveredForm.configuration.componentDefinitions.push({ name: 'title', relatedDisplay: { relationId: 'activities' },
        component: { class: 'SimpleInputComponent' } });
      const opted = await RecordsService.getRecordFormFingerprint(stored, recordType, deliveredForm);
      const compile = sinon.spy(require('@researchdatabox/sails-ng-common').FormOverride.prototype, 'applyOverridesReusable');
      try {
        relatedTo[0].resolution.metadataFields = ['/title'];
        expect(await RecordsService.getRecordFormFingerprint(stored, recordType, structuredClone(deliveredForm))).not.to.equal(opted);
        expect(compile.callCount).to.equal(0);
        deliveredForm.configuration.componentDefinitions[0].name = 'changed-title';
        await RecordsService.getRecordFormFingerprint(stored, recordType, deliveredForm);
        expect(compile.callCount).to.be.greaterThan(0);
      } finally { compile.restore(); }
    });

    it('binds workflow mappings into a stable fingerprint', async function () {
      installMode('strict');
      const stored = record();
      const recordType = { name: 'rdmp', hooks: {}, searchable: false };
      collaborators.FormsService.getFormByName.callsFake((name: string) =>
        of({ id: `${name}-id`, name, branding: 'brand-1', configuration: { name } })
      );

      const current = await RecordsService.getRecordFormFingerprint(stored, recordType);

      expect(current).to.match(/^sha256:[0-9a-f]{64}$/);
      expect(collaborators.FormsService.getFormByName.alwaysCalledWith('default-form', true, 'brand-1')).to.equal(
        true
      );

      collaborators.WorkflowStepsService.getAllForRecordType.returns(
        of([
          { name: 'draft', starting: true, config: { form: 'default-form' } },
          { name: 'published', config: { form: 'changed-published-form' } },
        ])
      );
      const drifted = await RecordsService.getRecordFormFingerprint(stored, recordType);
      expect(drifted).not.to.equal(current);
    });

    it('rejects validator-only drift before writing a record', async function () {
      installMode('strict');
      const stored = record();
      const recordType = { name: 'rdmp', hooks: {}, searchable: false };
      const deployedValidator = { ...formValidatorsSharedDefinitions[0] };
      domain.config.validators = { definitions: [deployedValidator] };
      mockStorageService.getMeta.resolves(stored);
      const issued = await RecordsService.getRecordFormFingerprint(stored, recordType);
      expect(issued).to.match(/^sha256:[0-9a-f]{64}$/);

      deployedValidator.message = '@validator-error-min-changed';
      const result = await update(record(4, 'Edited'), { expectedRevision: 4, formFingerprint: issued });

      expect(recordSaveFailureStatus(result)).to.equal(409);
      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.include({ kind: 'conflict', phase: 'pre-save' });
      expect(result.problems[0].issues[0].code).to.equal('form-definition-changed');
      expect(result.concurrency?.formFingerprint).to.match(/^sha256:[0-9a-f]{64}$/);
      expect(result.concurrency?.formFingerprint).not.to.equal(issued);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('uses the loaded revision at a deterministic final-CAS race and runs no post-persistence work', async function () {
      installMode('strict');
      const stored = { ...record(4), metadata: { attachments: [] } };
      const losingCandidate = {
        ...record(4, 'Losing edit'),
        metadata: {
          attachments: [{ attachmentId: 'attachment-1', fileId: 'staged-1', pending: true }],
        },
      };
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      const journal = {
        findUnresolvedByOid: sinon.stub().resolves([]),
        prepareMutations: sinon.stub().resolves(),
        markMutation: sinon.stub().resolves(true),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.getMeta.onFirstCall().resolves(stored);
      mockStorageService.getMeta.onSecondCall().resolves(record(5, 'Winner'));
      let releaseValidation!: () => void;
      let validationReached!: () => void;
      const barrier = new Promise<void>(resolve => {
        releaseValidation = resolve;
      });
      const reached = new Promise<void>(resolve => {
        validationReached = resolve;
      });
      collaborators.RecordValidationService.resolve.callsFake(async () => {
        validationReached();
        await barrier;
        return allowValidation();
      });
      mockStorageService.updateMeta.callsFake(async (...args: any[]) => {
        expect(args[4].precondition).to.deep.equal({ requireRevision: true, expectedRevision: 4 });
        return {
          success: false,
          oid: 'record-123',
          applicationState: 'not-applied',
          nonApplicationReason: 'stale-revision',
        };
      });

      const pending = update(losingCandidate, { expectedRevision: 4 }, true);
      await reached;
      releaseValidation();
      const result = await pending;

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-revision-stale');
      expect(result.concurrency).to.include({ expectedRevision: 4, currentRevision: 5 });
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(journal.prepareMutations.calledOnce).to.equal(true);
      expect(
        journal.markMutation.calledWith('record-123', 'attachment-1', requestId, 'cancelled', 'primary-not-applied')
      ).to.equal(true);
      expect(mockDatastreamService.addDatastream.notCalled).to.equal(true);
      expect(mockDatastreamService.removeDatastream.notCalled).to.equal(true);
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockQueueService.now.notCalled).to.equal(true);
    });

    it('drops revision diagnostics when edit access is lost at the final-CAS race', async function () {
      installMode('strict');
      mockStorageService.getMeta.onFirstCall().resolves(record(4));
      mockStorageService.getMeta.onSecondCall().resolves(record(5, 'Private winner', false));
      mockStorageService.updateMeta.resolves({
        success: false,
        oid: 'record-123',
        applicationState: 'not-applied',
        nonApplicationReason: 'stale-revision',
      });

      const result = await update(record(4, 'Losing edit'), { expectedRevision: 4 });

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].kind).to.equal('authorization');
      expect(result.concurrency).to.equal(undefined);
      expect(JSON.stringify(result)).not.to.contain('Private winner');
      expect(JSON.stringify(result)).not.to.contain('revision":5');
    });

    it('passes request linkage without treating the request ID as an idempotency key', async function () {
      installMode('observe');
      mockStorageService.getMeta.resolves(record(5, 'Committed'));
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 5,
        committedRecord: record(5, 'Committed'),
      });
      const concurrency = {
        resolution: 'client-auto-merged',
        resolutionOfRequestId,
      };

      const first = await update(record(4, 'First'), concurrency);
      const second = await update(record(4, 'Second'), concurrency);

      expect(first.requestId).to.equal(requestId);
      expect(second.requestId).to.equal(requestId);
      expect(mockStorageService.updateMeta.callCount).to.equal(2);
      for (const call of mockStorageService.updateMeta.getCalls()) {
        expect(call.args[4]).to.deep.include({ requestId, resolution: 'client-auto-merged' });
      }
      expect(second.concurrency).to.include({
        resolution: 'client-auto-merged',
        resolutionOfRequestId,
      });
    });

    it('keeps completed attachment facts and stops post-sync after attachment-reference CAS loss', async function () {
      collaborators.__concurrencyPostSyncRan = false;
      installMode('strict', {
        onUpdate: {
          postSync: [{ function: defineHook(() => { collaborators.__concurrencyPostSyncRan = true; return {}; }) }],
        },
      });
      const stored = {
        ...record(4),
        metadata: { attachments: [] },
      };
      const candidate = {
        ...record(4),
        metadata: {
          attachments: [{ attachmentId: 'attachment-1', fileId: 'staged-1', pending: true }],
        },
      };
      collaborators.FormsService.getFormByName.returns(
        of({
          id: 'form-1',
          name: 'default-form',
          branding: 'brand-1',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      const journal = {
        findUnresolvedByOid: sinon.stub().resolves([]),
        prepareMutations: sinon.stub().resolves(),
        markMutation: sinon.stub().resolves(true),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.getMeta.onFirstCall().resolves(stored);
      mockStorageService.getMeta.onSecondCall().resolves({ ...candidate, revision: 6 });
      mockStorageService.updateMeta.onFirstCall().resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 5,
        committedRecord: { ...candidate, revision: 5 },
      });
      mockStorageService.updateMeta.onSecondCall().resolves({
        success: false,
        oid: 'record-123',
        applicationState: 'not-applied',
        nonApplicationReason: 'stale-revision',
      });

      const result = await update(candidate, { expectedRevision: 4 }, true);

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.oid).to.equal('record-123');
      expect(result.completion.attachments.items[0]).to.include({
        field: 'attachments',
        attachmentId: 'attachment-1',
        operation: 'finalize',
        status: 'completed',
      });
      expect(
        result.problems.some(
          (problem: any) => problem.kind === 'conflict' && problem.issues[0]?.code === 'record-revision-stale'
        )
      ).to.equal(true);
      expect(result.concurrency).to.include({ revision: 6, currentRevision: 6 });
      expect(mockStorageService.updateMeta.secondCall.args[4].precondition).to.deep.equal({
        requireRevision: true,
        expectedRevision: 5,
      });
      expect(collaborators.__concurrencyPostSyncRan).to.equal(false);
      expect(mockStorageService.updateMeta.callCount).to.equal(2);
      delete collaborators.__concurrencyPostSyncRan;
    });

    it('holds completed physical work when attachment-reference persistence is unknown', async function () {
      installMode('strict');
      const stored = { ...record(4), metadata: { attachments: [] } };
      const candidate = {
        ...record(4),
        metadata: {
          attachments: [{ attachmentId: 'attachment-1', fileId: 'staged-1', pending: true }],
        },
      };
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      const journal = {
        findUnresolvedByOid: sinon.stub().resolves([]),
        prepareMutations: sinon.stub().resolves(),
        markMutation: sinon.stub().resolves(true),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.getMeta.onFirstCall().resolves(stored);
      mockStorageService.getMeta.onSecondCall().resolves({ ...candidate, revision: 5 });
      mockStorageService.updateMeta.onFirstCall().resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 5,
        committedRecord: { ...candidate, revision: 5 },
      });
      mockStorageService.updateMeta.onSecondCall().resolves({
        success: false,
        oid: 'record-123',
        applicationState: 'unknown',
      });

      const result = await update(candidate, { expectedRevision: 4 });

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.completion.attachments.items[0]).to.include({ status: 'completed' });
      expect(
        journal.markMutation.calledWith(
          'record-123',
          'attachment-1',
          requestId,
          'unknown',
          'attachment-reference-finalization-failed'
        )
      ).to.equal(true);
      expect(
        journal.markMutation.neverCalledWith(
          'record-123',
          'attachment-1',
          requestId,
          'incomplete',
          'attachment-reference-finalization-failed'
        )
      ).to.equal(true);
    });

    it('chains post-sync from the primary revision and reports a later CAS loss as a warning', async function () {
      collaborators.__concurrencyDetachedPostRan = false;
      installMode('strict', {
        onUpdate: {
          postSync: [
            {
              function: defineHook((_oid, value) => ({ ...value, relatedMetadata: {}, metadata: { title: "post-sync" } })),
            },
          ],
          post: [
            {
              function: defineHook(() => { collaborators.__concurrencyDetachedPostRan = true; }),
            },
          ],
        },
      });
      mockStorageService.getMeta.onFirstCall().resolves(record(4));
      mockStorageService.getMeta.onSecondCall().resolves(record(6, 'Intervening winner'));
      mockStorageService.updateMeta.onFirstCall().resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 5,
        committedRecord: record(5, 'Primary'),
      });
      mockStorageService.updateMeta.onSecondCall().resolves({
        success: false,
        oid: 'record-123',
        applicationState: 'not-applied',
        nonApplicationReason: 'stale-revision',
      });

      const result = await update(record(4, 'Primary'), { expectedRevision: 4 }, true);

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(
        result.problems.some(
          (problem: any) => problem.kind === 'conflict' && problem.issues[0]?.code === 'record-revision-stale'
        )
      ).to.equal(true);
      expect(mockStorageService.updateMeta.secondCall.args[2]).not.to.have.property('relatedMetadata');
      expect(mockStorageService.updateMeta.secondCall.args[2].metadata.title).to.equal('post-sync');
      expect(mockStorageService.updateMeta.secondCall.args[4].precondition).to.deep.equal({
        requireRevision: true,
        expectedRevision: 5,
      });
      expect(result.concurrency).to.include({ revision: 6, currentRevision: 6 });
      expect(collaborators.__concurrencyDetachedPostRan).to.equal(false);
      delete collaborators.__concurrencyDetachedPostRan;
    });

    it('holds prepared attachments on an unknown primary result and performs no physical work', async function () {
      installMode('strict');
      const stored = { ...record(4), metadata: { attachments: [] } };
      const candidate = {
        ...record(4),
        metadata: {
          attachments: [{ attachmentId: 'attachment-1', fileId: 'staged-1', pending: true }],
        },
      };
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      const journal = {
        findUnresolvedByOid: sinon.stub().resolves([]),
        prepareMutations: sinon.stub().resolves(),
        markMutation: sinon.stub().resolves(true),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.rejects(new Error('/private/provider/path?token=secret'));

      const result = await update(candidate, { expectedRevision: 4 });

      expect(result.outcome).to.equal('unknown');
      expect(journal.prepareMutations.calledOnce).to.equal(true);
      expect(
        journal.markMutation.calledWith(
          'record-123',
          'attachment-1',
          requestId,
          'unknown',
          'primary-persistence-unknown'
        )
      ).to.equal(true);
      expect(mockDatastreamService.addDatastream.notCalled).to.equal(true);
      expect(mockDatastreamService.removeDatastream.notCalled).to.equal(true);
      expect(JSON.stringify(result)).not.to.contain('private/provider');
      expect(JSON.stringify(result)).not.to.contain('secret');
    });

    it('retains a stable staged upload across a conflict and finalizes it under a new generation', async function () {
      const retryRequestId = '33333333-3333-4333-8333-333333333333';
      installMode('strict');
      const initial = { ...record(4), metadata: { attachments: [] } };
      const winner = { ...record(5, 'Winner'), metadata: { attachments: [] } };
      const candidate = {
        ...record(4, 'Retried edit'),
        metadata: {
          attachments: [{ attachmentId: 'attachment-1', fileId: 'stable-staged-file', pending: true }],
        },
      };
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      const journal = {
        findUnresolvedByOid: sinon.stub().resolves([]),
        prepareMutations: sinon.stub().resolves(),
        markMutation: sinon.stub().resolves(true),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.getMeta.onCall(0).resolves(initial);
      mockStorageService.getMeta.onCall(1).resolves(winner);
      mockStorageService.getMeta.onCall(2).resolves(winner);
      mockStorageService.getMeta.onCall(3).resolves({ ...candidate, revision: 7 });
      mockStorageService.updateMeta.onCall(0).resolves({
        success: false,
        oid: 'record-123',
        applicationState: 'not-applied',
        nonApplicationReason: 'stale-revision',
      });
      mockStorageService.updateMeta.onCall(1).resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 6,
        committedRecord: { ...candidate, revision: 6 },
      });
      mockStorageService.updateMeta.onCall(2).resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 7,
        committedRecord: { ...candidate, revision: 7 },
      });

      const conflicted = await update(candidate, { expectedRevision: 4 });
      expect(conflicted.outcome).to.equal('not-saved');
      expect(mockDatastreamService.addDatastream.notCalled).to.equal(true);

      const saved = await update(
        candidate,
        {
          expectedRevision: 5,
          resolution: 'client-manually-resolved',
          resolutionOfRequestId: requestId,
        },
        false,
        retryRequestId
      );

      expect(saved.outcome).to.equal('saved');
      expect(saved.concurrency).to.include({
        revision: 7,
        resolution: 'client-manually-resolved',
        resolutionOfRequestId: requestId,
      });
      expect(journal.prepareMutations.callCount).to.equal(2);
      expect(journal.prepareMutations.firstCall.args[0][0]).to.include({
        fileId: 'stable-staged-file',
        generation: requestId,
      });
      expect(journal.prepareMutations.secondCall.args[0][0]).to.include({
        fileId: 'stable-staged-file',
        generation: retryRequestId,
      });
      expect(mockDatastreamService.addDatastream.calledOnce).to.equal(true);
      expect(mockDatastreamService.addDatastream.firstCall.args[1].fileId).to.equal('stable-staged-file');
      expect(mockStorageService.updateMeta.thirdCall.args[4].precondition).to.deep.equal({
        requireRevision: true,
        expectedRevision: 6,
      });
    });

    it('adopts an incomplete staged intent only after the retry primary CAS commits', async function () {
      const retryRequestId = '44444444-4444-4444-8444-444444444444';
      installMode('strict');
      const pendingAttachment = {
        attachmentId: 'attachment-1',
        fileId: 'stable-staged-file',
        pending: true,
      };
      const stored = {
        ...record(5),
        metadata: { attachments: [pendingAttachment] },
      };
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: { attachmentFields: ['attachments'] },
        })
      );
      const journal = {
        findUnresolvedByOid: sinon.stub().resolves([
          {
            oid: 'record-123',
            attachmentId: 'attachment-1',
            attachmentField: 'attachments',
            mutationFileId: 'stable-staged-file',
            operation: 'finalize',
            generation: 'older-generation',
            mutationState: 'incomplete',
          },
        ]),
        prepareMutations: sinon.stub().resolves(),
        markMutation: sinon.stub().resolves(true),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.getMeta.onFirstCall().resolves(stored);
      mockStorageService.getMeta.onSecondCall().resolves({ ...stored, revision: 7 });
      mockStorageService.updateMeta.onFirstCall().resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 6,
        committedRecord: { ...stored, revision: 6 },
      });
      mockStorageService.updateMeta.onSecondCall().resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
        committedRevision: 7,
        committedRecord: { ...stored, revision: 7 },
      });

      const result = await update(
        stored,
        {
          expectedRevision: 5,
          resolution: 'client-manually-resolved',
          resolutionOfRequestId: requestId,
        },
        false,
        retryRequestId
      );

      expect(result.outcome).to.equal('saved');
      expect(journal.prepareMutations.firstCall.args[0][0]).to.include({
        fileId: 'stable-staged-file',
        generation: retryRequestId,
      });
      const supersedeCall = journal.markMutation
        .getCalls()
        .find((call: sinon.SinonSpyCall) => call.args[2] === 'older-generation' && call.args[3] === 'cancelled');
      const pendingCall = journal.markMutation
        .getCalls()
        .find((call: sinon.SinonSpyCall) => call.args[2] === retryRequestId && call.args[3] === 'pending');
      expect(supersedeCall).not.to.equal(undefined);
      expect(pendingCall).not.to.equal(undefined);
      expect(mockStorageService.updateMeta.firstCall.calledBefore(supersedeCall!)).to.equal(true);
      expect(supersedeCall!.calledBefore(pendingCall!)).to.equal(true);
      expect(mockDatastreamService.addDatastream.calledOnce).to.equal(true);
    });

    it('cleans only expired abandoned staging and keeps logs free of blob identifiers and provider errors', async function () {
      const claims = [
        {
          oid: 'active-record',
          actorId: 'actor-1', brandId: 'brand-1', phase: 'checking',
          attachmentId: 'active-attachment',
          fileId: 'active-file',
          generation: 'old-1',
          token: 'cleanup-1',
        },
        {
          oid: 'retry-record',
          actorId: 'actor-1', brandId: 'brand-1', phase: 'checking',
          attachmentId: 'retry-attachment',
          fileId: 'retry-file',
          generation: 'old-2',
          token: 'cleanup-2',
        },
        {
          oid: 'abandoned-record',
          actorId: 'actor-1', brandId: 'brand-1', phase: 'checking',
          attachmentId: 'abandoned-attachment',
          fileId: 'abandoned-file',
          generation: 'old-3',
          token: 'cleanup-3',
        },
        {
          oid: 'failed-record',
          actorId: 'actor-1', brandId: 'brand-1', phase: 'checking',
          attachmentId: 'failed-attachment',
          fileId: 'private-provider-token',
          generation: 'old-4',
          token: 'cleanup-4',
        },
      ];
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        claimExpiredStagingCleanup: sinon.stub().resolves(claims),
        beginStagingCleanup: sinon.stub().resolves(true),
        authorizeStagingCleanup: sinon.stub().resolves(true),
        releaseStagingCleanup: sinon.stub().resolves(true),
        completeStagingCleanup: sinon.stub().resolves(true),
        recoverStagingCleanup: sinon.stub().resolves('retained'),
        findUnresolvedByStagingFileId: sinon
          .stub()
          .callsFake(async (fileId: string) =>
            fileId === 'retry-file'
              ? [{ mutationFileId: 'retry-file', generation: 'new-generation', mutationState: 'prepared' }]
              : []
          ),
      };
      domain.services.attachmentmetadataservice = journal;
      domain.config.record.attachments = { stagingExpiryMs: 60_000 };
      mockStorageService.getMeta.callsFake(async (oid: string) =>
        oid === 'active-record'
          ? {
              metadata: {
                nested: [{ attachmentId: 'active-attachment', fileId: 'active-file', pending: true }],
              },
              metaMetadata: { type: 'rdmp' },
            }
          : null
      );
      mockDatastreamService.removeStagedDatastream = sinon.stub().callsFake(async (fileId: string) => {
        if (fileId === 'private-provider-token') {
          throw new Error('/private/provider/path?token=secret');
        }
      });

      const result = await RecordsService.cleanupAbandonedAttachmentStaging(new Date('2026-08-23T12:00:00.000Z'));

      expect(result).to.deep.equal({ claimed: 4, removed: 1, retained: 2, failed: 1 });
      expect(journal.claimExpiredStagingCleanup.calledOnceWithExactly('2026-08-23T11:59:00.000Z', 100)).to.equal(true);
      expect(
        mockDatastreamService.removeStagedDatastream.getCalls().map((call: sinon.SinonSpyCall) => call.args[0])
      ).to.deep.equal(['abandoned-file', 'private-provider-token']);
      expect(mockDatastreamService.removeStagedDatastream.args).to.deep.equal(
        claims.slice(2).map(({ fileId, oid, actorId, brandId }) => [fileId, { oid, actorId, brandId }])
      );
      expect(journal.completeStagingCleanup.calledOnceWithExactly(claims[2])).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(journal.releaseStagingCleanup.calledWith(claims[0], 'attachment-cleanup-reference-active')).to.equal(true);
      expect(journal.releaseStagingCleanup.calledWith(claims[1], 'attachment-cleanup-reference-active')).to.equal(true);
      expect(journal.releaseStagingCleanup.calledWith(claims[3])).to.equal(false);
      const abandonedScan = journal.findUnresolvedByStagingFileId
        .getCalls()
        .find((call: sinon.SinonSpyCall) => call.args[0] === 'abandoned-file')!;
      expect(journal.beginStagingCleanup.getCall(2).calledBefore(abandonedScan)).to.equal(true);
      expect(abandonedScan.calledBefore(journal.authorizeStagingCleanup.firstCall)).to.equal(true);
      expect(
        journal.authorizeStagingCleanup.firstCall.calledBefore(mockDatastreamService.removeStagedDatastream.firstCall)
      ).to.equal(true);
      const cleanupLogs = JSON.stringify([
        ...domain.log.info.getCalls().map((call: sinon.SinonSpyCall) => call.args),
        ...domain.log.warn.getCalls().map((call: sinon.SinonSpyCall) => call.args),
      ]);
      expect(cleanupLogs).not.to.contain('private-provider-token');
      expect(cleanupLogs).not.to.contain('/private/provider/path');
      expect(cleanupLogs).not.to.contain('token=secret');
    });

    it('retains staging when storage returns a non-null malformed record snapshot', async function () {
      const claim = {
        oid: 'malformed-record',
        attachmentId: 'attachment-1',
        fileId: 'staged-file',
        generation: 'old-generation',
        token: 'cleanup-malformed',
      };
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        claimExpiredStagingCleanup: sinon.stub().resolves([claim]),
        beginStagingCleanup: sinon.stub().resolves(true),
        authorizeStagingCleanup: sinon.stub().resolves(true),
        releaseStagingCleanup: sinon.stub().resolves(true),
        completeStagingCleanup: sinon.stub().resolves(true),
        recoverStagingCleanup: sinon.stub().resolves('retained'),
        findUnresolvedByStagingFileId: sinon.stub().resolves([]),
      };
      domain.services.attachmentmetadataservice = journal;
      mockStorageService.getMeta.resolves({ metadata: { partial: true } });
      mockDatastreamService.removeStagedDatastream = sinon.stub().resolves();

      const result = await RecordsService.cleanupAbandonedAttachmentStaging(new Date('2026-08-23T12:00:00.000Z'));

      expect(result).to.deep.equal({ claimed: 1, removed: 0, retained: 1, failed: 0 });
      expect(
        journal.releaseStagingCleanup.calledOnceWithExactly(claim, 'attachment-cleanup-record-state-unknown')
      ).to.equal(true);
      expect(journal.findUnresolvedByStagingFileId.calledOnce).to.equal(true);
      expect(mockDatastreamService.removeStagedDatastream.notCalled).to.equal(true);
    });
  });

  describe('queued Figshare with typed save outcomes', function () {
    let previousConfig: unknown;
    let previousFigshare: unknown;
    const recordType = {
      name: 'rdmp',
      searchable: false,
      hooks: { onCreate: { pre: [{ function: 'FigshareService.validateFigshareRecord' }] } },
    };
    beforeEach(function () {
      previousConfig = Reflect.get(collaborators, 'AppConfigService');
      previousFigshare = Reflect.get(collaborators, 'FigshareService');
      const { FigsharePublishing } = require('../../src/configmodels/FigsharePublishing');
      const config = new FigsharePublishing();
      config.enabled = true;
      config.processing.enabled = true;
      Reflect.set(collaborators, 'AppConfigService', {
        getAppConfigurationForBrand: () => ({ figsharePublishing: config }),
      });
      Reflect.set(collaborators, 'FigshareService', {
        wakeFigshareRecord: sinon.stub().resolves(),
        validateFigshareRecord: (_oid: unknown, record: unknown) => record,
      });
      mockStorageService.readyFigshareIntent = sinon.stub().resolves(true);
      mockStorageService.abandonFigshareIntent = sinon.stub().resolves(true);
    });
    afterEach(function () {
      Reflect.set(collaborators, 'AppConfigService', previousConfig);
      Reflect.set(collaborators, 'FigshareService', previousFigshare);
    });
    it('commits an initialising intent with the primary create and readies only after save phases finish', async function () {
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Source' } },
        recordType,
        { username: 'user-1' },
        false,
        false
      );
      expect(result.isComplete(), JSON.stringify(result)).to.equal(true);
      const options = mockStorageService.create.firstCall.args[4];
      expect(options.figshareIntent.readiness).to.equal('initialising');
      expect(options.figshareIntent.intents[0].policyId).to.equal('onCreate.pre.validateFigshareRecord');
      sinon.assert.calledOnceWithExactly(
        mockStorageService.readyFigshareIntent,
        result.oid,
        options.figshareIntent.saveToken
      );
      sinon.assert.notCalled(mockStorageService.abandonFigshareIntent);
      sinon.assert.callOrder(mockStorageService.create, mockStorageService.readyFigshareIntent);
    });
    it('abandons a persisted intent when synchronous follow-up processing fails', async function () {
      sinon.stub(RecordsService, 'runPostSaveSyncTriggers').rejects(new Error('post-save failure'));
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Source' } },
        recordType,
        { username: 'user-1' },
        false,
        true
      );
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(result.isComplete(), JSON.stringify(result)).to.equal(false);
      sinon.assert.notCalled(mockStorageService.readyFigshareIntent);
      sinon.assert.calledOnceWithExactly(
        mockStorageService.abandonFigshareIntent,
        result.oid,
        mockStorageService.create.firstCall.args[4].figshareIntent.saveToken
      );
    });
    it('does not ready or abandon an obligation when primary persistence was rejected', async function () {
      mockStorageService.create.resolves({ success: false, applicationState: 'not-applied' });
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Source' } },
        recordType,
        { username: 'user-1' },
        false,
        false
      );
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(false);
      sinon.assert.notCalled(mockStorageService.readyFigshareIntent);
      sinon.assert.notCalled(mockStorageService.abandonFigshareIntent);
    });
  });

  describe('create save pipeline', function () {
    it('accepts the starting form fingerprint when a create transitions to its target step', async function () {
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      const recordType = {
        name: 'rdmp',
        hooks: {},
        searchable: false,
        concurrentModification: { mode: 'strict' },
      };
      collaborators.RecordTypesService.get.returns(of(recordType));
      let stored: any;
      mockStorageService.getMeta.callsFake(async () => structuredClone(stored));
      mockStorageService.create.callsFake(async (_brand: any, candidate: any) => {
        stored = { ...structuredClone(candidate), revision: 0 };
        return { oid: stored.redboxOid, applicationState: 'applied', committedRevision: 0 };
      });
      const draftForm = {
        id: 'original-draft-row',
        name: 'default-form', branding: 'brand-1',
        configuration: { name: 'default-form', componentDefinitions: [] },
      };
      mockFormsService.getFormByName.withArgs('default-form').returns(of(draftForm));
      const issued = await RecordsService.getRecordFormFingerprint(
        {
          metaMetadata: { brandId: 'brand-1', type: 'rdmp', form: 'default-form' },
          workflow: { stage: 'draft' },
        },
        recordType
      );
      const reseededDraftForm = { ...structuredClone(draftForm), id: 'reseeded-draft-row' };
      mockFormsService.getFormByName.withArgs('default-form').returns(of(reseededDraftForm));
      const context = createRecordSaveContext({
        routeFamily: 'browser',
        operation: 'transition',
        targetStep: 'published',
        concurrency: { entityTagSupplied: false, formFingerprint: issued },
      });

      const result = await RecordsService.create(
        { id: 'brand-1' },
        {
          metadata: { title: 'Create with transition' },
          authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
        },
        recordType,
        { username: 'user-1' },
        true,
        false,
        'published',
        context
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(result.problems.flatMap((problem: any) => problem.issues).map((issue: any) => issue.code)).not.to.include(
        'form-definition-changed'
      );
      expect(stored.workflow.stage).to.equal('published');
      expect(stored.metaMetadata.form).to.equal('published-form');
      expect(result.concurrency?.formFingerprint).not.to.equal(issued);
      expect(result.concurrency?.formFingerprint).to.equal(await RecordsService.getRecordFormFingerprint(stored, recordType));

      reseededDraftForm.configuration.name = 'Updated draft configuration';
      const stale = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Another project' }, authorization: { edit: ['user-1'], view: ['user-1'] } },
        recordType,
        { username: 'user-1' },
        true,
        false,
        'published',
        context
      );
      expect(recordSaveFailureStatus(stale)).to.equal(409);
      expect(stale.problems[0].issues[0].code).to.equal('form-definition-changed');
      expect(mockStorageService.create.calledOnce).to.equal(true);
    });

    it('normalizes a missing brand id in the starting form fingerprint contract', async function () {
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      const recordType = {
        name: 'rdmp',
        hooks: {},
        searchable: false,
        concurrentModification: { mode: 'strict' },
      };
      const getFingerprint = sinon.stub(RecordsService, 'getRecordFormFingerprint').resolves('issued-fingerprint');
      const context = createRecordSaveContext({
        routeFamily: 'browser',
        operation: 'create',
        targetStep: 'published',
        concurrency: { entityTagSupplied: false, formFingerprint: 'issued-fingerprint' },
      });

      const result = await RecordsService.create(
        {},
        {
          metadata: { title: 'Create without brand id' },
          authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
        },
        recordType,
        { username: 'user-1' },
        true,
        false,
        'published',
        context
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(getFingerprint.called).to.equal(true);
      expect(getFingerprint.firstCall.args[0]).to.deep.include({
        metaMetadata: { brandId: '', form: 'default-form' },
        workflow: { stage: 'draft' },
      });
    });

    it('generates a historical hyphenless OID for a configured create before storage', async function () {
      mockStorageService.create.resolves({
        success: true,
        oid: 'adapter-create-oid',
        applicationState: 'applied',
      });

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Generated OID' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        false,
        false
      );

      const persisted = mockStorageService.create.firstCall.args[1];
      expect(result.outcome).to.equal('saved');
      expect(persisted.redboxOid).to.match(/^[0-9a-f]{32}$/);
      expect(result.oid).to.equal(persisted.redboxOid);
    });

    it('generates a historical hyphenless OID for a bootstrap-safe create before storage', async function () {
      mockStorageService.create.resolves({
        success: true,
        oid: 'adapter-bootstrap-oid',
        applicationState: 'applied',
      });

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Generated bootstrap OID' } },
        {},
        { username: 'bootstrap-service' },
        false,
        false
      );

      const persisted = mockStorageService.create.firstCall.args[1];
      expect(result.outcome).to.equal('saved');
      expect(persisted.redboxOid).to.match(/^[0-9a-f]{32}$/);
      expect(result.oid).to.equal(persisted.redboxOid);
    });

    it('keeps the preselected create OID authoritative for attachments, reload, index, audit, and response', async function () {
      const createOid = 'authoritative-create-123';
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
        rebindOid: sinon.stub().resolves(),
      };
      domain.services.attachmentmetadataservice = journal;
      mockDatastreamService.addDatastream = sinon.stub().resolves();
      mockDatastreamService.removeDatastream = sinon.stub().resolves();
      mockStorageService.create.resolves({
        success: true,
        oid: 'wrong-adapter-create-oid',
        applicationState: 'applied',
      });
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'wrong-adapter-update-oid',
        applicationState: 'applied',
      });
      mockStorageService.getMeta.resolves({
        redboxOid: createOid,
        metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
        metadata: { attachments: [{ attachmentId: 'attachment-1', fileId: 'file-1', pending: false }] },
      });
      collaborators.FormsService.getForm.resolves({
        name: 'default-form',
        configuration: { attachmentFields: ['attachments'] },
      });
      collaborators.FormsService.getFormByName.returns(
        of({ name: 'default-form', configuration: { attachmentFields: ['attachments'] } })
      );

      const result = await RecordsService.create(
        { id: 'brand-1' },
        {
          redboxOid: createOid,
          metadata: { attachments: [{ attachmentId: 'attachment-1', fileId: 'file-1', pending: true }] },
        },
        { name: 'rdmp', hooks: {}, searchable: true },
        { username: 'user-1' }
      );
      await new Promise(resolveImmediate => setImmediate(resolveImmediate));

      expect(result.wasPersisted()).to.equal(true);
      expect(result.oid).to.equal(createOid);
      expect(journal.prepareMutations.calledBefore(mockStorageService.create)).to.equal(true);
      expect(journal.prepareMutations.firstCall.args[0][0].oid).to.equal(createOid);
      expect(mockStorageService.create.calledBefore(mockDatastreamService.addDatastream)).to.equal(true);
      expect(journal.rebindOid.notCalled).to.equal(true);
      expect(mockDatastreamService.addDatastream.firstCall.args[0]).to.equal(createOid);
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[1]).to.equal(createOid);
      expect(mockStorageService.getMeta.calledWith(createOid)).to.equal(true);
      expect(mockSearchService.index.calledWith(createOid)).to.equal(true);
      expect(mockStorageService.createRecordAudit.firstCall.args[0].redboxOid).to.equal(createOid);
    });

    it('ignores wrong and blank adapter OIDs on the bootstrap-safe create path', async function () {
      const createOid = 'bootstrap-authoritative-oid';
      mockSearchService.index.resolves(true);
      mockStorageService.getMeta.callsFake(async (oid: string) => ({
        redboxOid: oid,
        metadata: { title: 'Bootstrap record' },
        metaMetadata: { type: 'bootstrap-record' },
      }));
      for (const adapterOid of ['wrong-bootstrap-adapter-oid', '']) {
        mockStorageService.create.resetHistory();
        mockSearchService.index.resetHistory();
        mockQueueService.now.resetHistory();
        mockStorageService.create.resolves({
          success: true,
          oid: adapterOid,
          applicationState: 'applied',
          message: 'created',
          data: { compatibility: 'preserved' },
          metadata: { projection: 'preserved' },
          totalItems: 1,
          items: [{ compatibility: 'preserved' }],
        });

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { redboxOid: createOid, metadata: { title: 'Bootstrap record' } },
          {},
          { username: 'bootstrap-service' },
          false,
          false
        );

        expect(result.outcome, JSON.stringify({ adapterOid })).to.equal('saved');
        expect(result.oid, JSON.stringify({ adapterOid })).to.equal(createOid);
        expect(result.message, JSON.stringify({ adapterOid })).to.equal('created');
        expect(result.data, JSON.stringify({ adapterOid })).to.deep.equal({ compatibility: 'preserved' });
        expect(result.metadata, JSON.stringify({ adapterOid })).to.deep.equal({ projection: 'preserved' });
        expect(result.totalItems, JSON.stringify({ adapterOid })).to.equal(1);
        expect(result.items, JSON.stringify({ adapterOid })).to.deep.equal([{ compatibility: 'preserved' }]);
        expect(mockStorageService.create.firstCall.args[1].redboxOid, JSON.stringify({ adapterOid })).to.equal(
          createOid
        );
        expect(
          mockSearchService.index.calledWithExactly(
            createOid,
            sinon.match({ redboxOid: createOid, metadata: { title: 'Bootstrap record' } })
          ),
          JSON.stringify({ adapterOid })
        ).to.equal(true);
        expect(
          mockStorageService.createRecordAudit.firstCall.args[0].redboxOid,
          JSON.stringify({ adapterOid })
        ).to.equal(createOid);
      }
    });

    it('waits for bootstrap-safe index acceptance before returning the successful response', async function () {
      const createOid = 'bootstrap-awaited-index';
      mockStorageService.create.resolves({
        success: true,
        oid: createOid,
        applicationState: 'applied',
        message: 'created',
      });
      mockStorageService.getMeta.resolves({
        redboxOid: createOid,
        metadata: { title: 'Bootstrap record' },
        metaMetadata: { type: 'bootstrap-record' },
      });
      sinon.stub(RecordsService, 'auditRecord').resolves();
      let resolveAcceptance!: (accepted: boolean) => void;
      const acceptance = new Promise<boolean>(resolve => {
        resolveAcceptance = resolve;
      });
      let signalIndexCalled!: () => void;
      const indexCalled = new Promise<void>(resolve => {
        signalIndexCalled = resolve;
      });
      mockSearchService.index.callsFake(() => {
        signalIndexCalled();
        return acceptance;
      });

      let returned = false;
      const resultPromise = RecordsService.create(
        { id: 'brand-1' },
        { redboxOid: createOid, metadata: { title: 'Bootstrap record' } },
        {},
        { username: 'bootstrap-service' },
        false,
        false
      ).then((result: any) => {
        returned = true;
        return result;
      });

      await indexCalled;
      await Promise.resolve();
      expect(returned).to.equal(false);
      resolveAcceptance(true);
      const result = await resultPromise;

      expect(result.outcome).to.equal('saved');
      expect(result.message).to.equal('created');
    });

    it('reports bounded bootstrap-safe indexing warnings for false, rejection, and unavailability', async function () {
      const createOid = 'bootstrap-index-warning';
      mockStorageService.create.resolves({
        success: true,
        oid: createOid,
        applicationState: 'applied',
        message: 'created',
      });
      mockStorageService.getMeta.resolves({
        redboxOid: createOid,
        metadata: { title: 'Bootstrap record' },
        metaMetadata: { type: 'bootstrap-record' },
      });
      sinon.stub(RecordsService, 'auditRecord').resolves();
      const scenarios = [
        { name: 'false acceptance', configure: () => mockSearchService.index.resolves(false), called: true },
        {
          name: 'rejection',
          configure: () => mockSearchService.index.rejects(new Error('private index failure')),
          called: true,
        },
        {
          name: 'unavailable service',
          configure: () => {
            RecordsService.searchService = undefined;
          },
          called: false,
        },
      ];

      for (const scenario of scenarios) {
        mockStorageService.create.resetHistory();
        mockStorageService.getMeta.resetHistory();
        mockSearchService.index.resetHistory();
        RecordsService.searchService = mockSearchService;
        scenario.configure();

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { redboxOid: createOid, metadata: { title: 'Bootstrap record' } },
          {},
          { username: 'bootstrap-service' },
          false,
          false
        );

        expect(result.wasPersisted(), scenario.name).to.equal(true);
        expect(result.outcome, scenario.name).to.equal('saved-with-warnings');
        expect(result.message, scenario.name).to.equal('created');
        expect(result.problems, scenario.name).to.deep.equal([
          {
            kind: 'processing',
            phase: 'post-save',
            issues: [{ code: 'record-index-failed', message: '@record-save-record-index-failed' }],
          },
        ]);
        expect(mockSearchService.index.called, scenario.name).to.equal(scenario.called);
      }
      RecordsService.searchService = mockSearchService;
      expect(JSON.stringify(domain.log.warn.args)).not.to.contain('private index failure');
    });
  });

  describe('create save outcomes', function () {
    it('keeps a translated regex hook rejection as a non-write validation failure with its field pointer', async function () {
      domain.services.triggerservice = triggers();
      const translation = Reflect.get(collaborators, 'TranslationService') as { t: sinon.SinonStub };
      translation.t.returns('The translated field message');
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { workspaces: { invalid: true } } },
        {
          name: 'rdmp',
          searchable: false,
          hooks: {
            onCreate: {
              pre: [
                {
                  function: 'trigger.validateFieldUsingRegex',
                  options: {
                    fieldDBName: 'metadata.workspaces',
                    errorLanguageCode: '@test-invalid-list',
                    regexPattern: '(?!)',
                    allowNulls: false,
                  },
                },
              ],
            },
          },
        },
        { username: 'user-1' },
        true,
        false
      );
      expect(result.outcome).to.equal('not-saved');
      expect(recordSaveFailureStatus(result)).to.equal(400);
      expect(result.problems[0].kind).to.equal('validation');
      expect(recordSaveDisplayErrors(result, 'Fallback')).to.deep.equal([
        {
          code: 'field-validation',
          title: '@test-invalid-list',
          source: { pointer: '/metadata/workspaces' },
        },
      ]);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('returns a typed not-saved result for a storage rejection', async function () {
      mockStorageService.create.resolves({ success: false, oid: 'new-record-123', applicationState: 'not-applied' });

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: {} },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('save-not-applied');
    });

    it('returns an unknown result when storage cannot confirm a configured create', async function () {
      mockStorageService.create.resolves({ success: false, oid: 'new-record-123' });

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: {} },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('unknown');
      expect(result.problems[0].issues[0].code).to.equal('save-unknown');
    });

    it('converts malformed create hooks into a pre-save problem', async function () {
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: {} },
        { name: 'rdmp', hooks: { onCreate: { pre: [{ function: '({ invalid: true })' }] } }, searchable: false },
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('invalid-hook-configuration');
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('stops before persistence when the attachment journal cannot be prepared', async function () {
      const markMutation = sinon.stub().resolves(true);
      domain.services.attachmentmetadataservice = {
        prepareMutations: sinon.stub().rejects(new Error('journal unavailable')),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation,
      };
      collaborators.FormsService.getForm.resolves({
        name: 'default-form',
        configuration: { attachmentFields: ['attachments'] },
      });
      collaborators.FormsService.getFormByName.returns(
        of({ name: 'default-form', configuration: { attachmentFields: ['attachments'] } })
      );

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { attachments: [{ fileId: 'file-1' }] } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('attachment-journal-failed');
      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(markMutation.calledOnce).to.equal(true);
    });
  });

  describe('opt-in form metadata write policy', function () {
    const brand = { id: 'brand-1', roles: [{ id: 'local-admin', name: 'Admin' }] };
    const oid = 'record-123';
    const type = { name: 'rdmp', searchable: false, hooks: {}, definitionSettings: { enforceFormWritePolicy: true } };
    const snapshot = {
      redboxOid: oid,
      revision: 7,
      metadata: { 'legacy:key': { name: 'saved' }, adminOnly: 'old', scratch: 'old scratch' },
      metaMetadata: { type: 'rdmp', form: 'default-form', brandId: brand.id },
      authorization: { edit: ['editor'], editRoles: [] },
      workflow: { stage: 'draft' },
    };

    beforeEach(function () {
      collaborators.RecordTypesService.get.returns(of(type));
      mockStorageService.getCapabilities = sinon.stub().returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION });
      mockStorageService.getMeta.callsFake(async () => structuredClone(snapshot));
      mockStorageService.updateMeta.resolves({ success: true, oid, applicationState: 'applied', committedRevision: 8 });
      mockFormsService.getFormByName.returns(of({
        name: 'default-form', branding: brand.id,
        configuration: {
          name: 'default-form',
          metadataWritePolicy: {
            'legacy:key': { readOnly: true },
            previouslyAbsent: { readOnly: true },
            adminOnly: { editRoles: ['Admin'] },
            scratch: { transient: true },
          },
        },
      }));
    });

    for (const [routeFamily, mode] of [['api', 'replace'], ['browser', 'merge']] as const) {
      it(`keeps the stored values and absence on ${routeFamily} ${mode} before pre-save hooks`, async function () {
        const metadata = { title: 'Updated', previouslyAbsent: 'attempt', adminOnly: 'attempt', scratch: { view: 'state' } };
        const actor = { username: 'editor', roles: [{ id: 'other-brand-admin', name: 'Admin' }] };
        const trigger = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
        const result = await RecordsService.updateMeta(
          brand, oid, { ...structuredClone(snapshot), metaMetadata: { ...snapshot.metaMetadata, form: 'forged-form' } },
          actor, true, false, {}, { metadata, mode },
          createRecordSaveContext({ routeFamily, operation: 'update' }),
          { kind: 'record-schema-service' }
        );
        expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
        expect(mockFormsService.getFormByName.calledWith('default-form', true, brand.id)).to.equal(true);
        const saved = { 'legacy:key': { name: 'saved' }, adminOnly: 'old', title: 'Updated' };
        expect(trigger.firstCall.args[1].metadata).to.deep.equal(saved);
        expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal(saved);
        expect(metadata).to.have.property('previouslyAbsent', 'attempt');
      });
    }

    it('permits an admin field edit using the current brand role ID', async function () {
      const metadata = { 'legacy:key': 'attempt', adminOnly: 'updated' };
      const result = await RecordsService.updateMeta(
        brand, oid, structuredClone(snapshot), { username: 'editor', roles: [{ id: 'local-admin' }] },
        true, false, {}, { metadata, mode: 'replace' }, createRecordSaveContext({ routeFamily: 'api' })
      );
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        'legacy:key': { name: 'saved' }, adminOnly: 'updated',
      });
    });

    it('accepts a trusted service change to a locked field and still removes transient metadata', async function () {
      const record = { ...structuredClone(snapshot), metadata: { ...snapshot.metadata, 'legacy:key': { name: 'new' } } };
      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'example.integration' }, authorization: { kind: 'service' },
        mutationClass: 'full-record', oid, record, brand, user: { username: 'editor' },
        triggerPostSaveTriggers: false,
      });
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        'legacy:key': { name: 'new' }, adminOnly: 'old',
      });
    });


    for (const storedFormName of ['retained-form', 'generated-view-only']) {
      it(`applies the configured baseline to a record saved with ${storedFormName}`, async function () {
        (domain.config as any).workflow = { rdmp: { draft: { config: { form: 'default-form' } } } };
        if (storedFormName === 'retained-form') {
          mockFormsService.getFormByName.withArgs(storedFormName).returns(of({
            name: storedFormName, branding: brand.id, configuration: { name: storedFormName },
          }));
        }
        const oldRecord = structuredClone(snapshot);
        oldRecord.metaMetadata.form = storedFormName;
        mockStorageService.getMeta.callsFake(async () => structuredClone(oldRecord));
        const result = await RecordsService.updateMetaInternal({
          actor: { kind: 'service', id: 'example.harvest' },
          authorization: { kind: 'service' },
          mutationClass: 'full-record',
          enforceWorkflowGuards: true,
          oid, record: oldRecord, brand, user: { username: 'editor' }, triggerPostSaveTriggers: false,
          metadata: { 'legacy:key': { name: 'incoming' }, adminOnly: 'incoming', title: 'Updated' },
        });
        expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
        expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
          'legacy:key': { name: 'saved' }, adminOnly: 'old', title: 'Updated',
        });
        expect(mockFormsService.getFormByName.calledWith('default-form', true, brand.id)).to.equal(true);
      });
    }

    it('combines retained-form restrictions with the current workflow forms', async function () {
      (domain.config as any).workflow = { rdmp: { draft: { config: { form: 'default-form' } } } };
      mockFormsService.getFormByName.withArgs('retained-form').returns(of({
        name: 'retained-form', branding: brand.id,
        configuration: { name: 'retained-form', metadataWritePolicy: { historical: { readOnly: true } } },
      }));
      const oldRecord = {
        ...structuredClone(snapshot), metadata: { ...snapshot.metadata, historical: 'kept' },
        metaMetadata: { ...snapshot.metaMetadata, form: 'retained-form' },
      };
      mockStorageService.getMeta.callsFake(async () => structuredClone(oldRecord));
      const result = await RecordsService.updateMeta(
        brand, oid, oldRecord, { username: 'editor' }, true, false, {},
        { metadata: { historical: 'attempt', adminOnly: 'attempt' }, mode: 'replace' }, createRecordSaveContext({ routeFamily: 'api' })
      );
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        'legacy:key': { name: 'saved' }, adminOnly: 'old', historical: 'kept',
      });
    });

    it('keeps a transfer exception within configured nested paths and role cascades', async function () {
      collaborators.RecordTypesService.get.returns(of({
        ...type,
        transferResponsibility: { fields: {
          owner: { fieldNames: { email: 'legacy:key.email' }, updateAlso: ['delegate'] },
          delegate: { updateField: 'previouslyAbsent' },
        } },
      }));
      const record = {
        ...structuredClone(snapshot),
        metadata: { 'legacy:key': { name: 'injected', email: 'new@example.test' }, adminOnly: 'attempt', previouslyAbsent: 'new' },
      };
      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'example.transfer' }, authorization: { kind: 'service' },
        mutationClass: 'full-record', oid, record, brand, user: { username: 'editor' },
        transferResponsibilityRole: 'owner', triggerPostSaveTriggers: false,
      });
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        'legacy:key': { name: 'saved', email: 'new@example.test' }, adminOnly: 'old', previouslyAbsent: 'new',
      });
    });

    it('rejects the last-write-wins candidate when a transfer advanced the restored field revision', async function () {
      let stored = structuredClone(snapshot);
      mockStorageService.getMeta.callsFake(async () => structuredClone(stored));
      mockStorageService.updateMeta.callsFake(async (_brand: any, _oid: any, candidate: any, _user: any, options: any) => {
        if (options.precondition.expectedRevision !== stored.revision) {
          return { success: false, oid, applicationState: 'not-applied', nonApplicationReason: 'stale-revision' };
        }
        stored = { ...candidate, revision: stored.revision + 1 };
        return { success: true, oid, applicationState: 'applied', committedRevision: stored.revision };
      });
      sinon.stub(RecordsService, 'triggerPreSaveTriggers').callsFake(async (_oid, candidate) => {
        stored = { ...stored, revision: 8, metadata: { ...stored.metadata, 'legacy:key': { name: 'successor' } } };
        return candidate;
      });
      const result = await RecordsService.updateMeta(
        brand, oid, structuredClone(snapshot), { username: 'editor' }, true, false, {},
        { metadata: { title: 'Unrelated edit' }, mode: 'merge' }, createRecordSaveContext({ routeFamily: 'api' })
      );
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(false);
      expect(result.problems[0].issues[0].code).to.equal('record-revision-stale');
      expect(mockStorageService.updateMeta.firstCall.args[4].precondition).to.deep.equal({
        requireRevision: true, expectedRevision: 7,
      });
      expect(stored.metadata['legacy:key']).to.deep.equal({ name: 'successor' });
    });

    it('removes transient data at creation and allows initial values for update-only locks', async function () {
      const metadata = { 'legacy:key': 'initial', adminOnly: 'initial', scratch: { view: 'state' } };
      mockStorageService.create.resolves({ success: true, applicationState: 'applied' });
      const result = await RecordsService.create(
        brand, { metadata, authorization: { edit: ['editor'] } }, type, { username: 'editor' }, true, false, undefined,
        createRecordSaveContext({ routeFamily: 'api' })
      );
      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(mockStorageService.create.firstCall.args[1].metadata).to.deep.equal({
        'legacy:key': 'initial', adminOnly: 'initial',
      });
    });

    it('requires the authoritative form for opted-in record types', async function () {
      mockFormsService.getFormByName.returns(of(null));
      const result = await RecordsService.updateMeta(
        brand, oid, structuredClone(snapshot), { username: 'editor' }, true, false, {}, undefined,
        createRecordSaveContext({ routeFamily: 'api' })
      );
      expect(result.wasPersisted()).to.equal(false);
      expect(mockStorageService.updateMeta.called).to.equal(false);
    });
  });

  describe('updateMeta save outcomes', function () {
    const updateRecord = () => ({
      metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
      metadata: {},
      authorization: {},
    });

    beforeEach(function () {
      mockStorageService.getMeta.resolves({
        redboxOid: 'record-123',
        ...updateRecord(),
        revision: 1,
      });
      collaborators.FormsService.getFormByName.returns(
        of({ name: 'default-form', configuration: { attachmentFields: [] } })
      );
      collaborators.RecordTypesService.get.returns(of({ name: 'rdmp', hooks: {}, searchable: false }));
    });

    it('returns not-saved when update persistence is explicitly rejected', async function () {
      mockStorageService.updateMeta.resolves({ success: false, applicationState: 'not-applied' });
      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        updateRecord(),
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('save-not-applied');
    });

    it('returns unknown when update persistence is ambiguous', async function () {
      mockStorageService.updateMeta.resolves({ success: false });
      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        updateRecord(),
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('unknown');
      expect(result.problems[0].issues[0].code).to.equal('save-unknown');
    });

    it('returns a pre-save problem when update journal reconciliation cannot be read', async function () {
      domain.services.attachmentmetadataservice = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().rejects(new Error('journal read failed')),
      };
      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        updateRecord(),
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('attachment-journal-failed');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('reports a warning when physical attachment work fails after metadata commits', async function () {
      domain.services.attachmentmetadataservice = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
      };
      mockDatastreamService.addDatastream = sinon.stub().rejects(new Error('upload failed'));
      collaborators.FormsService.getFormByName.returns(
        of({ name: 'default-form', configuration: { attachmentFields: ['attachments'] } })
      );
      mockStorageService.getMeta.resolves({
        redboxOid: 'record-123',
        metadata: { attachments: [{ attachmentId: 'a', fileId: 'new-file', pending: false }] },
      });

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        { ...updateRecord(), metadata: { attachments: [{ attachmentId: 'a', fileId: 'old-file' }] } },
        { username: 'user-1' },
        false,
        false,
        {},
        {
          metadata: { attachments: [{ attachmentId: 'a', fileId: 'new-file' }] },
          mode: 'replace',
        }
      );

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.problems[0].issues[0].code).to.equal('attachment-finalization-failed');
      expect(result.completion.attachments.status).to.equal('unknown');
    });
  });

  describe('authoritative record validation integration', function () {
    const baseRecord = (title = 'Original') => ({
      redboxOid: 'record-123',
      metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
      metadata: { title },
      workflow: { stage: 'draft' },
      authorization: { edit: ['user-1'], view: [], editRoles: [], viewRoles: [] },
    });

    const allowResult = (
      overrides: Partial<Omit<UnresolvedRecordValidationResult, 'status' | 'shouldBlock'>> = {}
    ): UnresolvedRecordValidationResult => ({
      status: 'unresolved',
      shouldBlock: false,
      mode: 'shadow',
      diagnostics: [],
      ...overrides,
    });

    const resolvedResult = (
      overrides: Partial<Omit<ResolvedRecordValidationResult, 'status'>> = {}
    ): ResolvedRecordValidationResult =>
      buildResolvedRecordValidationResult(
        {
          candidate: {
            metadata: {},
            metaMetadata: {
              brandId: 'brand-1',
              type: 'rdmp',
              form: 'default-form',
            },
          },
          writeKind: 'create',
          actor: { authenticated: true, roles: [] },
        },
        overrides
      );

    const blockingResult = (
      overrides: Partial<Omit<ResolvedRecordValidationResult, 'status'>> = {}
    ): ResolvedRecordValidationResult =>
      resolvedResult({
        shouldBlock: true,
        mode: 'enforce',
        blockingErrors: [{ message: '@validator-required', field: 'title', class: 'RequiredValidator' }],
        ...overrides,
      });

    const authorizeCreateFromStartingStep = (roleName = 'Researcher') => {
      const role = { id: `role-${roleName.toLowerCase()}`, name: roleName };
      collaborators.RolesService.getRole = sinon
        .stub()
        .callsFake((_brand: unknown, configuredName: string) => (configuredName === roleName ? role : null));
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({
          name: 'draft',
          config: {
            form: 'default-form',
            addJsonLdContext: false,
            authorization: { viewRoles: [roleName], editRoles: [roleName] },
          },
        })
      );
      return role;
    };

    const installAuthoritativeStorage = (initialRecord?: any) => {
      let committedRecord = initialRecord === undefined ? undefined : structuredClone(initialRecord);
      const storageIdentity = initialRecord
        ? {
            ...(initialRecord.id !== undefined ? { id: initialRecord.id } : {}),
            ...(initialRecord._id !== undefined ? { _id: initialRecord._id } : {}),
          }
        : {};
      const commit = (oid: string, candidate: any) => {
        committedRecord = {
          ...structuredClone(candidate),
          redboxOid: oid,
          ...storageIdentity,
        };
      };
      mockStorageService.getMeta.callsFake(async () =>
        committedRecord === undefined ? null : structuredClone(committedRecord)
      );
      mockStorageService.create.callsFake(async (_brand: unknown, candidate: any) => {
        const oid = String(candidate.redboxOid);
        commit(oid, candidate);
        return { success: true, oid, applicationState: 'applied' };
      });
      mockStorageService.updateMeta.callsFake(async (_brand: unknown, oid: string, candidate: any) => {
        commit(oid, candidate);
        return { success: true, oid, applicationState: 'applied' };
      });
      return { commit };
    };

    for (const permitted of [true, false]) {
      it(`${permitted ? 'saves an authorized' : 'blocks an unauthorized'} create with a preallocated OID and related-metadata validation`, async function () {
        const researcherRole = authorizeCreateFromStartingStep();
        installAuthoritativeStorage();
        const source = {
          redboxOid: 'related-activity-1',
          metaMetadata: { type: 'activity', brandId: 'brand-1', form: '' },
          metadata: { title: 'Authorized activity', privateValue: 'Not projected' },
          authorization: { view: ['user-1'], edit: [], viewRoles: [], editRoles: [] },
        };
        mockStorageService.getMeta.withArgs(source.redboxOid).callsFake(async () => structuredClone(source));
        const recordType = {
          name: 'rdmp', hooks: {}, searchable: false,
          relatedTo: [{
            id: 'activity', recordType: 'activity', localField: 'metadata.activityOid',
            foreignField: 'redboxOid', cardinality: 'one', direction: 'outbound',
            resolution: { metadataFields: ['/title'] },
          }],
        };
        collaborators.RecordTypesService.get.returns(of(recordType));
        const form: FormConfigFrame = {
          name: 'default-form', type: 'rdmp',
          validationOperations: {
            submit: { enabledValidationGroups: [], relatedMetadata: { relations: [{ relationId: 'activity', required: true }] } },
          },
          componentDefinitions: [{
            name: 'title', component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: { validators: [{
              class: 'jsonata-expression',
              config: { expression: '$relatedMetadata.activity.records[0].metadata.title = "Authorized activity"' },
            }] } },
          }],
        };
        domain.config.recordValidation = { mode: 'enforce', timeoutMs: 5_000 };
        domain.config.validators = { definitions: formValidatorsSharedDefinitions };
        domain.config.reusableFormDefinitions = {};
        const formRecord = { name: form.name, branding: 'brand-1', configuration: form } as FormAttributes;
        mockFormsService.getForm.resolves(formRecord);
        mockFormsService.getFormByName.returns(of(formRecord));
        const validationService = createValidation({
          loadRecordType: async () => recordType,
          loadStartingWorkflowStep: async () => ({ name: 'draft', starting: true, config: { form: 'default-form' } }),
          loadWorkflowSteps: async () => [],
          loadForm: async () => formRecord,
          resolveRelatedMetadata: (candidate, context, request) => RecordsService.resolveRelatedMetadata(candidate, context, request),
        });
        const validation = sinon.spy(validationService, 'resolve');
        const createAccess = sinon.spy(RecordsService, 'hasCreateAccess');
        domain.services.recordvalidationservice = validationService;
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Related create', activityOid: source.redboxOid } },
          recordType,
          { username: 'user-1', roles: permitted ? [researcherRole] : [] },
          false, false, undefined,
          createRecordSaveContext({ validationOperation: 'submit' })
        );
        expect(validation.calledOnce).to.equal(true);
        const candidate = validation.firstCall.args[0].candidate;
        expect(candidate.redboxOid).to.match(/^[a-f0-9]{32}$/);
        expect(result.outcome, JSON.stringify({ result, validation: await validation.firstCall.returnValue })).to.equal(permitted ? 'saved' : 'not-saved');
        expect(createAccess.calledOnce).to.equal(true);
        expect(await createAccess.firstCall.returnValue).to.equal(permitted);
        const storedRootReads = mockStorageService.getMeta.getCalls().filter((call: sinon.SinonSpyCall) => call.args[0] === candidate.redboxOid);
        for (const read of storedRootReads) {
          expect(permitted && read.calledAfter(mockStorageService.create.firstCall)).to.equal(true);
        }
        expect(mockStorageService.getMeta.calledWith(source.redboxOid)).to.equal(permitted);
        expect(mockStorageService.create.calledOnce).to.equal(permitted);
        if (permitted) {
          expect(result.oid).to.equal(candidate.redboxOid);
          const persisted = mockStorageService.create.firstCall.args[1];
          expect(persisted.metadata).to.deep.equal({ title: 'Related create', activityOid: source.redboxOid });
          expect(persisted).not.to.have.property('relatedMetadata');
          const validationResult = await validation.firstCall.returnValue;
          expect(validationResult.status).to.equal('resolved');
          if (validationResult.status === 'resolved') {
            expect(validationResult.resolved.expressionContext!.relatedMetadata!.activity.records[0].metadata).to.deep.equal({ title: 'Authorized activity' });
          }
        }
      });
    }

    const resolvedAllowResult = (
      candidate: RecordValidationCandidate,
      overrides: Partial<Omit<ResolvedRecordValidationResult, 'status' | 'transformedCandidate'>> = {}
    ): ResolvedRecordValidationResult =>
      resolvedResult({
        transformedCandidate: candidate,
        ...overrides,
      });

    const createSchemaResolution = (
      kind: 'resolved' | 'partial',
      enforcement: 'shadow' | 'enforce' = 'shadow',
      portal = 'portal',
      branding = 'brand-1'
    ) => {
      const document: Record<string, unknown> = {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $id: `/${encodeURIComponent(branding)}/${encodeURIComponent(portal)}/api/records/schemas/${'a'.repeat(64)}`,
        type: 'object',
      };
      const grant: Record<string, unknown> = {};
      return {
        kind,
        document,
        digest: 'a'.repeat(64),
        grant,
        metadata: {
          schemaKind: 'create',
          contractFormat: 'redbox-record-contract/1',
          completeness: kind === 'partial' ? 'partial' : 'complete',
          byteLength: 128,
          etag: `"sha256:${'a'.repeat(64)}"`,
          context: {
            brand: branding,
            portal,
            kind: 'create',
            recordType: 'rdmp',
            workflowStep: 'draft',
            form: 'default-form',
            operation: 'publish',
            unknownProperties: 'allow',
            enforcement,
          },
        },
      };
    };

    const updateSchemaResolution = (
      enforcement: 'shadow' | 'enforce' = 'enforce',
      unknownProperties: 'allow' | 'declared' = 'allow',
      operation = 'publish'
    ) => ({
      kind: 'resolved' as const,
      document: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $id: `/brand-1/portal/api/records/schemas/${'b'.repeat(64)}`,
        type: 'object',
        ...(unknownProperties === 'declared' ? { additionalProperties: false } : {}),
      },
      digest: 'b'.repeat(64),
      grant: {},
      metadata: {
        schemaKind: 'update' as const,
        contractFormat: 'redbox-record-contract/1' as const,
        completeness: 'complete' as const,
        byteLength: 128,
        etag: `"sha256:${'b'.repeat(64)}"`,
        context: {
          brand: 'brand-1',
          portal: 'portal',
          kind: 'update' as const,
          recordType: 'rdmp',
          workflowStep: 'draft',
          form: 'default-form',
          operation,
          unknownProperties,
          enforcement,
        },
      },
    });

    const enableRecordSchema = () => {
      domain.config.recordSchema = { enabled: 'true' };
      domain.config.auth = { ...domain.config.auth, defaultPortal: 'portal' };
    };

    const enableInternalRecordMutationStorage = () => {
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
    };

    const disabledRecordSchemaArtifacts = {
      documentMarker: 'private-disabled-schema-document-marker',
      digest: 'd'.repeat(64),
      immutableUrl: `/brand-1/portal/api/records/schemas/${'d'.repeat(64)}`,
      contractFormat: 'private-disabled-schema-contract-marker',
      completeness: 'private-disabled-schema-completeness-marker',
      enforcement: 'private-disabled-schema-enforcement-marker',
      grantMarker: 'private-disabled-schema-grant-marker',
      authorizationContextMarker: 'private-disabled-schema-authorization-context-marker',
    } as const;

    type RecordSchemaStorageSpies = {
      [Method in RecordSchemaStorageCapabilityMethod]: sinon.SinonStub<
        Parameters<NonNullable<StorageService[Method]>>,
        ReturnType<NonNullable<StorageService[Method]>>
      >;
    };

    const recordSchemaStorageSpies = (): RecordSchemaStorageSpies => ({
      putRecordSchemaArtifact: sinon.stub<
        Parameters<NonNullable<StorageService['putRecordSchemaArtifact']>>,
        ReturnType<NonNullable<StorageService['putRecordSchemaArtifact']>>
      >(),
      getRecordSchemaArtifact: sinon.stub<
        Parameters<NonNullable<StorageService['getRecordSchemaArtifact']>>,
        ReturnType<NonNullable<StorageService['getRecordSchemaArtifact']>>
      >(),
      listRecordSchemaArtifacts: sinon.stub<
        Parameters<NonNullable<StorageService['listRecordSchemaArtifacts']>>,
        ReturnType<NonNullable<StorageService['listRecordSchemaArtifacts']>>
      >(),
      touchRecordSchemaArtifact: sinon.stub<
        Parameters<NonNullable<StorageService['touchRecordSchemaArtifact']>>,
        ReturnType<NonNullable<StorageService['touchRecordSchemaArtifact']>>
      >(),
      putRecordSchemaReference: sinon.stub<
        Parameters<NonNullable<StorageService['putRecordSchemaReference']>>,
        ReturnType<NonNullable<StorageService['putRecordSchemaReference']>>
      >(),
      findRecordSchemaGrantForAuthorization: sinon.stub<
        Parameters<NonNullable<StorageService['findRecordSchemaGrantForAuthorization']>>,
        ReturnType<NonNullable<StorageService['findRecordSchemaGrantForAuthorization']>>
      >(),
      listRecordSchemaReferences: sinon.stub<
        Parameters<NonNullable<StorageService['listRecordSchemaReferences']>>,
        ReturnType<NonNullable<StorageService['listRecordSchemaReferences']>>
      >(),
    });

    const installDisabledRecordSchemaHarness = () => {
      const disabledResolution = {
        kind: 'resolved',
        document: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          privateMarker: disabledRecordSchemaArtifacts.documentMarker,
        },
        digest: disabledRecordSchemaArtifacts.digest,
        immutableUrl: disabledRecordSchemaArtifacts.immutableUrl,
        grant: {
          privateGrantData: disabledRecordSchemaArtifacts.grantMarker,
          authorizationContext: disabledRecordSchemaArtifacts.authorizationContextMarker,
        },
        metadata: {
          schemaKind: 'update',
          contractFormat: disabledRecordSchemaArtifacts.contractFormat,
          completeness: disabledRecordSchemaArtifacts.completeness,
          enforcement: disabledRecordSchemaArtifacts.enforcement,
        },
      };
      const schemaService = {
        resolveCreate: sinon.stub().resolves(disabledResolution),
        resolveUpdate: sinon.stub().resolves(disabledResolution),
        validateResolvedArtifact: sinon.stub().returns({
          kind: 'validated',
          valid: true,
          issues: [],
          truncated: false,
        }),
        persistSaveUsageReference: sinon.stub(),
      };
      const schemaStorage = recordSchemaStorageSpies();
      domain.config.recordSchema = { enabled: false };
      domain.services.recordschemaservice = schemaService;
      Object.assign(mockStorageService, schemaStorage);
      return { schemaService, schemaStorage };
    };

    const expectNoDisabledRecordSchemaDataPersisted = (candidate: unknown): void => {
      assertUnknownRecord(candidate);
      const persisted = JSON.stringify(candidate);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.documentMarker);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.digest);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.immutableUrl);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.contractFormat);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.completeness);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.enforcement);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.grantMarker);
      expect(persisted).not.to.include(disabledRecordSchemaArtifacts.authorizationContextMarker);
      expect(persisted).not.to.include('"schemaOutcome"');
    };

    const expectDisabledRecordSchemaInert = (harness: ReturnType<typeof installDisabledRecordSchemaHarness>): void => {
      expect(harness.schemaService.resolveCreate.notCalled).to.equal(true);
      expect(harness.schemaService.resolveUpdate.notCalled).to.equal(true);
      expect(harness.schemaService.validateResolvedArtifact.notCalled).to.equal(true);
      expect(harness.schemaService.persistSaveUsageReference.notCalled).to.equal(true);
      for (const capability of RECORD_SCHEMA_STORAGE_CAPABILITY_METHODS) {
        expect(harness.schemaStorage[capability].notCalled, capability).to.equal(true);
      }
    };

    const recordedSchemaUsageResult = (
      request: PersistRecordSchemaSaveUsageRequest
    ): Extract<PersistRecordSchemaSaveUsageResult, { readonly kind: 'recorded' }> => ({
      kind: 'recorded',
      reference: {
        digest: request.digest,
        referenceKey: `save:${createHash('sha256')
          .update(
            serializeRedboxCanonicalJsonV1({
              digest: request.digest,
              brand: request.brand,
              portal: request.portal,
              schemaKind: request.schemaKind,
              recordType: request.recordType,
              operation: request.operation,
              oid: request.oid,
              kind: 'save',
              saveIdentity: request.saveIdentity,
            }),
            'utf8'
          )
          .digest('hex')}`,
      },
    });

    const recordedSchemaUsage = (): sinon.SinonStub<
      [request: PersistRecordSchemaSaveUsageRequest],
      Promise<PersistRecordSchemaSaveUsageResult>
    > =>
      sinon
        .stub<[request: PersistRecordSchemaSaveUsageRequest], Promise<PersistRecordSchemaSaveUsageResult>>()
        .callsFake(async request => recordedSchemaUsageResult(request));

    const recordSchemaContext = (options: Parameters<typeof createRecordSaveContext>[0] = {}): RecordSaveContext =>
      createRecordSaveContext({ portal: 'portal', ...options });

    const richHtmlForm = (name = 'default-form'): FormConfigFrame => ({
      name,
      type: 'rdmp',
      componentDefinitions: [
        {
          name: 'description',
          component: { class: 'RichTextEditorComponent' },
          model: { class: 'RichTextEditorModel' },
        },
      ],
    });

    const businessValidationForm = (): FormConfigFrame => ({
      name: 'default-form',
      type: 'rdmp',
      componentDefinitions: [
        {
          name: 'title',
          component: {
            class: 'SimpleInputComponent',
            config: { type: 'text' },
          },
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'required' }] },
          },
        },
        {
          name: 'score',
          component: {
            class: 'SimpleInputComponent',
            config: { type: 'number' },
          },
          model: {
            class: 'SimpleInputModel',
            config: { validators: [{ class: 'min', config: { min: 10 } }] },
          },
        },
        {
          name: 'approval',
          component: {
            class: 'SimpleInputComponent',
            config: { type: 'text' },
          },
          model: {
            class: 'SimpleInputModel',
            config: {
              validators: [
                {
                  class: 'jsonata-expression',
                  config: { expression: '$ = "approved"' },
                },
              ],
            },
          },
        },
      ],
    });

    const successfulStorageResponse = (): StorageServiceResponse => {
      const response = new StorageServiceResponse();
      response.success = true;
      return response;
    };

    const installGeneratedSchemaValidationPipeline = () => {
      const form = businessValidationForm();
      domain.config.recordSchema = { ...recordSchema, enabled: true };
      domain.config.recordValidation = {
        mode: 'enforce',
        timeoutMs: 5_000,
        allowedRequestParameters: [],
      };
      domain.config.validators = {
        definitions: formValidatorsSharedDefinitions,
      };
      domain.config.reusableFormDefinitions = {};

      const validationDependencies: Partial<RecordValidationServiceDependencies> = {
        loadRecordType: async () => ({
          id: 'record-type-1',
          name: 'rdmp',
          recordValidation: { mode: 'enforce' },
        }),
        loadStartingWorkflowStep: async () => ({
          name: 'draft',
          starting: true,
          config: { form: 'default-form' },
        }),
        loadWorkflowStep: async (_recordType, step) => ({
          name: step,
          config: { form: 'default-form' },
        }),
        loadWorkflowSteps: async () => [],
        loadForm: async (formName, brand) => {
          const loadedForm: FormAttributes = {
            id: `form-${formName}`,
            name: formName,
            branding: brand,
            configuration: form,
          };
          return loadedForm;
        },
      };
      const validationService = createValidation(validationDependencies);
      const businessValidation = sinon.spy(validationService, 'resolve');
      domain.services.recordvalidationservice = validationService;

      const formRecord: FormAttributes = {
        id: 'form-default-form',
        name: 'default-form',
        branding: 'brand-1',
        configuration: form,
      };
      mockFormsService.getForm.resolves(formRecord);
      mockFormsService.getFormByName.returns(of(formRecord));

      const registry = new RecordContractContributorRegistry(
        createCoreRecordContractContributors().map(contributor => ({
          contributor,
          source: 'core' as const,
        }))
      );
      const schemaStorage = {
        putRecordSchemaArtifact: sinon.stub().callsFake(async () => successfulStorageResponse()),
        putRecordSchemaReference: sinon.stub().callsFake(async () => successfulStorageResponse()),
      };
      const schemaService = new RecordSchemaServices.RecordSchema({
        clock: Date.now, getContributorRegistrationIssues: () => [], getContributorComponentTypes: () => [],
        getConfiguredFormCandidates: () => [], authorizeUpdate: async () => false,
        getConfig: () => ({ ...recordSchema, enabled: true }),
        getStorageProvider: () => schemaStorage,
        getContributorRegistry: () => registry,
        resolveContractContext: async request => {
          if (request.kind !== 'create') throw new Error('Expected a create contract context.');
          return {
            publicContext: {
              brand: request.brand,
              portal: request.portal,
              kind: 'create',
              recordType: request.recordType,
              workflowStep: request.targetStep ?? 'draft',
              form: 'default-form',
              operation: request.operation ?? 'strict-all',
              unknownProperties: 'allow',
              enforcement: 'enforce',
            },
            resolution: {
              sourceFormFingerprint: 'c'.repeat(64),
              sourceForm: form,
              reusableFormDefinitions: {},
              actor: request.actor,
              formMode: 'edit',
              contextVariables: {},
            },
          };
        },
        buildContractFormConfig: async () => ({
          ok: true,
          effectiveForm: form,
        }),
        authorizeCreate: async () => true,
      });
      const resolveCreate = sinon.spy(schemaService, 'resolveCreate');
      const validateResolvedArtifact = sinon.spy(schemaService, 'validateResolvedArtifact');
      const persistSaveUsageReference = sinon.spy(schemaService, 'persistSaveUsageReference');
      domain.services.recordschemaservice = schemaService;

      return {
        businessValidation,
        persistSaveUsageReference,
        resolveCreate,
        schemaService,
        schemaStorage,
        validateResolvedArtifact,
      };
    };

    const installRichHtmlValidation = (
      mode: 'shadow' | 'enforce',
      htmlSanitizationMode: 'sanitize' | 'reject' = 'sanitize',
      executeValidators?: NonNullable<RecordValidationServiceDependencies['executeValidators']>,
      collectTransformations?: NonNullable<RecordValidationServiceDependencies['collectTransformations']>
    ) => {
      domain.config.recordValidation = { mode, timeoutMs: 5_000, allowedRequestParameters: [] };
      domain.config.record.form = { htmlSanitizationMode, returnMetadataOnSave: true };
      domain.config.dompurify = {
        profiles: {
          html: { USE_PROFILES: { html: true } },
          svg: { USE_PROFILES: { svg: true } },
        },
        defaultProfile: 'html',
      };
      domain.config.validators = { definitions: formValidatorsSharedDefinitions };
      domain.config.reusableFormDefinitions = {};
      collaborators.DomSanitizerService = new DomSanitizerServices.DomSanitizer({ config: domain.config, log: domain.log });
      const dependencies: Partial<RecordValidationServiceDependencies> = {
        loadRecordType: async () => ({ id: 'record-type-1', name: 'rdmp', recordValidation: { mode } }),
        loadStartingWorkflowStep: async () => ({
          name: 'draft',
          starting: true,
          config: { form: 'default-form' },
        }),
        loadWorkflowStep: async (_recordType, step) => ({ name: step, config: { form: `${step}-form` } }),
        loadWorkflowSteps: async () => [],
        loadForm: async (formName, brand) =>
          ({
            id: `form-${formName}`,
            name: formName,
            branding: brand,
            configuration: richHtmlForm(formName),
          }) as FormAttributes,
        ...(executeValidators
          ? {
              collectTransformations: async (form, checkDeadline) =>
                collectTransformations
                  ? await collectTransformations(form, checkDeadline)
                  : (
                      await new ValidatorFormConfigVisitor(domain.log, htmlInput()).startWithResult({
                        form,
                        transformationOnly: true,
                        checkDeadline,
                      })
                    ).transformations,
              executeValidators,
            }
          : {}),
      };
      const validationService = createValidation(dependencies);
      const resolve = sinon.spy(validationService, 'resolve');
      domain.services.recordvalidationservice = validationService;
      collaborators.FormsService.getForm.resolves({
        name: 'default-form',
        configuration: richHtmlForm(),
      });
      collaborators.FormsService.getFormByName.callsFake((formName: string) =>
        of({
          name: formName,
          configuration: richHtmlForm(formName),
        })
      );
      return { resolve };
    };

    it('rejects a public create with a missing or malformed authoritative record type', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const preHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      for (const recordType of [{}, { name: '../malformed-type' }]) {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Caller type is not authority' }, metaMetadata: { type: 'rdmp' } },
          recordType,
          { username: 'user-1' },
          true,
          true,
          undefined,
          createRecordSaveContext({ routeFamily: 'browser', operation: 'create' })
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0].issues[0].code).to.equal('record-validation-form-resolution-failed');
      }
      expect(preHook.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('keeps tokenless browser creates compatible unless the record type opts into strict form binding', async function () {
      const candidate = {
        metadata: { title: 'Compatibility create' },
        authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
      };
      const context = createRecordSaveContext({
        routeFamily: 'browser',
        operation: 'create',
        concurrency: { entityTagSupplied: false },
      });
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });

      for (const mode of ['last-write-wins', 'observe'] as const) {
        mockStorageService.create.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();
        const result = await RecordsService.create(
          { id: 'brand-1' },
          candidate,
          { name: 'rdmp', hooks: {}, searchable: false, concurrentModification: { mode } },
          { username: 'user-1' },
          true,
          false,
          undefined,
          context
        );

        expect(mockStorageService.create.calledOnce, mode).to.equal(true);
        expect(
          result.problems.flatMap((problem: any) => problem.issues).map((issue: any) => issue.code),
          mode
        ).not.to.include('form-definition-changed');
      }

      mockStorageService.create.resetHistory();
      collaborators.RecordValidationService.resolve.resetHistory();
      const strict = await RecordsService.create(
        { id: 'brand-1' },
        candidate,
        { name: 'rdmp', hooks: {}, searchable: false, concurrentModification: { mode: 'strict' } },
        { username: 'user-1' },
        true,
        false,
        undefined,
        context
      );

      expect(strict.outcome).to.equal('not-saved');
      expect(strict.problems[0].issues[0].code).to.equal('form-definition-changed');
      expect(strict.concurrency?.formFingerprint).to.match(/^sha256:[0-9a-f]{64}$/);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('validates the final pre-hook create candidate before attachment preparation or storage', async function () {
      const journal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
        rebindOid: sinon.stub().resolves(),
      };
      domain.services.attachmentmetadataservice = journal;
      collaborators.FormsService.getForm.resolves({
        name: 'default-form',
        configuration: { attachmentFields: ['attachments'] },
      });
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.callsFake(async (request: any) => {
        expect(request.candidate.metadata.title).to.equal('Mutated by pre-hook');
        expect(request.writeKind).to.equal('create');
        return blockingResult();
      });

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Original', attachments: [{ fileId: 'file-secret', pending: true }] } },
        {
          name: 'rdmp',
          hooks: {
            onCreate: {
              pre: [
                {
                  function:
                    defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, title: "Mutated by pre-hook" } })),
                },
              ],
            },
          },
          searchable: false,
        },
        { username: 'user-1' }
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({ kind: 'validation', phase: 'pre-save' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-failed');
      expect(journal.prepareMutations.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(mockDatastreamService.addDatastream?.notCalled ?? true).to.equal(true);
    });

    describe('workflow guard ordering and create ACLs', function () {
      const brand = { id: 'brand-1' };
      const actor = (name: string) => ({ username: 'user-1', roles: [{ id: `role-${name}`, name }] });
      const target = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { viewRoles: ['Reviewer', 'Other'], editRoles: ['Reviewer', 'Other'] },
        },
      };

      beforeEach(function () {
        collaborators.RolesService.getRole.callsFake((_brand: unknown, name: string) => ({ id: `role-${name}`, name }));
        collaborators.WorkflowStepsService.getFirst.returns(of({
          name: 'draft',
          config: {
            form: 'default-form',
            workflow: { stage: 'draft' },
            authorization: { viewRoles: ['Admin', 'Researcher', 'Librarians'], editRoles: ['Researcher', 'Librarians'] },
          },
        }));
        collaborators.WorkflowStepsService.get.returns(of(target));
        mockRecordValidationService.resolve.resolves(allowResult());
      });

      for (const denied of ['undeclared', 'role-denied', 'same-stage', 'save'] as const) {
        it(`runs no pre-save hooks for a ${denied} request`, async function () {
          const recordType = {
            name: 'rdmp',
            workflowGuards: {
              transitions: { draft: denied === 'undeclared' ? {} : { published: { roles: ['Reviewer'] } } },
              saves: { draft: { roles: ['Reviewer'] } },
            },
          };
          const user = actor('Researcher');
          collaborators.RecordTypesService.get.returns(of(recordType));
          const transitionHook = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');
          const saveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
          if (denied === 'undeclared' || denied === 'role-denied') {
            expect(await RecordsService.hasCreateAccess(brand, user, user.roles, 'rdmp', 'published')).to.equal(false);
            const created = await RecordsService.create(
              brand, { metadata: {} }, recordType, user, true, false, 'published',
              recordSchemaContext({ routeFamily: 'api', operation: 'create' })
            );
            expect(created.problems[0]?.issues[0]?.code).to.equal('record-validation-transition-unauthorized');
            expect(mockStorageService.create.notCalled).to.equal(true);
          }

          enableInternalRecordMutationStorage();
          const stored = { ...baseRecord(), revision: 1 };
          if (denied === 'same-stage') stored.workflow.stage = 'published';
          installAuthoritativeStorage(stored);
          const updated = await RecordsService.updateMeta(
            brand, stored.redboxOid, stored, user, true, false, denied === 'save' ? {} : target,
            { metadata: { title: 'Edited' }, mode: 'merge' },
            recordSchemaContext({ routeFamily: 'api', operation: denied === 'save' ? 'update' : 'transition' })
          );
          expect(updated.problems[0]?.issues[0]?.code).to.equal(
            denied === 'same-stage' ? 'record-revision-stale' : 'record-validation-transition-unauthorized'
          );
          expect(transitionHook.notCalled).to.equal(true);
          expect(saveHook.notCalled).to.equal(true);
          expect(mockStorageService.updateMeta.notCalled).to.equal(true);
        });
      }

      for (const schemaEnabled of [false, true]) {
        it(`uses the same initial and targeted grants for discovery and creation with schema enabled=${schemaEnabled}`, async function () {
          if (schemaEnabled) {
            enableRecordSchema();
            domain.services.recordschemaservice = {
              resolveCreate: sinon.stub().resolves(createSchemaResolution('resolved')),
              validateResolvedArtifact: sinon.stub().returns({ kind: 'validated', valid: true, issues: [], truncated: false }),
              persistSaveUsageReference: recordedSchemaUsage(),
            };
          }
          installAuthoritativeStorage();
          const recordType = {
            name: 'rdmp',
            searchable: false,
            workflowGuards: {
              managedRoles: ['Librarians', 'Reviewer'],
              transitions: { draft: { published: { condition: "<%= metadata.ready ? 'true' : '@not-ready' %>" } } },
            },
            hooks: {
              onCreate: { pre: [{ function: defineHook((_oid, record) => ({ ...record, metadata: { ready: true } })) }] },
            },
          };
          collaborators.RecordTypesService.get.returns(of(recordType));
          const create = async (name: string, step: string, allowed: boolean) => {
            const user = actor(name);
            expect(await RecordsService.hasCreateAccess(brand, user, user.roles, 'rdmp', step)).to.equal(allowed);
            const result = await RecordsService.create(
              brand, { metadata: {}, authorization: { viewRoles: [], editRoles: [] } }, recordType, user, true, false,
              step === 'draft' ? undefined : step, recordSchemaContext({ routeFamily: 'api', operation: 'create' })
            );
            expect(result.wasPersisted(), JSON.stringify(result.problems)).to.equal(allowed);
            if (!allowed) expect(result.problems[0]?.issues[0]?.code).to.equal('record-validation-edit-unauthorized');
          };

          await create('Researcher', 'draft', true);
          expect(mockStorageService.create.firstCall.args[1].authorization).to.deep.include({
            viewRoles: ['Admin', 'Researcher', 'Librarians'],
            editRoles: ['Researcher', 'Librarians'],
          });
          await create('Reviewer', 'published', true);
          expect(mockStorageService.create.secondCall.args[1].authorization).to.deep.include({
            viewRoles: ['Reviewer', 'Admin', 'Researcher'],
            editRoles: ['Reviewer', 'Researcher'],
          });
          await create('Librarians', 'published', false);
          await create('Other', 'published', false);
          expect(mockStorageService.create.calledTwice).to.equal(true);
        });
      }

      for (const operation of ['create', 'update', 'transition', 'postSync'] as const) {
        it(`checks the ${operation} guard against metadata after validation cleanup`, async function () {
          enableInternalRecordMutationStorage();
          const stored = { ...baseRecord(), revision: 1 };
          const { commit } = installAuthoritativeStorage(operation === 'create' ? undefined : stored);
          const rule = { condition: "<%= metadata.description ? 'true' : '@description-required' %>" };
          const postSync = operation === 'postSync';
          const recordType = {
            name: 'rdmp',
            searchable: false,
            workflowGuards: {
              transitions: { draft: { published: rule } },
              saves: operation === 'update' ? { draft: rule } : {},
            },
            hooks: postSync ? {
              onUpdate: { postSync: [{ function: defineHook((_oid, record) => ({ ...record, workflow: { stage: "published" } })) }] },
            } : {},
          };
          collaborators.RecordTypesService.get.returns(of(recordType));
          mockRecordValidationService.resolve.callsFake(async ({ candidate, phase }: RecordValidationRequest) => {
            if (postSync && phase === 'pre-save') return allowResult();
            return resolvedAllowResult({ ...candidate, metadata: { ...candidate.metadata, description: '' } });
          });
          mockStorageService.updateMeta.callsFake(async (_brand: unknown, oid: string, candidate: object) => {
            commit(oid, { ...candidate, revision: 2 });
            return { success: true, applicationState: 'applied', committedRevision: 2 };
          });

          const metadata = { description: '<script>ignored()</script>' };
          const user = actor('Reviewer');
          const result = operation === 'create'
            ? await RecordsService.create(
                brand, { metadata, authorization: stored.authorization }, recordType, user, true, false, 'published',
                recordSchemaContext({ routeFamily: 'api', operation: 'create' })
              )
            : await RecordsService.updateMeta(
                brand, stored.redboxOid, stored, user, true, postSync, operation === 'transition' ? target : {},
                { metadata, mode: 'merge' },
                recordSchemaContext({ routeFamily: 'api', operation: operation === 'transition' ? 'transition' : 'update' })
              );
          expect(result.outcome, JSON.stringify(result.problems)).to.equal(postSync ? 'saved-with-warnings' : 'not-saved');
          expect(result.problems[0]?.issues[0]?.message).to.equal('@description-required');
          expect(mockStorageService.create.notCalled).to.equal(true);
          expect(mockStorageService.updateMeta.callCount).to.equal(postSync ? 1 : 0);
          if (postSync) expect((await mockStorageService.getMeta(stored.redboxOid)).workflow.stage).to.equal('draft');
        });
      }

      it('treats a same-stage postSync write as a continuation of an authorised save', async function () {
        enableInternalRecordMutationStorage();
        const stored = { ...baseRecord(), revision: 1 };
        const { commit } = installAuthoritativeStorage(stored);
        collaborators.RecordTypesService.get.returns(of({
          name: 'rdmp',
          workflowGuards: { saves: { draft: { condition: "<%= metadata.ready ? 'true' : '@not-ready' %>" } } },
          hooks: { onUpdate: { postSync: [{ function: defineHook((_oid, record) => ({ ...record, metadata: { ready: false } })) }] } },
        }));
        mockStorageService.updateMeta.callsFake(
          async (_brand: unknown, oid: string, candidate: object, _user: unknown, options: { precondition: { expectedRevision: number } }) => {
            const committedRevision = options.precondition.expectedRevision + 1;
            commit(oid, { ...candidate, revision: committedRevision });
            return { success: true, applicationState: 'applied', committedRevision };
          }
        );
        const result = await RecordsService.updateMeta(
          brand, stored.redboxOid, stored, actor('Researcher'), true, true, {},
          { metadata: { ready: true }, mode: 'merge' }, recordSchemaContext({ routeFamily: 'api', operation: 'update' })
        );
        expect(result.outcome, JSON.stringify(result.problems)).to.equal('saved');
        expect(mockStorageService.updateMeta.calledTwice).to.equal(true);
        expect((await mockStorageService.getMeta(stored.redboxOid)).metadata.ready).to.equal(false);
      });

      it('checks ordinary save conditions after the update hook enriches the candidate', async function () {
        enableInternalRecordMutationStorage();
        const stored = { ...baseRecord(), revision: 1 };
        installAuthoritativeStorage(stored);
        collaborators.RecordTypesService.get.returns(of({
          name: 'rdmp',
          workflowGuards: { saves: { draft: { condition: "<%= metadata.ready ? 'true' : '@not-ready' %>" } } },
          hooks: { onUpdate: { pre: [{ function: defineHook((_oid, record) => ({ ...record, metadata: { ready: true } })) }] } },
        }));
        mockStorageService.updateMeta.resolves({ success: true, applicationState: 'applied', committedRevision: 2 });
        const result = await RecordsService.updateMeta(
          brand, stored.redboxOid, stored, actor('Researcher'), true, false, {},
          { metadata: { ready: false }, mode: 'merge' }, recordSchemaContext({ routeFamily: 'api', operation: 'update' })
        );
        expect(result.wasPersisted(), JSON.stringify(result.problems)).to.equal(true);
        expect(mockStorageService.updateMeta.firstCall.args[2].metadata.ready).to.equal(true);
      });
    });

    it('runs create structural validation on the normalized operation and raw metadata in the exact save order', async function () {
      enableRecordSchema();
      const researcherRole = authorizeCreateFromStartingStep();
      domain.config.recordValidation = { mode: 'shadow' };
      const rawMetadata = { title: 'Raw title', nested: { count: 1 } };
      const callerRecord = {
        metadata: structuredClone(rawMetadata),
        authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
      };
      const resolution = createSchemaResolution('resolved', 'shadow', 'tenant-portal', 'default');
      resolution.document['x-private-test-marker'] = 'private-schema-document-marker';
      resolution.grant = {
        privateGrantData: 'private-grant-marker',
        authorizationContext: { subject: 'private-authorization-context-marker' },
      };
      const resolveCreate = sinon.stub().resolves(resolution);
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveCreate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      const authorize = sinon.spy(RecordsService, 'hasPublicEditAuthorization');
      const transitionMetadata = sinon.spy(RecordsService as any, 'transitionWorkflowStepMetadata');
      const initializeMetadata = sinon.spy(RecordsService as any, 'initRecordMetaMetadata');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const businessValidation = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      businessValidation.resolves(allowResult());

      const result = await RecordsService.create(
        { id: 'brand-1', name: 'default' },
        callerRecord,
        { name: 'rdmp', hooks: {}, searchable: false },
        {
          username: 'user-1',
          roles: [researcherRole, { id: 'role-publisher', name: 'Publisher' }],
        },
        true,
        false,
        undefined,
        recordSchemaContext({
          routeFamily: 'api',
          operation: 'create',
          portal: '  tenant-portal  ',
          validationOperation: '  publish  ',
        })
      );

      expect(result.outcome).to.equal('saved');
      expect(resolveCreate.calledOnce).to.equal(true);
      expect(resolveCreate.firstCall.firstArg).to.deep.include({
        brand: 'brand-1',
        branding: 'default',
        portal: 'tenant-portal',
        recordType: 'rdmp',
        operation: 'publish',
        targetStep: undefined,
        caller: {
          brand: { id: 'brand-1', name: 'default' },
          user: {
            username: 'user-1',
            roles: [researcherRole, { id: 'role-publisher', name: 'Publisher' }],
          },
        },
      });
      expect(
        isInternalRecordSchemaAuthorizationCapability(resolveCreate.firstCall.firstArg.internalAuthorizationCapability)
      ).to.equal(true);
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0]).to.deep.include({
        digest: 'a'.repeat(64),
        schemaKind: 'create',
        input: rawMetadata,
      });
      expect(validateResolvedArtifact.firstCall.args[0].document).to.equal(resolution.document);
      expect(callerRecord.metadata).to.deep.equal(rawMetadata);
      expect(authorize.calledBefore(resolveCreate)).to.equal(true);
      expect(resolveCreate.calledBefore(validateResolvedArtifact)).to.equal(true);
      expect(validateResolvedArtifact.calledBefore(transitionMetadata)).to.equal(true);
      expect(transitionMetadata.calledBefore(collaborators.FormsService.getForm)).to.equal(true);
      expect(collaborators.FormsService.getForm.calledBefore(initializeMetadata)).to.equal(true);
      expect(initializeMetadata.calledBefore(preSaveHook)).to.equal(true);
      expect(preSaveHook.calledBefore(businessValidation)).to.equal(true);
      expect(businessValidation.calledBefore(mockStorageService.create)).to.equal(true);
      expect(mockStorageService.create.calledBefore(persistSaveUsageReference)).to.equal(true);
      expect(
        persistSaveUsageReference.calledOnceWithExactly({
          digest: 'a'.repeat(64),
          brand: 'default',
          portal: 'tenant-portal',
          schemaKind: 'create',
          recordType: 'rdmp',
          oid: result.oid,
          operation: 'publish',
          saveIdentity: result.requestId,
        })
      ).to.equal(true);
      expect(result.schemaOutcome).to.deep.equal({
        digest: 'a'.repeat(64),
        immutableUrl: `/default/tenant-portal/api/records/schemas/${'a'.repeat(64)}`,
        completeness: 'complete',
        enforcement: 'shadow',
      });
      const storageCandidates = [
        ...mockStorageService.create.getCalls().map((call: { readonly args: readonly unknown[] }) => call.args[1]),
        ...mockStorageService.updateMeta.getCalls().map((call: { readonly args: readonly unknown[] }) => call.args[2]),
      ];
      expect(storageCandidates).to.have.length.greaterThan(0);
      for (const candidate of storageCandidates) {
        const persisted = JSON.stringify(candidate);
        expect(persisted).not.to.include('private-schema-document-marker');
        expect(persisted).not.to.include('private-grant-marker');
        expect(persisted).not.to.include('private-authorization-context-marker');
        expect(persisted).not.to.include('"schemaOutcome"');
        expect(persisted).not.to.include('"immutableUrl"');
        expect(persisted).not.to.include('"completeness"');
        expect(persisted).not.to.include('"enforcement"');
        expect(persisted).not.to.include('a'.repeat(64));
      }
      expect(persistSaveUsageReference.firstCall.args[0]).to.have.all.keys(
        'digest',
        'brand',
        'portal',
        'schemaKind',
        'recordType',
        'oid',
        'operation',
        'saveIdentity'
      );
      expect(JSON.stringify(result.problems)).not.to.include(result.schemaOutcome?.digest);
    });

    it('rejects a public create before schema resolution when submitted authorization self-grants edit access', async function () {
      enableRecordSchema();
      const creatorRole = { id: 'role-creator', name: 'Creator' };
      const deniedRole = { id: 'role-denied', name: 'Denied' };
      collaborators.RolesService.getRole = sinon
        .stub()
        .callsFake((_brand: unknown, name: string) => (name === 'Creator' ? creatorRole : null));
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({
          name: 'draft',
          config: {
            form: 'default-form',
            authorization: { viewRoles: ['Creator'], editRoles: ['Creator'] },
          },
        })
      );
      const resolveCreate = sinon.stub().resolves(createSchemaResolution('resolved', 'enforce'));
      const putRecordSchemaReference = sinon.stub();
      domain.services.recordschemaservice = {
        resolveCreate,
        validateResolvedArtifact: sinon.stub().returns({
          kind: 'validated',
          valid: true,
          issues: [],
          truncated: false,
        }),
        persistSaveUsageReference: sinon.stub(),
      };
      mockStorageService.putRecordSchemaReference = putRecordSchemaReference;

      const result = await RecordsService.create(
        { id: 'brand-1', name: 'default' },
        {
          metadata: { title: 'self-grant attempt' },
          authorization: { edit: ['denied-user'], view: ['denied-user'] },
        },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'denied-user', roles: [deniedRole] },
        true,
        true,
        undefined,
        recordSchemaContext({ routeFamily: 'api', operation: 'create', portal: 'portal' })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({ kind: 'authorization', phase: 'pre-save' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-edit-unauthorized');
      expect(resolveCreate.notCalled).to.equal(true);
      expect(putRecordSchemaReference.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('keeps a confirmed create saved-with-warnings when its schema usage reference cannot be persisted', async function () {
      enableRecordSchema();
      const researcherRole = authorizeCreateFromStartingStep();
      domain.config.recordValidation = { mode: 'enforce' };
      const resolveCreate = sinon.stub().resolves(createSchemaResolution('resolved', 'enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      const persistSaveUsageReference = sinon.stub().callsFake((request: PersistRecordSchemaSaveUsageRequest) => ({
        kind: 'write-failed',
        stage: 'save-reference',
        failureKind: 'storage-unavailable',
        code: 'record-schema.storage-unavailable',
        retryable: true,
        reference: recordedSchemaUsageResult(request).reference,
      }));
      domain.services.recordschemaservice = {
        resolveCreate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      domain.log.error.throws(new Error('diagnostic sink unavailable'));
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      const result = await RecordsService.create(
        { id: 'brand-1' },
        {
          metadata: { title: 'Persisted before usage failure' },
          authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
        },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1', roles: [researcherRole] },
        false,
        false,
        undefined,
        recordSchemaContext({ routeFamily: 'api', operation: 'create', validationOperation: 'publish' })
      );

      expect(mockStorageService.create.calledOnce).to.equal(true);
      expect(persistSaveUsageReference.calledOnce).to.equal(true);
      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.wasPersisted()).to.equal(true);
      expect(result.schemaOutcome).to.deep.equal({
        digest: 'a'.repeat(64),
        immutableUrl: `/brand-1/portal/api/records/schemas/${'a'.repeat(64)}`,
        completeness: 'complete',
        enforcement: 'enforce',
      });
      expect(result.problems).to.deep.equal([
        {
          kind: 'system',
          phase: 'post-save',
          issues: [
            {
              code: 'record-schema-save-usage-failed',
              message: '@record-schema-save-usage-failed',
            },
          ],
        },
      ]);
      expect(domain.log.error.lastCall.args[1]).to.deep.equal({
        event: 'record_schema_save_usage_persistence_failed',
        schema_kind: 'create',
        result: 'write-failed',
        code: 'record-schema.storage-unavailable',
      });
      expect(JSON.stringify(domain.log.error.lastCall.args)).not.to.include('Persisted before usage failure');
      expect(JSON.stringify(domain.log.error.lastCall.args)).not.to.include('a'.repeat(64));
    });

    it('normalizes a mismatched schema usage reference after persistence', async function () {
      enableRecordSchema();
      const persistSaveUsageReference = sinon.stub().callsFake((request: PersistRecordSchemaSaveUsageRequest) => ({
        kind: 'recorded',
        reference: {
          ...recordedSchemaUsageResult(request).reference,
          digest: 'b'.repeat(64),
        },
      }));
      domain.services.recordschemaservice = {
        resolveCreate: sinon.stub().resolves(createSchemaResolution('resolved', 'enforce')),
        validateResolvedArtifact: sinon.stub().returns({
          kind: 'validated',
          valid: true,
          issues: [],
          truncated: false,
        }),
        persistSaveUsageReference,
      };
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Persist despite mismatched usage reference' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        false,
        false,
        undefined,
        recordSchemaContext()
      );

      expect(mockStorageService.create.calledOnce).to.equal(true);
      expect(persistSaveUsageReference.calledOnce).to.equal(true);
      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.wasPersisted()).to.equal(true);
      expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'post-save' });
      expect(domain.log.error.lastCall.args[1]).to.deep.equal({
        event: 'record_schema_save_usage_persistence_failed',
        schema_kind: 'create',
        result: 'unavailable',
        code: 'record-schema.storage-unavailable',
      });
    });

    it('keeps required, range, and custom validator summaries annotation-only in a generated schema artifact', async function () {
      const { schemaService } = installGeneratedSchemaValidationPipeline();
      const resolution = await schemaService.resolveCreate({
        brand: 'brand-1',
        portal: 'portal',
        recordType: 'rdmp',
        caller: {
          brand: { id: 'brand-1' } as BrandingModel,
          user: Object.assign(new UserModel(), { username: 'user-1' }),
        },
      });
      expect(resolution.kind).to.equal('resolved');
      if (resolution.kind !== 'resolved') throw new Error('Expected a generated create schema artifact.');

      expect(resolution.document).not.to.have.property('required');
      expect(resolution.document.properties?.score).not.to.have.property('minimum');
      expect(resolution.document['x-redbox-validation']).to.deep.include.members([
        {
          code: 'form.required',
          pointers: ['/title'],
          groups: [],
          operations: [],
          blocking: true,
        },
        {
          code: 'form.min',
          pointers: ['/score'],
          groups: [],
          operations: [],
          blocking: true,
        },
        {
          code: 'form.custom',
          pointers: ['/approval'],
          groups: [],
          operations: [],
          blocking: true,
        },
      ]);
      expect(
        schemaService.validateResolvedArtifact({
          document: resolution.document,
          digest: resolution.digest,
          schemaKind: 'create',
          input: { title: '', score: 9, approval: 'rejected' },
        })
      ).to.deep.equal({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
    });

    it('runs the create business validator once after schema validation and configured pre-save hooks', async function () {
      const researcherRole = authorizeCreateFromStartingStep();
      const { businessValidation, persistSaveUsageReference, resolveCreate, schemaStorage, validateResolvedArtifact } =
        installGeneratedSchemaValidationPipeline();
      const recordType = {
        name: 'rdmp',
        hooks: {
          onCreate: {
            pre: [
              {
                function:
                  defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, runBeforeValidatorCount: (record.metadata.runBeforeValidatorCount ?? 0) + 1 } })),
              },
            ],
          },
        },
        searchable: false,
      };
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const cases: readonly {
        name: string;
        metadata: Readonly<Record<string, unknown>>;
        expectedOutcome: 'saved' | 'not-saved';
        expectedClasses: readonly string[];
      }[] = [
        {
          name: 'business-valid',
          metadata: { title: 'Approved', score: 10, approval: 'approved' },
          expectedOutcome: 'saved',
          expectedClasses: [],
        },
        {
          name: 'business-invalid',
          metadata: { title: '', score: 9, approval: 'rejected' },
          expectedOutcome: 'not-saved',
          expectedClasses: ['required', 'min', 'jsonata-expression'],
        },
      ];

      for (const testCase of cases) {
        resolveCreate.resetHistory();
        validateResolvedArtifact.resetHistory();
        preSaveHook.resetHistory();
        businessValidation.resetHistory();
        persistSaveUsageReference.resetHistory();
        schemaStorage.putRecordSchemaReference.resetHistory();
        mockStorageService.create.resetHistory();
        const callerRecord = {
          metadata: structuredClone(testCase.metadata),
          authorization: { edit: ['user-1'], view: ['user-1'], editRoles: [], viewRoles: [] },
        };

        const result = await RecordsService.create(
          { id: 'brand-1' },
          callerRecord,
          recordType,
          { username: 'user-1', roles: [researcherRole] },
          true,
          false,
          undefined,
          recordSchemaContext({ routeFamily: 'api', operation: 'create' })
        );

        expect(result.outcome, testCase.name).to.equal(testCase.expectedOutcome);
        expect(resolveCreate.calledOnce, testCase.name).to.equal(true);
        expect(validateResolvedArtifact.calledOnce, testCase.name).to.equal(true);
        expect(validateResolvedArtifact.firstCall.args[0], testCase.name).to.deep.include({ input: testCase.metadata });
        expect(preSaveHook.calledOnce, testCase.name).to.equal(true);
        expect(businessValidation.calledOnce, testCase.name).to.equal(true);
        expect(resolveCreate.calledBefore(validateResolvedArtifact), testCase.name).to.equal(true);
        expect(validateResolvedArtifact.calledBefore(preSaveHook), testCase.name).to.equal(true);
        expect(preSaveHook.calledBefore(businessValidation), testCase.name).to.equal(true);
        const validationRequest: RecordValidationRequest = businessValidation.firstCall.args[0];
        expect(validationRequest.candidate.metadata, testCase.name).to.deep.include({
          ...testCase.metadata,
          runBeforeValidatorCount: 1,
        });
        expect(callerRecord.metadata, testCase.name).to.deep.equal(testCase.metadata);
        const validationResult: RecordValidationResult = await businessValidation.firstCall.returnValue;
        expect(validationResult.status, testCase.name).to.equal('resolved');
        if (validationResult.status !== 'resolved') {
          throw new Error(`Expected resolved business validation for ${testCase.name}.`);
        }
        expect(validationResult.shouldBlock, testCase.name).to.equal(testCase.expectedOutcome === 'not-saved');
        expect(
          validationResult.blockingErrors.map(issue => issue.class),
          testCase.name
        ).to.deep.equal(testCase.expectedClasses);

        if (testCase.expectedOutcome === 'saved') {
          expect(mockStorageService.create.calledOnce, testCase.name).to.equal(true);
          expect(businessValidation.calledBefore(mockStorageService.create), testCase.name).to.equal(true);
          expect(persistSaveUsageReference.calledOnce, testCase.name).to.equal(true);
          expect(result.schemaOutcome?.digest, testCase.name).to.match(/^[0-9a-f]{64}$/);
          expect(result.schemaOutcome, testCase.name).to.deep.include({
            completeness: 'complete',
            enforcement: 'enforce',
          });
          expect(schemaStorage.putRecordSchemaReference.calledTwice, testCase.name).to.equal(true);
          expect(schemaStorage.putRecordSchemaReference.secondCall.firstArg, testCase.name).to.deep.include({
            kind: 'save',
            schemaKind: 'create',
            oid: result.oid,
          });
        } else {
          expect(mockStorageService.create.notCalled, testCase.name).to.equal(true);
          expect(persistSaveUsageReference.notCalled, testCase.name).to.equal(true);
          expect(schemaStorage.putRecordSchemaReference.calledOnce, testCase.name).to.equal(true);
          expect(schemaStorage.putRecordSchemaReference.firstCall.firstArg.kind, testCase.name).to.equal('grant');
          expect(result.schemaOutcome, testCase.name).to.equal(undefined);
          expect(result.problems[0]).to.deep.include({ kind: 'validation', phase: 'pre-save' });
          expect(result.problems[0]).not.to.have.property('source');
          expect(
            result.problems[0].issues.map((issue: RecordSaveIssue) => issue.code),
            testCase.name
          ).to.deep.equal(testCase.expectedClasses.map(() => 'record-validation-failed'));
          expect(
            result.problems[0].issues.map((issue: RecordSaveIssue) => issue.class),
            testCase.name
          ).to.deep.equal(testCase.expectedClasses);
        }
      }
    });

    it('runs update and transition business validation once after raw-delta validation, merge, and hooks', async function () {
      enableRecordSchema();
      const resolveUpdate = sinon.stub().resolves(updateSchemaResolution('enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveUpdate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      const recordType = {
        name: 'rdmp',
        hooks: {
          onUpdate: {
            pre: [
              {
                function:
                  defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, updateRunBeforeValidatorCount: (record.metadata.updateRunBeforeValidatorCount ?? 0) + 1 } })),
              },
            ],
          },
          onTransitionWorkflow: {
            pre: [
              {
                function:
                  defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, transitionRunBeforeValidatorCount: (record.metadata.transitionRunBeforeValidatorCount ?? 0) + 1 } })),
              },
            ],
          },
        },
        searchable: false,
      };
      collaborators.RecordTypesService.get.returns(of(recordType));
      const authorize = sinon.spy(RecordsService, 'hasPublicEditAuthorization');
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const transitionPreSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');
      const businessValidation = mockRecordValidationService.resolve;
      const paths = [
        {
          name: 'api-update',
          routeFamily: 'api' as const,
          operation: 'update' as const,
          targetStep: undefined,
          expectedHookModes: ['onUpdate'],
          expectedHookMetadata: { updateRunBeforeValidatorCount: 1 },
        },
        {
          name: 'browser-update',
          routeFamily: 'browser' as const,
          operation: 'update' as const,
          targetStep: undefined,
          expectedHookModes: ['onUpdate'],
          expectedHookMetadata: { updateRunBeforeValidatorCount: 1 },
        },
        {
          name: 'api-transition',
          routeFamily: 'api' as const,
          operation: 'transition' as const,
          targetStep: 'submitted',
          expectedHookModes: ['onTransitionWorkflow', 'onUpdate'],
          expectedHookMetadata: {
            transitionRunBeforeValidatorCount: 1,
            updateRunBeforeValidatorCount: 1,
          },
        },
      ] as const;
      const cases = [
        {
          name: 'business-valid',
          metadata: { title: 'Approved', score: 10, approval: 'approved' },
          expectedOutcome: 'saved',
        },
        {
          name: 'business-invalid',
          metadata: { title: '', score: 9, approval: 'rejected' },
          expectedOutcome: 'not-saved',
        },
      ] as const;

      for (const path of paths) {
        for (const testCase of cases) {
          const stored = {
            ...baseRecord('Stored'),
            metadata: {
              title: 'Stored',
              score: 12,
              approval: 'approved',
              retained: 'keep',
            },
          };
          const rawDelta = structuredClone(testCase.metadata);
          mockStorageService.getMeta.resolves(structuredClone(stored));
          resolveUpdate.resetHistory();
          validateResolvedArtifact.resetHistory();
          authorize.resetHistory();
          applySubmission.resetHistory();
          preSaveHook.resetHistory();
          transitionPreSaveHook.resetHistory();
          businessValidation.resetHistory();
          persistSaveUsageReference.resetHistory();
          mockStorageService.updateMeta.resetHistory();
          businessValidation.callsFake(async (request: RecordValidationRequest): Promise<RecordValidationResult> => {
            const invalid = request.candidate.metadata.approval !== 'approved';
            return invalid
              ? blockingResult({
                  transformedCandidate: request.candidate,
                  blockingErrors: [
                    {
                      message: '@validator-error-required',
                      field: 'title',
                      class: 'required',
                    },
                    {
                      message: '@validator-error-min',
                      field: 'score',
                      class: 'min',
                    },
                    {
                      message: '@validator-error-jsonata-expression',
                      field: 'approval',
                      class: 'jsonata-expression',
                    },
                  ],
                })
              : resolvedAllowResult(request.candidate, { mode: 'enforce' });
          });

          const result = await RecordsService.updateMeta(
            { id: 'brand-1' },
            'record-123',
            structuredClone(stored),
            { username: 'user-1' },
            true,
            false,
            path.targetStep ? { name: path.targetStep } : {},
            { metadata: rawDelta, mode: 'merge' },
            recordSchemaContext({
              routeFamily: path.routeFamily,
              operation: path.operation,
              ...(path.targetStep ? { targetStep: path.targetStep } : {}),
            })
          );

          const label = `${path.name}/${testCase.name}`;
          expect(result.outcome, label).to.equal(testCase.expectedOutcome);
          expect(validateResolvedArtifact.calledOnce, label).to.equal(true);
          expect(validateResolvedArtifact.firstCall.args[0].input, label).to.deep.equal(testCase.metadata);
          expect(
            preSaveHook.getCalls().map((call: sinon.SinonSpyCall) => call.args[3]),
            label
          ).to.deep.equal(path.expectedHookModes);
          expect(transitionPreSaveHook.callCount, label).to.equal(path.operation === 'transition' ? 1 : 0);
          expect(businessValidation.calledOnce, label).to.equal(true);
          expect(authorize.calledBefore(resolveUpdate), label).to.equal(true);
          expect(resolveUpdate.calledBefore(validateResolvedArtifact), label).to.equal(true);
          expect(validateResolvedArtifact.calledBefore(applySubmission), label).to.equal(true);
          expect(applySubmission.calledBefore(preSaveHook), label).to.equal(true);
          expect(validateResolvedArtifact.calledBefore(preSaveHook), label).to.equal(true);
          if (path.operation === 'transition') {
            expect(validateResolvedArtifact.calledBefore(transitionPreSaveHook), label).to.equal(true);
          }
          expect(preSaveHook.calledBefore(businessValidation), label).to.equal(true);
          const validationRequest: RecordValidationRequest = businessValidation.firstCall.args[0];
          expect(validationRequest.writeKind, label).to.equal(path.operation);
          expect(validationRequest.candidate.metadata, label).to.deep.include({
            retained: 'keep',
            ...testCase.metadata,
            ...path.expectedHookMetadata,
          });
          expect(rawDelta, label).to.deep.equal(testCase.metadata);
          expect(stored.metadata, label).to.deep.equal({
            title: 'Stored',
            score: 12,
            approval: 'approved',
            retained: 'keep',
          });

          if (testCase.expectedOutcome === 'saved') {
            expect(mockStorageService.updateMeta.calledOnce, label).to.equal(true);
            expect(businessValidation.calledBefore(mockStorageService.updateMeta), label).to.equal(true);
            expect(persistSaveUsageReference.calledOnce, label).to.equal(true);
            expect(mockStorageService.updateMeta.calledBefore(persistSaveUsageReference), label).to.equal(true);
          } else {
            expect(mockStorageService.updateMeta.notCalled, label).to.equal(true);
            expect(persistSaveUsageReference.notCalled, label).to.equal(true);
            expect(result.problems[0]).to.deep.include({ kind: 'validation', phase: 'pre-save' });
            expect(result.problems[0]).not.to.have.property('source');
            expect(
              result.problems[0].issues.map((issue: RecordSaveIssue) => issue.code),
              label
            ).to.deep.equal(['record-validation-failed', 'record-validation-failed', 'record-validation-failed']);
          }
        }
      }
    });

    it('authorizes public no-ACL harvest creates from workflow roles in disabled, shadow, and enforce modes', async function () {
      const harvesterRole = { id: 'role-harvester', name: 'Harvester' };
      collaborators.RolesService.getRole.callsFake((_brand: unknown, roleName: string) =>
        roleName === harvesterRole.name ? harvesterRole : null
      );
      collaborators.WorkflowStepsService.getFirst.returns(
        of({
          name: 'draft',
          config: {
            form: 'default-form',
            addJsonLdContext: false,
            authorization: { viewRoles: ['Harvester'], editRoles: ['Harvester'] },
          },
        })
      );
      const resolveCreate = sinon.stub();
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveCreate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };

      for (const mode of ['disabled', 'shadow', 'enforce'] as const) {
        domain.config.recordSchema = { enabled: mode !== 'disabled' };
        domain.config.recordValidation = { mode: mode === 'disabled' ? 'shadow' : mode };
        resolveCreate.resetHistory();
        if (mode !== 'disabled') {
          resolveCreate.resolves(createSchemaResolution('resolved', mode));
        }
        validateResolvedArtifact.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();
        collaborators.RecordValidationService.resolve.resolves(
          allowResult({ mode: mode === 'disabled' ? 'shadow' : mode })
        );
        mockStorageService.create.resetHistory();

        const rawMetadata = { title: `Harvest ${mode}`, nested: { retained: true } };
        const harvestRequest = {
          harvestId: `harvest-${mode}`,
          metadata: structuredClone(rawMetadata),
        };
        const result = await RecordsService.create(
          { id: 'brand-1' },
          harvestRequest,
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'harvester', roles: [harvesterRole] },
          false,
          false,
          undefined,
          recordSchemaContext({ routeFamily: 'api', operation: 'create' })
        );

        expect(result.outcome, mode).to.equal('saved');
        expect(harvestRequest, mode).to.deep.equal({
          harvestId: `harvest-${mode}`,
          metadata: rawMetadata,
        });
        expect(mockStorageService.create.calledOnce, mode).to.equal(true);
        expect(mockStorageService.create.firstCall.args[1].authorization, mode).to.deep.include({
          viewRoles: ['Harvester'],
          editRoles: ['Harvester'],
        });
        expect(resolveCreate.called, mode).to.equal(mode !== 'disabled');
        expect(validateResolvedArtifact.called, mode).to.equal(mode !== 'disabled');
      }
    });

    it('rejects unauthorized public no-ACL harvest creates before schema resolution in every mode', async function () {
      const harvesterRole = { id: 'role-harvester', name: 'Harvester' };
      collaborators.RolesService.getRole.callsFake((_brand: unknown, roleName: string) =>
        roleName === harvesterRole.name ? harvesterRole : null
      );
      collaborators.WorkflowStepsService.getFirst.returns(
        of({
          name: 'draft',
          config: {
            form: 'default-form',
            addJsonLdContext: false,
            authorization: { viewRoles: ['Harvester'], editRoles: ['Harvester'] },
          },
        })
      );
      const resolveCreate = sinon.stub();
      const validateResolvedArtifact = sinon.stub();
      domain.services.recordschemaservice = { resolveCreate, validateResolvedArtifact };

      for (const mode of ['disabled', 'shadow', 'enforce'] as const) {
        domain.config.recordSchema = { enabled: mode !== 'disabled' };
        domain.config.recordValidation = { mode: mode === 'disabled' ? 'shadow' : mode };
        resolveCreate.resetHistory();
        if (mode !== 'disabled') {
          resolveCreate.resolves(createSchemaResolution('resolved', mode));
        }
        validateResolvedArtifact.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();
        mockStorageService.create.resetHistory();

        const harvestRequest = {
          harvestId: `unauthorized-${mode}`,
          metadata: { title: `Unauthorized harvest ${mode}` },
        };
        const result = await RecordsService.create(
          { id: 'brand-1' },
          harvestRequest,
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'researcher', roles: [{ id: 'role-researcher', name: 'Researcher' }] },
          false,
          false,
          undefined,
          recordSchemaContext({ routeFamily: 'api', operation: 'create' })
        );

        expect(result.outcome, mode).to.equal('not-saved');
        expect(result.problems[0].issues[0].code, mode).to.equal('record-validation-edit-unauthorized');
        expect(resolveCreate.notCalled, mode).to.equal(true);
        expect(validateResolvedArtifact.notCalled, mode).to.equal(true);
        expect(collaborators.RecordValidationService.resolve.notCalled, mode).to.equal(true);
        expect(mockStorageService.create.notCalled, mode).to.equal(true);
        expect(harvestRequest, mode).to.deep.equal({
          harvestId: `unauthorized-${mode}`,
          metadata: { title: `Unauthorized harvest ${mode}` },
        });
      }
    });

    for (const testCase of [
      { name: 'missing', record: {}, expectedInput: undefined },
      { name: 'null', record: { metadata: null }, expectedInput: null },
    ] as const) {
      it(`rejects ${testCase.name} raw create metadata instead of validating normalized empty metadata`, async function () {
        enableRecordSchema();
        const resolveCreate = sinon.stub().resolves(createSchemaResolution('resolved', 'enforce'));
        const validateResolvedArtifact = sinon.stub().callsFake((request: unknown) => {
          assertUnknownRecord(request);
          const input = request.input;
          const valid = input !== null && typeof input === 'object' && !Array.isArray(input);
          return {
            kind: 'validated',
            valid,
            issues: valid ? [] : [{ code: 'record-schema.type', pointer: '' }],
            truncated: false,
          };
        });
        domain.services.recordschemaservice = { resolveCreate, validateResolvedArtifact };

        const result = await RecordsService.create(
          { id: 'brand-1' },
          testCase.record,
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1' },
          false,
          false,
          undefined,
          recordSchemaContext()
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0]).to.deep.include({
          kind: 'validation',
          source: 'schema',
          phase: 'schema',
        });
        expect(result.problems[0].issues).to.deep.equal([
          {
            code: 'record-schema.type',
            message: '@record-schema.type',
            pointer: '',
          },
        ]);
        expect(validateResolvedArtifact.firstCall.args[0].input).to.equal(testCase.expectedInput);
        expect(mockStorageService.create.notCalled).to.equal(true);
      });
    }

    it('continues with advisory schema issues in shadow and stops before defaults or side effects in enforce', async function () {
      enableRecordSchema();
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.type', pointer: '/title', expected: { type: 'string' } }],
        truncated: false,
      });
      const resolveCreate = sinon.stub();
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveCreate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      for (const mode of ['shadow', 'enforce'] as const) {
        resolveCreate.reset();
        resolveCreate.resolves(createSchemaResolution('resolved', mode));
        validateResolvedArtifact.resetHistory();
        preSaveHook.resetHistory();
        collaborators.FormsService.getForm.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();
        collaborators.RecordValidationService.resolve.resolves(allowResult({ mode }));
        mockStorageService.create.resetHistory();

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 42 } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1' },
          true,
          false,
          undefined,
          recordSchemaContext()
        );

        expect(result.outcome, mode).to.equal(mode === 'shadow' ? 'saved-with-warnings' : 'not-saved');
        expect(result.problems).to.have.length(1);
        expect(result.problems[0]).to.deep.include({
          kind: 'validation',
          source: 'schema',
          phase: 'schema',
        });
        expect(result.problems[0].issues).to.deep.equal([
          {
            message: '@record-schema.type',
            code: 'record-schema.type',
            pointer: '/title',
            expected: { type: 'string' },
          },
        ]);
        expect(preSaveHook.called, mode).to.equal(mode === 'shadow');
        expect(collaborators.RecordValidationService.resolve.called, mode).to.equal(mode === 'shadow');
        expect(mockStorageService.create.called, mode).to.equal(mode === 'shadow');
        if (mode === 'enforce') {
          expect(collaborators.FormsService.getForm.notCalled).to.equal(true);
        }
      }
    });

    it('marks truncated schema diagnostics within the configured issue limit in shadow and enforce', async function () {
      enableRecordSchema();
      domain.config.recordSchema.limits = { maxDiagnostics: 2 };
      const resolveCreate = sinon.stub();
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: false,
        issues: [
          { code: 'record-schema.type', pointer: '/title', expected: { type: 'string' } },
          { code: 'record-schema.required', pointer: '/description' },
        ],
        truncated: true,
      });
      domain.services.recordschemaservice = { resolveCreate, validateResolvedArtifact };

      for (const mode of ['shadow', 'enforce'] as const) {
        resolveCreate.reset();
        resolveCreate.resolves(createSchemaResolution('resolved', mode));
        collaborators.RecordValidationService.resolve.resetHistory();
        collaborators.RecordValidationService.resolve.resolves(allowResult({ mode }));
        mockStorageService.create.resetHistory();

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 42 } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1' },
          false,
          false,
          undefined,
          recordSchemaContext()
        );

        expect(result.outcome, mode).to.equal(mode === 'shadow' ? 'saved-with-warnings' : 'not-saved');
        expect(result.problems[0].issues, mode).to.deep.equal([
          {
            code: 'record-schema.type',
            message: '@record-schema.type',
            pointer: '/title',
            expected: { type: 'string' },
          },
          {
            code: 'record-schema.limit-diagnostics',
            message: '@record-schema.limit-diagnostics',
            pointer: '',
          },
        ]);
        expect(result.problems[0].issues).to.have.length.at.most(domain.config.recordSchema.limits.maxDiagnostics);
        expect(mockStorageService.create.called, mode).to.equal(mode === 'shadow');
      }
    });

    it('validates a partial create artifact without treating completeness as a save warning', async function () {
      enableRecordSchema();
      const resolveCreate = sinon.stub().resolves(createSchemaResolution('partial', 'enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveCreate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      collaborators.RecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Partial but valid' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        false,
        false,
        undefined,
        recordSchemaContext()
      );

      expect(result.outcome).to.equal('saved');
      expect(result.problems).to.deep.equal([]);
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(mockStorageService.create.calledOnce).to.equal(true);
      expect(
        persistSaveUsageReference.calledOnceWithExactly({
          digest: 'a'.repeat(64),
          brand: 'brand-1',
          portal: 'portal',
          schemaKind: 'create',
          recordType: 'rdmp',
          oid: result.oid,
          operation: 'publish',
          saveIdentity: result.requestId,
        })
      ).to.equal(true);
      expect(result.schemaOutcome).to.deep.equal({
        digest: 'a'.repeat(64),
        immutableUrl: `/brand-1/portal/api/records/schemas/${'a'.repeat(64)}`,
        completeness: 'partial',
        enforcement: 'enforce',
      });
    });

    it('applies the existing rollout precedence to unavailable create schemas using the normalized operation', async function () {
      enableRecordSchema();
      domain.config.recordValidation = {
        mode: 'enforce',
        operations: { publish: { mode: 'enforce' } },
      };
      const resolveCreate = sinon.stub().resolves({
        kind: 'unavailable',
        stage: 'configuration',
        code: 'record-schema.unavailable',
      });
      const validateResolvedArtifact = sinon.stub();
      domain.services.recordschemaservice = { resolveCreate, validateResolvedArtifact };
      const context = recordSchemaContext({ validationOperation: '  publish  ' });
      const recordType = {
        name: 'rdmp',
        hooks: {},
        searchable: false,
        recordValidation: {
          mode: 'enforce',
          operations: { publish: { mode: 'shadow' } },
        },
      };

      const shadowResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Shadow unavailable' } },
        recordType,
        { username: 'user-1' },
        false,
        false,
        undefined,
        context
      );

      expect(shadowResult.outcome).to.equal('saved-with-warnings');
      expect(shadowResult.problems[0]).to.deep.include({
        kind: 'system',
        source: 'schema',
        phase: 'schema',
      });
      expect(shadowResult.problems[0].issues[0]).to.deep.equal({
        code: 'record-schema.unavailable',
        message: '@record-schema.unavailable',
      });
      expect(resolveCreate.firstCall.args[0].operation).to.equal('publish');
      expect(validateResolvedArtifact.notCalled).to.equal(true);

      resolveCreate.resetHistory();
      mockStorageService.create.resetHistory();
      recordType.recordValidation.operations.publish.mode = 'enforce';
      const enforceResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Enforce unavailable' } },
        recordType,
        { username: 'user-1' },
        false,
        false,
        undefined,
        context
      );

      expect(enforceResult.outcome).to.equal('not-saved');
      expect(enforceResult.problems[0].issues[0].code).to.equal('record-schema.unavailable');
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('rejects schema operation authorization failures in both rollout modes before create side effects', async function () {
      enableRecordSchema();
      const resolveCreate = sinon.stub().resolves({
        kind: 'context-failed',
        failureKind: 'forbidden',
        diagnosticCodes: ['record-validation-operation-role-unauthorized'],
      });
      const validateResolvedArtifact = sinon.stub();
      domain.services.recordschemaservice = { resolveCreate, validateResolvedArtifact };
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      for (const mode of ['shadow', 'enforce'] as const) {
        domain.config.recordValidation = { mode };
        resolveCreate.resetHistory();
        preSaveHook.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();
        mockStorageService.create.resetHistory();

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Unauthorized operation' } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1', roles: [{ name: 'Researcher' }] },
          true,
          false,
          undefined,
          recordSchemaContext({ validationOperation: 'publish' })
        );

        expect(result.outcome, mode).to.equal('not-saved');
        expect(result.problems[0]).to.deep.include({ kind: 'authorization', phase: 'pre-save' });
        expect(result.problems[0].issues[0].code).to.equal('record-validation-operation-unauthorized');
        expect(validateResolvedArtifact.notCalled).to.equal(true);
        expect(preSaveHook.notCalled).to.equal(true);
        expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
        expect(mockStorageService.create.notCalled).to.equal(true);
      }
    });

    it('leaves the non-schema create chain unchanged while record schemas are disabled', async function () {
      const schemaHarness = installDisabledRecordSchemaHarness();
      const authorize = sinon.spy(RecordsService, 'hasPublicEditAuthorization');
      const transitionMetadata = sinon.spy(RecordsService as any, 'transitionWorkflowStepMetadata');
      const initializeMetadata = sinon.spy(RecordsService as any, 'initRecordMetaMetadata');
      const transitionAuthorization = sinon.spy(RecordsService, 'hasTransitionRoleAuthorization');
      const transitionHook = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const businessValidation = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      businessValidation.resolves(allowResult());

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Schema disabled' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        true,
        false,
        'published'
      );

      expect(result.outcome).to.equal('saved');
      expect(result.success).to.equal(true);
      expect(result.problems).to.deep.equal([]);
      expect(result.schemaOutcome).to.equal(undefined);
      expectDisabledRecordSchemaInert(schemaHarness);
      expectNoDisabledRecordSchemaDataPersisted(mockStorageService.create.firstCall.args[1]);
      expect(transitionMetadata.calledBefore(collaborators.FormsService.getForm)).to.equal(true);
      expect(collaborators.FormsService.getForm.calledBefore(initializeMetadata)).to.equal(true);
      expect(initializeMetadata.calledBefore(authorize)).to.equal(true);
      expect(authorize.calledBefore(transitionAuthorization)).to.equal(true);
      expect(transitionAuthorization.calledBefore(transitionHook)).to.equal(true);
      expect(transitionHook.calledBefore(preSaveHook)).to.equal(true);
      expect(initializeMetadata.calledBefore(preSaveHook)).to.equal(true);
      expect(preSaveHook.calledBefore(businessValidation)).to.equal(true);
      expect(businessValidation.calledBefore(mockStorageService.create)).to.equal(true);
    });

    it('preserves baseline update outputs and legacy structural validation while record schemas are disabled', async function () {
      const schemaHarness = installDisabledRecordSchemaHarness();
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      const rawDelta = { title: 'Updated' };
      mockStorageService.getMeta.resolves(stored);
      const legacyStructuralValidation = sinon.spy(RecordsService, 'validateUpdateMetadataStructure');
      mockRecordValidationService.resolve.resolves(allowResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: rawDelta, mode: 'merge' },
        recordSchemaContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(result.outcome).to.equal('saved');
      expect(result.success).to.equal(true);
      expect(result.problems).to.deep.equal([]);
      expect(result.schemaOutcome).to.equal(undefined);
      expect(result.oid).to.equal('record-123');
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        title: 'Updated',
        retained: 'keep',
      });
      expectNoDisabledRecordSchemaDataPersisted(mockStorageService.updateMeta.firstCall.args[2]);
      expect(legacyStructuralValidation.calledOnceWithExactly(rawDelta)).to.equal(true);
      expect(rawDelta).to.deep.equal({ title: 'Updated' });
      expectDisabledRecordSchemaInert(schemaHarness);
    });

    it('preserves baseline transition outputs and workflow semantics while record schemas are disabled', async function () {
      const schemaHarness = installDisabledRecordSchemaHarness();
      const stored = baseRecord();
      const rawDelta = { title: 'Published' };
      mockStorageService.getMeta.resolves(stored);
      const transitionHook = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');
      const legacyStructuralValidation = sinon.spy(RecordsService, 'validateUpdateMetadataStructure');
      mockRecordValidationService.resolve.resolves(allowResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
        true,
        false,
        { name: 'published' },
        { metadata: rawDelta, mode: 'merge' },
        recordSchemaContext({
          routeFamily: 'api',
          operation: 'transition',
          targetStep: 'published',
        })
      );

      expect(result.outcome).to.equal('saved');
      expect(result.success).to.equal(true);
      expect(result.problems).to.deep.equal([]);
      expect(result.schemaOutcome).to.equal(undefined);
      expect(result.oid).to.equal('record-123');
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2]).to.deep.include({
        metadata: { title: 'Published' },
        workflow: { stage: 'published' },
      });
      expect(mockStorageService.updateMeta.firstCall.args[2].metaMetadata).to.include({
        type: 'rdmp',
        form: 'published-form',
        brandId: 'brand-1',
      });
      expectNoDisabledRecordSchemaDataPersisted(mockStorageService.updateMeta.firstCall.args[2]);
      expect(legacyStructuralValidation.calledOnceWithExactly(rawDelta)).to.equal(true);
      expect(transitionHook.calledOnce).to.equal(true);
      expect(rawDelta).to.deep.equal({ title: 'Published' });
      expectDisabledRecordSchemaInert(schemaHarness);
    });

    it('preserves baseline browser merge and array replacement while record schemas are disabled', async function () {
      const schemaHarness = installDisabledRecordSchemaHarness();
      const stored = {
        ...baseRecord(),
        metadata: {
          retained: 'keep',
          nested: { retained: true, values: [{ id: 'stored-nested' }] },
          values: [{ id: 'stored' }],
        },
      };
      const rawDelta = {
        nested: { incoming: true, values: [{ id: 'incoming-nested' }] },
        values: [{ id: 'incoming' }],
      };
      const baselineMetadata = {
        retained: 'keep',
        nested: {
          retained: true,
          incoming: true,
          values: [{ id: 'incoming-nested' }],
        },
        values: [{ id: 'incoming' }],
      };
      mockStorageService.getMeta.resolves(stored);
      const legacyStructuralValidation = sinon.spy(RecordsService, 'validateUpdateMetadataStructure');
      mockRecordValidationService.resolve.resolves(allowResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: rawDelta, mode: 'merge', arrayMergeMode: 'replace' },
        recordSchemaContext({ routeFamily: 'browser', operation: 'update' })
      );

      expect(result.outcome).to.equal('saved');
      expect(result.success).to.equal(true);
      expect(result.problems).to.deep.equal([]);
      expect(result.schemaOutcome).to.equal(undefined);
      expect(result.oid).to.equal('record-123');
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal(baselineMetadata);
      expectNoDisabledRecordSchemaDataPersisted(mockStorageService.updateMeta.firstCall.args[2]);
      expect(legacyStructuralValidation.calledOnceWithExactly(rawDelta)).to.equal(true);
      expect(rawDelta).to.deep.equal({
        nested: { incoming: true, values: [{ id: 'incoming-nested' }] },
        values: [{ id: 'incoming' }],
      });
      expectDisabledRecordSchemaInert(schemaHarness);
    });

    it('preserves disabled-schema legacy update rejection without schema or persistence side effects', async function () {
      const schemaHarness = installDisabledRecordSchemaHarness();
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      const requestedRecord = structuredClone(stored);
      const rawDelta = { title: '' };
      const form: FormConfigFrame = {
        name: 'default-form',
        type: 'rdmp',
        componentDefinitions: [
          {
            name: 'title',
            component: {
              class: 'SimpleInputComponent',
              config: { type: 'text' },
            },
            model: {
              class: 'SimpleInputModel',
              config: { validators: [{ class: 'required' }] },
            },
          },
        ],
      };
      domain.config.recordValidation = {
        mode: 'enforce',
        timeoutMs: 5_000,
        allowedRequestParameters: [],
      };
      domain.config.validators = { definitions: formValidatorsSharedDefinitions };
      domain.config.reusableFormDefinitions = {};
      const validationService = createValidation({
        loadRecordType: async () => ({
          id: 'record-type-1',
          name: 'rdmp',
          recordValidation: { mode: 'enforce' },
        }),
        loadStartingWorkflowStep: async () => ({
          name: 'draft',
          starting: true,
          config: { form: 'default-form' },
        }),
        loadWorkflowStep: async (_recordType, step) => ({
          name: step,
          config: { form: 'default-form' },
        }),
        loadWorkflowSteps: async () => [],
        loadForm: async (formName, brand) => ({
          id: `form-${formName}`,
          name: formName,
          branding: brand,
          configuration: form,
        }),
      });
      const businessValidation = sinon.spy(validationService, 'resolve');
      domain.services.recordvalidationservice = validationService;
      const formRecord: FormAttributes = {
        id: 'form-default-form',
        name: 'default-form',
        branding: 'brand-1',
        configuration: form,
      };
      mockFormsService.getForm.resolves(formRecord);
      mockFormsService.getFormByName.returns(of(formRecord));
      mockStorageService.getMeta.resolves(stored);
      const legacyStructuralValidation = sinon.spy(RecordsService, 'validateUpdateMetadataStructure');
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        requestedRecord,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: rawDelta, mode: 'merge' },
        recordSchemaContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.success).to.equal(false);
      expect(result.problems).to.have.length(1);
      expect(result.problems[0]).to.deep.include({ kind: 'validation', phase: 'pre-save' });
      expect(result.problems[0].issues[0]).to.deep.include({
        code: 'record-validation-failed',
        field: 'title',
        pointer: '/title',
        class: 'required',
      });
      expect(result.schemaOutcome).to.equal(undefined);
      expect(legacyStructuralValidation.calledOnceWithExactly(rawDelta)).to.equal(true);
      expect(applySubmission.calledOnce).to.equal(true);
      expect(businessValidation.calledOnce).to.equal(true);
      const validationResult = await businessValidation.firstCall.returnValue;
      expect(validationResult.status).to.equal('resolved');
      if (validationResult.status !== 'resolved') throw new Error('Expected resolved legacy validation result.');
      expect(validationResult.shouldBlock).to.equal(true);
      expect(validationResult.blockingErrors.map(issue => issue.class)).to.deep.equal(['required']);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockQueueService.now.notCalled).to.equal(true);
      expect(requestedRecord).to.deep.equal(stored);
      expect(rawDelta).to.deep.equal({ title: '' });
      expectDisabledRecordSchemaInert(schemaHarness);
    });

    it('preserves schema-disabled hook failure precedence over transition authorization', async function () {
      domain.config.recordSchema = { enabled: false };
      const workflowStepsService = Reflect.get(collaborators, 'WorkflowStepsService') as {
        get: sinon.SinonStub;
      };
      workflowStepsService.get.returns(
        of({
          name: 'published',
          config: {
            form: 'published-form',
            workflow: { stage: 'published' },
            authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
          },
        })
      );
      const transitionAuthorization = sinon.spy(RecordsService, 'hasTransitionRoleAuthorization');

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Baseline precedence' } },
        {
          name: 'rdmp',
          hooks: { onCreate: { pre: [{ function: '({ invalid: true })' }] } },
          searchable: false,
        },
        { username: 'user-1', roles: [{ name: 'Researcher' }] },
        true,
        false,
        'published'
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('invalid-hook-configuration');
      expect(transitionAuthorization.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('exposes current attachmentFields to create hooks and normalizes the final workflow form', async function () {
      collaborators.__createHookAttachmentFields = undefined;
      collaborators.FormsService.getForm.resolves({
        name: 'default-form',
        configuration: { attachmentFields: ['beforeHookAttachment'] },
      });
      collaborators.FormsService.getFormByName.callsFake((formName: string) =>
        of({
          name: formName,
          configuration: {
            attachmentFields: formName === 'after-hook-form' ? ['afterHookAttachment'] : ['beforeHookAttachment'],
          },
        })
      );
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.callsFake(async (request: any) => {
        expect(request.candidate.metaMetadata.form).to.equal('default-form');
        expect(request.candidate.metaMetadata.attachmentFields).to.deep.equal(['beforeHookAttachment']);
        return allowResult();
      });

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Attachment visibility' } },
          {
            name: 'rdmp',
            hooks: {
              onCreate: {
                pre: [
                  {
                    function:
                      defineHook((_oid, record) => { collaborators.__createHookAttachmentFields = [...record.metaMetadata.attachmentFields]; return { ...record, metaMetadata: { ...record.metaMetadata, form: "after-hook-form" } }; }),
                  },
                ],
              },
            },
            searchable: false,
          },
          { username: 'user-1' }
        );

        expect(result.outcome).to.equal('saved');
        expect(collaborators.__createHookAttachmentFields).to.deep.equal(['beforeHookAttachment']);
        expect(mockStorageService.create.firstCall.args[1].metaMetadata).to.deep.include({
          form: 'default-form',
          attachmentFields: ['beforeHookAttachment'],
        });
      } finally {
        delete collaborators.__createHookAttachmentFields;
      }
    });

    it('uses the requested target workflow and form for targeted create while preserving validationOperation', async function () {
      collaborators.WorkflowStepsService.get.returns(
        of({
          name: 'published',
          config: {
            form: 'published-form',
            workflow: { stage: 'published', stageLabel: 'Published' },
            authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
          },
        })
      );
      let formResolutionCandidate: any;
      collaborators.FormsService.getForm.callsFake(async (...args: any[]) => {
        formResolutionCandidate = structuredClone(args[4]);
        return { name: 'published-form', configuration: { attachmentFields: [] } };
      });
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.callsFake(async (request: any) => {
        expect(request.candidate.metadata.transitionHookSawStage).to.equal('published');
        return allowResult();
      });
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Targeted' } },
        {
          name: 'rdmp',
          hooks: {
            onTransitionWorkflow: {
              pre: [
                {
                  function:
                    defineHook((_oid, record, _options, _user, response, context) => { if (response !== undefined || context.operation !== "create" || !Object.isFrozen(context)) throw new Error("Untrusted create context"); return { ...record, workflow: { ...record.workflow, hookMarker: "create-preserved" }, metadata: { ...record.metadata, transitionHookSawStage: record.workflow.stage, transitionHookOperation: context.operation } }; }),
                },
              ],
            },
            onCreate: {
              pre: [
                {
                  function:
                    defineHook((_oid, record, _options, _user, _response, context) => ({ ...record, metadata: { ...record.metadata, createHookOperation: context.operation } })),
                },
              ],
            },
          },
          searchable: false,
        },
        { username: 'publisher', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
        true,
        true,
        'published',
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationOperation: 'publish',
          validationRequestParameters: { locale: 'en-AU' },
          validationRuntimeContext: { source: 'targeted-create-test' },
        })
      );

      expect(result.outcome).to.equal('saved');
      expect(collaborators.FormsService.getForm.firstCall.args[1]).to.equal('published-form');
      expect(formResolutionCandidate.workflow.stage).to.equal('published');
      expect(formResolutionCandidate.metaMetadata.form).to.equal('published-form');
      const request = resolve.firstCall.args[0];
      expect(request.writeKind).to.equal('create');
      expect(request.validationOperation).to.equal('publish');
      expect(request.targetStep).to.equal('published');
      expect(request.candidate.metaMetadata.form).to.equal('published-form');
      expect(request.candidate.workflow.stage).to.equal('published');
      expect(request.candidate.workflow.hookMarker).to.equal('create-preserved');
      expect(request.candidate.metadata.transitionHookOperation).to.equal('create');
      expect(request.candidate.metadata.createHookOperation).to.equal('create');
      expect(request.requestParameters).to.deep.equal({ locale: 'en-AU' });
      expect(request.runtimeContext).to.deep.equal({
        source: 'targeted-create-test',
        routeFamily: 'internal',
        writeKind: 'create',
        saveOperation: 'create',
      });
      expect(request.phase).to.equal('pre-save');
      expect(mockStorageService.create.firstCall.args[1].workflow.hookMarker).to.equal('create-preserved');
    });

    it('rejects malformed and unresolved targeted creates before hooks, form loading, validation, or storage', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const preHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const recordType = {
        name: 'rdmp',
        hooks: {
          onCreate: { pre: [{ function: defineHook((_oid, record) => record) }] },
          onTransitionWorkflow: { pre: [{ function: defineHook((_oid, record) => record) }] },
        },
        recordValidation: { mode: 'enforce' },
        searchable: false,
      };
      collaborators.WorkflowStepsService.get.returns(of(undefined));

      for (const targetStep of ['../malformed', 'missing-step']) {
        mockStorageService.create.resetHistory();
        collaborators.FormsService.getForm.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();
        preHook.resetHistory();

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Target must resolve' } },
          recordType,
          { username: 'user-1' },
          true,
          true,
          targetStep,
          createRecordSaveContext({
            routeFamily: 'api',
            operation: 'transition',
            targetStep,
          })
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'pre-save' });
        expect(result.problems[0].issues[0].code).to.equal('record-validation-form-resolution-failed');
        expect(preHook.notCalled).to.equal(true);
        expect(collaborators.FormsService.getForm.notCalled).to.equal(true);
        expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
        expect(mockStorageService.create.notCalled).to.equal(true);
      }

      expect(collaborators.WorkflowStepsService.get.calledOnce).to.equal(true);
      const targetLog = domain.log.warn
        .getCalls()
        .map((call: sinon.SinonSpyCall) => call.args[1])
        .find(
          (details: any) =>
            details?.event === 'record_validation_workflow_target_rejected' &&
            details?.diagnostic_code === 'record-validation-workflow-step-not-found'
        );
      expect(targetLog).to.deep.include({ mode: 'enforce', operation: 'transition', record_type: 'rdmp' });
    });

    it('normalizes deleted, blank, and malformed pre-create form references before validation and persistence', async function () {
      const mutations = [
        (_oid: unknown, record: any) => { delete record.metaMetadata.form; return record; },
        (_oid: unknown, record: any) => { record.metaMetadata.form = ''; return record; },
        (_oid: unknown, record: any) => { record.metaMetadata.form = '../malformed-form'; return record; },
      ];
      for (const mutation of mutations) {
        mockStorageService.create.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Normalized create form' } },
          {
            name: 'rdmp',
            hooks: { onCreate: { pre: [{ function: defineHook(mutation) }] } },
            searchable: false,
          },
          { username: 'user-1' },
          true,
          false
        );

        expect(result.outcome).to.equal('saved');
        expect(collaborators.RecordValidationService.resolve.firstCall.args[0].candidate.metaMetadata.form).to.equal(
          'default-form'
        );
        expect(mockStorageService.create.firstCall.args[1].metaMetadata.form).to.equal('default-form');
      }
    });

    it('requires normal object edit authorization on public create, update, and transition boundaries', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const publicCreateContext = createRecordSaveContext({ routeFamily: 'api', operation: 'create' });
      const deniedCreate = await RecordsService.create(
        { id: 'brand-1' },
        {
          metadata: { title: 'Denied public create' },
          authorization: { edit: ['different-user'], view: [], editRoles: [], viewRoles: [] },
        },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        true,
        true,
        undefined,
        publicCreateContext
      );
      expect(deniedCreate.outcome).to.equal('not-saved');
      expect(deniedCreate.problems[0].issues[0].code).to.equal('record-validation-edit-unauthorized');
      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);

      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const deniedUpdate = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Denied update'),
        { username: 'different-user' },
        true,
        true,
        {},
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'update' })
      );
      expect(deniedUpdate.problems[0].issues[0].code).to.equal('record-validation-edit-unauthorized');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);

      const nextStep = {
        name: 'published',
        config: { form: 'published-form', authorization: { transitionRoles: [] } },
      };
      const deniedTransition = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Denied transition'),
        { username: 'different-user' },
        true,
        true,
        nextStep,
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'transition' })
      );
      expect(deniedTransition.problems[0].issues[0].code).to.equal('record-validation-edit-unauthorized');
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
    });

    it('rejects a stored record from another brand before type lookup, hooks, validation, or persistence', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const stored = {
        ...baseRecord(),
        metaMetadata: { ...baseRecord().metaMetadata, brandId: 'brand-2' },
      };
      mockStorageService.getMeta.resolves(stored);
      const preHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        true,
        {},
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
      expect(collaborators.RecordTypesService.get.notCalled).to.equal(true);
      expect(preHook.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('rejects a conflicting public update OID before hooks, validation, or storage', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const preHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        { ...baseRecord('Conflicting identity'), redboxOid: 'different-record' },
        { username: 'user-1' },
        true,
        false
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
      expect(preHook.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('keeps create identity separate from caller and adapter storage IDs through hooks', async function () {
      collaborators.__createIdentityFacts = undefined;
      mockStorageService.create.resolves({
        success: true,
        oid: 'conflicting-adapter-oid',
        id: 'waterline-adapter-id',
        _id: 'mongo-adapter-id',
        applicationState: 'applied',
      });
      mockStorageService.getMeta.resolves({
        redboxOid: 'explicit-create-oid',
        id: 'waterline-adapter-id',
        _id: 'mongo-adapter-id',
        metadata: { title: 'Explicit' },
        metaMetadata: { type: 'rdmp' },
      });
      const recordType = {
        name: 'rdmp',
        searchable: false,
        hooks: {
          onCreate: {
            postSync: [
              {
                function: defineHook((_oid, record, _options, _user, response) => {
                collaborators.__createIdentityFacts = {
                  oid: _oid,
                  recordOid: record.redboxOid,
                  recordId: record.id,
                  recordMongoId: record._id,
                  responseOid: response.oid,
                  responseId: response.id,
                  responseMongoId: response._id,
                };
                return record;
              }),
              },
            ],
          },
        },
      };

      try {
        const created = await RecordsService.create(
          { id: 'brand-1' },
          {
            redboxOid: 'explicit-create-oid',
            id: 'waterline-caller-id',
            _id: 'mongo-caller-id',
            metadata: { title: 'Explicit' },
          },
          recordType,
          { username: 'user-1' },
          false,
          true
        );

        expect(created.outcome).to.equal('saved');
        expect(created.oid).to.equal('explicit-create-oid');
        expect(mockStorageService.create.firstCall.args[1]).to.deep.include({
          redboxOid: 'explicit-create-oid',
        });
        expect(mockStorageService.create.firstCall.args[1]).not.to.have.property('id');
        expect(mockStorageService.create.firstCall.args[1]).not.to.have.property('_id');
        expect(mockStorageService.updateMeta.firstCall.args[1]).to.equal('explicit-create-oid');
        expect(mockStorageService.updateMeta.firstCall.args[2]).not.to.have.property('id');
        expect(mockStorageService.updateMeta.firstCall.args[2]).not.to.have.property('_id');
        expect(mockStorageService.getMeta.calledWith('explicit-create-oid')).to.equal(true);
        expect(collaborators.__createIdentityFacts).to.deep.equal({
          oid: 'explicit-create-oid',
          recordOid: 'explicit-create-oid',
          recordId: 'waterline-caller-id',
          recordMongoId: 'mongo-caller-id',
          responseOid: 'explicit-create-oid',
          responseId: 'waterline-adapter-id',
          responseMongoId: 'mongo-adapter-id',
        });
      } finally {
        delete collaborators.__createIdentityFacts;
      }
    });

    it('binds an omitted pre-create hook OID back to the preselected public identity for every downstream effect', async function () {
      collaborators.__configuredCreateOids = [];
      mockStorageService.create.resolves({
        success: true,
        oid: 'redirecting-adapter-oid',
        applicationState: 'applied',
      });
      mockStorageService.getMeta.resolves({
        redboxOid: 'route-create-oid',
        metadata: { title: 'Committed route record' },
        metaMetadata: { type: 'rdmp' },
      });
      const recordType = {
        name: 'rdmp',
        searchable: true,
        hooks: {
          onCreate: {
            pre: [
              {
                function: defineHook((_oid, record) => {
                collaborators.__configuredCreateOids.push(['pre', _oid, record.redboxOid]);
                const { redboxOid: _discarded, ...replacement } = record;
                return replacement;
              }),
              },
            ],
            postSync: [
              {
                function: defineHook((_oid, record, _options, _user, response) => {
                collaborators.__configuredCreateOids.push(['postSync', _oid, record.redboxOid, response.oid]);
                return record;
              }),
              },
            ],
            post: [
              {
                function: defineHook((_oid, record) => {
                collaborators.__configuredCreateOids.push(['post', _oid, record.redboxOid]);
              }),
              },
            ],
          },
        },
      };

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { redboxOid: 'route-create-oid', metadata: { title: 'Route record' } },
          recordType,
          { username: 'user-1' },
          true,
          true
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved');
        expect(result.oid).to.equal('route-create-oid');
        expect(mockStorageService.create.firstCall.args[1].redboxOid).to.equal('route-create-oid');
        expect(mockStorageService.updateMeta.firstCall.args[1]).to.equal('route-create-oid');
        expect(mockStorageService.updateMeta.firstCall.args[2].redboxOid).to.equal('route-create-oid');
        expect(mockStorageService.getMeta.calledWith('route-create-oid')).to.equal(true);
        expect(mockSearchService.index.calledWith('route-create-oid', sinon.match.object)).to.equal(true);
        expect(mockStorageService.createRecordAudit.firstCall.args[0].redboxOid).to.equal('route-create-oid');
        expect(collaborators.__configuredCreateOids).to.deep.equal([
          ['pre', 'route-create-oid', 'route-create-oid'],
          ['postSync', 'route-create-oid', 'route-create-oid', 'route-create-oid'],
          ['post', 'route-create-oid', 'route-create-oid'],
        ]);
      } finally {
        delete collaborators.__configuredCreateOids;
      }
    });

    it('rejects configured pre-create hook identity divergence before validation or downstream effects', async function () {
      collaborators.__configuredCreatePreOid = undefined;
      const attachmentJournal = { prepareMutations: sinon.stub() };
      domain.services.attachmentmetadataservice = attachmentJournal;
      const recordType = {
        name: 'rdmp',
        searchable: true,
        hooks: {
          onCreate: {
            pre: [
              {
                function: defineHook((_oid, record) => {
                collaborators.__configuredCreatePreOid = _oid;
                return { ...record, redboxOid: 'hook-redirect-oid' };
              }),
              },
            ],
          },
        },
      };

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { redboxOid: 'route-create-oid', metadata: { title: 'Route record' } },
          recordType,
          { username: 'user-1' },
          true,
          true
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
        expect(collaborators.__configuredCreatePreOid).to.equal('route-create-oid');
        expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
        expect(attachmentJournal.prepareMutations.notCalled).to.equal(true);
        expect(mockStorageService.create.notCalled).to.equal(true);
        expect(mockStorageService.getMeta.notCalled).to.equal(true);
        expect(mockSearchService.index.notCalled).to.equal(true);
        expect(mockQueueService.now.notCalled).to.equal(true);
      } finally {
        delete collaborators.__configuredCreatePreOid;
      }
    });

    it('preserves distinct storage IDs through snapshots and hooks while stripping them from update writes', async function () {
      collaborators.__identitySeenAfterStorage = undefined;
      const stored = { ...baseRecord(), id: 'waterline-storage-id', _id: 'mongo-storage-id' };
      const authoritativeStorage = installAuthoritativeStorage(stored);
      mockStorageService.updateMeta.callsFake(async (_brand: unknown, _oid: string, candidate: any) => {
        expect(candidate.redboxOid).to.equal('record-123');
        expect(candidate).not.to.have.property('id');
        expect(candidate).not.to.have.property('_id');
        authoritativeStorage.commit('record-123', candidate);
        delete candidate.redboxOid;
        return { success: true, oid: 'record-123', applicationState: 'applied' };
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          searchable: false,
          hooks: {
            onUpdate: {
              postSync: [
                {
                  function:
                    defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, postSyncOid: record.redboxOid } })),
                },
              ],
              post: [
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__identitySeenAfterStorage = { redboxOid: record.redboxOid, id: record.id, _id: record._id, postSyncOid: record.metadata.postSyncOid }; }),
                },
              ],
            },
          },
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          {
            ...baseRecord('Identity-safe update'),
            id: 'waterline-storage-id',
            _id: 'mongo-storage-id',
          },
          { username: 'user-1' },
          true,
          true
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved');
        expect(mockStorageService.updateMeta.callCount).to.equal(2);
        expect(collaborators.__identitySeenAfterStorage).to.deep.equal({
          redboxOid: 'record-123',
          id: 'waterline-storage-id',
          _id: 'mongo-storage-id',
          postSyncOid: 'record-123',
        });
      } finally {
        delete collaborators.__identitySeenAfterStorage;
      }
    });

    it('keeps the primary save but rejects a postSync route-identity conflict', async function () {
      mockStorageService.getMeta.resolves(baseRecord());
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          searchable: false,
          hooks: {
            onUpdate: {
              postSync: [{ function: defineHook((_oid, record) => ({ ...record, redboxOid: "different-record" })) }],
            },
          },
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Primary identity-safe update'),
        { username: 'user-1' },
        true,
        true
      );

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
    });

    it('keeps the route OID authoritative when an update adapter returns a blank or wrong OID', async function () {
      collaborators.__routeOidEffects = [];
      const stored = { ...baseRecord(), id: 'waterline-storage-id', _id: 'mongo-storage-id' };
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.onFirstCall().resolves({
        success: true,
        oid: 'wrong-adapter-oid',
        applicationState: 'applied',
      });
      mockStorageService.updateMeta.onSecondCall().resolves({
        success: true,
        oid: '',
        applicationState: 'applied',
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          searchable: false,
          hooks: {
            onUpdate: {
              postSync: [
                {
                  function: defineHook((_oid, record, _options, _user, response) => {
                collaborators.__routeOidEffects.push({ phase: 'postSync', oid: _oid, responseOid: response.oid });
                return { ...record, metadata: { ...record.metadata, postSyncApplied: true } };
              }),
                },
              ],
              post: [
                {
                  function: defineHook((_oid) => {
                collaborators.__routeOidEffects.push({ phase: 'post', oid: _oid });
              }),
                },
              ],
            },
          },
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          { ...stored, metadata: { title: 'Route-authoritative update' } },
          { username: 'user-1' },
          true,
          true
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.oid).to.equal('record-123');
        expect(result.outcome).to.equal('saved');
        expect(mockStorageService.updateMeta.callCount).to.equal(2);
        expect(mockStorageService.updateMeta.getCalls().map((call: sinon.SinonSpyCall) => call.args[1])).to.deep.equal([
          'record-123',
          'record-123',
        ]);
        expect(collaborators.__routeOidEffects).to.deep.equal([
          { phase: 'postSync', oid: 'record-123', responseOid: 'record-123' },
          { phase: 'post', oid: 'record-123' },
        ]);
        expect(mockStorageService.getMeta.lastCall.args[0]).to.equal('record-123');
      } finally {
        delete collaborators.__routeOidEffects;
      }
    });

    it('deep-clones the separate metadata argument before a failing mutating pre-hook', async function () {
      const stored = baseRecord();
      const callerMetadata = { nested: { title: 'Caller-owned title' } };
      const callerSnapshot = structuredClone(callerMetadata);
      mockStorageService.getMeta.resolves(stored);
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          searchable: false,
          hooks: {
            onUpdate: {
              pre: [
                {
                  function: defineHook((_oid, record) => {
                record.metadata.nested.title = 'Mutated by hook';
                throw new Error('pre-hook failure');
              }),
                },
              ],
            },
          },
        })
      );

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: callerMetadata, mode: 'replace' }
      );

      expect(result.outcome).to.equal('not-saved');
      expect(callerMetadata).to.deep.equal(callerSnapshot);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('rejects a missing stored record type instead of accepting the caller type', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const stored = {
        ...baseRecord(),
        metaMetadata: { brandId: 'brand-1', form: 'default-form' },
      };
      mockStorageService.getMeta.resolves(stored);
      const preHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        { ...stored, metaMetadata: { ...stored.metaMetadata, type: 'rdmp' } },
        { username: 'user-1' },
        true,
        true,
        {},
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-validation-form-resolution-failed');
      expect(collaborators.RecordTypesService.get.notCalled).to.equal(true);
      expect(preHook.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('returns a system pre-save failure when a public update snapshot is unavailable', async function () {
      const { createRecordSaveContext, recordSaveFailureStatus } = require('../../src/RecordSaveResponse');
      mockStorageService.getMeta.rejects(new Error('snapshot unavailable'));

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Legitimate caller update'),
        { username: 'user-1' },
        false,
        false,
        {},
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'pre-save' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-snapshot-unavailable');
      expect(recordSaveFailureStatus(result)).to.equal(500);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('rejects a pre-hook that changes authoritative transition workflow context', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const nextStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onTransitionWorkflow: {
              pre: [
                {
                  function: defineHook((_oid, record) => ({ ...record, workflow: { stage: "rogue-stage" } })),
                },
              ],
            },
          },
          searchable: false,
        })
      );

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'publisher', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
        true,
        false,
        nextStep
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'pre-save' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('rejects unauthorized targeted creates and does not broaden object-form transition roles', async function () {
      const configuredObjectRole = { id: 'role-publisher', name: 'Publisher' };
      const cases = [
        {
          transitionRoles: ['Publisher'],
          actorRoles: [{ name: 'Researcher' }],
        },
        {
          transitionRoles: ['Publisher'],
          actorRoles: [{ id: 'other-publisher', name: 'Publisher', branding: 'brand-2' }],
        },
        {
          transitionRoles: ['Publisher'],
          actorRoles: ['Publisher'],
        },
        {
          transitionRoles: [configuredObjectRole],
          // Historical matching does not authorize distinct role objects just
          // because their `name` properties happen to be equal.
          actorRoles: [{ id: 'role-publisher', name: 'Publisher' }],
        },
      ];

      for (const testCase of cases) {
        collaborators.WorkflowStepsService.get.returns(
          of({
            name: 'published',
            config: {
              form: 'published-form',
              workflow: { stage: 'published' },
              authorization: { transitionRoles: testCase.transitionRoles, viewRoles: [], editRoles: [] },
            },
          })
        );
        mockStorageService.create.resetHistory();
        collaborators.RecordValidationService.resolve.resetHistory();

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Unauthorized target' } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1', roles: testCase.actorRoles },
          true,
          true,
          'published'
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0]).to.deep.include({ kind: 'authorization', phase: 'pre-save' });
        expect(result.problems[0].issues[0].code).to.equal('record-validation-transition-unauthorized');
        expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
        expect(mockStorageService.create.notCalled).to.equal(true);
      }
    });

    it('keeps shadow validation failures response-neutral and preserves successful create', async function () {
      collaborators.RecordValidationService.resolve.resolves(
        resolvedAllowResult(
          {
            metadata: { title: '' },
            metaMetadata: {
              brandId: 'brand-1',
              type: 'rdmp',
              form: 'default-form',
            },
          },
          {
            blockingErrors: [{ message: '@validator-required', field: 'title' }],
          }
        )
      );

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: '' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );

      expect(result.outcome).to.equal('saved');
      expect(result.problems).to.deep.equal([]);
      expect(mockStorageService.create.calledOnce).to.equal(true);
    });

    it('reports advisory failures without downgrading an enforced save', async function () {
      const advisoryErrors: RecordSaveIssue[] = [
        {
          message: '@validator-error-recommended',
          field: 'description',
          class: 'required',
        },
      ];
      collaborators.RecordValidationService.resolve.resolves(
        resolvedAllowResult(
          {
            metadata: { title: 'Valid primary record' },
            metaMetadata: {
              brandId: 'brand-1',
              type: 'rdmp',
              form: 'default-form',
            },
          },
          { mode: 'enforce', advisoryErrors }
        )
      );

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Valid primary record' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );

      expect(result.outcome).to.equal('saved');
      expect(result.isComplete()).to.equal(true);
      expect(result.problems).to.have.length(1);
      expect(result.problems[0]).to.deep.include({ kind: 'validation', source: 'advisory', phase: 'pre-save' });
      expect(result.problems[0].issues).to.deep.equal(advisoryErrors);
      expect(mockStorageService.create.calledOnce).to.equal(true);
    });

    it('durably persists the exact sanitized create candidate in shadow and enforce modes', async function () {
      const dirtyHtml = '<p>Safe</p><script>alert(1)</script><img src="x" onerror="alert(2)">';
      for (const mode of ['shadow', 'enforce'] as const) {
        mockStorageService.create.resetHistory();
        const { resolve } = installRichHtmlValidation(mode);
        const callerRecord = { metadata: { description: dirtyHtml, retained: 'caller-owned' } };
        const originalCallerRecord = structuredClone(callerRecord);

        const result = await RecordsService.create(
          { id: 'brand-1' },
          callerRecord,
          { name: 'rdmp', hooks: {}, searchable: false, recordValidation: { mode } },
          { username: 'user-1' }
        );

        expect(result.outcome, mode).to.equal('saved');
        expect(result.problems[0]).to.deep.include({ kind: 'validation', phase: 'pre-save' });
        expect(
          result.problems[0].issues.map((issue: RecordSaveIssue) => issue.class),
          mode
        ).to.deep.equal(['htmlSanitized']);
        expect(callerRecord, mode).to.deep.equal(originalCallerRecord);
        const validationResult = await resolve.firstCall.returnValue;
        expect(validationResult.status, JSON.stringify(validationResult.diagnostics)).to.equal('resolved');
        if (validationResult.status !== 'resolved') throw new Error('Expected resolved validation result.');
        const persisted = mockStorageService.create.firstCall.args[1];
        expect(persisted.metadata, mode).to.deep.equal(validationResult.transformedCandidate.metadata);
        expect(persisted.metadata.description, mode).to.equal('<p>Safe</p><img src="x">');
        expect(persisted.metadata.retained, mode).to.equal('caller-owned');
        expect(validationResult.blockingErrors, mode).to.deep.equal([]);
        expect(
          validationResult.advisoryErrors.map((issue: RecordSaveIssue) => issue.class),
          mode
        ).to.deep.equal(['htmlSanitized']);
      }
    });

    it('never lets rich HTML found only by the validator pass reach create or update storage writes', async function () {
      const dirtyHtml = '<p>Validator pass</p><script>alert(1)</script><img src="x" onerror="alert(2)">';
      const executeValidators: NonNullable<RecordValidationServiceDependencies['executeValidators']> = async (
        form,
        enabledValidationGroups,
        validatorDefinitionsMap,
        jsonataEvaluatorFactory,
        excludedOnlyValidationGroups,
        checkDeadline
      ) =>
        await new ValidatorFormConfigVisitor(domain.log, htmlInput()).startWithResult({
          form,
          enabledValidationGroups: [...enabledValidationGroups],
          validatorDefinitionsMap,
          jsonataEvaluatorFactory,
          excludedOnlyValidationGroups: [...(excludedOnlyValidationGroups ?? [])],
          checkDeadline,
        });
      installRichHtmlValidation('enforce', 'sanitize', executeValidators, async () => []);

      const createResult = await RecordsService.create(
        { id: 'brand-1' },
        { redboxOid: 'validator-pass-create', metadata: { description: dirtyHtml } },
        { name: 'rdmp', hooks: {}, searchable: false, recordValidation: { mode: 'enforce' } },
        { username: 'user-1' },
        false,
        false
      );
      const createdCandidate = mockStorageService.create.firstCall.args[1];
      expect(createResult.outcome).to.equal('saved');
      expect(createdCandidate.metadata.description).to.equal('<p>Validator pass</p><img src="x">');
      expect(JSON.stringify(createdCandidate)).not.to.match(/<script|onerror/);

      mockStorageService.getMeta.resolves({
        ...baseRecord(),
        metadata: { title: 'Original', description: '<p>Original</p>' },
      });
      mockStorageService.updateMeta.resetHistory();
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {},
          searchable: false,
          recordValidation: { mode: 'enforce' },
        })
      );
      const updateResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        { ...baseRecord(), metadata: { title: 'Updated', description: dirtyHtml } },
        { username: 'user-1' },
        false,
        false
      );
      const updatedCandidate = mockStorageService.updateMeta.firstCall.args[2];
      expect(updateResult.outcome).to.equal('saved');
      expect(updatedCandidate.metadata.description).to.equal('<p>Validator pass</p><img src="x">');
      expect(JSON.stringify(updatedCandidate)).not.to.match(/<script|onerror/);
    });

    it('never persists an unsafe replacement returned by the rich HTML transformation channel', async function () {
      const dirtyHtml = '<p>Unsafe replacement</p><img src="x" onerror="alert(1)">';
      const unsafeTransformation = {
        kind: 'rich-html-sanitized' as const,
        dataModelPath: ['description'],
        sourceValue: dirtyHtml,
        value: dirtyHtml,
        advisorySummary: {
          id: 'description',
          message: 'description',
          lineagePaths: buildLineagePaths(undefined, { dataModel: ['description'] }),
          errors: [{ class: 'htmlSanitized', message: '@validator-warning-html-sanitized', params: {} }],
        },
      };

      for (const mode of ['shadow', 'enforce'] as const) {
        mockStorageService.create.resetHistory();
        const { resolve } = installRichHtmlValidation(
          mode,
          'sanitize',
          async () => ({ summaries: [], transformations: [unsafeTransformation] }),
          async () => []
        );

        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { description: dirtyHtml } },
          { name: 'rdmp', hooks: {}, searchable: false, recordValidation: { mode } },
          { username: 'user-1' },
          false,
          false
        );

        const validationResult = await resolve.firstCall.returnValue;
        expect(validationResult, mode).to.deep.include({ status: 'unresolved', shouldBlock: true });
        expect(
          validationResult.diagnostics.map((item: { code: string }) => item.code),
          mode
        ).to.include('record-validation-transformation-inapplicable');
        expect(result.outcome, mode).to.equal('not-saved');
        expect(mockStorageService.create.notCalled, mode).to.equal(true);
      }
    });

    it('never persists raw rich HTML when later blocking validation fails or times out in shadow mode', async function () {
      const dirtyHtml = '<p>Safe</p><script>alert(1)</script><img src="x" onerror="alert(2)">';
      const cases: Array<{
        name: string;
        execute: NonNullable<RecordValidationServiceDependencies['executeValidators']>;
        diagnostic: string;
      }> = [
        {
          name: 'failure',
          execute: async () => {
            throw new Error('unrelated blocking validator failure');
          },
          diagnostic: 'record-validation-execution-failed',
        },
        {
          name: 'timeout',
          execute: async () => await new Promise<never>(() => undefined),
          diagnostic: 'record-validation-timeout',
        },
      ];

      for (const testCase of cases) {
        mockStorageService.create.resetHistory();
        const { resolve } = installRichHtmlValidation('shadow', 'sanitize', testCase.execute);
        if (testCase.name === 'timeout') domain.config.recordValidation.timeoutMs = 10;
        const callerRecord = { metadata: { description: dirtyHtml, retained: testCase.name } };
        const callerSnapshot = structuredClone(callerRecord);

        const result = await RecordsService.create(
          { id: 'brand-1' },
          callerRecord,
          { name: 'rdmp', hooks: {}, searchable: false, recordValidation: { mode: 'shadow' } },
          { username: 'user-1' }
        );

        const validationResult = await resolve.firstCall.returnValue;
        expect(validationResult, testCase.name).to.deep.include({ status: 'unresolved', shouldBlock: false });
        expect(
          validationResult.diagnostics.map((item: { code: string }) => item.code),
          testCase.name
        ).to.include(testCase.diagnostic);
        expect(validationResult.transformedCandidate, testCase.name).not.to.equal(undefined);
        expect(validationResult.transformedCandidate?.metadata.description, testCase.name).to.equal(
          '<p>Safe</p><img src="x">'
        );
        expect(result.outcome, testCase.name).to.equal('saved');
        expect(callerRecord, testCase.name).to.deep.equal(callerSnapshot);
        const persisted = mockStorageService.create.firstCall.args[1];
        expect(persisted.metadata.description, testCase.name).to.equal('<p>Safe</p><img src="x">');
        expect(JSON.stringify(persisted), testCase.name).not.to.include('<script');
        expect(JSON.stringify(persisted), testCase.name).not.to.include('onerror');
      }
    });

    it('rejects unsafe HTML without persistence when rich HTML mode is reject', async function () {
      const { resolve } = installRichHtmlValidation('enforce', 'reject');
      const dirtyHtml = '<p>Unsafe</p><script>alert(1)</script>';

      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { description: dirtyHtml } },
        { name: 'rdmp', hooks: {}, searchable: false, recordValidation: { mode: 'enforce' } },
        { username: 'user-1' }
      );

      const validationResult = await resolve.firstCall.returnValue;
      expect(validationResult.status, JSON.stringify(validationResult.diagnostics)).to.equal('resolved');
      if (validationResult.status !== 'resolved') throw new Error('Expected resolved validation result.');
      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({ kind: 'validation', phase: 'pre-save' });
      expect(validationResult.blockingErrors.map((issue: RecordSaveIssue) => issue.class)).to.deep.equal([
        'htmlUnsafe',
      ]);
      expect(validationResult.transformedCandidate.metadata.description).to.equal(dirtyHtml);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('uses sanitized authoritative candidates for update and transition persistence', async function () {
      const dirtyHtml = '<p>Changed</p><script>alert(1)</script>';
      for (const writeKind of ['update', 'transition'] as const) {
        mockStorageService.updateMeta.resetHistory();
        const { resolve } = installRichHtmlValidation('enforce');
        const stored = {
          ...baseRecord(),
          metadata: { title: 'Original', description: '<p>Original</p>', retained: true },
        };
        mockStorageService.getMeta.resolves(stored);
        collaborators.RecordTypesService.get.returns(
          of({
            name: 'rdmp',
            hooks: {},
            searchable: false,
            recordValidation: { mode: 'enforce' },
          })
        );
        const targetStep =
          writeKind === 'transition'
            ? {
                name: 'published',
                config: {
                  form: 'published-form',
                  workflow: { stage: 'published' },
                  authorization: { transitionRoles: [], viewRoles: [], editRoles: [] },
                },
              }
            : {};
        const candidate = {
          ...baseRecord('Changed'),
          metadata: { title: 'Changed', description: dirtyHtml, retained: true },
        };

        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          candidate,
          { username: 'user-1' },
          false,
          false,
          targetStep
        );

        expect(result.outcome, writeKind).to.equal('saved');
        expect(
          result.problems[0].issues.map((issue: RecordSaveIssue) => issue.class),
          writeKind
        ).to.deep.equal(['htmlSanitized']);
        const validationResult = await resolve.firstCall.returnValue;
        expect(validationResult.status, writeKind).to.equal('resolved');
        if (validationResult.status !== 'resolved') throw new Error('Expected resolved validation result.');
        const persisted = mockStorageService.updateMeta.firstCall.args[2];
        expect(resolve.firstCall.args[0].writeKind, writeKind).to.equal(writeKind);
        expect(persisted.metadata, writeKind).to.deep.equal(validationResult.transformedCandidate.metadata);
        expect(persisted.metadata.description, writeKind).to.equal('<p>Changed</p>');
        expect(persisted.redboxOid, writeKind).to.equal('record-123');
        expect(persisted.metaMetadata.form, writeKind).to.equal(
          writeKind === 'transition' ? 'published-form' : 'default-form'
        );
      }
    });

    it('persists and dispatches the sanitized candidate returned by postSync validation', async function () {
      collaborators.__sanitizedPostSyncRecord = undefined;
      installAuthoritativeStorage();
      const { resolve } = installRichHtmlValidation('enforce');
      const recordType = {
        name: 'rdmp',
        searchable: false,
        recordValidation: { mode: 'enforce' },
        hooks: {
          onCreate: {
            postSync: [
              {
                function:
                  defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, description: "<p>Hook</p><script>alert(1)</script>" } })),
              },
            ],
            post: [
              {
                function: defineHook((_oid, record) => { collaborators.__sanitizedPostSyncRecord = structuredClone(record); }),
              },
            ],
          },
        },
      };

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { description: '<p>Primary</p>' } },
          recordType,
          { username: 'user-1' },
          true,
          true
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved');
        expect(result.problems[0]).to.deep.include({ kind: 'validation', source: 'advisory', phase: 'post-save' });
        expect(result.problems[0].issues.map((issue: RecordSaveIssue) => issue.class)).to.deep.equal(['htmlSanitized']);
        expect(resolve.callCount).to.equal(2);
        const validationResult = await resolve.secondCall.returnValue;
        expect(validationResult.status).to.equal('resolved');
        if (validationResult.status !== 'resolved') throw new Error('Expected resolved validation result.');
        const persisted = mockStorageService.updateMeta.firstCall.args[2];
        expect(persisted.metadata).to.deep.equal(validationResult.transformedCandidate.metadata);
        expect(persisted.metadata.description).to.equal('<p>Hook</p>');
        expect(collaborators.__sanitizedPostSyncRecord).to.deep.equal(persisted);
      } finally {
        delete collaborators.__sanitizedPostSyncRecord;
      }
    });

    it('runs omitted-operation validation through the real service and ignores client group bypass data', async function () {
      const authoritativeForm: FormConfigFrame = {
        name: 'default-form',
        type: 'rdmp',
        attachmentFields: ['attachments'],
        enabledValidationGroups: ['required-fields'],
        validationGroups: {
          all: { description: 'All validators', initialMembership: 'all' },
          none: { description: 'No validators', initialMembership: 'none' },
          'required-fields': { description: 'Required fields', initialMembership: 'none' },
        },
        componentDefinitions: [
          {
            name: 'title',
            component: { class: 'SimpleInputComponent' },
            model: {
              class: 'SimpleInputModel',
              config: {
                validators: [{ class: 'required', groups: { include: ['required-fields'] } }],
              },
            },
          },
        ],
      };
      const dependencies: Partial<RecordValidationServiceDependencies> = {
        loadRecordType: async () => ({
          id: 'record-type-1',
          name: 'rdmp',
          recordValidation: { mode: 'enforce' },
        }),
        loadStartingWorkflowStep: async () => ({
          name: 'draft',
          starting: true,
          config: { form: 'default-form' },
        }),
        loadWorkflowStep: async (_recordType, step) => ({
          name: step,
          config: { form: 'default-form' },
        }),
        loadWorkflowSteps: async () => [],
        loadForm: async (formName, brand) =>
          ({
            id: `form-${formName}`,
            name: formName,
            branding: brand,
            configuration: authoritativeForm,
          }) as FormAttributes,
      };
      domain.config.recordValidation = {
        mode: 'enforce',
        timeoutMs: 5_000,
        allowedRequestParameters: [],
      };
      domain.config.validators = { definitions: formValidatorsSharedDefinitions };
      domain.config.reusableFormDefinitions = {};
      collaborators.FormsService.getForm.resolves({
        name: 'default-form',
        configuration: authoritativeForm,
      });
      collaborators.FormsService.getFormByName.returns(
        of({
          name: 'default-form',
          configuration: authoritativeForm,
        })
      );
      const attachmentJournal = {
        prepareMutations: sinon.stub().resolves(),
        findUnresolvedByOid: sinon.stub().resolves([]),
        markMutation: sinon.stub().resolves(true),
        rebindOid: sinon.stub().resolves(),
      };
      domain.services.attachmentmetadataservice = attachmentJournal;
      const validationService = createValidation(dependencies);
      const resolve = sinon.spy(validationService, 'resolve');
      domain.services.recordvalidationservice = validationService;

      const result = await RecordsService.create(
        { id: 'brand-1' },
        {
          metadata: {
            title: '',
            enabledValidationGroups: ['none'],
            validationGroups: ['none'],
            attachments: [{ fileId: 'pending-file', pending: true }],
          },
        },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );

      expect(resolve.calledOnce).to.equal(true);
      expect(resolve.firstCall.args[0].validationOperation).to.equal(undefined);
      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({ kind: 'validation', phase: 'pre-save' });
      expect(result.problems[0].issues[0]).to.deep.include({
        code: 'record-validation-failed',
        field: 'title',
        pointer: '/title',
        class: 'required',
      });
      expect(attachmentJournal.prepareMutations.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(mockDatastreamService.addDatastream?.notCalled ?? true).to.equal(true);
    });

    it('preserves replacement semantics and validates the full update candidate after pre-hooks', async function () {
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'old' }, systemMarker: 'keep' };
      mockStorageService.getMeta.resolves(stored);
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              pre: [
                { function: defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, hookValue: true } })) },
              ],
            },
          },
          searchable: false,
        })
      );
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.callsFake(async (request: any) => {
        expect(request.candidate.metadata).to.deep.equal({ title: 'Replacement', hookValue: true });
        expect(request.candidate.systemMarker).to.equal('keep');
        return blockingResult();
      });

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: { title: 'Replacement' }, mode: 'replace' }
      );

      expect(resolve.calledOnce).to.equal(true);
      expect(result.outcome).to.equal('not-saved');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('rebinds the preselected create OID between sequential pre hooks', async function () {
      collaborators.__createSecondHookOid = undefined;
      const recordType = {
        name: 'rdmp',
        hooks: {
          onCreate: {
            pre: [
              { function: defineHook(() => ({ metadata: { title: "First replacement" } })) },
              {
                function:
                  defineHook((_oid, record) => { collaborators.__createSecondHookOid = record.redboxOid; return { ...record, secondHook: true }; }),
              },
            ],
          },
        },
        searchable: false,
      };
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { redboxOid: 'configured-create-oid', metadata: { title: 'Requested' } },
          recordType,
          { username: 'user-1' },
          true,
          false
        );

        expect(result.outcome).to.equal('saved');
        expect(collaborators.__createSecondHookOid).to.equal('configured-create-oid');
        expect(mockStorageService.create.firstCall.args[1]).to.include({
          redboxOid: 'configured-create-oid',
          secondHook: true,
        });
      } finally {
        delete collaborators.__createSecondHookOid;
      }
    });

    it('rejects a conflicting create OID before the next pre hook or any save side effect', async function () {
      collaborators.__conflictingCreateSecondHookRan = false;
      const recordType = {
        name: 'rdmp',
        hooks: {
          onCreate: {
            pre: [
              { function: defineHook((_oid, record) => ({ ...record, redboxOid: "redirected-record" })) },
              {
                function: defineHook((_oid, record) => { collaborators.__conflictingCreateSecondHookRan = true; return record; }),
              },
            ],
          },
        },
        searchable: false,
      };

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { redboxOid: 'configured-create-oid', metadata: { title: 'Requested' } },
          recordType,
          { username: 'user-1' },
          true,
          false
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
        expect(collaborators.__conflictingCreateSecondHookRan).to.equal(false);
        expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
        expect(mockStorageService.create.notCalled).to.equal(true);
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
        expect(mockSearchService.index.notCalled).to.equal(true);
        expect(mockQueueService.now.notCalled).to.equal(true);
      } finally {
        delete collaborators.__conflictingCreateSecondHookRan;
      }
    });

    it('rebinds the route OID between sequential update pre hooks', async function () {
      collaborators.__updateSecondHookOid = undefined;
      mockStorageService.getMeta.resolves(baseRecord());
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              pre: [
                { function: defineHook(() => ({ metadata: { title: "First update replacement" } })) },
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__updateSecondHookOid = record.redboxOid; return { ...record, secondHook: true }; }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Requested'),
          { username: 'user-1' },
          true,
          false
        );

        expect(result.outcome).to.equal('saved');
        expect(collaborators.__updateSecondHookOid).to.equal('record-123');
        expect(mockStorageService.updateMeta.firstCall.args[2]).to.include({
          redboxOid: 'record-123',
          secondHook: true,
        });
      } finally {
        delete collaborators.__updateSecondHookOid;
      }
    });

    it('rejects a conflicting route OID before the next update pre hook or persistence', async function () {
      collaborators.__conflictingUpdateSecondHookRan = false;
      mockStorageService.getMeta.resolves(baseRecord());
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              pre: [
                { function: defineHook((_oid, record) => ({ ...record, redboxOid: "redirected-record" })) },
                {
                  function: defineHook((_oid, record) => { collaborators.__conflictingUpdateSecondHookRan = true; return record; }),
                },
              ],
            },
          },
          searchable: false,
        })
      );

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Requested'),
          { username: 'user-1' },
          true,
          false
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
        expect(collaborators.__conflictingUpdateSecondHookRan).to.equal(false);
        expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
        expect(mockSearchService.index.notCalled).to.equal(true);
        expect(mockQueueService.now.notCalled).to.equal(true);
      } finally {
        delete collaborators.__conflictingUpdateSecondHookRan;
      }
    });

    it('validates matching and absent update preconditions before merge while preserving update and transition intent', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      mockStorageService.getMeta.resolves(stored);
      const resolution = updateSchemaResolution();
      const resolveUpdate = sinon.stub().resolves(resolution);
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveUpdate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      const authorize = sinon.spy(RecordsService, 'hasPublicEditAuthorization');
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');
      const transitionHook = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');
      const businessValidation = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      const matchingEtag = `"sha256:${'b'.repeat(64)}"`;
      const publishedStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      collaborators.WorkflowStepsService.get.returns(of(publishedStep));

      for (const testCase of [
        { saveOperation: 'update' as const, ifMatch: matchingEtag, nextStep: {}, targetStep: undefined },
        { saveOperation: 'transition' as const, ifMatch: undefined, nextStep: publishedStep, targetStep: 'published' },
      ]) {
        resolveUpdate.resetHistory();
        validateResolvedArtifact.resetHistory();
        authorize.resetHistory();
        applySubmission.resetHistory();
        transitionHook.resetHistory();
        businessValidation.resetHistory();
        persistSaveUsageReference.resetHistory();
        businessValidation.resolves(allowResult({ mode: 'enforce' }));
        mockStorageService.updateMeta.resetHistory();
        collaborators.RecordTypesService.get.resetHistory();

        const rawDelta = { title: `${testCase.saveOperation} title` };
        const user = { username: 'user-1', roles: [{ id: 'role-publisher', name: 'Publisher' }] };
        const brand = { id: 'brand-1' };
        const result = await RecordsService.updateMeta(
          brand,
          'record-123',
          stored,
          user,
          false,
          false,
          testCase.nextStep,
          { metadata: rawDelta, mode: 'merge' },
          recordSchemaContext({
            routeFamily: 'api',
            operation: testCase.saveOperation,
            targetStep: testCase.targetStep,
            validationOperation: '  publish  ',
            ...(testCase.ifMatch ? { recordSchemaIfMatch: testCase.ifMatch } : {}),
          })
        );

        expect(result.outcome, testCase.saveOperation).to.equal('saved');
        expect(resolveUpdate.calledOnce, testCase.saveOperation).to.equal(true);
        expect(resolveUpdate.firstCall.args[0]).to.deep.include({
          brand: 'brand-1',
          portal: 'portal',
          oid: 'record-123',
          operation: 'publish',
          ifMatch: testCase.ifMatch,
        });
        const caller = resolveUpdate.firstCall.args[0].caller;
        expect(caller.brand).not.to.equal(brand);
        expect(caller.brand).to.deep.equal(brand);
        expect(caller.user).not.to.equal(user);
        expect(caller.user).to.deep.equal(user);
        expect(caller.user.roles).to.equal(user.roles);
        expect(authorize.firstCall.args[1]).to.equal(caller.brand);
        expect(authorize.firstCall.args[2]).to.equal(caller.user);
        expect(mockStorageService.updateMeta.firstCall.args[0]).to.equal(caller.brand);
        expect(mockStorageService.updateMeta.firstCall.args[3]).to.equal(caller.user);

        expect(validateResolvedArtifact.calledOnce, testCase.saveOperation).to.equal(true);
        expect(validateResolvedArtifact.firstCall.args[0]).to.deep.include({
          digest: 'b'.repeat(64),
          schemaKind: 'update',
          input: rawDelta,
        });
        expect(validateResolvedArtifact.firstCall.args[0].document).to.equal(resolution.document);
        expect(authorize.calledBefore(resolveUpdate), testCase.saveOperation).to.equal(true);
        expect(collaborators.RecordTypesService.get.calledBefore(resolveUpdate), testCase.saveOperation).to.equal(
          true
        );
        expect(resolveUpdate.calledBefore(validateResolvedArtifact), testCase.saveOperation).to.equal(true);
        expect(validateResolvedArtifact.calledBefore(applySubmission), testCase.saveOperation).to.equal(true);
        if (testCase.saveOperation === 'transition') {
          expect(validateResolvedArtifact.calledBefore(transitionHook), testCase.saveOperation).to.equal(true);
        } else {
          expect(transitionHook.notCalled, testCase.saveOperation).to.equal(true);
        }
        expect(businessValidation.firstCall.args[0]).to.deep.include({
          writeKind: testCase.saveOperation,
          validationOperation: '  publish  ',
        });
        expect(mockStorageService.updateMeta.calledOnce, testCase.saveOperation).to.equal(true);
        expect(persistSaveUsageReference.calledOnce, testCase.saveOperation).to.equal(true);
        expect(result.schemaOutcome, testCase.saveOperation).to.deep.equal({
          digest: 'b'.repeat(64),
          immutableUrl: resolution.document.$id,
          completeness: 'complete',
          enforcement: 'enforce',
        });
        expect(rawDelta).to.deep.equal({ title: `${testCase.saveOperation} title` });
      }
    });

    it('rejects invalid structural operations on no-submission transitions before workflow mutation or hooks', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const publishedStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      collaborators.WorkflowStepsService.get.returns(of(publishedStep));
      const resolveUpdate = sinon.stub();
      const validateResolvedArtifact = sinon.stub();
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      const authorize = sinon.spy(RecordsService, 'hasPublicEditAuthorization');
      const transitionAuthorization = sinon.spy(RecordsService, 'hasTransitionRoleAuthorization');
      const transitionMetadata = sinon.spy(RecordsService, 'transitionWorkflowStepMetadata');
      const transitionHook = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');
      const updateHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      for (const testCase of [
        {
          validationOperation: '../malformed',
          schemaOperation: undefined,
          failureKind: 'invalid-request',
          diagnostic: 'record-validation-operation-malformed',
        },
        {
          validationOperation: 'unknown-operation',
          schemaOperation: 'unknown-operation',
          failureKind: 'not-resolvable',
          diagnostic: 'record-validation-operation-unknown',
        },
      ] as const) {
        resolveUpdate.resetHistory();
        validateResolvedArtifact.resetHistory();
        authorize.resetHistory();
        transitionAuthorization.resetHistory();
        transitionMetadata.resetHistory();
        transitionHook.resetHistory();
        updateHook.resetHistory();
        mockRecordValidationService.resolve.resetHistory();
        mockStorageService.getMeta.resetHistory();
        mockStorageService.updateMeta.resetHistory();
        collaborators.RecordTypesService.get.resetHistory();
        resolveUpdate.resolves({
          kind: 'context-failed',
          failureKind: testCase.failureKind,
          diagnosticCodes: [testCase.diagnostic],
        });

        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          structuredClone(stored),
          { username: 'user-1', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
          true,
          true,
          publishedStep,
          undefined,
          recordSchemaContext({
            routeFamily: 'api',
            operation: 'transition',
            targetStep: 'published',
            validationOperation: testCase.validationOperation,
          })
        );

        expect(result.outcome, testCase.diagnostic).to.equal('not-saved');
        expect(result.problems[0].issues[0].code, testCase.diagnostic).to.equal('record-validation-operation-invalid');
        expect(resolveUpdate.calledOnce, testCase.diagnostic).to.equal(true);
        expect(resolveUpdate.firstCall.args[0].operation, testCase.diagnostic).to.equal(testCase.schemaOperation);
        expect(mockStorageService.getMeta.calledBefore(resolveUpdate), testCase.diagnostic).to.equal(true);
        expect(authorize.calledBefore(resolveUpdate), testCase.diagnostic).to.equal(true);
        expect(transitionAuthorization.calledBefore(resolveUpdate), testCase.diagnostic).to.equal(true);
        expect(collaborators.RecordTypesService.get.calledBefore(resolveUpdate), testCase.diagnostic).to.equal(true);
        expect(validateResolvedArtifact.notCalled, testCase.diagnostic).to.equal(true);
        expect(transitionMetadata.notCalled, testCase.diagnostic).to.equal(true);
        expect(transitionHook.notCalled, testCase.diagnostic).to.equal(true);
        expect(updateHook.notCalled, testCase.diagnostic).to.equal(true);
        expect(mockRecordValidationService.resolve.notCalled, testCase.diagnostic).to.equal(true);
        expect(mockStorageService.updateMeta.notCalled, testCase.diagnostic).to.equal(true);
      }
    });

    it('blocks a stale update precondition before delta validation or any record mutation', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'shadow' };
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      const requestedRecord = structuredClone(stored);
      const rawDelta = { title: 'Must not merge' };
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().resolves({
        kind: 'precondition-failed',
        condition: 'if-match',
        reason: 'mismatch',
        code: 'record-schema.precondition-failed',
      });
      const validateResolvedArtifact = sinon.stub();
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      const authorize = sinon.spy(RecordsService, 'hasPublicEditAuthorization');
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        requestedRecord,
        { username: 'user-1', roles: [{ name: 'Researcher' }] },
        true,
        true,
        {},
        { metadata: rawDelta, mode: 'merge' },
        recordSchemaContext({
          routeFamily: 'api',
          operation: 'update',
          recordSchemaIfMatch: `"sha256:${'a'.repeat(64)}"`,
        })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({
        kind: 'validation',
        source: 'schema',
        phase: 'schema',
      });
      expect(result.problems[0].issues[0]).to.deep.equal({
        code: 'record-schema.precondition-failed',
        message: '@record-schema.precondition-failed',
      });
      expect(authorize.calledBefore(resolveUpdate)).to.equal(true);
      expect(resolveUpdate.firstCall.args[0].ifMatch).to.equal(`"sha256:${'a'.repeat(64)}"`);
      expect(validateResolvedArtifact.notCalled).to.equal(true);
      expect(applySubmission.notCalled).to.equal(true);
      expect(preSaveHook.notCalled).to.equal(true);
      expect(mockRecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockQueueService.now.notCalled).to.equal(true);
      expect(requestedRecord).to.deep.equal(stored);
      expect(rawDelta).to.deep.equal({ title: 'Must not merge' });
    });

    it('applies update schema failures as advisory in shadow and blocking in enforce without mutating rejected input', async function () {
      enableRecordSchema();
      const rawDelta = { title: 42 };
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub();
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.type', pointer: '/title', expected: { type: 'string' } }],
        truncated: false,
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveUpdate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      for (const mode of ['shadow', 'enforce'] as const) {
        domain.config.recordValidation = { mode };
        resolveUpdate.reset();
        resolveUpdate.resolves(updateSchemaResolution(mode));
        validateResolvedArtifact.resetHistory();
        applySubmission.resetHistory();
        preSaveHook.resetHistory();
        mockRecordValidationService.resolve.resetHistory();
        mockRecordValidationService.resolve.resolves(allowResult({ mode }));
        mockStorageService.updateMeta.resetHistory();
        persistSaveUsageReference.resetHistory();

        const requestedRecord = structuredClone(stored);
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          requestedRecord,
          { username: 'user-1' },
          true,
          false,
          {},
          { metadata: rawDelta, mode: 'merge' },
          recordSchemaContext({ routeFamily: 'api', operation: 'update' })
        );

        expect(result.outcome, mode).to.equal(mode === 'shadow' ? 'saved-with-warnings' : 'not-saved');
        expect(result.problems[0]).to.deep.include({
          kind: 'validation',
          source: 'schema',
          phase: 'schema',
        });
        expect(result.problems[0].issues[0]).to.deep.equal({
          code: 'record-schema.type',
          message: '@record-schema.type',
          pointer: '/title',
          expected: { type: 'string' },
        });
        expect(validateResolvedArtifact.firstCall.args[0].input).to.equal(rawDelta);
        expect(applySubmission.called, mode).to.equal(mode === 'shadow');
        expect(preSaveHook.called, mode).to.equal(mode === 'shadow');
        expect(mockRecordValidationService.resolve.called, mode).to.equal(mode === 'shadow');
        expect(mockStorageService.updateMeta.called, mode).to.equal(mode === 'shadow');
        expect(persistSaveUsageReference.called, mode).to.equal(mode === 'shadow');
        if (mode === 'shadow') {
          expect(persistSaveUsageReference.firstCall.args[0]).to.deep.equal({
            digest: 'b'.repeat(64),
            brand: 'brand-1',
            portal: 'portal',
            schemaKind: 'update',
            recordType: 'rdmp',
            oid: 'record-123',
            operation: 'publish',
            saveIdentity: result.requestId,
          });
          expect(result.schemaOutcome).to.deep.equal({
            digest: 'b'.repeat(64),
            immutableUrl: `/brand-1/portal/api/records/schemas/${'b'.repeat(64)}`,
            completeness: 'complete',
            enforcement: 'shadow',
          });
          expect(result.problems).to.have.length(1);
          expect(result.problems[0]).not.to.have.nested.property('issues[0].digest');
        } else {
          expect(result.schemaOutcome).to.equal(undefined);
        }
        expect(requestedRecord, mode).to.deep.equal(stored);
        expect(rawDelta, mode).to.deep.equal({ title: 42 });
      }
    });

    it('accepts unknown update fields in allow mode and blocks them in declared mode', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub();
      const validateResolvedArtifact = sinon.stub().callsFake((request: any) => {
        const declared = request.document.additionalProperties === false;
        return {
          kind: 'validated',
          valid: !declared,
          issues: declared ? [{ code: 'record-schema.additional-property', pointer: '/extra' }] : [],
          truncated: false,
        };
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveUpdate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      for (const unknownProperties of ['allow', 'declared'] as const) {
        resolveUpdate.reset();
        const resolution = updateSchemaResolution('enforce', unknownProperties);
        resolveUpdate.resolves(resolution);
        validateResolvedArtifact.resetHistory();
        mockRecordValidationService.resolve.resetHistory();
        mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));
        mockStorageService.updateMeta.resetHistory();
        const rawDelta = { extra: `unknown-${unknownProperties}` };

        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          stored,
          { username: 'user-1' },
          false,
          false,
          {},
          { metadata: rawDelta, mode: 'merge' },
          recordSchemaContext({ routeFamily: 'api', operation: 'update' })
        );

        expect(validateResolvedArtifact.firstCall.args[0].document).to.equal(resolution.document);
        expect(result.outcome, unknownProperties).to.equal(unknownProperties === 'allow' ? 'saved' : 'not-saved');
        expect(mockStorageService.updateMeta.called, unknownProperties).to.equal(unknownProperties === 'allow');
        if (unknownProperties === 'allow') {
          expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
            title: 'Original',
            retained: 'keep',
            extra: 'unknown-allow',
          });
        } else {
          expect(result.problems[0].issues[0]).to.deep.include({
            code: 'record-schema.additional-property',
            pointer: '/extra',
          });
        }
        expect(rawDelta).to.deep.equal({ extra: `unknown-${unknownProperties}` });
      }
    });

    it('uses normalized validation-operation rollout precedence when update schema resolution is unavailable', async function () {
      enableRecordSchema();
      domain.config.recordValidation = {
        mode: 'enforce',
        operations: { publish: { mode: 'enforce' } },
      };
      const recordType = {
        name: 'rdmp',
        hooks: {},
        searchable: false,
        recordValidation: {
          mode: 'enforce',
          operations: { publish: { mode: 'shadow' } },
        },
      };
      collaborators.RecordTypesService.get.returns(of(recordType));
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().resolves({
        kind: 'unavailable',
        stage: 'configuration',
        code: 'record-schema.unavailable',
      });
      const validateResolvedArtifact = sinon.stub();
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      mockRecordValidationService.resolve.resolves(allowResult());
      const context = recordSchemaContext({
        routeFamily: 'api',
        operation: 'update',
        validationOperation: '  publish  ',
      });

      const shadowResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        false,
        false,
        {},
        { metadata: { title: 'Shadow unavailable' }, mode: 'replace' },
        context
      );

      expect(shadowResult.outcome).to.equal('saved-with-warnings');
      expect(shadowResult.problems[0]).to.deep.include({ kind: 'system', source: 'schema', phase: 'schema' });
      expect(resolveUpdate.firstCall.args[0].operation).to.equal('publish');
      expect(validateResolvedArtifact.notCalled).to.equal(true);

      recordType.recordValidation.operations.publish.mode = 'enforce';
      resolveUpdate.resetHistory();
      mockStorageService.updateMeta.resetHistory();
      const enforceResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        false,
        false,
        {},
        { metadata: { title: 'Enforce unavailable' }, mode: 'replace' },
        context
      );

      expect(enforceResult.outcome).to.equal('not-saved');
      expect(enforceResult.problems[0].issues[0].code).to.equal('record-schema.unavailable');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('stops a structurally invalid browser merge delta before merge, hooks, business validation, or storage', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      const rawDelta = { title: 42 };
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().resolves(updateSchemaResolution('enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.type', pointer: '/title', expected: { type: 'string' } }],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      const authorize = sinon.spy(RecordsService, 'hasPublicEditAuthorization');
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: rawDelta, mode: 'merge', arrayMergeMode: 'replace' },
        recordSchemaContext({ routeFamily: 'browser', operation: 'update' })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0]).to.deep.include({
        code: 'record-schema.type',
        pointer: '/title',
      });
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.equal(rawDelta);
      expect(mockStorageService.getMeta.calledBefore(validateResolvedArtifact)).to.equal(true);
      expect(authorize.calledBefore(validateResolvedArtifact)).to.equal(true);
      expect(collaborators.RecordTypesService.get.calledBefore(validateResolvedArtifact)).to.equal(true);
      expect(applySubmission.notCalled).to.equal(true);
      expect(preSaveHook.notCalled).to.equal(true);
      expect(mockRecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(rawDelta).to.deep.equal({ title: 42 });
    });

    it('validates an empty standalone-upload merge delta without revalidating complete stored metadata', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = {
        ...baseRecord(),
        metadata: { title: 42, legacyUndeclared: { retained: true } },
      };
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().resolves(updateSchemaResolution('enforce', 'declared'));
      const validateResolvedArtifact = sinon.stub().callsFake((request: { input: unknown }) => {
        expect(request.input).to.deep.equal({});
        return { kind: 'validated', valid: true, issues: [], truncated: false };
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        false,
        false,
        {},
        { metadata: {}, mode: 'merge' },
        recordSchemaContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal(stored.metadata);
    });

    it('orders an internal pre-applied delta through authorization, schema, hooks, validation, storage, and usage', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = {
        ...baseRecord(),
        revision: 1,
        metadata: {
          retained: 'keep',
          nested: { retained: true, values: [{ id: 'stored' }] },
        },
      };
      const requestedRecord = structuredClone(stored);
      requestedRecord.metadata.nested.values = [{ id: 'incoming' }];
      const rawDelta = { nested: { values: [{ id: 'incoming' }] } };
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.callsFake(
        async (_brand: unknown, oid: string, candidate: StorageUpdateCandidate) => ({
          success: true,
          oid,
          applicationState: 'applied',
          committedRevision: 2,
          committedRecord: { ...structuredClone(candidate), revision: 2 },
        })
      );
      const resolveUpdate = sinon.stub().resolves(updateSchemaResolution('enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      const persistSaveUsageReference = recordedSchemaUsage();
      domain.services.recordschemaservice = {
        resolveUpdate,
        validateResolvedArtifact,
        persistSaveUsageReference,
      };
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));
      const authorize = sinon.spy(RecordsService, 'hasEditAccess');
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'RecordsServiceTest.internalOrdering' },
        authorization: { kind: 'record-edit' },
        mutationClass: 'full-record',
        brand: { id: 'brand-1' },
        oid: 'record-123',
        record: requestedRecord,
        user: { username: 'user-1', roles: [] },
        triggerPostSaveTriggers: false,
        metadata: rawDelta,
        metadataMode: 'pre-applied',
        context: recordSchemaContext({ routeFamily: 'internal', operation: 'update' }),
      });

      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(authorize.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.deep.equal(rawDelta);
      expect(authorize.calledBefore(resolveUpdate)).to.equal(true);
      expect(resolveUpdate.calledBefore(validateResolvedArtifact)).to.equal(true);
      expect(validateResolvedArtifact.calledBefore(applySubmission)).to.equal(true);
      expect(applySubmission.calledBefore(preSaveHook)).to.equal(true);
      expect(preSaveHook.calledBefore(mockRecordValidationService.resolve)).to.equal(true);
      expect(mockRecordValidationService.resolve.calledBefore(mockStorageService.updateMeta)).to.equal(true);
      expect(mockStorageService.updateMeta.calledBefore(persistSaveUsageReference)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        retained: 'keep',
        nested: { retained: true, values: [{ id: 'incoming' }] },
      });
      expect(rawDelta).to.deep.equal({ nested: { values: [{ id: 'incoming' }] } });
    });

    it('propagates service authorization through enabled schema validation when no user is supplied', async function () {
      enableRecordSchema();
      enableInternalRecordMutationStorage();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = { ...baseRecord(), revision: 1, metadata: { title: 'Stored' } };
      const candidate = { ...structuredClone(stored), metadata: { title: 'Service update' } };
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.callsFake(async (_brand: unknown, oid: string, saved: StorageUpdateCandidate) => ({
        success: true,
        oid,
        applicationState: 'applied',
        committedRevision: 2,
        committedRecord: { ...structuredClone(saved), revision: 2 },
      }));
      const resolveUpdate = sinon.stub().callsFake(async (request: { internalAuthorizationCapability?: unknown }) => {
        expect(isInternalRecordSchemaAuthorizationCapability(request.internalAuthorizationCapability)).to.equal(true);
        return updateSchemaResolution('enforce');
      });
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'RecordsServiceTest.noUserSchemaWrite' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        brand: { id: 'brand-1' },
        oid: 'record-123',
        record: candidate,
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
        metadata: { title: 'Service update' },
        metadataMode: 'pre-applied',
        context: recordSchemaContext({ routeFamily: 'internal', operation: 'update' }),
      });

      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(resolveUpdate.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.deep.equal({ title: 'Service update' });
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
    });

    it('derives pre-applied validation from the persisted candidate and safely retries a stale mismatch', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = {
        ...baseRecord(),
        metadata: { title: 'Current', retained: 'concurrent-value' },
      };
      const staleCandidate = {
        ...structuredClone(stored),
        metadata: { title: 42, retained: 'stale-value' },
      };
      const retryCandidate = structuredClone(stored);
      retryCandidate.metadata.title = 'Retried';
      const actor = { username: 'service-user', roles: [{ name: 'Researcher' }] };
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().callsFake(async () => updateSchemaResolution('enforce'));
      const validateResolvedArtifact = sinon.stub();
      validateResolvedArtifact.onFirstCall().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.type', pointer: '/title' }],
        truncated: false,
      });
      validateResolvedArtifact.onSecondCall().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      const staleResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        staleCandidate,
        actor,
        false,
        false,
        {},
        { metadata: {}, mode: 'pre-applied' },
        recordSchemaContext({ routeFamily: 'internal', operation: 'update' })
      );

      expect(staleResult.outcome).to.equal('not-saved');
      sinon.assert.calledOnce(resolveUpdate);
      sinon.assert.calledOnce(validateResolvedArtifact);
      expect(resolveUpdate.firstCall.args[0].caller.user).not.to.equal(actor);
      expect(resolveUpdate.firstCall.args[0].caller.user).to.deep.equal(actor);
      expect(resolveUpdate.firstCall.args[0].caller.user.roles).to.equal(actor.roles);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.deep.equal({
        title: 42,
        retained: 'stale-value',
      });
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(staleCandidate.metadata).to.deep.equal({ title: 42, retained: 'stale-value' });

      const retryResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        retryCandidate,
        actor,
        false,
        false,
        {},
        { metadata: { title: 'Retried' }, mode: 'pre-applied' },
        recordSchemaContext({ routeFamily: 'internal', operation: 'update' })
      );

      expect(retryResult.wasPersisted()).to.equal(true);
      sinon.assert.calledTwice(validateResolvedArtifact);
      const retryActor = resolveUpdate.secondCall.args[0].caller.user;
      expect(retryActor).not.to.equal(resolveUpdate.firstCall.args[0].caller.user);
      expect(retryActor).to.deep.equal(actor);
      expect(mockStorageService.updateMeta.firstCall.args[3]).to.equal(retryActor);
      expect(validateResolvedArtifact.secondCall.args[0].input).to.deep.equal({ title: 'Retried' });
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        title: 'Retried',
        retained: 'concurrent-value',
      });
      expect(resolveUpdate.callCount).to.equal(2);
    });

    it('does not let an omitted submission bypass schema validation for changed legacy metadata', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = {
        ...baseRecord(),
        metadata: {
          retained: 'keep',
          nested: { retained: true, values: [{ id: 'stored' }] },
        },
      };
      const requestedRecord = structuredClone(stored);
      requestedRecord.metadata.nested.values = [{ id: 'incoming' }];
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().resolves(updateSchemaResolution('enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.array-item', pointer: '/nested/values/0' }],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        requestedRecord,
        { username: 'legacy-service-user' },
        true,
        true
      );

      expect(result.outcome).to.equal('not-saved');
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.deep.equal({
        nested: { values: [{ id: 'incoming' }] },
      });
      expect(preSaveHook.notCalled).to.equal(true);
      expect(mockRecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('retains an empty own __proto__ value in a derived legacy delta and validates it before hooks or storage', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = { ...baseRecord(), metadata: { title: 'Original' } };
      const requestedRecord = structuredClone(stored);
      Object.defineProperty(requestedRecord.metadata, '__proto__', {
        value: {},
        enumerable: true,
        configurable: true,
        writable: true,
      });
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().resolves(updateSchemaResolution('enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.type', pointer: '/__proto__', expected: { type: 'object' } }],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        requestedRecord,
        { username: 'legacy-service-user' },
        true,
        true
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0]).to.deep.include({
        code: 'record-schema.type',
        pointer: '/__proto__',
      });
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      const derivedDelta = validateResolvedArtifact.firstCall.args[0].input;
      expect(Object.keys(derivedDelta)).to.deep.equal(['__proto__']);
      expect(Object.getPrototypeOf(derivedDelta)).to.equal(Object.prototype);
      expect(derivedDelta).to.deep.equal(JSON.parse('{"__proto__":{}}'));
      expect(JSON.stringify(derivedDelta)).to.equal('{"__proto__":{}}');
      expect(preSaveHook.notCalled).to.equal(true);
      expect(mockRecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('runs post-merge business validation against the authoritative merged candidate', async function () {
      const stored = { ...baseRecord(), metadata: { title: 'Original', retained: 'keep' } };
      const rawDelta = { title: 'Merged' };
      mockStorageService.getMeta.resolves(stored);
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.callsFake(async (request: any) => {
        expect(request.candidate.metadata).to.deep.equal({ title: 'Merged', retained: 'keep' });
        return blockingResult();
      });

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        false,
        false,
        {},
        { metadata: rawDelta, mode: 'merge' },
        createRecordSaveContext()
      );

      expect(result.outcome).to.equal('not-saved');
      expect(rawDelta).to.deep.equal({ title: 'Merged' });
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('characterizes service-owned recursive object merge and array concatenation before pre-save hooks', async function () {
      const stored = {
        ...baseRecord(),
        metadata: {
          title: 'Original',
          retained: 'keep',
          nested: {
            overwritten: 'stored',
            retained: true,
            values: [{ id: 'nested-stored' }],
          },
          values: [{ id: 'stored' }],
        },
      };
      const rawDelta = {
        title: 'Merged',
        merge: 'ordinary metadata field',
        nested: {
          overwritten: 'incoming',
          incoming: true,
          values: [{ id: 'nested-incoming' }],
        },
        values: [{ id: 'incoming' }],
      };
      const expectedMergedMetadata = {
        title: 'Merged',
        merge: 'ordinary metadata field',
        retained: 'keep',
        nested: {
          overwritten: 'incoming',
          retained: true,
          incoming: true,
          values: [{ id: 'nested-stored' }, { id: 'nested-incoming' }],
        },
        values: [{ id: 'stored' }, { id: 'incoming' }],
      };
      mockStorageService.getMeta.resolves(stored);
      collaborators.__recordContractMergeHookInput = undefined;
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              pre: [
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__recordContractMergeHookInput = structuredClone(record.metadata); return record; }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          stored,
          { username: 'user-1' },
          true,
          false,
          {},
          { metadata: rawDelta, mode: 'merge' },
          createRecordSaveContext()
        );

        expect(result.wasPersisted()).to.equal(true);
        expect(collaborators.__recordContractMergeHookInput).to.deep.equal(
          expectedMergedMetadata
        );
        expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal(expectedMergedMetadata);
        expect(rawDelta).to.deep.equal({
          title: 'Merged',
          merge: 'ordinary metadata field',
          nested: {
            overwritten: 'incoming',
            incoming: true,
            values: [{ id: 'nested-incoming' }],
          },
          values: [{ id: 'incoming' }],
        });
      } finally {
        delete collaborators.__recordContractMergeHookInput;
      }
    });

    for (const incoming of [null, { invalid: true }, 'invalid-list', false, 42]) {
      it(`preserves a raw ${JSON.stringify(incoming)} list delta for the configured pre-save guard`, async function () {
        const stored = {
          ...baseRecord(),
          revision: 7,
          notification: { log: { sent: ['2026-10-22T16:00:00'] } },
          metadata: { title: 'Original', workspaces: [{ id: 'stored' }], retained: { value: true } },
        };
        const before = structuredClone(stored);
        const rawDelta = { workspaces: incoming };
        mockStorageService.getMeta.resolves(stored);
        domain.config.recordSchema = { enabled: false };
        domain.services.triggerservice = triggers();
        collaborators.RecordTypesService.get.returns(
          of({
            name: 'rdmp',
            searchable: false,
            hooks: {
              onUpdate: {
                pre: [
                  {
                    function: defineHook(async (oid, record) => {
                    if (!Array.isArray(record.metadata.workspaces)) {
                      await domain.services.triggerservice.validateFieldUsingRegex(oid, record, {
                        fieldDBName: 'metadata.workspaces',
                        errorLanguageCode: '@test-invalid-list',
                        regexPattern: '(?!)', allowNulls: false
                      });
                    }
                    return record;
                  }),
                  },
                ],
              },
            },
          })
        );

        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          stored,
          { username: 'user-1' },
          true,
          false,
          {},
          { metadata: rawDelta, mode: 'merge' },
          createRecordSaveContext()
        );

        expect(result.outcome).to.equal('not-saved');
        expect(recordSaveFailureStatus(result)).to.equal(400);
        expect(result.problems[0]).to.include({ kind: 'validation', phase: 'pre-save' });
        expect(recordSaveDisplayErrors(result, 'Fallback')[0].source?.pointer).to.equal('/metadata/workspaces');
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
        expect(mockStorageService.createRecordAudit.notCalled).to.equal(true);
        expect(mockQueueService.now.notCalled).to.equal(true);
        expect(stored).to.deep.equal(before);
        expect(rawDelta).to.deep.equal({ workspaces: incoming });
      });
    }

    it('preserves nullable clears and unvalidated scalar replacements without enabling schema enforcement', async function () {
      const stored = {
        ...baseRecord(),
        metadata: {
          title: 'Original',
          'redbox:retentionPeriod_dc:date_skos:note': ['old-reason'],
          unvalidated: ['old-value'],
          nested: { retained: true, values: ['old-value'] },
        },
      };
      const before = structuredClone(stored);
      const rawDelta = {
        'redbox:retentionPeriod_dc:date_skos:note': null,
        unvalidated: 'replacement',
        nested: { values: null },
      };
      mockStorageService.getMeta.resolves(stored);
      domain.config.recordSchema = { enabled: false };
      mockRecordValidationService.resolve.resolves(allowResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: rawDelta, mode: 'merge' },
        createRecordSaveContext()
      );

      expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal({
        title: 'Original',
        'redbox:retentionPeriod_dc:date_skos:note': null,
        unvalidated: 'replacement',
        nested: { retained: true, values: null },
      });
      expect(stored).to.deep.equal(before);
    });

    it('preserves browser recursive merge with array replacement after raw delta validation', async function () {
      enableRecordSchema();
      domain.config.recordValidation = { mode: 'enforce' };
      const stored = {
        ...baseRecord(),
        metadata: {
          retained: 'keep',
          nested: {
            retained: true,
            values: [{ id: 'nested-stored' }],
          },
          values: [{ id: 'stored' }],
        },
      };
      const rawDelta = {
        nested: {
          incoming: true,
          values: [{ id: 'nested-incoming' }],
        },
        values: [{ id: 'incoming' }],
      };
      const expectedMergedMetadata = {
        retained: 'keep',
        nested: {
          retained: true,
          incoming: true,
          values: [{ id: 'nested-incoming' }],
        },
        values: [{ id: 'incoming' }],
      };
      mockStorageService.getMeta.resolves(stored);
      const resolution = updateSchemaResolution('enforce');
      const resolveUpdate = sinon.stub().resolves(resolution);
      const validateResolvedArtifact = sinon.stub().callsFake((request: any) => {
        expect(request.input).to.equal(rawDelta);
        expect(request.input).to.deep.equal({
          nested: {
            incoming: true,
            values: [{ id: 'nested-incoming' }],
          },
          values: [{ id: 'incoming' }],
        });
        return { kind: 'validated', valid: true, issues: [], truncated: false };
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      const applySubmission = sinon.spy(RecordsService, 'applySubmittedMetadata');
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const businessValidation = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      businessValidation.callsFake(async (request: any) => {
        expect(request.candidate.metadata).to.deep.equal(expectedMergedMetadata);
        return allowResult({ mode: 'enforce' });
      });

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        true,
        false,
        {},
        { metadata: rawDelta, mode: 'merge', arrayMergeMode: 'replace' },
        recordSchemaContext({ routeFamily: 'browser', operation: 'update' })
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(resolveUpdate.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0]).to.deep.include({
        digest: 'b'.repeat(64),
        schemaKind: 'update',
        input: rawDelta,
      });
      expect(validateResolvedArtifact.firstCall.args[0].document).to.equal(resolution.document);
      expect(resolveUpdate.calledBefore(validateResolvedArtifact)).to.equal(true);
      expect(validateResolvedArtifact.calledBefore(applySubmission)).to.equal(true);
      expect(validateResolvedArtifact.calledBefore(preSaveHook)).to.equal(true);
      expect(validateResolvedArtifact.calledBefore(businessValidation)).to.equal(true);
      expect(validateResolvedArtifact.calledBefore(mockStorageService.updateMeta)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal(expectedMergedMetadata);
      expect(rawDelta).to.deep.equal({
        nested: {
          incoming: true,
          values: [{ id: 'nested-incoming' }],
        },
        values: [{ id: 'incoming' }],
      });
    });

    it('characterizes service-owned replacement as discarding all omitted stored metadata', async function () {
      const stored = {
        ...baseRecord(),
        metadata: {
          title: 'Original',
          retained: 'discard',
          nested: { stored: true },
          values: [{ id: 'stored' }],
        },
      };
      const rawReplacement = {
        title: 'Replacement',
        nested: { incoming: true },
        values: [{ id: 'incoming' }],
      };
      mockStorageService.getMeta.resolves(stored);
      collaborators.RecordValidationService.resolve.resolves(allowResult());
      const structuralValidation = sinon.spy(RecordsService, 'validateUpdateMetadataStructure');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1' },
        false,
        false,
        {},
        { metadata: rawReplacement, mode: 'replace' },
        createRecordSaveContext()
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(structuralValidation.calledOnceWithExactly(rawReplacement)).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.deep.equal(rawReplacement);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).not.to.equal(rawReplacement);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).not.to.have.property('retained');
      expect(rawReplacement).to.deep.equal({
        title: 'Replacement',
        nested: { incoming: true },
        values: [{ id: 'incoming' }],
      });
    });

    it('resolves brand and record type from the stored snapshot after object-metadata replacement', async function () {
      domain.config.recordtype = { rdmp: { recordValidation: { mode: 'enforce' } } };
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const replacement = {
        ...baseRecord('Replacement object metadata'),
        metaMetadata: { sourceMetadata: 'replacement' },
      };
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.callsFake(async (request: any) => {
        expect(request.candidate.metaMetadata).to.deep.include({
          brandId: 'brand-1',
          type: 'rdmp',
          sourceMetadata: 'replacement',
        });
        return blockingResult();
      });

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        replacement,
        { username: 'user-1' },
        false,
        false
      );

      expect(result.outcome).to.equal('not-saved');
      expect(resolve.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('rejects candidate record-type divergence before hooks and runs hooks from the stored type otherwise', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const authoritativeType = {
        name: 'rdmp',
        hooks: {
          onUpdate: {
            pre: [
              {
                function:
                  defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, authoritativeHookRan: true } })),
              },
            ],
          },
        },
        searchable: false,
      };
      const wrongType = {
        name: 'other-type',
        hooks: {
          onUpdate: {
            pre: [{ function: defineHook(() => { throw new Error("wrong-type hook ran"); }) }],
          },
        },
        searchable: false,
      };
      collaborators.RecordTypesService.get.callsFake((_brand: unknown, name: string) =>
        of(name === 'rdmp' ? authoritativeType : wrongType)
      );
      const triggerPreSave = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

      const divergent = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        {
          ...baseRecord('Candidate type divergence'),
          metaMetadata: { ...stored.metaMetadata, type: 'other-type' },
        },
        { username: 'user-1' },
        true,
        false,
        {},
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(divergent.outcome).to.equal('not-saved');
      expect(divergent.problems[0].issues[0].code).to.equal('record-validation-authority-context-divergence');
      expect(collaborators.RecordTypesService.get.calledOnce).to.equal(true);
      expect(collaborators.RecordTypesService.get.firstCall.args[1]).to.equal('rdmp');
      expect(triggerPreSave.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);

      collaborators.RecordTypesService.get.resetHistory();

      collaborators.RecordValidationService.resolve.callsFake(async (request: any) => {
        expect(request.candidate.metaMetadata.type).to.equal('rdmp');
        expect(request.candidate.metadata.authoritativeHookRan).to.equal(true);
        return allowResult();
      });
      const authoritative = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        {
          ...baseRecord('Authoritative hook selection'),
          metaMetadata: { brandId: 'brand-1', form: 'default-form' },
        },
        { username: 'user-1' },
        true,
        false,
        {},
        undefined,
        createRecordSaveContext({ routeFamily: 'browser', operation: 'update' })
      );

      expect(authoritative.wasPersisted()).to.equal(true);
      expect(collaborators.RecordTypesService.get.calledOnce).to.equal(true);
      expect(collaborators.RecordTypesService.get.firstCall.args[1]).to.equal('rdmp');
      expect(triggerPreSave.calledOnce).to.equal(true);
      expect(triggerPreSave.firstCall.args[2]).to.equal(authoritativeType);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata.authoritativeHookRan).to.equal(true);
    });

    it('requires authoritative validation when the pre-update snapshot throws or is unusable', async function () {
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(blockingResult());
      const snapshotSetups = [
        () => mockStorageService.getMeta.rejects(new Error('snapshot unavailable')),
        () => mockStorageService.getMeta.resolves(null),
        () => mockStorageService.getMeta.resolves([]),
        () => mockStorageService.getMeta.resolves({}),
        () => mockStorageService.getMeta.resolves({ redboxOid: 'record-123', authorization: {} }),
      ];

      for (const setupSnapshot of snapshotSetups) {
        mockStorageService.getMeta.reset();
        mockStorageService.updateMeta.resetHistory();
        resolve.resetHistory();
        setupSnapshot();

        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord(),
          { username: 'user-1' },
          false,
          false
        );

        expect(result.outcome).to.equal('not-saved');
        expect(resolve.calledOnce).to.equal(true);
        expect(resolve.firstCall.args[0].candidate.metaMetadata.form).to.equal('default-form');
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      }
    });

    it('keeps currentStep identical when the stored snapshot is unavailable', async function () {
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(allowResult());

      mockStorageService.getMeta.resolves(baseRecord());
      await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Changed with snapshot'),
        { username: 'user-1' },
        false,
        false
      );

      mockStorageService.getMeta.reset();
      mockStorageService.getMeta.rejects(new Error('snapshot unavailable'));
      await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Changed without snapshot'),
        { username: 'user-1' },
        false,
        false
      );

      expect(resolve.callCount).to.equal(2);
      expect(resolve.firstCall.args[0].currentStep).to.equal('draft');
      expect(resolve.secondCall.args[0].currentStep).to.equal('draft');
    });

    it('normalizes explicit null users into an unauthenticated validation actor', async function () {
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(allowResult());

      const createResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Null-user create' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        null as any
      );
      expect(createResult.outcome).to.equal('saved');
      expect(resolve.firstCall.args[0].actor).to.deep.equal({ authenticated: false, roles: [] });

      mockStorageService.getMeta.resolves(baseRecord());
      const updateResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Null-user update'),
        null as any,
        false,
        false
      );
      expect(updateResult.outcome).to.equal('saved');
      expect(resolve.secondCall.args[0].actor).to.deep.equal({ authenticated: false, roles: [] });
    });

    it('merges stored fields into the authoritative persisted candidate without exposing them to pre-save hooks', async function () {
      const stored = { ...baseRecord(), storageOnly: { revision: 17 } };
      const requested = baseRecord('Caller mutation') as any;
      delete requested.storageOnly;
      mockStorageService.getMeta.resolves(stored);
      collaborators.__partialUpdateHookInput = undefined;
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              pre: [
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__partialUpdateHookInput = structuredClone(record); return { ...record, hookOwned: true }; }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.callsFake(async (request: any) => {
        expect(request.candidate.storageOnly).to.deep.equal({ revision: 17 });
        expect(request.candidate.hookOwned).to.equal(true);
        return allowResult();
      });

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          requested,
          { username: 'user-1' },
          true,
          false
        );

        expect(result.outcome).to.equal('saved');
        expect(collaborators.__partialUpdateHookInput).not.to.have.property('storageOnly');
        const persistedMutation = mockStorageService.updateMeta.firstCall.args[2];
        expect(persistedMutation.storageOnly).to.deep.equal({ revision: 17 });
        expect(persistedMutation.hookOwned).to.equal(true);
      } finally {
        delete collaborators.__partialUpdateHookInput;
      }
    });

    it('exposes current attachmentFields to update hooks and refreshes them after a form change', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      collaborators.__updateHookAttachmentFields = undefined;
      collaborators.FormsService.getFormByName.callsFake((formName: string) =>
        of({
          name: formName,
          configuration: {
            attachmentFields:
              formName === 'after-update-hook-form' ? ['afterUpdateAttachment'] : ['beforeUpdateAttachment'],
          },
        })
      );
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              pre: [
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__updateHookAttachmentFields = [...record.metaMetadata.attachmentFields]; return { ...record, metaMetadata: { ...record.metaMetadata, form: "after-update-hook-form" } }; }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Changed'),
          { username: 'user-1' },
          true,
          false
        );

        expect(result.outcome).to.equal('saved');
        expect(collaborators.__updateHookAttachmentFields).to.deep.equal(['beforeUpdateAttachment']);
        expect(mockStorageService.updateMeta.firstCall.args[2].metaMetadata).to.deep.include({
          form: 'after-update-hook-form',
          attachmentFields: ['afterUpdateAttachment'],
        });
      } finally {
        delete collaborators.__updateHookAttachmentFields;
      }
    });

    it('skips authoritative validation for authorization-only writes but validates form-context changes', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;

      const authorizationCandidate = structuredClone(stored);
      authorizationCandidate.authorization.edit.push('editor-2');
      const authorizationResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        authorizationCandidate,
        { username: 'user-1' },
        false,
        false
      );
      expect(authorizationResult.wasPersisted()).to.equal(true);
      expect(resolve.notCalled).to.equal(true);

      mockStorageService.updateMeta.resetHistory();
      const formCandidate = structuredClone(stored);
      formCandidate.metaMetadata.form = 'new-form';
      await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        formCandidate,
        { username: 'user-1' },
        false,
        false
      );
      expect(resolve.calledOnce).to.equal(true);
      expect(resolve.firstCall.args[0].candidate.metaMetadata.form).to.equal('new-form');
      expect(resolve.firstCall.args[0].validationOperation).to.equal(undefined);
      expect(resolve.firstCall.args[0].evaluateFormValidators).to.equal(true);
    });

    it('rejects named-operation contract failures on exempt updates in shadow and enforce', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      const classifications = [
        {
          name: 'authorization-only',
          candidate: () => {
            const candidate = structuredClone(stored);
            candidate.authorization.edit.push('editor-2');
            return candidate;
          },
        },
        {
          name: 'non-form-system-metadata',
          candidate: () => ({
            ...structuredClone(stored),
            metaMetadata: {
              ...structuredClone(stored.metaMetadata),
              sourceMetadata: 'harvest-system-state',
            },
          }),
        },
        { name: 'no-change', candidate: () => structuredClone(stored) },
      ];
      const failures = [
        {
          operation: 'missing-operation',
          diagnostic: 'record-validation-operation-unknown',
          expectedCode: 'record-validation-operation-invalid',
          expectedKind: 'validation',
        },
        {
          operation: 'submit',
          diagnostic: 'record-validation-operation-role-unauthorized',
          expectedCode: 'record-validation-operation-unauthorized',
          expectedKind: 'authorization',
        },
      ];

      for (const mode of ['shadow', 'enforce'] as const) {
        for (const classification of classifications) {
          for (const failure of failures) {
            resolve.resetHistory();
            mockStorageService.updateMeta.resetHistory();
            resolve.resolves({
              status: 'unresolved',
              shouldBlock: true,
              mode,
              diagnostics: [{ code: failure.diagnostic, severity: 'error', message: 'Safe operation failure.' }],
            });

            const result = await RecordsService.updateMeta(
              { id: 'brand-1' },
              'record-123',
              classification.candidate(),
              { username: 'user-1', roles: [{ name: 'Researcher' }] },
              false,
              false,
              {},
              undefined,
              createRecordSaveContext({
                routeFamily: 'internal',
                operation: 'update',
                validationOperation: failure.operation,
              })
            );

            expect(result.outcome, `${mode} ${classification.name} ${failure.operation}`).to.equal('not-saved');
            expect(result.problems[0]).to.deep.include({ kind: failure.expectedKind, phase: 'pre-save' });
            expect(result.problems[0].issues[0].code).to.equal(failure.expectedCode);
            expect(resolve.calledOnce).to.equal(true);
            expect(resolve.firstCall.args[0]).to.deep.include({
              validationOperation: failure.operation,
              evaluateFormValidators: false,
            });
            expect(mockStorageService.updateMeta.notCalled).to.equal(true);
          }
        }
      }
    });

    it('skips validation for non-form system metadata writes on the real update path', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const systemCandidate = structuredClone(stored) as any;
      systemCandidate.metaMetadata.sourceMetadata = 'harvest-system-state';

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        systemCandidate,
        { username: 'harvest-service' },
        false,
        false
      );

      expect(result.wasPersisted()).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
    });

    it('keeps soft delete and restore on their dedicated lifecycle CAS boundaries', async function () {
      enableLifecycleStorage();
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      const record = baseRecord();

      const deleteResult = await RecordsService.delete(
        'record-123',
        false,
        record,
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );
      expect(deleteResult.success).to.equal(true);

      mockStorageService.getTombstone.resolves({
        redboxOid: 'record-123',
        revision: 3,
        brandId: 'brand-1',
        lifecycleState: 'deleted',
        deletedRecordMetadata: { ...record, revision: undefined },
      });
      collaborators.BrandingService.getBrandById = sinon.stub().resolves({ id: 'brand-1' });
      const restoreResult = await RecordsService.restoreRecord('record-123', { username: 'user-1' });

      expect(restoreResult.success).to.equal(true);
      expect(resolve.notCalled).to.equal(true);
      expect(mockStorageService.createTombstone.calledOnce).to.equal(true);
      expect(mockStorageService.removeActiveRecord.calledOnce).to.equal(true);
      expect(mockStorageService.updateTombstone.calledTwice).to.equal(true);
      expect(mockStorageService.createActiveRecordFromTombstone.calledOnce).to.equal(true);
      expect(mockStorageService.removeTombstone.calledOnce).to.equal(true);
      expect(mockStorageService.delete.notCalled).to.equal(true);
      expect(mockStorageService.restoreRecord.notCalled).to.equal(true);
    });

    it('validates an authorized transition against its target step and target form', async function () {
      const stored = baseRecord();
      const transitionAuthorization = sinon.spy(RecordsService, 'hasTransitionRoleAuthorization');
      mockStorageService.getMeta.resolves(stored);
      const nextStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      collaborators.WorkflowStepsService.get.returns(of(nextStep));
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onTransitionWorkflow: {
              pre: [
                {
                  function:
                    defineHook((_oid, record) => ({ ...record, workflow: { ...record.workflow, hookMarker: "update-preserved" }, metadata: { ...record.metadata, transitionHookSawStage: record.workflow.stage } })),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      resolve.callsFake(async (request: any) => {
        expect(request.writeKind).to.equal('transition');
        expect(request.targetStep).to.equal('published');
        expect(request.currentStep).to.equal('draft');
        expect(request.candidate.metaMetadata.form).to.equal('published-form');
        expect(request.candidate.workflow.stage).to.equal('published');
        expect(request.candidate.workflow.hookMarker).to.equal('update-preserved');
        expect(request.candidate.metadata.transitionHookSawStage).to.equal('published');
        expect(request.actor.roles).to.deep.equal(['Publisher']);
        return blockingResult();
      });

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'publisher', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
        true,
        true,
        nextStep
      );

      expect(result.outcome).to.equal('not-saved');
      expect(transitionAuthorization.callCount).to.equal(2);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('authorizes transitions with the canonical resolved step, not a same-name supplied object', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const canonicalStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      const fabricatedStep = {
        name: 'published',
        config: {
          form: 'attacker-form',
          workflow: { stage: 'attacker-stage' },
          authorization: { transitionRoles: [] },
        },
      };
      collaborators.WorkflowStepsService.get.returns(of(canonicalStep));
      const canonicalRecordType = { name: 'rdmp', hooks: {}, searchable: false };
      collaborators.RecordTypesService.get.returns(of(canonicalRecordType));
      const transitionAuthorization = sinon.spy(RecordsService, 'hasTransitionRoleAuthorization');
      const preTransitionHook = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'researcher', roles: [{ id: 'other-publisher', name: 'Publisher' }] },
        true,
        true,
        fabricatedStep
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-validation-transition-unauthorized');
      expect(collaborators.WorkflowStepsService.get.calledOnceWithExactly(canonicalRecordType, 'published')).to.equal(
        true
      );
      expect(transitionAuthorization.calledOnce).to.equal(true);
      expect(transitionAuthorization.firstCall.args[0]).to.equal(canonicalStep);
      expect(preTransitionHook.notCalled).to.equal(true);
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    for (const routeFamily of ['browser', 'api'] as const) {
      it(`rejects an unresolved ${routeFamily} transition as a transition before hooks or persistence`, async function () {
        const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
        const stored = baseRecord();
        mockStorageService.getMeta.resolves(stored);
        domain.config.recordtype = { rdmp: { recordValidation: { mode: 'enforce' } } };
        collaborators.WorkflowStepsService.get.returns(of(null));
        const triggerPreSave = sinon.spy(RecordsService, 'triggerPreSaveTriggers');

        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          stored,
          { username: 'user-1' },
          true,
          true,
          undefined,
          undefined,
          createRecordSaveContext({
            routeFamily,
            operation: 'transition',
            targetStep: 'missing-step',
          })
        );

        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'pre-save' });
        expect(result.problems[0].issues[0].code).to.equal('record-validation-form-resolution-failed');
        expect(triggerPreSave.notCalled).to.equal(true);
        expect(collaborators.RecordTypesService.get.calledOnce).to.equal(true);
        expect(collaborators.WorkflowStepsService.get.calledOnce).to.equal(true);
        expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
        const targetLog = domain.log.warn
          .getCalls()
          .map((call: sinon.SinonSpyCall) => call.args[1])
          .find((details: any) => details?.event === 'record_validation_workflow_target_rejected');
        expect(targetLog).to.deep.include({
          mode: 'enforce',
          operation: 'transition',
          diagnostic_code: 'record-validation-workflow-step-not-found',
        });
      });
    }

    it('normalizes a deleted transition-hook form before the primary transition save', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
      });
      const nextStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      collaborators.WorkflowStepsService.get.returns(of(nextStep));
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onTransitionWorkflow: {
              pre: [{ function: defineHook((_oid, record) => { delete record.metaMetadata.form; return record; }) }],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'publisher', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
        true,
        false,
        nextStep
      );

      expect(result.outcome).to.equal('saved');
      expect(collaborators.RecordValidationService.resolve.firstCall.args[0].candidate.metaMetadata.form).to.equal(
        'published-form'
      );
      expect(mockStorageService.updateMeta.firstCall.args[2].metaMetadata.form).to.equal('published-form');
    });

    it('rejects target-step transition roles safely before hooks, validation, attachments, or storage', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      const nextStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'] },
        },
      };
      collaborators.WorkflowStepsService.get.returns(of(nextStep));

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'user-1', roles: [{ name: 'Researcher' }] },
        true,
        true,
        nextStep
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0]).to.deep.include({ kind: 'authorization', phase: 'pre-save' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-transition-unauthorized');
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    for (const operation of ['update', 'create'] as const) {
      it(`strips current-form transient metadata before validating and persisting a plain ${operation} postSync hook`, async function () {
        const brand = { id: 'brand-1' };
        const stored = baseRecord();
        installAuthoritativeStorage(operation === 'update' ? stored : undefined);
        const role = authorizeCreateFromStartingStep();
        const user = { username: 'user-1', roles: [role] };
        mockFormsService.getFormByName.returns(of({
          name: 'default-form',
          configuration: { name: 'default-form', metadataWritePolicy: { scratch: { transient: true } } },
        }));
        const recordType = {
          name: 'rdmp',
          searchable: false,
          definitionSettings: { enforceFormWritePolicy: true },
          hooks: {
            [operation === 'create' ? 'onCreate' : 'onUpdate']: {
              postSync: [{
                function: defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, scratch: "UI", hookField: "kept" } })),
              }],
            },
          },
        };
        collaborators.RecordTypesService.get.returns(of(recordType));
        mockRecordValidationService.resolve.resolves(allowResult());

        const result = operation === 'create'
          ? await RecordsService.create(brand, { metadata: { title: 'Primary' } }, recordType, user)
          : await RecordsService.updateMeta(brand, stored.redboxOid, baseRecord('Primary'), user, true, true);
        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(mockStorageService.updateMeta.callCount).to.equal(operation === 'create' ? 1 : 2);
        const validation = mockRecordValidationService.resolve.lastCall.args[0];
        expect(validation.phase).to.equal('post-save');
        expect(validation.candidate.metadata).to.deep.equal({ title: 'Primary', hookField: 'kept' });
        expect(mockStorageService.updateMeta.lastCall.args[2].metadata).to.deep.equal(validation.candidate.metadata);
        expect((await mockStorageService.getMeta(result.oid)).metadata).to.deep.equal(validation.candidate.metadata);
      });
    }

    for (const operation of ['update', 'create'] as const) {
      it(`strips intermediate-form transient metadata across consecutive ${operation} postSync transitions`, async function () {
        const brand = { id: 'brand-1' };
        const stored = baseRecord();
        installAuthoritativeStorage(operation === 'update' ? stored : undefined);
        const role = authorizeCreateFromStartingStep();
        const user = { username: 'user-1', roles: [role] };
        for (const [form, field] of [
          ['default-form', 'draftOnly'],
          ['review-form', 'scratch'],
          ['published-form', 'publicationOnly'],
        ]) {
          mockFormsService.getFormByName.withArgs(form).returns(of({
            name: form,
            configuration: { name: form, metadataWritePolicy: { [field]: { transient: true } } },
          }));
        }
        const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
        for (const stage of ['review', 'published']) {
          steps.get.withArgs(sinon.match.any, stage).returns(of({
            name: stage,
            config: {
              form: `${stage}-form`,
              workflow: { stage },
              authorization: { transitionRoles: [role.name], editRoles: [], viewRoles: [] },
            },
          }));
        }
        const recordType = {
          name: 'rdmp',
          searchable: false,
          definitionSettings: { enforceFormWritePolicy: true },
          hooks: {
            [operation === 'create' ? 'onCreate' : 'onUpdate']: {
              postSync: [{
                function: defineHook((_oid, record) => ({ ...record, workflow: { stage: "review" }, metadata: { ...record.metadata, scratch: "first hook" } })),
              }],
            },
            onTransitionWorkflow: {
              postSync: [{
                function: defineHook((_oid, record) => ({ ...record, workflow: { stage: "published" }, metadata: { ...record.metadata, scratch: "second hook", draftOnly: "draft UI", publicationOnly: "publication UI", reviewed: true } })),
              }],
            },
          },
        };
        collaborators.RecordTypesService.get.returns(of(recordType));
        mockRecordValidationService.resolve.resolves(allowResult());

        const result = operation === 'create'
          ? await RecordsService.create(brand, { metadata: { title: 'Primary' } }, recordType, user)
          : await RecordsService.updateMeta(brand, stored.redboxOid, baseRecord('Primary'), user, true, true);

        expect(result.outcome, JSON.stringify(result)).to.equal('saved');
        expect(mockStorageService.updateMeta.callCount).to.equal(operation === 'create' ? 2 : 3);
        const postSyncWrites = mockStorageService.updateMeta.getCalls().slice(-2).map((call: sinon.SinonSpyCall) => call.args[2]);
        const postSyncValidations = mockRecordValidationService.resolve.getCalls()
          .map((call: sinon.SinonSpyCall) => call.args[0]).filter(request => request.phase === 'post-save');
        expect(postSyncValidations.map(request => request.targetStep)).to.deep.equal(['review', 'published']);
        const persisted = await mockStorageService.getMeta(result.oid);
        for (const [index, stage] of ['review', 'published'].entries()) {
          const validation = postSyncValidations[index].candidate;
          expect(validation.workflow?.stage).to.equal(stage);
          expect(validation.metaMetadata.form).to.equal(`${stage}-form`);
          expect(postSyncWrites[index].workflow.stage).to.equal(stage);
          expect(postSyncWrites[index].metaMetadata.form).to.equal(`${stage}-form`);
        }
        expect(postSyncValidations[0].candidate.metadata).to.deep.equal({ title: 'Primary' });
        expect(postSyncWrites[0].metadata).to.deep.equal({ title: 'Primary' });
        expect(postSyncValidations[1].candidate.metadata).to.deep.equal({ title: 'Primary', reviewed: true });
        expect(postSyncWrites[1].metadata).to.deep.equal({ title: 'Primary', reviewed: true });
        expect(persisted.workflow.stage).to.equal('published');
        expect(persisted.metadata).to.deep.equal({ title: 'Primary', reviewed: true });
      });
    }

    for (const scenario of [
      {
        name: 'configured authorized target',
        permitted: true,
        configured: true,
        validForm: true,
        blocked: false,
        saved: true,
      },
      {
        name: 'destination form with a transient title',
        permitted: true,
        configured: true,
        validForm: true,
        blocked: false,
        saved: true,
        transientTitle: true,
      },
      {
        name: 'target denied to the caller role',
        permitted: false,
        configured: true,
        validForm: true,
        blocked: false,
        saved: false,
      },
      { name: 'unknown target', permitted: true, configured: false, validForm: true, blocked: false, saved: false },
      {
        name: 'malformed configured target form',
        permitted: true,
        configured: true,
        validForm: false,
        blocked: false,
        saved: false,
      },
      {
        name: 'target form validation rejection',
        permitted: true,
        configured: true,
        validForm: true,
        blocked: true,
        saved: false,
      },
    ]) {
      it(`checks a postSync workflow request against ${scenario.name}`, async function () {
        const stored = baseRecord();
        installAuthoritativeStorage(stored);
        if (scenario.transientTitle) {
          mockFormsService.getFormByName.callsFake((name: string) => of({
            name,
            configuration: {
              name,
              metadataWritePolicy: name === 'published-form' ? { title: { transient: true } } : { scratch: { transient: true } },
            },
          }));
        }
        const recordType = {
          name: 'rdmp',
          searchable: false,
          ...(scenario.transientTitle ? { definitionSettings: { enforceFormWritePolicy: true } } : {}),
          hooks: {
            onUpdate: {
              postSync: [
                {
                  function:
                    scenario.transientTitle
                      ? defineHook((_oid, record) => ({ ...record, workflow: { stage: "published" }, metadata: { ...record.metadata, scratch: "UI" } }))
                      : defineHook((_oid, record) => ({ ...record, workflow: { stage: "published" }, metaMetadata: { ...record.metaMetadata, form: "../hook-supplied" } })),
                },
              ],
            },
          },
        };
        const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
        const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
        types.get.returns(of(recordType));
        steps.get.returns(
          of(
            scenario.configured
              ? {
                  name: 'published',
                  config: {
                    form: scenario.validForm ? 'published-form' : '../malformed',
                    workflow: { stage: 'published', stageLabel: 'Published' },
                    authorization: { transitionRoles: ['Publisher'], editRoles: [], viewRoles: [] },
                  },
                }
              : null
          )
        );
        mockRecordValidationService.resolve.callsFake(async (request: RecordValidationRequest) =>
          request.writeKind === 'transition' && scenario.blocked ? blockingResult() : allowResult()
        );
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Primary metadata update'),
          {
            username: 'user-1',
            roles: [{ id: scenario.permitted ? 'role-publisher' : 'other-publisher', name: 'Publisher' }],
          },
          true,
          true
        );
        expect(result.outcome).to.equal(scenario.saved ? 'saved' : 'saved-with-warnings');
        expect(steps.get.calledWith(recordType, 'published')).to.equal(true);
        expect(mockStorageService.updateMeta.callCount).to.equal(scenario.saved ? 2 : 1);
        const persisted = await mockStorageService.getMeta('record-123');
        expect(mockStorageService.updateMeta.firstCall.args[2].metadata.title).to.equal('Primary metadata update');
        if (scenario.transientTitle) {
          expect(persisted.metadata).not.to.have.property('title');
          expect(persisted.metadata).not.to.have.property('scratch');
        } else {
          expect(persisted.metadata.title).to.equal('Primary metadata update');
        }
        expect(persisted.workflow.stage).to.equal(scenario.saved ? 'published' : 'draft');
        expect(persisted.metaMetadata.form).to.equal(scenario.saved ? 'published-form' : 'default-form');
        if (scenario.saved) {
          expect(persisted.previousWorkflow).to.deep.equal({ stage: 'draft' });
          const validation = mockRecordValidationService.resolve.lastCall.args[0];
          expect(validation.writeKind).to.equal('transition');
          expect(validation.targetStep).to.equal('published');
          expect(validation.candidate.metaMetadata.form).to.equal('published-form');
          if (scenario.transientTitle) {
            expect(validation.candidate.metadata).not.to.have.any.keys('title', 'scratch');
            expect(mockStorageService.updateMeta.secondCall.args[2].metadata).not.to.have.any.keys('title', 'scratch');
          }
        }
      });
    }

    for (const operation of ['update', 'create'] as const) {
      for (const outcome of [
        'applied',
        'unchanged-stage',
        'unauthorized',
        'unknown-target',
        'invalid-candidate',
        'not-applied',
        'stale-revision',
        'unknown-storage',
        'missing-revision',
      ] as const) {
        it(`dispatches ordinary ${operation} transition follow-ups only after a confirmed hook transition: ${outcome}`, async function () {
          type Snapshot = ReturnType<typeof baseRecord> & {
            revision: number;
            metadata: { title: string; transitioned?: boolean };
          };
          let current: Snapshot | undefined = operation === 'update' ? { ...baseRecord(), revision: 1 } : undefined;
          const events: string[] = [];
          Reflect.set(collaborators, '__committedHookTransitionEvents', events);
          mockStorageService.getCapabilities = sinon.stub().returns({
            recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
          });
          mockStorageService.getMeta.callsFake(async () => structuredClone(current));
          mockStorageService.create.callsFake(async (_brand: unknown, candidate: Snapshot) => {
            current = { ...structuredClone(candidate), revision: 1 };
            events.push(`commit:${current.workflow.stage}:${current.revision}`);
            return {
              success: true,
              oid: current.redboxOid,
              applicationState: 'applied',
              committedRevision: current.revision,
              committedRecord: structuredClone(current),
            };
          });
          mockStorageService.updateMeta.callsFake(
            async (
              _brand: unknown,
              oid: string,
              candidate: Snapshot,
              _actor: unknown,
              options: { precondition?: { requireRevision: boolean; expectedRevision?: number } }
            ) => {
              const hookWrite = mockStorageService.updateMeta.callCount === (operation === 'update' ? 2 : 1);
              if (options.precondition?.requireRevision) {
                expect(options.precondition.expectedRevision).to.equal(current?.revision);
              }
              if (hookWrite && (outcome === 'not-applied' || outcome === 'stale-revision')) {
                return {
                  success: false,
                  oid,
                  applicationState: 'not-applied',
                  nonApplicationReason: outcome === 'stale-revision' ? 'stale-revision' : 'brand-mismatch',
                };
              }
              if (hookWrite && outcome === 'unknown-storage') {
                return { success: false, oid, applicationState: 'unknown' };
              }
              await new Promise(resolve => setImmediate(resolve));
              current = { ...structuredClone(candidate), redboxOid: oid, revision: (current?.revision ?? 0) + 1 };
              events.push(`commit:${current.workflow.stage}:${current.revision}`);
              return hookWrite && outcome === 'missing-revision'
                ? { success: true, oid, applicationState: 'applied' }
                : {
                    success: true,
                    oid,
                    applicationState: 'applied',
                    committedRevision: current.revision,
                    committedRecord: structuredClone(current),
                  };
            }
          );
          const requestedStage = outcome === 'unchanged-stage' ? 'draft' : 'published';
          const recordType = {
            name: 'rdmp',
            searchable: false,
            concurrentModification: { mode: 'last-write-wins' },
            hooks: {
              [operation === 'create' ? 'onCreate' : 'onUpdate']: {
                pre: [
                  {
                    function:
                      defineHook((_oid, record, _options, _user, _response, context) => { collaborators.__committedHookTransitionEvents.push("pre:" + context.operation + ":" + Object.isFrozen(context)); return record; }),
                  },
                ],
                postSync: [
                  {
                    function: defineHook((_oid, record) => ({ ...record, workflow: { stage: requestedStage } })),
                  },
                ],
              },
              onTransitionWorkflow: {
                pre: [
                  {
                    function:
                      defineHook((_oid, record) => { collaborators.__committedHookTransitionEvents.push("transition-pre"); return record; }),
                  },
                ],
                postSync: [
                  {
                    function:
                      defineHook((_oid, record) => { collaborators.__committedHookTransitionEvents.push("transition-sync:" + record.workflow.stage + ":" + record.revision); return { ...record, metadata: { ...record.metadata, transitioned: true } }; }),
                  },
                ],
                post: [
                  {
                    function:
                      defineHook((_oid, record) => collaborators.__committedHookTransitionEvents.push("transition-post:" + record.workflow.stage + ":" + record.revision + ":" + record.metadata.transitioned)),
                  },
                ],
              },
            },
          };
          const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
          const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
          types.get.returns(of(recordType));
          steps.get.returns(
            of(
              outcome === 'unknown-target'
                ? null
                : {
                    name: 'published',
                    config: {
                      form: 'published-form',
                      workflow: { stage: 'published' },
                      authorization: { transitionRoles: ['Publisher'], editRoles: [], viewRoles: [] },
                    },
                  }
            )
          );
          mockRecordValidationService.resolve.callsFake(async request =>
            outcome === 'invalid-candidate' && request.phase === 'post-save' ? blockingResult() : allowResult()
          );
          const actor = {
            username: 'user-1',
            roles: [{ id: outcome === 'unauthorized' ? 'other-publisher' : 'role-publisher', name: 'Publisher' }],
          };
          try {
            const result =
              operation === 'create'
                ? await RecordsService.create(
                    { id: 'brand-1' },
                    { metadata: { title: 'Ordinary save' } },
                    recordType,
                    actor
                  )
                : await RecordsService.updateMeta(
                    { id: 'brand-1' },
                    'record-123',
                    baseRecord('Ordinary save'),
                    actor,
                    true,
                    true,
                    {},
                    undefined,
                    createRecordSaveContext({ routeFamily: 'browser', operation: 'update' })
                  );
            await new Promise(resolve => setImmediate(resolve));

            expect(result.outcome, JSON.stringify(result)).to.equal(
              outcome === 'applied' || outcome === 'unchanged-stage' ? 'saved' : 'saved-with-warnings'
            );
            for (const call of mockRecordValidationService.resolve.getCalls()) {
              expect(call.args[0].runtimeContext?.saveOperation).to.equal(operation);
            }
            expect(events[0]).to.equal(`pre:${operation}:true`);
            const initialValidation = mockRecordValidationService.resolve.firstCall.args[0];
            expect(initialValidation.writeKind).to.equal(operation);
            expect(initialValidation.targetStep).to.equal(undefined);
            const primaryRevision = operation === 'create' ? 1 : 2;
            if (outcome === 'applied') {
              expect(events).to.deep.equal([
                `pre:${operation}:true`,
                `commit:draft:${primaryRevision}`,
                `commit:published:${primaryRevision + 1}`,
                `transition-sync:published:${primaryRevision + 1}`,
                `commit:published:${primaryRevision + 2}`,
                `transition-post:published:${primaryRevision + 2}:true`,
              ]);
              expect(current?.metadata.transitioned).to.equal(true);
              const followupValidation = mockRecordValidationService.resolve.lastCall.args[0];
              expect(followupValidation.writeKind).to.equal('transition');
              expect(followupValidation.targetStep).to.equal('published');
            } else {
              expect(events.filter(event => event.startsWith('transition-'))).to.deep.equal([]);
              expect(current?.metadata.transitioned).to.equal(undefined);
              expect(mockStorageService.updateMeta.callCount).to.equal(
                (operation === 'update' ? 1 : 0) +
                  (['unchanged-stage', 'not-applied', 'stale-revision', 'unknown-storage', 'missing-revision'].includes(
                    outcome
                  )
                    ? 1
                    : 0)
              );
            }
          } finally {
            Reflect.deleteProperty(collaborators, '__committedHookTransitionEvents');
          }
        });
      }
    }

    for (const operation of ['update', 'create'] as const) {
      for (const target of ['authorized', 'unauthorized', 'unknown'] as const) {
        it(`checks ${target} postSync workflow overrides during targeted ${operation} continuation`, async function () {
          installAuthoritativeStorage(operation === 'update' ? baseRecord() : undefined);
          const published = {
            name: 'published',
            config: {
              form: 'published-form',
              workflow: { stage: 'published' },
              authorization: { transitionRoles: ['Publisher'], editRoles: [], viewRoles: [] },
            },
          };
          const archived = {
            name: 'archived',
            config: {
              form: 'archived-form',
              workflow: { stage: 'archived' },
              authorization: { transitionRoles: ['Archivist'], editRoles: [], viewRoles: [] },
            },
          };
          const recordType = {
            name: 'rdmp',
            searchable: false,
            hooks: {
              [operation === 'create' ? 'onCreate' : 'onUpdate']: {
                postSync: [
                  {
                    function:
                      defineHook((_oid, record) => ({ ...record, workflow: { stage: "archived" }, metaMetadata: { ...record.metaMetadata, form: "../hook-supplied" } })),
                  },
                ],
              },
              onTransitionWorkflow: {
                postSync: [
                  {
                    function:
                      defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, followupStage: record.workflow.stage } })),
                  },
                ],
              },
            },
          };
          const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
          const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
          types.get.returns(of(recordType));
          steps.get.callsFake((_type: unknown, name: string) =>
            of(name === 'published' ? published : name === 'archived' && target !== 'unknown' ? archived : null)
          );
          mockRecordValidationService.resolve.resolves(allowResult());
          const actor = {
            username: 'user-1',
            roles: [{ id: 'role-publisher', name: 'Publisher' }, ...(target !== 'unauthorized' ? [{ id: 'role-archivist', name: 'Archivist' }] : [])],
          };
          const result =
            operation === 'create'
              ? await RecordsService.create(
                  { id: 'brand-1' },
                  { metadata: { title: 'Targeted save' } },
                  recordType,
                  actor,
                  true,
                  true,
                  'published'
                )
              : await RecordsService.updateMeta(
                  { id: 'brand-1' },
                  'record-123',
                  baseRecord('Targeted save'),
                  actor,
                  true,
                  true,
                  published,
                  undefined,
                  createRecordSaveContext({ routeFamily: 'browser', operation: 'transition', targetStep: 'published' })
                );

          const permitted = target === 'authorized';
          expect(result.outcome, JSON.stringify(result)).to.equal(permitted ? 'saved' : 'saved-with-warnings');
          expect(steps.get.calledWith(recordType, 'archived')).to.equal(true);
          expect(mockStorageService.updateMeta.callCount).to.equal(
            (operation === 'update' ? 1 : 0) + (permitted ? 2 : 0)
          );
          const persisted = await mockStorageService.getMeta(result.oid);
          expect(persisted.workflow.stage).to.equal(permitted ? 'archived' : 'published');
          expect(persisted.metaMetadata.form).to.equal(permitted ? 'archived-form' : 'published-form');
          expect(persisted.metadata).to.deep.equal({
            title: 'Targeted save',
            ...(permitted ? { followupStage: 'archived' } : {}),
          });
          if (permitted) {
            expect(persisted.previousWorkflow).to.deep.equal({ stage: 'published' });
            const validation = mockRecordValidationService.resolve.lastCall.args[0];
            expect(validation.writeKind).to.equal('transition');
            expect(validation.targetStep).to.equal('archived');
            expect(validation.candidate).to.deep.equal(persisted);
          } else {
            expect(result.problems[0].issues[0].code).to.equal(
              target === 'unauthorized'
                ? 'record-validation-transition-unauthorized'
                : 'record-validation-authority-context-divergence'
            );
          }
        });
      }
    }

    it('uses one complete candidate for create postSync validation, persistence, and detached hooks', async function () {
      collaborators.__createPartialPostRecord = undefined;
      installAuthoritativeStorage();
      const recordType = {
        name: 'rdmp',
        hooks: {
          onCreate: {
            postSync: [{ function: defineHook(() => ({ metadata: { title: "Partial create postSync" } })) }],
            post: [
              {
                function: defineHook((_oid, record) => { collaborators.__createPartialPostRecord = structuredClone(record); }),
              },
            ],
          },
        },
        searchable: false,
      };
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(allowResult());

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          {
            metadata: { title: 'Primary create', omittedByReplacement: true },
            systemMarker: { retained: true },
          },
          recordType,
          { username: 'user-1' }
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved');
        expect(resolve.callCount).to.equal(2);
        expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
        const validated = resolve.secondCall.args[0].candidate;
        const persisted = mockStorageService.updateMeta.firstCall.args[2];
        expect(persisted).to.deep.equal(validated);
        expect(persisted.metadata).to.deep.equal({ title: 'Partial create postSync' });
        expect(persisted.metaMetadata).to.deep.include({
          type: 'rdmp',
          form: 'default-form',
          brandId: 'brand-1',
        });
        expect(persisted.workflow).to.deep.equal({ stage: 'draft' });
        expect(persisted.systemMarker).to.deep.equal({ retained: true });
        expect(collaborators.__createPartialPostRecord).to.deep.equal(persisted);
      } finally {
        delete collaborators.__createPartialPostRecord;
      }
    });

    it('uses one complete candidate for targeted-create transition postSync processing', async function () {
      collaborators.__createTransitionPartialPostRecord = undefined;
      installAuthoritativeStorage();
      const targetStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      collaborators.WorkflowStepsService.get.returns(of(targetStep));
      const recordType = {
        name: 'rdmp',
        hooks: {
          onTransitionWorkflow: {
            postSync: [{ function: defineHook(() => ({ metadata: { title: "Partial transition postSync" } })) }],
            post: [
              {
                function:
                  defineHook((_oid, record) => { collaborators.__createTransitionPartialPostRecord = structuredClone(record); }),
              },
            ],
          },
        },
        searchable: false,
      };
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(allowResult());

      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          {
            metadata: { title: 'Primary targeted create', omittedByReplacement: true },
            systemMarker: { retained: true },
          },
          recordType,
          { username: 'publisher', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
          true,
          true,
          'published'
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved');
        expect(resolve.callCount).to.equal(2);
        expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
        const validated = resolve.secondCall.args[0].candidate;
        const persisted = mockStorageService.updateMeta.firstCall.args[2];
        expect(persisted).to.deep.equal(validated);
        expect(persisted.metadata).to.deep.equal({ title: 'Partial transition postSync' });
        expect(persisted.metaMetadata).to.deep.include({
          type: 'rdmp',
          form: 'published-form',
          brandId: 'brand-1',
        });
        expect(persisted.workflow).to.deep.equal({ stage: 'published' });
        expect(persisted.systemMarker).to.deep.equal({ retained: true });
        expect(collaborators.__createTransitionPartialPostRecord).to.deep.equal(persisted);
      } finally {
        delete collaborators.__createTransitionPartialPostRecord;
      }
    });

    it('keeps the primary update and skips an invalid postSync secondary mutation', async function () {
      const stored = baseRecord();
      const primaryCandidate = baseRecord('Primary');
      mockStorageService.getMeta.resolves(stored);
      const persistedCandidates: any[] = [];
      mockStorageService.updateMeta.callsFake(async (_brand: any, _oid: string, candidate: any) => {
        persistedCandidates.push(structuredClone(candidate));
        return { success: true, oid: 'record-123', applicationState: 'applied' };
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              postSync: [
                {
                  function:
                    defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, title: "Invalid secondary" } })),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.onFirstCall().resolves(allowResult());
      resolve.onSecondCall().resolves(blockingResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        primaryCandidate,
        { username: 'user-1' },
        true,
        true
      );

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'post-save' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-post-sync-failed');
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(persistedCandidates[0].metadata.title).to.equal('Primary');
      expect(resolve.secondCall.args[0].candidate.metadata.title).to.equal('Invalid secondary');
    });

    it('persists the complete authoritative candidate validated after a partial postSync replacement', async function () {
      collaborators.__updatePartialPostRecord = undefined;
      const stored = baseRecord();
      installAuthoritativeStorage(stored);
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              postSync: [{ function: defineHook(() => ({ metadata: { title: "Partial postSync" } })) }],
              post: [
                {
                  function: defineHook((_oid, record) => { collaborators.__updatePartialPostRecord = structuredClone(record); }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(allowResult());

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Primary'),
        { username: 'user-1' },
        true,
        true
      );

      expect(result.outcome).to.equal('saved');
      expect(mockStorageService.updateMeta.callCount).to.equal(2);
      const validated = resolve.secondCall.args[0].candidate;
      const persisted = mockStorageService.updateMeta.secondCall.args[2];
      expect(persisted).to.deep.equal(validated);
      expect(persisted.metadata).to.deep.equal({ title: 'Partial postSync' });
      expect(persisted.metaMetadata).to.deep.include({
        type: 'rdmp',
        form: 'default-form',
        brandId: 'brand-1',
      });
      expect(persisted.workflow).to.deep.equal({ stage: 'draft' });
      expect(persisted.authorization.edit).to.deep.equal(['user-1']);
      await new Promise(resolveImmediate => setImmediate(resolveImmediate));
      expect(collaborators.__updatePartialPostRecord).to.deep.equal(persisted);
      delete collaborators.__updatePartialPostRecord;
    });

    it('rebinds the route OID between sequential postSync hooks and before detached hooks', async function () {
      collaborators.__postSyncSecondHookOid = undefined;
      collaborators.__postSyncDetachedHookOid = undefined;
      mockStorageService.getMeta.resolves(baseRecord());
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'adapter-storage-id',
        applicationState: 'applied',
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              postSync: [
                { function: defineHook(() => ({ metadata: { title: "First postSync replacement" } })) },
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__postSyncSecondHookOid = record.redboxOid; return { ...record, secondPostSync: true }; }),
                },
              ],
              post: [
                {
                  function: defineHook((_oid, record) => { collaborators.__postSyncDetachedHookOid = record.redboxOid; }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Primary'),
          { username: 'user-1' },
          true,
          true
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved');
        expect(result.oid).to.equal('record-123');
        expect(collaborators.__postSyncSecondHookOid).to.equal('record-123');
        expect(collaborators.__postSyncDetachedHookOid).to.equal('record-123');
        expect(mockStorageService.updateMeta.callCount).to.equal(2);
        expect(mockStorageService.updateMeta.secondCall.args[1]).to.equal('record-123');
        expect(mockStorageService.updateMeta.secondCall.args[2]).to.include({
          redboxOid: 'record-123',
          secondPostSync: true,
        });
      } finally {
        delete collaborators.__postSyncSecondHookOid;
        delete collaborators.__postSyncDetachedHookOid;
      }
    });

    it('rejects a conflicting postSync OID before later hooks, secondary persistence, or detached effects', async function () {
      collaborators.__conflictingPostSyncSecondHookRan = false;
      collaborators.__conflictingPostSyncDetachedHookRan = false;
      mockStorageService.getMeta.resolves(baseRecord());
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'adapter-storage-id',
        applicationState: 'applied',
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              postSync: [
                { function: defineHook((_oid, record) => ({ ...record, redboxOid: "redirected-record" })) },
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__conflictingPostSyncSecondHookRan = true; return record; }),
                },
              ],
              post: [
                {
                  function: defineHook(() => { collaborators.__conflictingPostSyncDetachedHookRan = true; }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Primary'),
          { username: 'user-1' },
          true,
          true
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved-with-warnings');
        expect(collaborators.__conflictingPostSyncSecondHookRan).to.equal(false);
        expect(collaborators.__conflictingPostSyncDetachedHookRan).to.equal(false);
        expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
        expect(collaborators.RecordValidationService.resolve.calledOnce).to.equal(true);
        expect(mockSearchService.index.notCalled).to.equal(true);
      } finally {
        delete collaborators.__conflictingPostSyncSecondHookRan;
        delete collaborators.__conflictingPostSyncDetachedHookRan;
      }
    });

    it('preserves an actionable post-save validation cause and phase for secondary candidates', async function () {
      const { RECORD_VALIDATION_DIAGNOSTIC_CODES } = require('../../src/services/RecordValidationService');
      mockStorageService.getMeta.resolves(baseRecord());
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onUpdate: {
              postSync: [
                {
                  function:
                    defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, title: "Timed out secondary" } })),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.onFirstCall().resolves(allowResult());
      resolve.onSecondCall().resolves({
        status: 'unresolved',
        shouldBlock: true,
        mode: 'enforce',
        diagnostics: [
          {
            code: RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout,
            severity: 'error',
            message: 'safe timeout',
          },
        ],
      });

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        baseRecord('Primary'),
        { username: 'user-1' },
        true,
        true
      );

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'post-save' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-timeout');
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
    });

    it('dispatches transition post hooks only after awaited secondary persistence', async function () {
      const events: string[] = [];
      collaborators.__transitionPersistenceOrder = events;
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.callsFake(async () => {
        events.push(mockStorageService.updateMeta.callCount === 1 ? 'primary' : 'secondary');
        return { success: true, oid: 'record-123', applicationState: 'applied' };
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onTransitionWorkflow: {
              postSync: [
                {
                  function:
                    defineHook((_oid, record) => { collaborators.__transitionPersistenceOrder.push("postSync"); return { ...record, metadata: { ...record.metadata, transitioned: true } }; }),
                },
              ],
              post: [
                {
                  function: defineHook(() => { collaborators.__transitionPersistenceOrder.push("post"); }),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());
      const nextStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };

      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          stored,
          { username: 'publisher', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
          true,
          true,
          nextStep
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));

        expect(result.outcome).to.equal('saved');
        expect(events).to.deep.equal(['primary', 'postSync', 'secondary', 'post']);
      } finally {
        delete collaborators.__transitionPersistenceOrder;
      }
    });

    describe('postSync committed revisions', function () {
      type Snapshot = ReturnType<typeof baseRecord> & {
        revision: number;
        metadata: { title: string; hookSaved?: boolean; concurrent?: boolean; laterHook?: boolean };
      };

      const installStorage = (legacy = false, metadata: Record<string, unknown> = {}) => {
        const initial = baseRecord();
        let current: Snapshot = { ...initial, metadata: { ...initial.metadata, ...metadata }, revision: 1 };
        if (!legacy) {
          mockStorageService.getCapabilities = sinon.stub().returns({
            recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
          });
        }
        const response = (oid: string) => ({
          success: true,
          oid,
          applicationState: 'applied',
          ...(!legacy ? { committedRevision: current.revision, committedRecord: structuredClone(current) } : {}),
        });
        mockStorageService.getMeta.callsFake(async () => structuredClone(current));
        mockStorageService.create.callsFake(async (_brand: unknown, candidate: Snapshot) => {
          current = { ...structuredClone(candidate), revision: 0 };
          return response(current.redboxOid);
        });
        mockStorageService.updateMeta.callsFake(
          async (
            _brand: unknown,
            oid: string,
            candidate: Snapshot,
            _user: unknown,
            options: { precondition?: { expectedRevision?: number } }
          ) => {
            const expected = options.precondition?.expectedRevision;
            if (expected !== undefined && expected !== current.revision) {
              return { success: false, oid, applicationState: 'not-applied', nonApplicationReason: 'stale-revision' };
            }
            current = { ...structuredClone(candidate), redboxOid: oid, revision: current.revision + 1 };
            return response(oid);
          }
        );
        mockRecordValidationService.resolve.resolves(allowResult());
        return {
          snapshot: () => structuredClone(current),
          concurrentWrite: () => {
            current = {
              ...current,
              revision: current.revision + 1,
              metadata: { ...current.metadata, concurrent: true },
            };
          },
        };
      };

      const published = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], editRoles: [], viewRoles: [] },
        },
      };
      const actor = { username: 'user-1', roles: [{ id: 'role-publisher', name: 'Publisher' }] };

      for (const operation of ['create', 'update'] as const) {
        for (const phase of [
          'save',
          'target-transition',
          'hook-transition',
          'committed-transition',
          'legacy-transition',
        ] as const) {
          for (const replacement of phase === 'save'
            ? (['full', 'partial', 'older', 'old-full', 'committed-partial'] as const)
            : phase === 'target-transition'
              ? (['full', 'partial', 'older', 'committed-partial'] as const)
              : (['full', 'partial', 'older'] as const)) {
            it(`adopts a self-persisting ${operation} hook snapshot during ${phase} with a ${replacement} replacement`, async function () {
              const storage = installStorage(phase === 'legacy-transition');
              authorizeCreateFromStartingStep('Publisher');
              const events: string[] = [];
              let hookRevision: number | undefined;
              let olderSnapshot!: Snapshot;
              const saveMode = operation === 'create' ? 'onCreate' : 'onUpdate';
              const selfPersist = { function: defineHook((oid, record) => collaborators.__postSyncCommit(oid, record)) };
              const laterHooks =
                replacement === 'full' || replacement === 'committed-partial'
                  ? []
                  : [
                      {
                        function:
                          replacement === 'old-full'
                            ? defineHook(() => collaborators.__postSyncOlderCopy())
                            : replacement === 'partial'
                              ? defineHook((_oid, record) => ({ metadata: { ...record.metadata, laterHook: true } }))
                              : defineHook((_oid, record) => ({ ...record, revision: record.revision - 1, metadata: { ...record.metadata, laterHook: true } })),
                      },
                    ];
              const recordType = {
                name: 'rdmp',
                searchable: false,
                hooks: {
                  [saveMode]: {
                    postSync: [
                      phase === 'target-transition' ? { function: defineHook((_oid, record) => record) } : selfPersist,
                      ...laterHooks,
                    ],
                    post: [{ function: defineHook(() => collaborators.__postSyncCommitEvents.push("save-post")) }],
                  },
                  onTransitionWorkflow: {
                    postSync: [selfPersist, ...laterHooks],
                    post: [{ function: defineHook(() => collaborators.__postSyncCommitEvents.push("transition-post")) }],
                  },
                },
              };
              const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
              const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
              types.get.returns(of(recordType));
              steps.get.returns(of(published));
              Object.assign(collaborators, {
                __postSyncCommitEvents: events,
                __postSyncOlderCopy: () => ({
                  ...olderSnapshot,
                  metadata: { ...olderSnapshot.metadata, laterHook: true },
                }),
                __postSyncCommit: async (oid: string, record: Snapshot) => {
                  events.push('self-save');
                  olderSnapshot = storage.snapshot();
                  const mutate = (snapshot: Snapshot) => ({
                    ...snapshot,
                    metadata: { ...snapshot.metadata, hookSaved: true },
                    authorization: {
                      ...snapshot.authorization,
                      edit: [],
                      editRoles: [],
                      view: ['private-viewer'],
                      viewRoles: [],
                    },
                    metaMetadata: { ...snapshot.metaMetadata, hookCommittedMarker: true },
                    ...(phase === 'committed-transition' ? { workflow: { stage: 'published' } } : {}),
                  });
                  // Simulate an adapter commit for a hook that already completed its
                  // workflow change; mutateMetaInternal forbids workflow bypass.
                  if (phase === 'legacy-transition' || phase === 'committed-transition') {
                    const snapshot = storage.snapshot();
                    const saved = await mockStorageService.updateMeta({ id: 'brand-1' }, oid, mutate(snapshot), actor, {
                      precondition: { expectedRevision: snapshot.revision },
                    });
                    expect(saved.applicationState).to.equal('applied');
                  } else {
                    const result = await RecordsService.mutateMetaInternal({
                      actor: { kind: 'service', id: 'RecordsServiceTest.postSync' },
                      authorization: { kind: 'service' },
                      oid,
                      user: actor,
                      brand: { id: 'brand-1' },
                      triggerPreSaveTriggers: false,
                      triggerPostSaveTriggers: false,
                      mutate,
                    });
                    expect(result.outcome, JSON.stringify(result)).to.equal('saved');
                  }
                  const committed = storage.snapshot();
                  hookRevision = committed.revision;
                  if (replacement === 'committed-partial') {
                    return {
                      metadata: { ...committed.metadata, laterHook: true },
                      revision: committed.revision,
                    };
                  }
                  // Preserve a hook-requested workflow change for #5005's
                  // configured-target validation at the outer save boundary.
                  return {
                    ...record,
                    ...committed,
                    ...(phase === 'hook-transition'
                      ? {
                          workflow: { stage: 'published' },
                          authorization: { edit: [], view: ['user-1'], editRoles: [], viewRoles: [] },
                        }
                      : {}),
                  };
                },
              });
              try {
                const target = phase === 'target-transition' || phase === 'legacy-transition';
                const result =
                  operation === 'create'
                    ? await RecordsService.create(
                        { id: 'brand-1' },
                        { metadata: { title: 'Self-saving hook' } },
                        recordType,
                        actor,
                        true,
                        true,
                        target ? 'published' : undefined
                      )
                    : await RecordsService.updateMeta(
                        { id: 'brand-1' },
                        'record-123',
                        baseRecord('Self-saving hook'),
                        actor,
                        true,
                        true,
                        target ? published : {},
                        undefined,
                        createRecordSaveContext({
                          routeFamily: 'browser',
                          operation: target ? 'transition' : 'update',
                          ...(target ? { targetStep: 'published' } : {}),
                        })
                      );
                await new Promise(resolve => setImmediate(resolve));
                const stored = storage.snapshot();
                expect(result.outcome, JSON.stringify(result)).to.equal('saved');
                expect(result.problems).to.deep.equal([]);
                expect(stored.metadata.hookSaved).to.equal(
                  replacement === 'old-full' ? olderSnapshot.metadata.hookSaved : true
                );
                expect(stored.authorization.edit).to.deep.equal(
                  replacement === 'old-full' ? olderSnapshot.authorization.edit : []
                );
                expect(stored.authorization.view).to.deep.equal(
                  replacement === 'old-full'
                    ? olderSnapshot.authorization.view
                    : phase === 'hook-transition'
                      ? ['user-1']
                      : ['private-viewer']
                );
                expect(Reflect.get(stored.metaMetadata, 'hookCommittedMarker')).to.equal(
                  replacement === 'old-full' ? Reflect.get(olderSnapshot.metaMetadata, 'hookCommittedMarker') : true
                );
                if (replacement !== 'full') expect(stored.metadata.laterHook).to.equal(true);
                expect(stored.revision).to.equal(hookRevision! + 1);
                expect(result.concurrency.revision).to.equal(stored.revision);
                expect(events).to.deep.equal(
                  phase === 'save'
                    ? ['self-save', 'save-post']
                    : phase === 'target-transition'
                      ? ['self-save', 'save-post', 'transition-post']
                      : ['self-save', 'self-save', 'save-post', 'transition-post']
                );
                if (phase === 'hook-transition') expect(stored.authorization.edit).to.deep.equal([]);
                if (phase !== 'save') {
                  expect(stored.workflow.stage).to.equal('published');
                  expect(stored.metaMetadata.form).to.equal('published-form');
                }
              } finally {
                Reflect.deleteProperty(collaborators, '__postSyncCommit');
                Reflect.deleteProperty(collaborators, '__postSyncOlderCopy');
                Reflect.deleteProperty(collaborators, '__postSyncCommitEvents');
              }
            });
          }
        }
      }

      it('stores identical committed sections with and without a trailing partial replacement', async function () {
        // Freeze only Date so independent saves have comparable audit timestamps.
        sinon.useFakeTimers({ now: Date.UTC(2026, 9, 26), toFake: ['Date'] });
        const storedSections: unknown[] = [];
        for (const partial of [false, true]) {
          const storage = installStorage();
          const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
          types.get.returns(
            of({
              name: 'rdmp',
              searchable: false,
              hooks: {
                onUpdate: {
                  postSync: [
                    { function: defineHook((oid) => collaborators.__postSyncEquivalence(oid)) },
                    ...(partial
                      ? [{ function: defineHook((_oid, record) => ({ metadata: { ...record.metadata, laterHook: true } })) }]
                      : []),
                  ],
                },
              },
            })
          );
          Reflect.set(collaborators, '__postSyncEquivalence', async (oid: string) => {
            const result = await RecordsService.mutateMetaInternal({
              actor: { kind: 'service', id: 'RecordsServiceTest.equivalence' },
              authorization: { kind: 'service' },
              oid,
              user: actor,
              brand: { id: 'brand-1' },
              triggerPreSaveTriggers: false,
              triggerPostSaveTriggers: false,
              mutate: (snapshot: Snapshot) => ({
                ...snapshot,
                authorization: { ...snapshot.authorization, edit: [] },
                metaMetadata: { ...snapshot.metaMetadata, hookCommittedMarker: true },
              }),
            });
            expect(result.outcome).to.equal('saved');
            return storage.snapshot();
          });
          try {
            const result = await RecordsService.updateMeta(
              { id: 'brand-1' },
              'record-123',
              baseRecord(),
              actor,
              true,
              true
            );
            expect(result.outcome).to.equal('saved');
            const stored = storage.snapshot();
            storedSections.push({ authorization: stored.authorization, metaMetadata: stored.metaMetadata });
            expect(stored.metadata.laterHook).to.equal(partial ? true : undefined);
          } finally {
            Reflect.deleteProperty(collaborators, '__postSyncEquivalence');
          }
        }
        expect(storedSections[1]).to.deep.equal(storedSections[0]);
      });

      it('rejects a chained write that restores an archived selection removed at the verified revision', async function () {
        const formats = [{ value: 'archived', details: { volume: '1 TB' } }];
        const storage = installStorage(false, { formats });
        const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
        types.get.returns(of({
          name: 'rdmp', searchable: false,
          hooks: { onUpdate: { postSync: [
            { function: defineHook((oid, record) => collaborators.__removeArchivedFormat(oid, record)) },
            { function: defineHook((oid, record) => collaborators.__restoreArchivedFormat(oid, record)) },
          ] } },
        }));
        Reflect.set(collaborators, '__removeArchivedFormat', async (oid: string) => {
          const removed = await RecordsService.mutateMetaInternal({
            actor: { kind: 'service', id: 'RecordsServiceTest.archive' },
            authorization: { kind: 'service' },
            oid,
            user: actor,
            brand: { id: 'brand-1' },
            triggerPreSaveTriggers: false,
            triggerPostSaveTriggers: false,
            mutate: (snapshot: Snapshot) => ({ ...snapshot, metadata: { ...snapshot.metadata, formats: [] } }),
          });
          expect(removed.outcome).to.equal('saved');
          return storage.snapshot();
        });
        Reflect.set(collaborators, '__restoreArchivedFormat', (_oid: string, snapshot: Snapshot) => ({
          metadata: { ...snapshot.metadata, formats },
        }));
        const data: FormConfigFrame = {
          name: 'default-form',
          componentDefinitions: [{
            name: 'formats', component: { class: 'CheckboxWithDetailsComponent',
              config: { options: [{ value: 'current', label: 'Current' }] } },
          }],
        };
        mockRecordValidationService.resolve.callsFake(async (request: RecordValidationRequest) => {
          if (request.phase !== 'post-save' || !request.evaluateFormValidators) return allowResult();
          const form = await new ConstructFormConfigVisitor(domain.log).start({ data, record: request.candidate.metadata });
          const summaries = await new ValidatorFormConfigVisitor(domain.log, htmlInput()).start({
            form, previousMetadata: request.previousMetadata,
          });
          return summaries.length ? blockingResult({
            blockingErrors: summaries.flatMap(summary => summary.errors.map(error => ({
              field: summary.id ?? undefined, class: error.class, message: error.message,
            }))),
          }) : allowResult();
        });
        try {
          const record = baseRecord('Primary save');
          const result = await RecordsService.updateMeta(
            { id: 'brand-1' }, 'record-123', { ...record, metadata: { ...record.metadata, formats } },
            actor, true, true
          );
          expect(result.outcome, JSON.stringify(result)).to.equal('saved-with-warnings');
          const postSave = mockRecordValidationService.resolve.getCalls()
            .map((call: sinon.SinonSpyCall) => call.args[0] as RecordValidationRequest).find(request => request.phase === 'post-save');
          expect(postSave, JSON.stringify(result)).to.exist;
          expect(postSave?.evaluateFormValidators).to.equal(true);
          expect(postSave?.previousMetadata?.formats).to.deep.equal([]);
          expect(postSave?.candidate.metadata.formats).to.deep.equal(formats);
          expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'post-save' });
          expect(result.problems[0].issues[0].message).to.equal('@validator-error-checkbox-details-option');
          expect(storage.snapshot().metadata).to.have.property('formats').that.deep.equals([]);
          expect(mockStorageService.updateMeta.callCount).to.equal(2);
        } finally {
          Reflect.deleteProperty(collaborators, '__removeArchivedFormat');
          Reflect.deleteProperty(collaborators, '__restoreArchivedFormat');
        }
      });

      for (const operation of ['create', 'update'] as const) {
        for (const phase of ['save', 'transition'] as const) {
          for (const scenario of ['bogus', 'concurrent', 'read-failure', 'invalid-read', 'race-after-read'] as const) {
            it(`rejects ${operation} ${phase} postSync ${scenario} verification without overwriting storage`, async function () {
              const storage = installStorage();
              authorizeCreateFromStartingStep('Publisher');
              let expectedSnapshot!: Snapshot;
              let writesAfterHook = 0;
              let hookRevision!: number;
              const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
              const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
              steps.get.returns(of(published));
              const mode = operation === 'create' ? 'onCreate' : 'onUpdate';
              const chain = [{ function: defineHook((oid, record) => collaborators.__postSyncVerification(oid, record)) }];
              const recordType = {
                name: 'rdmp',
                searchable: false,
                hooks: {
                  [mode]: { postSync: phase === 'save' ? chain : [] },
                  onTransitionWorkflow: { postSync: phase === 'transition' ? chain : [] },
                },
              };
              types.get.returns(of(recordType));
              Reflect.set(collaborators, '__postSyncVerification', async (oid: string, record: Snapshot) => {
                if (scenario !== 'bogus') {
                  const result = await RecordsService.mutateMetaInternal({
                    actor: { kind: 'service', id: 'RecordsServiceTest.verification' },
                    authorization: { kind: 'service' },
                    oid,
                    user: actor,
                    brand: { id: 'brand-1' },
                    triggerPreSaveTriggers: false,
                    triggerPostSaveTriggers: false,
                    mutate: (snapshot: Snapshot) => ({
                      ...snapshot,
                      authorization: { ...snapshot.authorization, edit: [] },
                      metaMetadata: { ...snapshot.metaMetadata, hookCommittedMarker: true },
                    }),
                  });
                  expect(result.outcome).to.equal('saved');
                }
                hookRevision = scenario === 'bogus' ? record.revision + 10 : storage.snapshot().revision;
                if (scenario === 'concurrent') storage.concurrentWrite();
                expectedSnapshot = storage.snapshot();
                const nextRead = mockStorageService.getMeta.onCall(mockStorageService.getMeta.callCount);
                if (scenario === 'read-failure') nextRead.rejects(new Error('verification read failed'));
                if (scenario === 'invalid-read') nextRead.resolves({ revision: hookRevision });
                if (scenario === 'race-after-read')
                  nextRead.callsFake(async () => {
                    const verified = storage.snapshot();
                    storage.concurrentWrite();
                    expectedSnapshot = storage.snapshot();
                    return verified;
                  });
                writesAfterHook = mockStorageService.updateMeta.callCount;
                return { metadata: { ...record.metadata, laterHook: true }, revision: hookRevision };
              });
              try {
                const result =
                  operation === 'create'
                    ? await RecordsService.create(
                        { id: 'brand-1' },
                        { metadata: { title: 'Verify' } },
                        recordType,
                        actor,
                        true,
                        true,
                        phase === 'transition' ? 'published' : undefined
                      )
                    : await RecordsService.updateMeta(
                        { id: 'brand-1' },
                        'record-123',
                        baseRecord('Verify'),
                        actor,
                        true,
                        true,
                        phase === 'transition' ? published : {}
                      );
                expect(result.outcome, JSON.stringify(result)).to.equal('saved-with-warnings');
                expect(
                  result.problems.some((problem: RecordSaveProblem) =>
                    problem.issues?.some(issue => issue.code === 'record-revision-stale')
                  )
                ).to.equal(true);
                expect(storage.snapshot()).to.deep.equal(expectedSnapshot);
                expect(result.concurrency.revision).to.equal(expectedSnapshot.revision);
                expect(mockStorageService.updateMeta.callCount).to.equal(
                  writesAfterHook + (scenario === 'race-after-read' ? 1 : 0)
                );
                if (scenario === 'race-after-read') {
                  expect(mockStorageService.updateMeta.lastCall.args[4].precondition.expectedRevision).to.equal(
                    hookRevision
                  );
                }
              } finally {
                Reflect.deleteProperty(collaborators, '__postSyncVerification');
              }
            });
          }
        }
      }

      for (const operation of ['create', 'update'] as const) {
        for (const phase of ['save', 'transition'] as const) {
          it(`adds no storage read when ${operation} ${phase} postSync does not offer a newer revision`, async function () {
            const readCounts: number[] = [];
            for (const hook of [
              undefined,
              defineHook((_oid, record) => record),
              defineHook((_oid, record) => ({ metadata: record.metadata })),
            ]) {
              installStorage();
              authorizeCreateFromStartingStep('Publisher');
              const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
              const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
              steps.get.returns(of(published));
              const mode = operation === 'create' ? 'onCreate' : 'onUpdate';
              const chain = hook ? [{ function: hook }] : [];
              const recordType = {
                name: 'rdmp',
                searchable: false,
                hooks: {
                  [mode]: { postSync: phase === 'save' ? chain : [] },
                  onTransitionWorkflow: { postSync: phase === 'transition' ? chain : [] },
                },
              };
              types.get.returns(of(recordType));
              const beforeReads = mockStorageService.getMeta.callCount;
              const result =
                operation === 'create'
                  ? await RecordsService.create(
                      { id: 'brand-1' },
                      { metadata: { title: 'No adoption' } },
                      recordType,
                      actor,
                      true,
                      true,
                      phase === 'transition' ? 'published' : undefined
                    )
                  : await RecordsService.updateMeta(
                      { id: 'brand-1' },
                      'record-123',
                      baseRecord(),
                      actor,
                      true,
                      true,
                      phase === 'transition' ? published : {}
                    );
              expect(result.outcome).to.equal('saved');
              readCounts.push(mockStorageService.getMeta.callCount - beforeReads);
            }
            expect(readCounts[1]).to.equal(readCounts[0]);
            expect(readCounts[2]).to.equal(readCounts[0]);
          });
        }
      }

      for (const scenario of [
        'concurrent',
        'bogus',
        'lower',
        'equal',
        'absent',
        'negative',
        'fractional',
        'string',
        'nan',
        'unsafe',
      ] as const) {
        for (const partial of scenario === 'concurrent' || scenario === 'bogus' ? [false, true] : [false]) {
          it(`preserves CAS behavior for a ${scenario} postSync revision${partial ? ' before a partial replacement' : ''}`, async function () {
            const storage = installStorage();
            let returnedRevision: unknown;
            const recordType = {
              name: 'rdmp',
              searchable: false,
              hooks: {
                onUpdate: {
                  postSync: [
                    { function: defineHook((oid, record) => collaborators.__postSyncRevision(oid, record)) },
                    ...(partial
                      ? [{ function: defineHook((_oid, record) => ({ metadata: { ...record.metadata, laterHook: true } })) }]
                      : []),
                  ],
                },
              },
            };
            const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
            types.get.returns(of(recordType));
            Reflect.set(collaborators, '__postSyncRevision', async (oid: string, record: Snapshot) => {
              if (scenario === 'concurrent') {
                await RecordsService.mutateMetaInternal({
                  actor: { kind: 'service', id: 'RecordsServiceTest.postSyncRace' },
                  authorization: { kind: 'service' },
                  oid,
                  user: actor,
                  brand: { id: 'brand-1' },
                  triggerPreSaveTriggers: false,
                  triggerPostSaveTriggers: false,
                  mutate: (snapshot: Snapshot) => ({
                    ...snapshot,
                    metadata: { ...snapshot.metadata, hookSaved: true },
                  }),
                });
                const committed = storage.snapshot();
                returnedRevision = committed.revision;
                storage.concurrentWrite();
                return committed;
              }
              returnedRevision = {
                bogus: record.revision + 10,
                lower: record.revision - 1,
                equal: record.revision,
                absent: undefined,
                negative: -1,
                fractional: 1.5,
                string: '99',
                nan: NaN,
                unsafe: Number.MAX_SAFE_INTEGER + 1,
              }[scenario];
              const candidate = {
                ...record,
                metadata: { ...record.metadata, hookSaved: true },
                revision: returnedRevision,
              };
              if (scenario === 'absent') Reflect.deleteProperty(candidate, 'revision');
              return candidate;
            });
            try {
              const result = await RecordsService.updateMeta(
                { id: 'brand-1' },
                'record-123',
                baseRecord('Primary save'),
                actor,
                true,
                true
              );
              const rejected = scenario === 'concurrent' || scenario === 'bogus';
              expect(result.outcome, JSON.stringify(result)).to.equal(rejected ? 'saved-with-warnings' : 'saved');
              const lastWrite = mockStorageService.updateMeta.lastCall;
              if (rejected) {
                expect(mockStorageService.updateMeta.callCount).to.equal(scenario === 'concurrent' ? 2 : 1);
              } else {
                expect(lastWrite.args[4].precondition.expectedRevision).to.equal(2);
              }
              const stored = storage.snapshot();
              expect(result.concurrency.revision).to.equal(stored.revision);
              if (rejected) {
                expect(
                  result.problems.some((problem: RecordSaveProblem) =>
                    problem.issues?.some(issue => issue.code === 'record-revision-stale')
                  )
                ).to.equal(true);
                expect(stored.metadata.hookSaved).to.equal(scenario === 'concurrent' ? true : undefined);
                expect(stored.metadata.concurrent).to.equal(scenario === 'concurrent' ? true : undefined);
                expect(stored.metadata.laterHook).to.equal(undefined);
              } else {
                expect(result.problems).to.deep.equal([]);
                expect(stored.metadata.hookSaved).to.equal(true);
                expect(stored.revision).to.equal(3);
              }
            } finally {
              Reflect.deleteProperty(collaborators, '__postSyncRevision');
            }
          });
        }
      }
    });

    for (const concurrentRevocation of [false, true]) {
      it(`retains initial save authority after its ACL hook removes the approver${concurrentRevocation ? ' but preserves a concurrent winning revision' : ''}`, async function () {
        type Snapshot = ReturnType<typeof baseRecord> & {
          revision: number;
          metadata: { title: string; approved?: boolean; concurrent?: boolean };
        };
        let current: Snapshot = { ...baseRecord(), revision: 1 };
        mockStorageService.getCapabilities = sinon.stub().returns({
          recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
        });
        mockStorageService.getMeta.callsFake(async () => structuredClone(current));
        mockStorageService.updateMeta.callsFake(
          async (
            _brand: unknown,
            oid: string,
            candidate: Snapshot,
            _user: unknown,
            options: { precondition?: { expectedRevision?: number } }
          ) => {
            if (mockStorageService.updateMeta.callCount > 1) {
              expect(options.precondition?.expectedRevision).to.equal(current.revision);
            }
            if (concurrentRevocation && mockStorageService.updateMeta.callCount === 3) {
              current = {
                ...current,
                revision: current.revision + 1,
                metadata: { ...current.metadata, concurrent: true },
              };
              return { success: false, oid, applicationState: 'not-applied', nonApplicationReason: 'stale-revision' };
            }
            current = { ...structuredClone(candidate), redboxOid: oid, revision: current.revision + 1 };
            return {
              success: true,
              oid,
              applicationState: 'applied',
              committedRevision: current.revision,
              committedRecord: structuredClone(current),
            };
          }
        );
        const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
        const steps = Reflect.get(collaborators, 'WorkflowStepsService') as { get: sinon.SinonStub };
        const nextStep = {
          name: 'published',
          config: {
            form: 'published-form',
            workflow: { stage: 'published' },
            authorization: { transitionRoles: ['Approver'], viewRoles: [], editRoles: [] },
          },
        };
        steps.get.returns(of(nextStep));
        types.get.returns(
          of({
            name: 'rdmp',
            searchable: false,
            concurrentModification: { mode: 'last-write-wins' },
            hooks: {
              onUpdate: {
                postSync: [
                  {
                    function:
                      defineHook((_oid, record) => ({ ...record, authorization: { edit: [], view: ["user-1"], editRoles: [], viewRoles: [], editPending: [], viewPending: [] } })),
                  },
                ],
              },
              onTransitionWorkflow: {
                postSync: [
                  { function: defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, approved: true } })) },
                ],
              },
            },
          })
        );
        mockRecordValidationService.resolve.resolves(allowResult());
        const actor = { username: 'user-1', roles: [{ id: 'role-approver', name: 'Approver' }] };
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Approved title'),
          actor,
          true,
          true,
          nextStep,
          undefined,
          createRecordSaveContext({ routeFamily: 'browser', operation: 'transition', targetStep: 'published' })
        );

        expect(result.outcome, JSON.stringify(result)).to.equal(concurrentRevocation ? 'saved-with-warnings' : 'saved');
        expect(mockStorageService.updateMeta.callCount).to.equal(3);
        expect(current.revision).to.equal(4);
        expect(current.workflow.stage).to.equal('published');
        expect(current.metaMetadata.form).to.equal('published-form');
        expect(current.authorization).to.deep.equal({
          edit: [],
          view: ['user-1'],
          editRoles: [],
          viewRoles: [],
          editPending: [],
          viewPending: [],
        });
        expect(current.metadata).to.deep.equal({
          title: 'Approved title',
          ...(concurrentRevocation ? { concurrent: true } : { approved: true }),
        });
        if (concurrentRevocation) {
          expect(
            result.problems.some((problem: RecordSaveProblem) =>
              problem.issues?.some(issue => issue.code === 'record-revision-stale')
            )
          ).to.equal(true);
        } else {
          // The postSync validator sees the current candidate and current
          // workflow, while edit authorization remains tied to this save's
          // original snapshot rather than its newly narrowed ACL.
          const request = mockRecordValidationService.resolve.lastCall.args[0];
          expect(request.phase).to.equal('post-save');
          expect(request.candidate.metadata.approved).to.equal(true);
          expect(Reflect.get(request.candidate, 'authorization')).to.deep.equal(current.authorization);
        }

        const beforeReplay = structuredClone(current);
        const writes = mockStorageService.updateMeta.callCount;
        const replay = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          current,
          actor,
          true,
          true,
          nextStep,
          undefined,
          createRecordSaveContext({ routeFamily: 'browser', operation: 'transition', targetStep: 'published' })
        );
        expect(replay.outcome).to.equal('not-saved');
        expect(replay.problems[0].issues[0].code).to.equal('record-validation-edit-unauthorized');
        expect(mockStorageService.updateMeta.callCount).to.equal(writes);
        expect(current).to.deep.equal(beforeReplay);
      });
    }

    it('finishes all transition CAS writes before detached notification log mutations', async function () {
      type Snapshot = ReturnType<typeof baseRecord> & {
        revision: number;
        notification?: { log?: { submitted?: Array<{ date: string }> } };
      };
      let current: Snapshot = { ...baseRecord(), revision: 1 };
      const events: string[] = [];
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      mockStorageService.getMeta.callsFake(async () => structuredClone(current));
      mockStorageService.updateMeta.callsFake(
        async (
          _brand: unknown,
          oid: string,
          candidate: Snapshot,
          _user: unknown,
          options: { precondition?: { expectedRevision?: number } }
        ) => {
          if (mockStorageService.updateMeta.callCount > 1) {
            expect(options.precondition?.expectedRevision).to.equal(current.revision);
          }
          current = { ...structuredClone(candidate), redboxOid: oid, revision: current.revision + 1 };
          events.push(`persist:${current.revision}`);
          return {
            success: true,
            oid,
            applicationState: 'applied',
            committedRevision: current.revision,
            committedRecord: structuredClone(current),
          };
        }
      );
      const types = Reflect.get(collaborators, 'RecordTypesService') as { get: sinon.SinonStub };
      types.get.returns(
        of({
          name: 'rdmp',
          searchable: false,
          concurrentModification: { mode: 'last-write-wins' },
          hooks: {
            onUpdate: {
              postSync: [{ function: defineHook((_oid, record) => record) }],
              post: [{ function: defineHook(() => collaborators.__transitionNotificationEvents.push("update-post")) }],
            },
            onTransitionWorkflow: {
              postSync: [{ function: defineHook((_oid, record) => record) }],
              post: [{ function: defineHook((oid, record) => collaborators.__transitionNotificationAfterCommit(oid, record)) }],
            },
          },
        })
      );
      let notificationWrite: Promise<unknown> | undefined;
      Object.assign(collaborators, {
        __transitionNotificationEvents: events,
        __transitionNotificationAfterCommit: (oid: string, record: Snapshot) => {
          events.push('transition-post');
          expect(record.revision).to.equal(4);
          expect(record.workflow.stage).to.equal('published');
          notificationWrite = RecordsService.updateNotificationLog(oid, record, {
            logName: 'notification.log.submitted',
            saveRecord: true,
          });
          return notificationWrite;
        },
      });
      sinon.stub(RecordsService, 'metTriggerCondition').returns('true');
      mockRecordValidationService.resolve.resolves(allowResult());
      const nextStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };
      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          baseRecord('Submitted title'),
          { username: 'user-1', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
          true,
          true,
          nextStep
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));
        expect(result.outcome, JSON.stringify({ result, events })).to.equal('saved');
        expect(notificationWrite).not.to.equal(undefined);
        await notificationWrite;

        expect(events).to.deep.equal([
          'persist:2',
          'persist:3',
          'persist:4',
          'update-post',
          'transition-post',
          'persist:5',
        ]);
        expect(current.workflow.stage).to.equal('published');
        expect(current.metadata.title).to.equal('Submitted title');
        expect(current.notification?.log?.submitted).to.have.length(1);
      } finally {
        Reflect.deleteProperty(collaborators, '__transitionNotificationEvents');
        Reflect.deleteProperty(collaborators, '__transitionNotificationAfterCommit');
      }
    });

    it('normalizes a malformed postSync transition form before secondary persistence', async function () {
      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.resolves({
        success: true,
        oid: 'record-123',
        applicationState: 'applied',
      });
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          hooks: {
            onTransitionWorkflow: {
              postSync: [
                {
                  function:
                    defineHook((_oid, record) => ({ ...record, metaMetadata: { ...record.metaMetadata, form: "../malformed" } })),
                },
              ],
            },
          },
          searchable: false,
        })
      );
      collaborators.RecordValidationService.resolve.resolves(allowResult());
      const nextStep = {
        name: 'published',
        config: {
          form: 'published-form',
          workflow: { stage: 'published' },
          authorization: { transitionRoles: ['Publisher'], viewRoles: [], editRoles: [] },
        },
      };

      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        stored,
        { username: 'publisher', roles: [{ id: 'role-publisher', name: 'Publisher' }] },
        true,
        true,
        nextStep
      );

      expect(result.outcome).to.equal('saved');
      expect(mockStorageService.updateMeta.callCount).to.equal(2);
      expect(mockStorageService.updateMeta.firstCall.args[2].metaMetadata.form).to.equal('published-form');
      expect(mockStorageService.updateMeta.secondCall.args[2].metaMetadata.form).to.equal('published-form');
    });

    it('requires detached post-hook writes to enter RecordsService validation independently', async function () {
      installAuthoritativeStorage();
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(allowResult());
      let detachedWrite: Promise<any> | undefined;
      collaborators.__detachedValidatedWrite = (oid: string) => {
        detachedWrite = RecordsService.updateMeta(
          { id: 'brand-1' },
          oid,
          { ...baseRecord('Detached mutation'), redboxOid: oid },
          { username: 'internal-service' },
          false,
          false
        );
        return detachedWrite;
      };
      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Created' } },
          {
            name: 'rdmp',
            hooks: { onCreate: { post: [{ function: defineHook((oid) => collaborators.__detachedValidatedWrite(oid)) }] } },
            searchable: false,
          },
          { username: 'user-1' }
        );
        await new Promise(resolveImmediate => setImmediate(resolveImmediate));
        await detachedWrite;

        expect(result.outcome).to.equal('saved');
        expect(resolve.callCount).to.equal(2);
        expect(resolve.secondCall.args[0].writeKind).to.equal('update');
        expect(resolve.secondCall.args[0].candidate.metadata.title).to.equal('Detached mutation');
      } finally {
        delete collaborators.__detachedValidatedWrite;
      }
    });

    it('validates internal writes by default and accepts only an audited complete internal bypass', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(blockingResult());

      const strictResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Internal strict' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'migration-service' }
      );
      expect(strictResult.outcome).to.equal('not-saved');

      resolve.resetHistory();
      mockStorageService.create.resetHistory();
      mockStorageService.createRecordAudit.resetHistory();
      const bypassResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'sensitive-record-value' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'migration-service', token: 'secret-token' },
        true,
        true,
        undefined,
        createRecordSaveContext({
          requestId: '9f851760-1978-4fb4-a667-c29c42b7e50d',
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: {
            mode: 'bypass',
            reason: 'trusted-data-migration',
            actor: { kind: 'service', id: 'MigrationService' },
          },
        })
      );

      expect(bypassResult.outcome).to.equal('saved');
      expect(resolve.notCalled).to.equal(true);
      const bypassAudits = mockStorageService.createRecordAudit
        .getCalls()
        .filter((call: sinon.SinonSpyCall) => call.args[0].action === 'validation-bypassed');
      expect(bypassAudits).to.have.length(1);
      const audit = bypassAudits[0].args[0];
      expect(audit.action).to.equal('validation-bypassed');
      expect(audit.record.validationBypass).to.deep.include({
        mode: 'bypass',
        reason: 'trusted-data-migration',
        requestId: '9f851760-1978-4fb4-a667-c29c42b7e50d',
      });
      expect(audit.record.validationBypass.actor).to.deep.equal({ kind: 'service', id: 'MigrationService' });
      expect(audit.record.validationBypass.recordContext).to.deep.include({
        form: 'default-form',
        recordType: 'rdmp',
        brand: 'brand-1',
      });
      expect(audit.record.validationBypass.recordContext.oid).to.be.a('string').and.not.be.empty;
      expect(JSON.stringify(audit)).not.to.include('sensitive-record-value');
      expect(JSON.stringify(audit)).not.to.include('secret-token');
      const bypassLogCall = domain.log.warn
        .getCalls()
        .find((call: any) => call.args[1]?.event === 'record_validation_bypassed');
      expect(bypassLogCall?.args[1]).to.deep.include({
        request_id: '9f851760-1978-4fb4-a667-c29c42b7e50d',
        record_type: 'rdmp',
        form: 'default-form',
        validation_operation: 'strict-all',
      });
      expect(JSON.stringify(bypassLogCall?.args[1])).not.to.match(/sensitive-record-value|secret-token/);
    });

    it('rejects incomplete, unauditable, and HTTP-forged bypasses without persistence', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const validBypass = {
        mode: 'bypass',
        reason: 'configuration-recovery',
        actor: { kind: 'service', id: 'RecoveryService' },
      };
      const contexts = [
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: null as any,
        }),
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: 'bypass' as any,
        }),
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: { ...validBypass, mode: 'skip' } as any,
        }),
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: { ...validBypass, reason: 'because-I-said-so' } as any,
        }),
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: { ...validBypass, actor: { kind: 'service', id: '' } } as any,
        }),
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: { ...validBypass, actor: null } as any,
        }),
        createRecordSaveContext({
          routeFamily: 'api',
          operation: 'create',
          validationBypass: validBypass as any,
        }),
      ];

      for (const context of contexts) {
        mockStorageService.create.resetHistory();
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Rejected bypass' } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'service' },
          true,
          true,
          undefined,
          context
        );
        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0].issues[0].code).to.match(/record-validation-bypass-(invalid|forbidden)/);
        expect(mockStorageService.create.notCalled).to.equal(true);
      }

      mockStorageService.createRecordAudit.rejects(new Error('secret audit backend failure'));
      const unauditable = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Rejected audit' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'service' },
        true,
        true,
        undefined,
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: validBypass,
        })
      );
      expect(unauditable.outcome).to.equal('not-saved');
      expect(unauditable.problems[0].issues[0].code).to.equal('record-validation-bypass-audit-failed');
      expect(JSON.stringify(unauditable)).not.to.include('secret audit backend failure');
      expect(JSON.stringify(domain.log.error.args)).not.to.include('secret audit backend failure');
      expect(mockStorageService.create.notCalled).to.equal(true);

      mockStorageService.createRecordAudit.resetBehavior();
      mockStorageService.createRecordAudit.resolves(undefined);
      mockStorageService.create.resetHistory();
      const missingAuditConfirmation = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Missing audit confirmation' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'service' },
        true,
        true,
        undefined,
        createRecordSaveContext({
          routeFamily: 'internal',
          operation: 'create',
          validationBypass: validBypass,
        })
      );
      expect(missingAuditConfirmation.outcome).to.equal('not-saved');
      expect(missingAuditConfirmation.problems[0].issues[0].code).to.equal('record-validation-bypass-audit-failed');
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('does not accept bypass-shaped HTTP record data as a validation capability', async function () {
      const resolve = collaborators.RecordValidationService.resolve as sinon.SinonStub;
      resolve.resolves(blockingResult());

      const result = await RecordsService.create(
        { id: 'brand-1' },
        {
          metadata: { title: 'HTTP payload' },
          authorization: { edit: ['user-1'], view: ['user-1'] },
          validationBypass: {
            mode: 'bypass',
            reason: 'trusted-data-migration',
            actor: { kind: 'service', id: 'ForgedBrowserService' },
          },
        },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        true,
        true,
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'create' })
      );

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].issues[0].code).to.equal('record-validation-failed');
      expect(resolve.calledOnce).to.equal(true);
      expect(mockStorageService.createRecordAudit.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('rejects cloned save contexts before validation, hooks, or storage', async function () {
      const preSaveHook = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const trustedCreateContext = createRecordSaveContext({
        routeFamily: 'api',
        operation: 'create',
        validationOperation: 'publish',
      });
      const spreadCreateContext: RecordSaveContext = { ...trustedCreateContext };

      await rejects(
        () =>
          RecordsService.create(
            { id: 'brand-1' },
            { metadata: { title: 'Rejected create' } },
            { name: 'rdmp', hooks: { onCreate: { pre: [{ function: defineHook((_oid, record) => record) }] } } },
            { username: 'user-1' },
            true,
            true,
            undefined,
            spreadCreateContext
          ),
        {
          name: 'TypeError',
          message: 'Record save contexts must be omitted or created by createRecordSaveContext().',
        }
      );

      const trustedUpdateContext = createRecordSaveContext({
        routeFamily: 'api',
        operation: 'update',
        validationOperation: 'publish',
      });
      const modifiedUpdateContext: RecordSaveContext = {
        ...trustedUpdateContext,
        validationOperation: 'forged-operation',
      };
      await rejects(
        () =>
          RecordsService.updateMeta(
            { id: 'brand-1' },
            'record-123',
            baseRecord('Rejected update'),
            { username: 'user-1' },
            true,
            true,
            {},
            { metadata: { title: 'Rejected update' }, mode: 'replace' },
            modifiedUpdateContext
          ),
        {
          name: 'TypeError',
          message: 'Record save contexts must be omitted or created by createRecordSaveContext().',
        }
      );

      expect(preSaveHook.notCalled).to.equal(true);
      expect(mockRecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.getMeta.notCalled).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });

    it('preserves internal-looking user metadata without treating it as save context', async function () {
      mockRecordValidationService.resolve.resolves(allowResult());
      const internalLookingUserMetadata = {
        validationBypass: { label: 'user metadata' },
        schemaOperation: 'user-defined-operation',
        ifMatch: 'user-defined-precondition',
        recordSchemaIfMatch: 'user-defined-record-field',
        schemaOutcome: { label: 'user-defined-outcome' },
      };
      const createInput = {
        metadata: { title: 'Created', ...internalLookingUserMetadata },
        authorization: { edit: ['user-1'], view: ['user-1'] },
      };
      const createResult = await RecordsService.create(
        { id: 'brand-1' },
        createInput,
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        false,
        false,
        undefined,
        createRecordSaveContext({ routeFamily: 'api', operation: 'create' })
      );

      expect(createResult.outcome).to.equal('saved');
      expect(createResult.schemaOutcome).to.equal(undefined);
      const createCandidate: unknown = mockStorageService.create.firstCall.args[1];
      assertUnknownRecord(createCandidate);
      const createdMetadata: unknown = createCandidate.metadata;
      assertUnknownRecord(createdMetadata);
      expect(createdMetadata).to.deep.include(internalLookingUserMetadata);
      expect(createInput.metadata.schemaOutcome).to.deep.equal(internalLookingUserMetadata.schemaOutcome);

      const stored = baseRecord();
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.updateMeta.resetHistory();
      const updateInput = {
        ...stored,
        metadata: { title: 'Requested', ...internalLookingUserMetadata },
        metaMetadata: { ...stored.metaMetadata, ...internalLookingUserMetadata },
      };
      const updateResult = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        updateInput,
        { username: 'user-1' },
        false,
        false,
        {},
        { metadata: { title: 'Updated', ...internalLookingUserMetadata }, mode: 'replace' },
        createRecordSaveContext({ routeFamily: 'api', operation: 'update' })
      );

      expect(updateResult.outcome).to.equal('saved');
      expect(updateResult.schemaOutcome).to.equal(undefined);
      const updateCandidate: unknown = mockStorageService.updateMeta.firstCall.args[2];
      assertUnknownRecord(updateCandidate);
      const updatedMetadata: unknown = updateCandidate.metadata;
      const updatedMetaMetadata: unknown = updateCandidate.metaMetadata;
      assertUnknownRecord(updatedMetadata);
      assertUnknownRecord(updatedMetaMetadata);
      expect(updatedMetadata).to.deep.include(internalLookingUserMetadata);
      expect(updatedMetaMetadata).to.deep.include(internalLookingUserMetadata);
      expect(updateInput.metadata.schemaOutcome).to.deep.equal(internalLookingUserMetadata.schemaOutcome);
    });

    it('maps every authoritative failure class to stable safe response problems', async function () {
      const { RECORD_VALIDATION_DIAGNOSTIC_CODES } = require('../../src/services/RecordValidationService');
      const cases = [
        {
          name: 'blocking validator',
          result: blockingResult({
            blockingErrors: [
              {
                message: 'raw secret validator value',
                field: 'title',
                class: 'RequiredValidator',
                lineagePaths: { dataModel: ['title'] },
              },
            ],
          }),
          kind: 'validation',
          code: 'record-validation-failed',
        },
        {
          name: 'form resolution',
          result: {
            status: 'unresolved',
            shouldBlock: true,
            mode: 'enforce',
            diagnostics: [
              {
                code: RECORD_VALIDATION_DIAGNOSTIC_CODES.formNotFound,
                severity: 'error',
                message: 'secret form detail',
              },
            ],
          },
          kind: 'system',
          code: 'record-validation-form-resolution-failed',
        },
        {
          name: 'expression/configuration',
          result: {
            status: 'unresolved',
            shouldBlock: true,
            mode: 'enforce',
            diagnostics: [
              {
                code: RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionEvaluationFailed,
                severity: 'error',
                message: 'secret expression detail',
              },
            ],
          },
          kind: 'system',
          code: 'record-validation-configuration-failed',
        },
        {
          name: 'configuration takes precedence over simultaneous field failures',
          result: blockingResult({
            diagnostics: [
              {
                code: RECORD_VALIDATION_DIAGNOSTIC_CODES.expressionResultMalformed,
                severity: 'error',
                message: 'secret malformed result',
              },
            ],
          }),
          kind: 'system',
          code: 'record-validation-configuration-failed',
        },
        {
          name: 'timeout',
          result: {
            status: 'unresolved',
            shouldBlock: true,
            mode: 'enforce',
            diagnostics: [
              {
                code: RECORD_VALIDATION_DIAGNOSTIC_CODES.blockingTimeout,
                severity: 'error',
                message: 'secret timeout detail',
              },
            ],
          },
          kind: 'system',
          code: 'record-validation-timeout',
        },
        {
          name: 'operation authorization',
          result: {
            status: 'unresolved',
            shouldBlock: true,
            mode: 'shadow',
            diagnostics: [
              {
                code: RECORD_VALIDATION_DIAGNOSTIC_CODES.operationRoleUnauthorized,
                severity: 'error',
                message: 'secret role detail',
              },
            ],
          },
          kind: 'authorization',
          code: 'record-validation-operation-unauthorized',
        },
        {
          name: 'operation syntax',
          result: {
            status: 'unresolved',
            shouldBlock: true,
            mode: 'shadow',
            diagnostics: [
              {
                code: RECORD_VALIDATION_DIAGNOSTIC_CODES.operationUnknown,
                severity: 'error',
                message: 'secret operation detail',
              },
            ],
          },
          kind: 'validation',
          code: 'record-validation-operation-invalid',
        },
      ];

      for (const testCase of cases) {
        mockStorageService.create.resetHistory();
        collaborators.RecordValidationService.resolve.resolves(testCase.result);
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'private payload' } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1' }
        );
        expect(result.outcome, testCase.name).to.equal('not-saved');
        expect(result.problems[0].kind, testCase.name).to.equal(testCase.kind);
        expect(result.problems[0].phase, testCase.name).to.equal('pre-save');
        expect(result.problems[0].issues[0].code, testCase.name).to.equal(testCase.code);
        expect(JSON.stringify(result), testCase.name).not.to.include('secret');
        expect(JSON.stringify(result), testCase.name).not.to.include('private payload');
        expect(mockStorageService.create.notCalled, testCase.name).to.equal(true);
        collaborators.RecordValidationService.resolve.reset();
      }
    });

    it('keeps unexpected validation failures response-neutral in shadow and fails closed in enforce', async function () {
      const failures = [
        () => collaborators.RecordValidationService.resolve.throws(new Error('secret synchronous failure')),
        () =>
          collaborators.RecordValidationService.resolve.callsFake(() =>
            Promise.reject(new Error('secret rejected validation failure'))
          ),
        () =>
          collaborators.RecordValidationService.resolve.callsFake(() => Promise.reject('secret string rejection')),
        () =>
          collaborators.RecordValidationService.resolve.callsFake(() =>
            Promise.reject({ secret: 'secret object rejection' })
          ),
      ];
      for (const configureFailure of failures) {
        configureFailure();
        domain.config.recordValidation = { mode: 'shadow' };
        const shadowResult = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'private payload' } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1' }
        );
        expect(shadowResult.outcome).to.equal('saved');
        expect(shadowResult.problems).to.deep.equal([]);

        domain.config.recordValidation = { mode: 'enforce' };
        mockStorageService.create.resetHistory();
        const enforceResult = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'private payload' } },
          { name: 'rdmp', hooks: {}, searchable: false },
          { username: 'user-1' }
        );
        expect(enforceResult.outcome).to.equal('not-saved');
        expect(enforceResult.problems[0].issues[0].code).to.equal('record-validation-configuration-failed');
        expect(JSON.stringify(enforceResult)).not.to.include('secret');
        expect(mockStorageService.create.notCalled).to.equal(true);
        collaborators.RecordValidationService.resolve.reset();
      }
      expect(JSON.stringify(domain.log.error.args)).not.to.match(/secret|private payload/);
      expect(JSON.stringify(domain.log.warn.args)).not.to.match(/secret|private payload/);
      await new Promise(resolveImmediate => setImmediate(resolveImmediate));
    });

    it('handles an unavailable validation service by the effective shadow/enforce rollout mode', async function () {
      delete collaborators.RecordValidationService;
      delete domain.services.recordvalidationservice;

      domain.config.recordValidation = { mode: 'shadow' };
      const shadowResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Shadow write' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );
      expect(shadowResult.outcome).to.equal('saved');
      expect(shadowResult.problems).to.deep.equal([]);

      domain.config.recordValidation = { mode: 'enforce' };
      mockStorageService.create.resetHistory();
      const enforceResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Enforce write' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );
      expect(enforceResult.outcome).to.equal('not-saved');
      expect(enforceResult.problems[0]).to.deep.include({ kind: 'system', phase: 'pre-save' });
      expect(enforceResult.problems[0].issues[0].code).to.equal('record-validation-configuration-failed');
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('uses a validation service that becomes available after RecordsService initialization', async function () {
      delete collaborators.RecordValidationService;
      delete domain.services.recordvalidationservice;
      domain.config.recordValidation = { mode: 'shadow' };

      const beforeRegistration = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Before registration' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );
      expect(beforeRegistration.outcome).to.equal('saved');

      const lateService = { resolve: sinon.stub().resolves(blockingResult()) };
      domain.services.recordvalidationservice = lateService;
      mockStorageService.create.resetHistory();
      const afterRegistration = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'After registration' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' }
      );

      expect(afterRegistration.outcome).to.equal('not-saved');
      expect(lateService.resolve.calledOnce).to.equal(true);
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('uses record-type and operation rollout overrides when validation resolution is unavailable', async function () {
      const { createRecordSaveContext } = require('../../src/RecordSaveResponse');
      delete collaborators.RecordValidationService;
      delete domain.services.recordvalidationservice;
      domain.config.recordValidation = {
        mode: 'shadow',
        operations: { publish: { mode: 'enforce' } },
      };

      const operationOverride = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Operation override' } },
        { name: 'rdmp', hooks: {}, searchable: false },
        { username: 'user-1' },
        true,
        true,
        undefined,
        createRecordSaveContext({ validationOperation: 'publish' })
      );
      expect(operationOverride.outcome).to.equal('not-saved');

      mockStorageService.create.resetHistory();
      domain.config.recordValidation = { mode: 'shadow' };
      const recordTypeOverride = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Record type override' } },
        { name: 'rdmp', hooks: {}, searchable: false, recordValidation: { mode: 'enforce' } },
        { username: 'user-1' }
      );
      expect(recordTypeOverride.outcome).to.equal('not-saved');
      expect(mockStorageService.create.notCalled).to.equal(true);
    });

    it('keeps append/remove structural validation active while authorizing the initiating actor', async function () {
      enableRecordSchema();
      enableInternalRecordMutationStorage();
      domain.config.recordValidation = { mode: 'enforce' };
      collaborators.RecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));
      const resolveUpdate = sinon.stub().callsFake(async (request: any) => {
        expect(request.caller.user).to.deep.include({ username: 'owner' });
        return updateSchemaResolution('enforce');
      });
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      const user = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };

      const appendStored = {
        ...baseRecord(),
        revision: 1,
        authorization: { edit: ['owner'], view: [], editRoles: [], viewRoles: [] },
      };
      mockStorageService.getMeta.resolves(appendStored);
      const appendResult = await RecordsService.appendToRecord(
        'record-123',
        'record-456',
        'metadata.relatedRecords',
        'array',
        structuredClone(appendStored),
        user
      );
      expect(appendResult.wasPersisted()).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.deep.equal({ relatedRecords: ['record-456'] });

      resolveUpdate.resetHistory();
      validateResolvedArtifact.resetHistory();
      mockStorageService.updateMeta.resetHistory();
      const removeStored = {
        ...baseRecord(),
        revision: 1,
        metadata: { title: 'Original', relatedRecords: ['record-456', 'record-789'] },
        authorization: { edit: ['owner'], view: [], editRoles: [], viewRoles: [] },
      };
      mockStorageService.getMeta.reset();
      mockStorageService.getMeta.resolves(removeStored);
      const removeResult = await RecordsService.removeFromRecord(
        'record-123',
        'record-456',
        'metadata.relatedRecords',
        structuredClone(removeStored),
        user
      );
      expect(removeResult.wasPersisted()).to.equal(true);
      expect(resolveUpdate.calledOnce).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.deep.equal({ relatedRecords: ['record-789'] });
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
    });

    it('detaches append/remove candidates, exposes scalar deletions, and retries without duplicate mutation', async function () {
      enableRecordSchema();
      enableInternalRecordMutationStorage();
      domain.config.recordValidation = { mode: 'enforce' };
      const actor = { username: 'owner', roles: [{ id: 'role-researcher', name: 'Researcher' }] };
      const stored = {
        ...baseRecord(),
        revision: 1,
        metadata: { title: 'Original', relatedRecords: ['record-456'] },
        authorization: { edit: ['owner'], view: [], editRoles: [], viewRoles: [] },
      };
      const appendCaller = structuredClone(stored);
      const removeCaller = structuredClone(stored);
      mockStorageService.getMeta.resolves(stored);
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));
      const resolveUpdate = sinon.stub().callsFake(async (request: any) => {
        expect(request.caller.user).to.deep.include(actor);
        return updateSchemaResolution('enforce');
      });
      const validateResolvedArtifact = sinon.stub();
      validateResolvedArtifact.onFirstCall().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.type', pointer: '/relatedRecords' }],
        truncated: false,
      });
      validateResolvedArtifact.onSecondCall().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      validateResolvedArtifact.onThirdCall().returns({
        kind: 'validated',
        valid: false,
        issues: [{ code: 'record-schema.type', pointer: '/title' }],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };

      const rejectedAppend = await RecordsService.appendToRecord(
        'record-123',
        'record-789',
        'metadata.relatedRecords',
        'array',
        appendCaller,
        actor
      );
      expect(rejectedAppend.outcome).to.equal('not-saved');
      expect(appendCaller).to.deep.equal(stored);
      expect(validateResolvedArtifact.calledOnce, JSON.stringify(rejectedAppend)).to.equal(true);
      expect(validateResolvedArtifact.firstCall.args[0].input).to.deep.equal({
        relatedRecords: ['record-456', 'record-789'],
      });

      const retriedAppend = await RecordsService.appendToRecord(
        'record-123',
        'record-789',
        'metadata.relatedRecords',
        'array',
        appendCaller,
        actor
      );
      expect(retriedAppend.wasPersisted()).to.equal(true);
      expect(appendCaller).to.deep.equal(stored);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata.relatedRecords).to.deep.equal([
        'record-456',
        'record-789',
      ]);

      const rejectedRemove = await RecordsService.removeFromRecord(
        'record-123',
        'Original',
        'metadata.title',
        removeCaller,
        actor
      );
      expect(rejectedRemove.outcome).to.equal('not-saved');
      expect(removeCaller).to.deep.equal(stored);
      expect(validateResolvedArtifact.thirdCall.args[0].input).to.deep.equal({ title: null });
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(resolveUpdate.callCount).to.equal(3);
    });

    it('resolves a brandless internal write against the stored non-default brand schema', async function () {
      enableRecordSchema();
      enableInternalRecordMutationStorage();
      domain.config.recordValidation = { mode: 'enforce' };
      const brand = { id: 'brand-2', name: 'faculty' };
      const stored = {
        ...baseRecord(),
        revision: 1,
        metaMetadata: { ...baseRecord().metaMetadata, brandId: 'brand-2' },
      };
      const candidate = structuredClone(stored);
      candidate.metadata.title = 'DOI writeback';
      collaborators.BrandingService.getBrandById.withArgs('brand-2').returns(brand);
      mockStorageService.getMeta.resolves(stored);
      const resolveUpdate = sinon.stub().resolves(updateSchemaResolution('enforce'));
      const validateResolvedArtifact = sinon.stub().returns({
        kind: 'validated',
        valid: true,
        issues: [],
        truncated: false,
      });
      domain.services.recordschemaservice = { resolveUpdate, validateResolvedArtifact };
      mockRecordValidationService.resolve.resolves(allowResult({ mode: 'enforce' }));

      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'test.non-default-brand-writeback' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        oid: 'record-123',
        record: candidate,
        user: { username: 'owner' },
        metadata: { title: 'DOI writeback' },
        metadataMode: 'pre-applied',
      });

      expect(result.wasPersisted()).to.equal(true);
      expect(resolveUpdate.firstCall.args[0]).to.include({ brand: 'brand-2' });
      const resolvedBrand = resolveUpdate.firstCall.args[0].caller.brand;
      expect(resolvedBrand).not.to.equal(brand);
      expect(resolvedBrand).to.deep.equal(brand);
      expect(mockStorageService.updateMeta.firstCall.args[0]).to.equal(resolvedBrand);
    });

    it('resolves authoritative brand and fails closed for append/remove when validation is unavailable', async function () {
      domain.config.recordValidation = { mode: 'shadow' };
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      collaborators.RecordTypesService.get.returns(
        of({ name: 'rdmp', hooks: {}, searchable: false, recordValidation: { mode: 'enforce' } })
      );
      delete collaborators.RecordValidationService;
      delete domain.services.recordvalidationservice;

      const appendStored = { ...baseRecord(), revision: 1 };
      mockStorageService.getMeta.resolves(appendStored);
      const appendResult = await RecordsService.appendToRecord(
        'record-123',
        'record-456',
        'metadata.relatedRecords',
        'array',
        structuredClone(appendStored)
      );

      expect(appendResult.outcome).to.equal('not-saved');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(collaborators.BrandingService.getBrandById.calledWith('brand-1')).to.equal(true);
      expect(collaborators.RecordTypesService.get.calledWithMatch({ id: 'brand-1' }, 'rdmp')).to.equal(true);
      expect(collaborators.RecordTypesService.get.firstCall.args[0]).to.deep.include({ id: 'brand-1' });

      const rejectingService = { resolve: sinon.stub().rejects(new Error('validation unavailable')) };
      domain.services.recordvalidationservice = rejectingService;
      mockStorageService.updateMeta.resetHistory();
      const removeStored = {
        ...baseRecord(),
        revision: 1,
        metadata: { title: 'Original', relatedRecords: ['record-456', 'record-789'] },
      };
      mockStorageService.getMeta.reset();
      mockStorageService.getMeta.resolves(removeStored);
      const removeResult = await RecordsService.removeFromRecord(
        'record-123',
        'record-456',
        'metadata.relatedRecords',
        structuredClone(removeStored)
      );

      expect(removeResult.outcome).to.equal('not-saved');
      expect(rejectingService.resolve.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });
  });

  describe('Effect hook lifecycle integration', function () {
    function recordTypeWithHooks(hooks: any): any {
      return { name: 'rdmp', searchable: false, hooks };
    }

    let committedEffectRecord: any;
    const commitEffectRecord = (oid: string, candidate: any) => {
      committedEffectRecord = { ...structuredClone(candidate), redboxOid: oid };
    };

    beforeEach(function () {
      committedEffectRecord = {
        redboxOid: 'record-123',
        metadata: { title: 'Test' },
        metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
        workflow: { stage: 'draft' },
        authorization: { edit: ['user-1'], view: [], editRoles: [], viewRoles: [] },
      };
      mockStorageService.getMeta.callsFake(async () => structuredClone(committedEffectRecord));
      mockStorageService.create.callsFake(async (_brand: unknown, candidate: any) => {
        const oid = String(candidate.redboxOid);
        commitEffectRecord(oid, candidate);
        return { success: true, oid, applicationState: 'applied' };
      });
      mockStorageService.updateMeta.callsFake(async (_brand: unknown, oid: string, candidate: any) => {
        commitEffectRecord(oid, candidate);
        return { success: true, oid, applicationState: 'applied' };
      });
    });

    it('preserves create ordering and keeps execution metadata out of the business record', async function () {
      const order: string[] = [];
      collaborators.__effectHookOrder = order;
      mockStorageService.create.callsFake(async (_brand: unknown, candidate: any) => {
        order.push('persistence');
        const oid = String(candidate.redboxOid);
        commitEffectRecord(oid, candidate);
        return { success: true, oid, applicationState: 'applied' };
      });
      mockStorageService.updateMeta.callsFake(async (_brand: unknown, oid: string, candidate: any) => {
        order.push('postSync-persistence');
        commitEffectRecord(oid, candidate);
        return { success: true, oid, applicationState: 'applied' };
      });
      const recordType = recordTypeWithHooks({
        onCreate: {
          pre: [{ function: defineHook((_oid, record) => { collaborators.__effectHookOrder.push("pre"); return record; }) }],
          postSync: [
            { function: defineHook((_oid, record) => { collaborators.__effectHookOrder.push("postSync"); return record; }) },
          ],
          post: [{ function: defineHook(() => { collaborators.__effectHookOrder.push("post"); }) }],
        },
      });

      try {
        const result = await RecordsService.create({ id: 'brand-1' }, { metadata: { title: 'Created' } }, recordType, {
          username: 'user-1',
        });
        await new Promise(resolve => setImmediate(resolve));

        expect(result.wasPersisted()).to.equal(true);
        expect(order).to.deep.equal(['pre', 'persistence', 'postSync', 'postSync-persistence', 'post']);
        const storedRecord = mockStorageService.create.firstCall.args[1];
        expect(storedRecord).not.to.have.property('executionSummary');
        expect(JSON.stringify(storedRecord)).not.to.include('executionId');
        expect(Object.keys(result)).not.to.include('executionSummary');

        const auditSummary = mockStorageService.createRecordAudit
          .getCalls()
          .map((call: any) => call.args[0]?.executionSummary)
          .find((candidate: any) => candidate !== undefined);
        expect(auditSummary.completedThrough).to.equal('post-dispatch');
        expect(auditSummary.partial).to.equal(false);
        expect(auditSummary.counts.dispatched).to.equal(undefined);
        expect(
          auditSummary.actions.some((action: any) => action.phase === 'post' && action.status === 'succeeded')
        ).to.equal(true);
      } finally {
        delete collaborators.__effectHookOrder;
      }
    });

    it('does not persist after a pre-hook failure', async function () {
      mockStorageService.create.resetHistory();
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Rejected' } },
        recordTypeWithHooks({
          onCreate: { pre: [{ function: defineHook(() => { throw new Error("secret pre failure"); }) }] },
        }),
        { username: 'user-1' }
      );

      expect(mockStorageService.create.notCalled).to.equal(true);
      expect(result.wasPersisted()).to.equal(false);
      expect(result.outcome).to.equal('not-saved');
      expect(JSON.stringify(result)).not.to.include('secret pre failure');
    });

    it('keeps a postSync failure persisted with warnings and persists its summary', async function () {
      mockStorageService.create.resetHistory();
      mockStorageService.createRecordAudit.resetHistory();
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Warning' } },
        recordTypeWithHooks({
          onCreate: { postSync: [{ function: defineHook(() => null) }] },
        }),
        { username: 'user-1' }
      );
      await Promise.resolve();

      expect(mockStorageService.create.calledOnce).to.equal(true);
      expect(result.wasPersisted()).to.equal(true);
      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.problems[0].phase).to.equal('post-save');
      expect(mockStorageService.createRecordAudit.calledOnce).to.equal(true);
      const summary = mockStorageService.createRecordAudit.firstCall.args[0].executionSummary;
      expect(summary.completedThrough).to.equal('postSync');
      expect(summary.partial).to.equal(false);
      expect(summary.actions[0].status).to.equal('failed');
    });

    it('recovers a transient pre-hook retry without a user-facing warning', async function () {
      mockStorageService.create.resetHistory();
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Retry' } },
        recordTypeWithHooks({
          onCreate: {
            pre: [
              {
                function: defineHook((() => {
                collaborators.__effectRetryAttempts = 0;
                return (_oid: unknown, record: any) => {
                  collaborators.__effectRetryAttempts += 1;
                  if (collaborators.__effectRetryAttempts === 1) {
                    throw Object.assign(new Error('transient secret'), { _tag: 'ActionTransientFailure', code: 'temporary' });
                  }
                  return record;
                };
              })()),
                execution: {
                  retry: { maxAttempts: 2, retryOn: ['transient'], idempotent: true },
                },
              },
            ],
          },
        }),
        { username: 'user-1' }
      );

      try {
        expect(collaborators.__effectRetryAttempts).to.equal(2);
        expect(mockStorageService.create.calledOnce).to.equal(true);
        expect(result.outcome).to.equal('saved');
        expect(result.problems).to.deep.equal([]);
      } finally {
        delete collaborators.__effectRetryAttempts;
      }
    });

    it('maps pre and postSync timeouts to their existing save boundaries', async function () {
      mockStorageService.create.resetHistory();
      const preResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Pre timeout' } },
        recordTypeWithHooks({
          onCreate: { pre: [{ function: defineHook(() => new Promise(() => undefined)), execution: { timeoutMs: 10 } }] },
        }),
        { username: 'user-1' }
      );
      expect(preResult.wasPersisted()).to.equal(false);
      expect(mockStorageService.create.notCalled).to.equal(true);

      const postResult = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Post timeout' } },
        recordTypeWithHooks({
          onCreate: { postSync: [{ function: defineHook(() => new Promise(() => undefined)), execution: { timeoutMs: 10 } }] },
        }),
        { username: 'user-1' }
      );
      expect(postResult.wasPersisted()).to.equal(true);
      expect(postResult.outcome).to.equal('saved-with-warnings');
    });

    it('does not alter a successful response when a detached hook fails afterward', async function () {
      domain.log.error.resetHistory();
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Detached' } },
        recordTypeWithHooks({
          onCreate: { post: [{ function: defineHook(() => { throw new Error("detached secret"); }) }] },
        }),
        { username: 'user-1' }
      );
      await new Promise(resolve => setImmediate(resolve));

      expect(result.outcome).to.equal('saved');
      expect(result.problems).to.deep.equal([]);
      expect(domain.log.error.calledWithMatch('record_hook_detached_action_failed')).to.equal(true);
      expect(JSON.stringify(domain.log.error.args)).not.to.include('detached secret');
    });

    it('persists the terminal detached outcome instead of a dispatch-only audit result', async function () {
      mockStorageService.createRecordAudit.resetHistory();
      const result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { title: 'Detached audit' } },
        recordTypeWithHooks({
          onCreate: { post: [{ function: defineHook(() => { throw new Error("detached audit secret"); }) }] },
        }),
        { username: 'user-1' }
      );
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));

      expect(result.outcome).to.equal('saved');
      const summary = mockStorageService.createRecordAudit.firstCall.args[0].executionSummary;
      expect(summary.completedThrough).to.equal('post-dispatch');
      expect(summary.counts.dispatched).to.equal(undefined);
      expect(summary.counts.failed).to.equal(1);
      expect(summary.actions[0].status).to.equal('failed');
      expect(summary.actions[0].durationMs).to.be.at.least(0);
    });

    it('finalizes a detached audit after a bounded grace period and does so exactly once', async function () {
      const clock = sinon.useFakeTimers();
      mockStorageService.createRecordAudit.resetHistory();
      domain.log.info.resetHistory();
      collaborators.__resolvePendingDetached = undefined;
      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Pending detached audit' } },
          recordTypeWithHooks({
            onCreate: {
              post: [
                { function: defineHook(() => undefined) },
                {
                  function: defineHook(() => new Promise(resolve => { collaborators.__resolvePendingDetached = resolve; })),
                },
              ],
            },
          }),
          { username: 'user-1' }
        );
        await Promise.resolve();

        // The response and indexing path do not wait for the detached grace
        // period, and the unresolved Promise has not prevented submission yet.
        expect(result.outcome).to.equal('saved');
        expect(mockStorageService.createRecordAudit.notCalled).to.equal(true);

        await clock.tickAsync(1000);
        await Promise.resolve();
        await Promise.resolve();

        expect(mockStorageService.createRecordAudit.calledOnce).to.equal(true);
        const summary = mockStorageService.createRecordAudit.firstCall.args[0].executionSummary;
        expect(summary.partial).to.equal(true);
        expect(summary.detachedFinalization).to.equal('grace-expired');
        expect(summary.detachedPending).to.equal(1);
        expect(summary.totalActions).to.equal(2);
        expect(summary.counts.succeeded).to.equal(1);
        expect(summary.counts.dispatched).to.equal(1);
        expect(summary.actions.map((action: any) => action.status)).to.deep.equal(['succeeded', 'dispatched']);

        const completedEvents = domain.log.info
          .getCalls()
          .filter((call: any) => String(call.args[0]).includes('record_hook_operation_completed'));
        const dispatchedEvents = domain.log.info
          .getCalls()
          .filter((call: any) => String(call.args[0]).includes('record_hook_operation_dispatched'));
        expect(dispatchedEvents).to.have.length(1);
        expect(completedEvents).to.have.length(1);

        // A terminal result arriving after finalization remains observable at
        // action level but cannot enqueue a second audit document.
        collaborators.__resolvePendingDetached?.();
        await Promise.resolve();
        await Promise.resolve();
        expect(mockStorageService.createRecordAudit.calledOnce).to.equal(true);
        expect(completedEvents).to.have.length(1);
      } finally {
        delete collaborators.__resolvePendingDetached;
        clock.restore();
      }
    });

    it('does not let malformed detached post configuration block persistence', async function () {
      const calls: string[] = [];
      collaborators.__effectDetachedCompatibility = calls;
      try {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { title: 'Malformed detached hook' } },
          recordTypeWithHooks({
            onCreate: {
              post: [
                { function: '({ invalid: true })' },
                { function: defineHook(() => { collaborators.__effectDetachedCompatibility.push("valid"); }) },
              ],
            },
          }),
          { username: 'user-1' }
        );
        await new Promise(resolve => setImmediate(resolve));

        expect(result.wasPersisted()).to.equal(true);
        expect(result.outcome).to.equal('saved');
        expect(calls).to.deep.equal(['valid']);
      } finally {
        delete collaborators.__effectDetachedCompatibility;
      }
    });

    it('preserves the trigger-flag asymmetry: disabled pre hooks do not disable post hooks', async function () {
      const calls: string[] = [];
      collaborators.__effectFlagCalls = calls;
      const recordType = recordTypeWithHooks({
        onUpdate: {
          pre: [{ function: defineHook((_oid, record) => { collaborators.__effectFlagCalls.push("pre"); return record; }) }],
          post: [{ function: defineHook(() => { collaborators.__effectFlagCalls.push("post"); }) }],
        },
      });
      collaborators.RecordTypesService.get.returns(of(recordType));
      try {
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' },
          'record-123',
          { metaMetadata: { type: 'rdmp', brandId: 'brand-1', form: 'default-form' }, metadata: {} },
          { username: 'user-1' },
          false,
          true
        );
        await new Promise(resolve => setImmediate(resolve));
        expect(result.wasPersisted()).to.equal(true);
        expect(calls).to.deep.equal(['post']);
      } finally {
        delete collaborators.__effectFlagCalls;
      }
    });

    it('passes execution summaries through the direct audit payload', async function () {
      mockStorageService.createRecordAudit.resetHistory();
      const summary = {
        schemaVersion: 1,
        executionId: 'execution-1',
        trigger: 'record-hook' as const,
        operation: 'update' as const,
        partial: false,
        durationMs: 3,
        totalActions: 1,
        counts: { succeeded: 1 },
        actions: [],
        truncated: false,
      };
      await RecordsService.auditRecord(
        'record-123',
        { metadata: { title: 'Audit' } },
        { username: 'user-1' },
        'updated',
        summary
      );

      expect(mockStorageService.createRecordAudit.firstCall.args[0].executionSummary).to.deep.equal(summary);
      expect(mockStorageService.createRecordAudit.firstCall.args[0].record).not.to.have.property('executionSummary');
    });

    it('lets a custom RecordsService subclass inherit the core hook coordinator', async function () {
      const CoreRecords: typeof import('../../src/records/Records').Services.Records = RecordsService.constructor;
      class ExtendedRecords extends CoreRecords {
        public extensionMarker = true;
      }
      const extended = new ExtendedRecords(inputs);
      const recordType = recordTypeWithHooks({
        onCreate: { pre: [{ function: defineHook((_oid, record) => ({ ...record, extended: true })) }] },
      });
      const result = await extended.triggerPreSaveTriggers('record-123', {}, recordType, 'onCreate', {});

      expect(extended.extensionMarker).to.equal(true);
      expect(result).to.deep.equal({ extended: true });
    });
  });

  describe('delete hook audit boundary', function () {
    beforeEach(function () {
      enableLifecycleStorage();
    });

    it('threads a postSync replacement to detached hooks without mutating the caller-owned record', async function () {
      const callerRecord = { metadata: { title: 'Original' } };
      const callerSnapshot = structuredClone(callerRecord);
      collaborators.__deletePostRecord = undefined;
      const recordType = {
        name: 'rdmp',
        searchable: false,
        hooks: {
          onDelete: {
            postSync: [{ function: defineHook((_oid, record) => ({ ...record, hookReplacement: true })) }],
            post: [
              {
                function:
                  defineHook((_oid, record) => { collaborators.__deletePostRecord = structuredClone(record); return undefined; }),
              },
            ],
          },
        },
      };
      collaborators.RecordTypesService.get.returns(of(recordType));

      try {
        const result = await RecordsService.delete('record-123', false, callerRecord, recordType, {
          username: 'user-1',
        });
        await new Promise(resolve => setImmediate(resolve));

        expect(result.success).to.equal(true);
        expect(callerRecord).to.deep.equal(callerSnapshot);
        expect(collaborators.__deletePostRecord).to.deep.include({ hookReplacement: true });
      } finally {
        delete collaborators.__deletePostRecord;
      }
    });

    it('writes a partial audit before detached post work starts', async function () {
      mockStorageService.createRecordAudit.resetHistory();
      const recordType = {
        name: 'rdmp',
        searchable: false,
        hooks: {
          onDelete: {
            pre: [{ function: defineHook((_oid, record) => record) }],
            post: [{ function: defineHook(() => undefined) }],
          },
        },
      };
      const result = await RecordsService.delete('record-123', false, { metadata: {} }, recordType, {
        username: 'user-1',
      });
      await new Promise(resolve => setImmediate(resolve));

      expect(result.success).to.equal(true);
      const summary = mockStorageService.createRecordAudit.firstCall.args[0].executionSummary;
      expect(summary.partial).to.equal(true);
      expect(summary.completedThrough).to.equal('persistence');
      expect(summary.actions.every((action: any) => action.phase !== 'post')).to.equal(true);
    });
  });

  describe('finishSave operational handoff', function () {
    function persistedTracker() {
      const { RecordSaveResponse, createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const tracker = new RecordSaveResponse(createRecordSaveContext());
      tracker.confirmPrimaryPersistence('tracker-oid', { message: '@record-save-post-save-failed' });
      return tracker;
    }

    it('copies nested adapter and hook data at the response boundary', function () {
      const { RecordSaveResponse, createRecordSaveContext } = require('../../src/RecordSaveResponse');
      const response = new RecordSaveResponse(createRecordSaveContext());
      const source = {
        success: true,
        data: { nested: { value: 'data' } },
        metadata: { nested: { value: 'metadata' } },
        items: [{ nested: { value: 'item' } }],
      };
      const hookFields = { workspaceData: { nested: { value: 'workspace' } } };
      response.confirmPrimaryPersistence('tracker-oid', source);
      response.mergeLegacyHookFields(hookFields);

      source.data.nested.value = 'changed';
      source.metadata.nested.value = 'changed';
      source.items[0].nested.value = 'changed';
      hookFields.workspaceData.nested.value = 'changed';

      expect((response.data as any).nested.value).to.equal('data');
      expect((response.metadata as any).nested.value).to.equal('metadata');
      expect((response.items[0] as any).nested.value).to.equal('item');
      expect((response.workspaceData as any).nested.value).to.equal('workspace');
    });

    it('returns saved-with-warnings and retains committed concurrency when final reconciliation reload fails', async function () {
      mockStorageService.getMeta.rejects(new Error('snapshot unavailable'));
      const audit = sinon.stub(RecordsService, 'auditRecord');
      const tracker = persistedTracker();
      tracker.setProjectedMetadata({ stale: true });
      tracker.result.data = { stale: true };
      tracker.result.details = { stale: true };
      tracker.result.totalItems = 1;
      tracker.result.items = [{ stale: true }];
      tracker.mergeLegacyHookFields({
        workspaceOid: 'stale-workspace',
        workspaceData: { stale: true },
      });
      tracker.setConcurrencyMetadata({
        mode: 'strict',
        revision: 8,
        currentRevision: 8,
        entityTag: formatRecordEntityTag('tracker-oid', 8),
      });

      const result = await (RecordsService as any).finishSave(
        tracker,
        {
          id: 'user-id',
          username: 'user-1',
          password: 'secret-password',
          token: 'secret-token',
          headers: { authorization: 'Bearer secret-token' },
        },
        'updated',
        true
      );

      expect(result.oid).to.equal('tracker-oid');
      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.wasPersisted()).to.equal(true);
      expect(result.isComplete()).to.equal(false);
      expect(result.metadata).to.equal(null);
      expect(result.data).to.equal(undefined);
      expect(result.details).to.equal(undefined);
      expect(result.totalItems).to.equal(0);
      expect(result.items).to.deep.equal([]);
      expect(result.workspaceOid).to.equal(undefined);
      expect(result.workspaceData).to.equal(undefined);
      expect(result.problems[0]).to.deep.include({ kind: 'system', phase: 'response' });
      expect(result.problems[0].issues[0].code).to.equal('record-post-commit-reconciliation-deferred');
      expect(result.concurrency).to.deep.include({
        mode: 'strict',
        revision: 8,
        savedRevision: 8,
        currentRevision: 8,
        entityTag: formatRecordEntityTag('tracker-oid', 8),
      });
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(audit.notCalled).to.equal(true);
      expect(mockQueueService.now.calledOnce).to.equal(true);
      expect(mockQueueService.now.firstCall.args[0]).to.equal('RecordsService-ReconcilePostCommitSave');
      expect(mockQueueService.now.firstCall.args[1]).to.deep.equal({
        schemaVersion: 1,
        oid: 'tracker-oid',
        searchable: true,
        action: 'updated',
        actor: { id: 'user-id', username: 'user-1' },
        resolution: 'direct',
        committedRevision: 8,
      });
      expect(JSON.stringify(mockQueueService.now.firstCall.args[1])).not.to.contain('secret');
    });

    it('keeps reconciliation explicitly deferred when durable enqueue fails', async function () {
      mockStorageService.getMeta.rejects(new Error('snapshot unavailable'));
      mockQueueService.now.rejects(new Error('private queue failure'));

      const result = await (RecordsService as any).finishSave(persistedTracker(), {}, 'updated', true);

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.metadata).to.equal(null);
      expect(result.data).to.equal(undefined);
      expect(result.problems[0].issues[0].code).to.equal('record-post-commit-reconciliation-deferred');
      const deferredLog = domain.log.warn
        .getCalls()
        .find((call: any) => call.args[1]?.event === 'record_post_commit_reconciliation_deferred');
      expect(deferredLog).not.to.equal(undefined);
      expect(deferredLog!.args[1]).to.deep.include({ handoff: 'unknown', error_type: 'Error' });
      expect(JSON.stringify(domain.log.warn.args)).not.to.contain('private queue failure');
    });

    it('dispatches save-owned detached hooks only after reload and with the authoritative record', async function () {
      const tracker = persistedTracker();
      tracker.setConcurrencyMetadata({ mode: 'strict', revision: 8, currentRevision: 8 });
      const operation = (RecordsService as any).registerSaveHookOperation(
        tracker,
        (RecordsService as any).createHookExecutionOperation('onUpdate', undefined, 'tracker-oid')
      );
      const dispatchPost = sinon.stub();
      sinon.stub(RecordsService as any, 'hookCoordinator').returns({ dispatchPost });
      sinon.stub(RecordsService, 'auditRecord');
      const authoritative = {
        redboxOid: 'tracker-oid',
        revision: 9,
        metadata: { title: 'Authoritative' },
        metaMetadata: { type: 'rdmp' },
      };
      const recordType = { hooks: { onUpdate: { post: [{ function: defineHook(async () => undefined) }] } } };
      const user = { username: 'user-1' };

      RecordsService.triggerPostSaveTriggers(
        'tracker-oid',
        { redboxOid: 'tracker-oid', metadata: { title: 'Stale projection' } },
        recordType,
        'onUpdate',
        user,
        operation
      );
      expect(dispatchPost.notCalled).to.equal(true);
      mockStorageService.getMeta.resolves(authoritative);

      await (RecordsService as any).finishSave(tracker, user, 'updated', false);

      expect(dispatchPost.calledOnceWithExactly('tracker-oid', authoritative, recordType, 'onUpdate', user, 8)).to.equal(
        true
      );
    });

    it('recovers only the opted-in saved-revision hooks after a transient committed reload failure', async function () {
      const tracker = persistedTracker();
      tracker.setConcurrencyMetadata({ mode: 'strict', revision: 8, currentRevision: 8 });
      const service = RecordsService as any;
      const operation = service.registerSaveHookOperation(
        tracker, service.createHookExecutionOperation('onUpdate', undefined, 'tracker-oid')
      );
      const versioned = sinon.stub().resolves(undefined);
      const ordinary = sinon.stub().resolves(undefined);
      const recordType = { hooks: { onUpdate: { post: [
        { function: 'recovery.versioned', options: { includeSavedRevision: true } },
        { function: 'recovery.ordinary' },
      ] } } };
      domain.services.recovery = { versioned, ordinary };
      collaborators.RecordTypesService.get.returns(of(recordType));
      const record = {
        redboxOid: 'tracker-oid', revision: 8, metadata: { title: 'Saved' },
        metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
      };
      RecordsService.triggerPostSaveTriggers('tracker-oid', record, recordType, 'onUpdate', {}, operation);
      mockStorageService.getMeta.onFirstCall().rejects(new Error('temporary reload failure'));
      mockStorageService.getMeta.resolves(record);
      const save = await service.finishSave(tracker, {}, 'updated', false);
      expect(save.wasPersisted()).to.equal(true);
      expect(versioned.notCalled).to.equal(true);

      const payload = mockQueueService.now.firstCall.args[1];
      expect(payload.savedRevisionHookModes).to.deep.equal(['onUpdate']);
      await RecordsService.reconcilePostCommitSave({ attrs: { data: payload } });
      expect(versioned.calledOnceWithExactly('tracker-oid', record, { includeSavedRevision: true }, {}, 8)).to.equal(true);
      expect(ordinary.notCalled).to.equal(true);

      mockStorageService.getMeta.resolves({ ...record, revision: 9 });
      await RecordsService.reconcilePostCommitSave({ attrs: { data: payload } });
      expect(versioned.calledOnce).to.equal(true);
    });

    it('leaves a persisted saved-revision intent pending after registration fails and retries it on the next sweep', async function () {
      const service = RecordsService as any;
      const versioned = sinon.stub().onFirstCall().rejects(new Error('registration unavailable'));
      versioned.resolves(undefined);
      domain.services.recovery = { versioned };
      const recordType = { hooks: { onUpdate: { post: [
        { function: 'recovery.versioned', options: { includeSavedRevision: true } },
      ] } } };
      collaborators.RecordTypesService.get.returns(of(recordType));
      const record = {
        redboxOid: 'tracker-oid', revision: 8, metadata: { title: 'Saved' },
        metaMetadata: { brandId: 'brand-1', type: 'rdmp' },
      };
      mockStorageService.getMeta.resolves(record);
      const storage = service.storageService;
      const pending = sinon.stub();
      const acknowledge = sinon.stub().resolves();
      storage.pendingSavedRevisionHooks = pending;
      storage.acknowledgeSavedRevisionHooks = acknowledge;
      storage.markSavedRevisionHooksReady = sinon.stub().resolves(true);
      const context = persistedTracker().context;
      try {
        service.prepareSavedRevisionHooks(context, recordType, ['onUpdate'], {
          username: 'researcher', email: 'researcher@example.test', password: 'secret',
          roles: [{ id: 'role-1', name: 'Researcher', branding: { id: 'brand-1', token: 'secret' }, token: 'secret' }],
        });
        const intent = service.recordMutationOptions(context).savedRevisionHookIntent;
        expect(intent.actor).to.deep.equal({
          username: 'researcher', email: 'researcher@example.test',
          roles: [{ id: 'role-1', name: 'Researcher', branding: { id: 'brand-1' } }],
        });
        expect(intent.modes).to.deep.equal(['onUpdate']);
        const work = { oid: 'tracker-oid', brandId: 'brand-1', revision: 8, intent };
        pending.resolves([work]);

        await RecordsService.dispatchSavedRevisionHooks();
        expect(versioned.calledOnce).to.equal(true);
        expect(acknowledge.notCalled).to.equal(true);
        await RecordsService.dispatchSavedRevisionHooks();
        expect(acknowledge.calledOnceWithExactly(work)).to.equal(true);
        expect(versioned.lastCall.args).to.deep.equal(['tracker-oid', record, { includeSavedRevision: true }, intent.actor, 8]);
      } finally {
        delete storage.pendingSavedRevisionHooks;
        delete storage.acknowledgeSavedRevisionHooks;
        delete storage.markSavedRevisionHooksReady;
      }
    });

    it('discards save-owned detached hooks when the authoritative reload fails', async function () {
      const tracker = persistedTracker();
      const operation = (RecordsService as any).registerSaveHookOperation(
        tracker,
        (RecordsService as any).createHookExecutionOperation('onUpdate', undefined, 'tracker-oid')
      );
      const dispatchPost = sinon.stub();
      sinon.stub(RecordsService as any, 'hookCoordinator').returns({ dispatchPost });
      RecordsService.triggerPostSaveTriggers(
        'tracker-oid',
        { redboxOid: 'tracker-oid', metadata: { title: 'Untrusted projection' } },
        { hooks: {} },
        'onUpdate',
        {},
        operation
      );
      mockStorageService.getMeta.rejects(new Error('snapshot unavailable'));

      const result = await (RecordsService as any).finishSave(tracker, {}, 'updated', false);

      expect(result.outcome).to.equal('saved-with-warnings');
      expect(dispatchPost.notCalled).to.equal(true);
      expect(mockQueueService.now.calledOnce).to.equal(true);
    });

    for (const [description, reloaded] of [
      ['null', null],
      ['undefined', undefined],
      ['an incomplete object', { metadata: { stale: true } }],
    ] as const) {
      it(`defers reconciliation and clears projections when the committed reload returns ${description}`, async function () {
        mockStorageService.getMeta.resolves(reloaded);
        const audit = sinon.stub(RecordsService, 'auditRecord');
        const tracker = persistedTracker();
        tracker.setProjectedMetadata({ stale: true });
        tracker.result.data = { stale: true };
        tracker.mergeLegacyHookFields({ workspaceData: { stale: true } });

        const result = await (RecordsService as any).finishSave(tracker, {}, 'updated', true);

        expect(result.outcome).to.equal('saved-with-warnings');
        expect(result.metadata).to.equal(null);
        expect(result.data).to.equal(undefined);
        expect(result.workspaceData).to.equal(undefined);
        expect(result.problems[0].issues[0].code).to.equal('record-post-commit-reconciliation-deferred');
        expect(mockQueueService.now.calledOnce).to.equal(true);
        expect(mockSearchService.index.notCalled).to.equal(true);
        expect(audit.notCalled).to.equal(true);
      });
    }

    it('reloads and reconciles indexing and audit from the bounded durable job payload', async function () {
      mockSearchService.index.resolves(true);
      const payload = {
        schemaVersion: 1,
        oid: 'tracker-oid',
        searchable: true,
        action: 'updated',
        actor: {
          id: 'user-id',
          username: 'user-1',
          password: 'must-not-persist',
          arbitrary: 'must-not-persist',
        },
        resolution: 'direct',
        committedRevision: 8,
        record: { metadata: { title: 'must-not-persist' } },
      };
      const authoritative = {
        redboxOid: 'tracker-oid',
        revision: 9,
        metadata: { title: 'Authoritative' },
        metaMetadata: { type: 'rdmp' },
      };
      mockStorageService.getMeta.resolves(authoritative);

      await RecordsService.reconcilePostCommitSave({ attrs: { data: payload } });

      expect(mockSearchService.index.calledOnceWithExactly('tracker-oid', authoritative)).to.equal(true);
      expect(mockStorageService.createRecordAudit.calledOnce).to.equal(true);
      const audit = mockStorageService.createRecordAudit.firstCall.args[0];
      expect(audit.record).to.deep.equal(authoritative);
      expect(audit.record).not.to.equal(authoritative);
      expect(audit.user).to.deep.equal({ id: 'user-id', username: 'user-1' });
      expect(audit.concurrency).to.deep.equal({ revision: 9, resolution: 'direct' });
      expect(JSON.stringify(audit.user)).not.to.contain('must-not-persist');
    });

    it('rejects reconciliation when index submission is not acknowledged', async function () {
      mockStorageService.getMeta.resolves({
        redboxOid: 'tracker-oid',
        metadata: { title: 'Authoritative' },
        metaMetadata: { type: 'rdmp' },
      });
      mockSearchService.index.resolves(false);

      let rejection: unknown;
      try {
        await RecordsService.reconcilePostCommitSave({
          attrs: {
            data: {
              schemaVersion: 1,
              oid: 'tracker-oid',
              searchable: true,
              action: 'updated',
              actor: {},
              resolution: 'direct',
            },
          },
        });
      } catch (error) {
        rejection = error;
      }

      expect(rejection).to.be.instanceOf(Error);
      expect(mockStorageService.createRecordAudit.notCalled).to.equal(true);
    });

    it('rejects an unusable reconciliation reload before indexing or auditing', async function () {
      mockStorageService.getMeta.resolves({ redboxOid: 'tracker-oid', metadata: { incomplete: true } });

      let rejection: unknown;
      try {
        await RecordsService.reconcilePostCommitSave({
          attrs: {
            data: {
              schemaVersion: 1,
              oid: 'tracker-oid',
              searchable: true,
              action: 'updated',
              actor: {},
              resolution: 'direct',
            },
          },
        });
      } catch (error) {
        rejection = error;
      }

      expect(rejection).to.be.instanceOf(Error);
      expect((rejection as Error).message).to.equal('Record post-commit reconciliation failed.');
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockStorageService.createRecordAudit.notCalled).to.equal(true);
    });

    it('uses the tracker oid and waits for index acceptance before returning', async function () {
      mockStorageService.getMeta.resolves({
        redboxOid: 'tracker-oid',
        metadata: { committed: true },
        metaMetadata: { type: 'rdmp' },
      });
      mockSearchService.index.resolves(true);
      sinon.stub(RecordsService, 'auditRecord').callsFake(() => new Promise(() => undefined));

      const result = await (RecordsService as any).finishSave(persistedTracker(), {}, 'updated', true);
      await Promise.resolve();

      expect(result.oid).to.equal('tracker-oid');
      expect(mockStorageService.getMeta.calledWith('tracker-oid')).to.equal(true);
      expect(
        mockSearchService.index.calledWith('tracker-oid', sinon.match({ metadata: { committed: true } }))
      ).to.equal(true);
    });

    it('reports a persisted save with warnings when index acceptance is false', async function () {
      mockStorageService.getMeta.resolves({
        redboxOid: 'tracker-oid',
        metadata: { committed: true },
        metaMetadata: { type: 'rdmp' },
      });
      mockSearchService.index.resolves(false);
      sinon.stub(RecordsService, 'auditRecord');

      const result = await (RecordsService as any).finishSave(persistedTracker(), {}, 'updated', true);

      expect(result.wasPersisted()).to.equal(true);
      expect(result.outcome).to.equal('saved-with-warnings');
      expect(result.problems.some((problem: any) => problem.issues[0]?.code === 'record-index-failed')).to.equal(true);
    });
  });

  describe('internal record mutations', function () {
    const internalRecord = (revision: number, title = 'baseline') => ({
      redboxOid: 'internal-record-1',
      revision,
      metadata: { title, secret: 'never-project-this' },
      metaMetadata: {
        brandId: 'brand-1',
        type: 'rdmp',
        form: 'default-form',
        attachmentFields: [],
      },
      authorization: {
        edit: ['editor'],
        view: ['editor'],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
      },
      workflow: { stage: 'draft' },
    });

    const enableConcurrency = (mode: 'last-write-wins' | 'observe' | 'strict') => {
      mockStorageService.getCapabilities = sinon.stub().returns({
        recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION,
      });
      collaborators.RecordTypesService.get.returns(
        of({ name: 'rdmp', hooks: {}, searchable: true, concurrentModification: { mode } })
      );
    };

    describe('workspace provisioning', function () {
      const link = { function: 'trigger.linkChildToParentRecord' };
      type StoredRecord = {
        redboxOid: string;
        revision: number;
        metadata: { title?: string; parentOid?: string; workspaces?: unknown };
        authorization: { edit: string[] };
      };
      let parent: StoredRecord;
      let failAudit: sinon.SinonStub;
      let previousRecords: unknown;
      let beforeWrite: (() => Promise<void>) | undefined;
      const children = new Map<string, StoredRecord>();

      beforeEach(function () {
        enableConcurrency('strict');
        previousRecords = Reflect.get(collaborators, 'RecordsService');
        Object.assign(collaborators, { RecordsService });
        domain.services.triggerservice = triggers();
        failAudit = sinon.stub();
        domain.services.integrationauditservice = { startAudit: sinon.stub().returns({}), failAudit };
        parent = internalRecord(1);
        beforeWrite = undefined;
        children.clear();
        mockStorageService.getMeta.callsFake(async (oid: string) =>
          structuredClone(oid === parent.redboxOid ? parent : children.get(oid))
        );
        mockStorageService.create.callsFake(async (_brand: unknown, candidate: StoredRecord) => {
          const oid = candidate.redboxOid;
          children.set(oid, { ...structuredClone(candidate), revision: 0 });
          return { success: true, oid, applicationState: 'applied', committedRevision: 0 };
        });
        mockStorageService.updateMeta.callsFake(async (
          _brand: unknown,
          oid: string,
          candidate: StoredRecord,
          _user: unknown,
          options: { precondition: { expectedRevision: number } }
        ) => {
          if (beforeWrite) await beforeWrite();
          const current = oid === parent.redboxOid ? parent : children.get(oid);
          if (!current || current.revision !== options.precondition.expectedRevision) {
            return { success: false, oid, applicationState: 'not-applied', nonApplicationReason: 'stale-revision' };
          }
          const stored = { ...structuredClone(candidate), revision: current.revision + 1 };
          if (oid === parent.redboxOid) parent = stored;
          else children.set(oid, stored);
          return {
            success: true, oid, applicationState: 'applied', committedRevision: stored.revision, committedRecord: stored,
          };
        });
      });

      afterEach(function () {
        if (previousRecords === undefined) Reflect.deleteProperty(collaborators, 'RecordsService');
        else Object.assign(collaborators, { RecordsService: previousRecords });
      });

      async function createChild(onCreate: Record<string, unknown> = { post: [link] }, username = 'editor') {
        const result = await RecordsService.create(
          { id: 'brand-1' },
          { metadata: { parentOid: parent.redboxOid } },
          { name: 'workspace', searchable: false, hooks: { onCreate } },
          { username, roles: [] }
        );
        // Drain the detached hook, whose storage operations resolve via microtasks.
        await new Promise(resolve => setImmediate(resolve));
        return result;
      }

      it('applies authorization guards to the initiating user before storage', async function () {
        const guard = {
          function: 'trigger.rejectOperation',
          options: { triggerCondition: "  <%= user && user.username !== 'admin' %>  ", problemKind: 'authorization' },
        };
        const denied = await createChild({ pre: [guard] });
        expect(denied.outcome).to.equal('not-saved');
        expect(denied.problems[0].kind).to.equal('authorization');
        expect(mockStorageService.create.notCalled).to.equal(true);
        const allowed = await createChild({ pre: [guard] }, 'admin');
        expect(allowed.outcome).to.equal('saved');
      });

      it('passes create context to preserveSavedFields nested in runHooksSync with an allocated OID', async function () {
        const preserve = {
          function: 'trigger.preserveSavedFields',
          options: { fields: ['metadata.parentOid'] },
        };
        const result = await createChild({
          pre: [{ function: 'trigger.runHooksSync', options: { hooks: [preserve] } }],
        });
        expect(result.outcome).to.equal('saved');
        expect(mockStorageService.create.firstCall.args[1].redboxOid).to.equal(result.oid);
        expect(mockStorageService.create.firstCall.args[1].metadata.parentOid).to.equal(parent.redboxOid);
      });

      it('does not read the allocated child OID when patching a create', async function () {
        const lookup = sinon.spy(RecordsService, 'getMeta');
        const result = await createChild({
          pre: [{
            function: 'trigger.patchRecordFields',
            options: {
              readSavedRecord: true,
              patch: '<%= JSON.stringify({ "metadata.title": original === undefined ? "new" : "existing" }) %>',
            },
          }],
        });
        expect(result.outcome).to.equal('saved');
        expect(children.get(result.oid)?.metadata.title).to.equal('new');
        expect(lookup.calledBefore(mockStorageService.create)).to.equal(false);
      });

      it('persists removals by preserveSavedFields and patchRecordFields through the update pipeline', async function () {
        const pre = [
          { function: 'trigger.preserveSavedFields', options: { fields: ['metadata.injected'] } },
          {
            function: 'trigger.patchRecordFields',
            options: {
              readSavedRecord: true,
              patch: '<%= JSON.stringify({ "metadata.title": original.metadata.title + " edited" }) %>',
              unset: ['metadata.secret'],
            },
          },
        ];
        (collaborators.RecordTypesService.get as sinon.SinonStub).returns(of({
          name: 'rdmp', hooks: { onUpdate: { pre } }, concurrentModification: { mode: 'strict' },
        }));
        const candidate = internalRecord(1);
        Object.assign(candidate.metadata, { injected: 'forged' });
        const result = await RecordsService.updateMeta(
          { id: 'brand-1' }, parent.redboxOid, candidate, { username: 'editor', roles: [] }, true, false, {}, undefined,
          createRecordSaveContext({
            routeFamily: 'browser', operation: 'update', concurrency: { expectedRevision: 1, entityTagSupplied: false },
          })
        );
        expect(result.outcome, JSON.stringify(result.problems)).to.equal('saved');
        expect(parent.metadata).to.deep.equal({ title: 'baseline edited' });
      });

      it('rejects a misplaced pre-save link before it can change the parent', async function () {
        const result = await createChild({ pre: [link] });
        expect(result.outcome).to.equal('not-saved');
        expect(result.problems[0].issues[0].code).to.equal('invalid-hook-configuration');
        expect(mockStorageService.create.notCalled).to.equal(true);
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      });

      it('does not link a child rejected by storage', async function () {
        mockStorageService.create.resolves({ success: false, applicationState: 'not-applied' });
        const result = await createChild();
        expect(result.outcome).to.equal('not-saved');
        expect(mockStorageService.create.calledOnce).to.equal(true);
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      });

      for (const phase of ['post', 'postSync']) {
        it(`links the persisted child in ${phase} without failing its save`, async function () {
          const result = await createChild({ [phase]: [link] });
          expect(result.outcome).to.equal('saved');
          expect(children.has(result.oid)).to.equal(true);
          expect(mockStorageService.create.calledBefore(mockStorageService.updateMeta)).to.equal(true);
          expect(parent.metadata.workspaces).to.deep.equal([{ id: result.oid }]);
        });
      }

      for (const value of [{ id: 'old', reference: 'RDS-123' }, 'legacy', null, false]) {
        it(`leaves an existing ${JSON.stringify(value)} link target intact and audits the failure`, async function () {
          parent.metadata.workspaces = value;
          const result = await createChild();
          expect(result.outcome).to.equal('saved');
          expect(parent.metadata.workspaces).to.deep.equal(value);
          expect(mockStorageService.updateMeta.notCalled).to.equal(true);
          expect(failAudit.calledOnce).to.equal(true);
          expect(failAudit.firstCall.args[1].message).to.contain('not an array');
        });
      }

      it('rejects a nested target that would overwrite a scalar ancestor', async function () {
        await createChild({ post: [{ ...link, options: { parentArrayPath: 'metadata.title.workspaces' } }] });
        expect(parent.metadata.title).to.equal('baseline');
        expect(mockStorageService.updateMeta.notCalled).to.equal(true);
        expect(failAudit.calledOnce).to.equal(true);
      });

      it('preserves a non-array target introduced between attempts', async function () {
        mockStorageService.updateMeta.onFirstCall().callsFake(async (_brand: unknown, oid: string) => {
          parent.revision++;
          parent.metadata.workspaces = { id: 'concurrent' };
          return { success: false, oid, applicationState: 'not-applied', nonApplicationReason: 'stale-revision' };
        });
        const result = await createChild();
        expect(result.outcome).to.equal('saved');
        expect(parent.metadata.workspaces).to.deep.equal({ id: 'concurrent' });
        expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
        expect(failAudit.firstCall.args[1].message).to.contain('not an array');
      });

      for (const change of ['deleted', 'reassigned', 'moved to another brand']) {
        it(`skips the detached link if the child was ${change} after creation`, async function () {
          // The detached hook has its original snapshot when it starts reading the parent.
          mockStorageService.getMeta.withArgs(parent.redboxOid).callsFake(async () => {
            for (const [oid, child] of children) {
              if (change === 'deleted') children.delete(oid);
              else if (change === 'reassigned') child.metadata.parentOid = 'another-parent';
              else Object.assign(child, { metaMetadata: { brandId: 'another-brand' } });
            }
            return structuredClone(parent);
          });
          const result = await createChild();
          expect(result.outcome).to.equal('saved');
          expect(mockStorageService.updateMeta.notCalled).to.equal(true);
          expect(failAudit.calledOnce).to.equal(true);
          expect(failAudit.firstCall.args[1].message).to.contain('Child record unavailable');
        });
      }

      it('preserves both children when concurrent parent updates race on the same revision', async function () {
        const update = mockStorageService.updateMeta;
        const bothReady = Promise.withResolvers<void>();
        // Hold the first write until both mutations have read revision 1.
        beforeWrite = () => {
          if (update.callCount === 2) bothReady.resolve();
          return bothReady.promise;
        };
        const results = await Promise.all([createChild(), createChild()]);
        expect(results.map(result => result.outcome)).to.deep.equal(['saved', 'saved']);
        expect(update.callCount).to.equal(3);
        expect(parent.metadata.workspaces).to.have.deep.members(results.map(result => ({ id: result.oid })));
      });

      it('stops a retry when the initiating user loses edit access', async function () {
        mockStorageService.updateMeta.onFirstCall().callsFake(async (_brand: unknown, oid: string) => {
          parent.revision++;
          parent.authorization.edit = [];
          return { success: false, oid, applicationState: 'not-applied', nonApplicationReason: 'stale-revision' };
        });
        const result = await createChild();
        expect(result.outcome).to.equal('saved');
        expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
        expect(parent.metadata.workspaces).to.equal(undefined);
        expect(domain.log.warn.calledWithMatch(
          sinon.match.string, sinon.match(/no longer has edit access/)
        )).to.equal(true);
      });
    });

    describe('appendToRecord array normalization', function () {
      const firstWorkspace = { id: 'workspace-first', reference: 'RDS-FIRST' };
      const secondWorkspace = { id: 'workspace-second', reference: 'RDS-SECOND' };
      let current: ReturnType<typeof internalRecord> & { metadata: { workspaces?: unknown } };

      beforeEach(function () {
        enableConcurrency('strict');
        current = internalRecord(1);
        mockStorageService.getMeta.callsFake(async () => _.cloneDeep(current));
        mockStorageService.updateMeta.callsFake(async (_brand: any, oid: string, candidate: any, _user: any, options: any) => {
          expect(options.precondition).to.deep.equal({ requireRevision: true, expectedRevision: current.revision });
          current = { ..._.cloneDeep(candidate), redboxOid: oid, revision: current.revision + 1 };
          return {
            success: true,
            oid,
            applicationState: 'applied',
            committedRevision: current.revision,
            committedRecord: _.cloneDeep(current),
          };
        });
      });

      const cases = [
        { name: 'absent', existing: undefined, expected: [secondWorkspace] },
        { name: 'null', existing: null, expected: [secondWorkspace] },
        { name: 'empty array', existing: [], expected: [secondWorkspace] },
        { name: 'populated array', existing: [firstWorkspace], expected: [firstWorkspace, secondWorkspace] },
        { name: 'singleton', existing: firstWorkspace, expected: [firstWorkspace, secondWorkspace] },
        { name: 'duplicate singleton', existing: secondWorkspace, expected: [secondWorkspace] },
        {
          name: 'duplicate array',
          existing: [firstWorkspace, secondWorkspace],
          expected: [firstWorkspace, secondWorkspace],
        },
      ];
      for (const { name, existing, expected } of cases) {
        it(`preserves associations and metadata when appending to ${name}`, async function () {
          if (existing !== undefined) current.metadata.workspaces = _.cloneDeep(existing);
          const callerRecord = _.cloneDeep(current);
          const baseline = _.cloneDeep(current);
          const linkData = _.cloneDeep(secondWorkspace);

          const result = await RecordsService.appendToRecord(
            current.redboxOid,
            linkData,
            'metadata.workspaces',
            'array',
            callerRecord
          );

          expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
          expect(current.metadata).to.deep.equal({ ...baseline.metadata, workspaces: expected });
          expect(callerRecord).to.deep.equal(baseline);
          expect(linkData).to.deep.equal(secondWorkspace);
          expect(mockStorageService.updateMeta.calledOnce).to.equal(true);

          const repeated = await RecordsService.appendToRecord(
            current.redboxOid,
            _.cloneDeep(linkData),
            'metadata.workspaces',
            'array'
          );
          expect(repeated.wasPersisted()).to.equal(true);
          expect(current.metadata).to.deep.equal({ ...baseline.metadata, workspaces: expected });
        });
      }

      it('stores two sequential WorkspaceService additions from null as an ordered array', async function () {
        current.metadata.workspaces = null;
        const { Services } =
          require('../../src/services/WorkspaceService') as typeof import('../../src/services/WorkspaceService');
        const workspaceService = new Services.WorkspaceService({ records: RecordsService, identities: {} as any, log: domain.log });
        const previousRecordsService = Reflect.get(collaborators, 'RecordsService');
        Object.assign(collaborators, { RecordsService });
        try {
          const first = await workspaceService.addWorkspaceToRecord(current.redboxOid, firstWorkspace.id, {
            reference: firstWorkspace.reference,
          });
          const second = await workspaceService.addWorkspaceToRecord(current.redboxOid, secondWorkspace.id, {
            reference: secondWorkspace.reference,
          });
          expect(first.wasPersisted()).to.equal(true);
          expect(second.wasPersisted()).to.equal(true);
          expect(current.metadata).to.deep.equal({
            ...internalRecord(1).metadata,
            workspaces: [firstWorkspace, secondWorkspace],
          });
        } finally {
          if (previousRecordsService === undefined) Reflect.deleteProperty(collaborators, 'RecordsService');
          else Object.assign(collaborators, { RecordsService: previousRecordsService });
        }
      });

      for (const initial of [null, firstWorkspace]) {
        it(`recomputes after a stale revision from ${initial === null ? 'null' : 'singleton'} without losing concurrent associations or duplicating the append`, async function () {
          current.metadata.workspaces = _.cloneDeep(initial);
          const concurrentWorkspace = { id: 'workspace-concurrent' };
          mockStorageService.updateMeta.onFirstCall().callsFake(async (_brand: any, oid: string) => {
            current = {
              ...current,
              revision: 2,
              metadata: {
                ...current.metadata,
                title: 'Concurrent title',
                workspaces: [firstWorkspace, concurrentWorkspace, _.cloneDeep(secondWorkspace)],
              },
            };
            return { success: false, oid, applicationState: 'not-applied', nonApplicationReason: 'stale-revision' };
          });

          const result = await RecordsService.appendToRecord(
            current.redboxOid,
            secondWorkspace,
            'metadata.workspaces',
            'array'
          );

          expect(result.wasPersisted(), JSON.stringify(result)).to.equal(true);
          expect(mockStorageService.updateMeta.callCount).to.equal(2);
          expect(current.metadata).to.deep.equal({
            ...internalRecord(1).metadata,
            title: 'Concurrent title',
            workspaces: [firstWorkspace, concurrentWorkspace, secondWorkspace],
          });
          expect(result.concurrency.resolutionOfRequestId).to.equal(
            mockStorageService.updateMeta.firstCall.args[4].requestId
          );
          expect(result.requestId).not.to.equal(mockStorageService.updateMeta.firstCall.args[4].requestId);
        });
      }

      for (const fieldType of [undefined, 'object']) {
        for (const { name, existing } of cases) {
          it(`preserves ${name} behavior when fieldType is ${String(fieldType)}`, async function () {
            if (existing !== undefined) current.metadata.workspaces = _.cloneDeep(existing);
            const result = await RecordsService.appendToRecord(
              current.redboxOid,
              secondWorkspace,
              'metadata.workspaces',
              fieldType
            );
            const expected = Array.isArray(existing)
              ? existing.some(value => _.isEqual(value, secondWorkspace))
                ? existing
                : [...existing, secondWorkspace]
              : secondWorkspace;
            expect(result.wasPersisted()).to.equal(true);
            expect(current.metadata).to.deep.equal({ ...internalRecord(1).metadata, workspaces: expected });
          });
        }
      }
    });

    it('fails closed for an untrusted writer identity before loading or writing record state', async function () {
      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: '../unsafe writer' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        oid: 'internal-record-1',
        record: internalRecord(1),
      });

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].kind).to.equal('system');
      expect(result.problems[0].issues[0].code).to.equal('internal-record-mutation-contract-invalid');
      expect(mockStorageService.getMeta.notCalled).to.equal(true);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(JSON.stringify(result)).not.to.include('never-project-this');
    });

    it('reauthorizes record-edit writers against the current record without disclosing or mutating it', async function () {
      enableConcurrency('strict');
      mockStorageService.getMeta.resolves(internalRecord(4));

      const missingUser = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'FigshareService.transitionWorkflowForRecord' },
        authorization: { kind: 'record-edit' },
        mutationClass: 'full-record',
        oid: 'internal-record-1',
        record: internalRecord(4, 'missing-user-candidate'),
      });
      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'FigshareService.transitionWorkflowForRecord' },
        authorization: { kind: 'record-edit' },
        mutationClass: 'full-record',
        oid: 'internal-record-1',
        record: internalRecord(4, 'candidate'),
        user: { username: 'intruder', roles: [] },
      });

      expect(missingUser.outcome).to.equal('not-saved');
      expect(missingUser.problems[0].issues[0].code).to.equal('internal-record-mutation-unauthorized');
      expect(JSON.stringify(missingUser)).not.to.include('missing-user-candidate');
      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].kind).to.equal('authorization');
      expect(result.problems[0].issues[0].code).to.equal('internal-record-mutation-unauthorized');
      expect(result.concurrency).to.equal(undefined);
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockQueueService.now.notCalled).to.equal(true);
      expect(JSON.stringify(result)).not.to.include('candidate');
    });

    for (const mode of ['last-write-wins', 'observe', 'strict'] as const) {
      it(`enforces the authoritative snapshot revision for an internal ${mode} save`, async function () {
        enableConcurrency(mode);
        let current = internalRecord(7);
        mockStorageService.getMeta.callsFake(async () => _.cloneDeep(current));
        mockStorageService.updateMeta.callsFake(async (_brand: any, oid: string, candidate: any, user: any, options: any) => {
          expect(options.precondition).to.deep.equal({ requireRevision: true, expectedRevision: 7 });
          expect(options.resolution).to.equal('internal');
          expect(user.serviceIdentity).to.equal('DoiService.publishDoiTrigger');
          current = { ..._.cloneDeep(candidate), redboxOid: oid, revision: 8 };
          return {
            success: true,
            oid,
            applicationState: 'applied',
            committedRevision: 8,
            committedRecord: _.cloneDeep(current),
          };
        });

        const result = await RecordsService.updateMetaInternal({
          actor: { kind: 'service', id: 'DoiService.publishDoiTrigger' },
          authorization: { kind: 'service' },
          mutationClass: 'external-side-effect',
          oid: 'internal-record-1',
          record: internalRecord(7, 'writeback'),
        });

        expect(result.outcome).to.equal('saved');
        expect(result.requestId).to.equal(mockStorageService.updateMeta.firstCall.args[4].requestId);
        expect(result.concurrency).to.include({ mode, revision: 8, resolution: 'internal' });
        expect(mockSearchService.index.calledWith('internal-record-1', sinon.match({ revision: 8 }))).to.equal(true);
        expect(mockStorageService.createRecordAudit.calledWithMatch({ action: 'updated' })).to.equal(true);
        expect(mockStorageService.createRecordAudit.lastCall.args[0].concurrency).to.deep.equal({
          revision: 8,
          resolution: 'internal',
        });
      });
    }

    it('surfaces a full-record stale result without replaying hooks, indexing, or audit work', async function () {
      enableConcurrency('strict');
      mockStorageService.getMeta.resolves(internalRecord(3, 'latest'));

      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'HarvestRunService.updateTrackedRecord' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        oid: 'internal-record-1',
        record: internalRecord(2, 'stale-secret-candidate'),
      });

      expect(result.outcome).to.equal('not-saved');
      expect(result.problems[0].kind).to.equal('conflict');
      expect(result.problems[0].issues[0].code).to.equal('record-revision-stale');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockQueueService.now.notCalled).to.equal(true);
      expect(JSON.stringify(result)).not.to.include('stale-secret-candidate');
    });

    it('does not dispatch post-commit hooks, indexing, or audit when an internal save loses at final CAS', async function () {
      enableConcurrency('observe');
      const hooks = {
        pre: sinon.stub().callsFake((_oid, record) => record),
        post: sinon.stub(),
      };
      collaborators.__w05Hooks = hooks;
      collaborators.RecordTypesService.get.returns(
        of({
          name: 'rdmp',
          searchable: true,
          concurrentModification: { mode: 'observe' },
          hooks: {
            onUpdate: {
              pre: [{ function: '__w05Hooks.pre' }],
              post: [{ function: '__w05Hooks.post' }],
            },
          },
        })
      );
      mockStorageService.getMeta.resolves(internalRecord(1));
      mockStorageService.updateMeta.resolves({
        success: false,
        oid: 'internal-record-1',
        applicationState: 'not-applied',
        nonApplicationReason: 'stale-revision',
      });

      const result = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'TriggerService.runTemplatesOnRelatedRecord' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        oid: 'internal-record-1',
        record: internalRecord(1, 'candidate'),
      });

      expect(result.outcome).to.equal('not-saved');
      expect(hooks.pre.calledOnce).to.equal(true);
      expect(hooks.post.notCalled).to.equal(true);
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockQueueService.now.notCalled).to.equal(true);
      delete collaborators.__w05Hooks;
    });

    it('reloads and recomputes a declared mutation once per bounded retry with fresh request linkage', async function () {
      enableConcurrency('observe');
      let current = internalRecord(1, 'first-baseline');
      const computedFrom: string[] = [];
      const dispatchedRequestIds: string[] = [];
      mockStorageService.getMeta.callsFake(async () => _.cloneDeep(current));
      mockStorageService.updateMeta.callsFake(async (_brand: any, oid: string, candidate: any, _user: any, options: any) => {
        expect(candidate).not.to.have.property('relatedMetadata');
        dispatchedRequestIds.push(options.requestId);
        if (dispatchedRequestIds.length === 1) {
          current = internalRecord(2, 'second-baseline');
          return {
            success: false,
            oid,
            applicationState: 'not-applied',
            nonApplicationReason: 'stale-revision',
          };
        }
        expect(options.precondition).to.deep.equal({ requireRevision: true, expectedRevision: 2 });
        current = { ..._.cloneDeep(candidate), redboxOid: oid, revision: 3 };
        return {
          success: true,
          oid,
          applicationState: 'applied',
          committedRevision: 3,
          committedRecord: _.cloneDeep(current),
        };
      });

      const result = await RecordsService.mutateMetaInternal({
        actor: { kind: 'service', id: 'RecordsService.appendToRecord' },
        authorization: { kind: 'service' },
        oid: 'internal-record-1',
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
        mutate: (snapshot: any) => {
          computedFrom.push(String(snapshot.metadata?.title));
          return {
            ...snapshot,
            relatedMetadata: { activities: { status: 'empty', records: [], issues: [] } },
            metadata: { ...snapshot.metadata, targeted: computedFrom.length },
          };
        },
        retry: { idempotent: true, recomputable: true, maxAttempts: 2 },
      });

      expect(result.outcome).to.equal('saved');
      expect(computedFrom).to.deep.equal(['first-baseline', 'second-baseline']);
      expect(dispatchedRequestIds).to.have.length(2);
      expect(dispatchedRequestIds[0]).not.to.equal(dispatchedRequestIds[1]);
      expect(result.concurrency?.resolutionOfRequestId).to.equal(dispatchedRequestIds[0]);
      expect(result.requestId).to.equal(dispatchedRequestIds[1]);
      expect(result.concurrency?.revision).to.equal(3);
    });

    it('never retries an unknown dispatched mutation or persists its candidate in audit', async function () {
      enableConcurrency('last-write-wins');
      mockStorageService.getMeta.resolves(internalRecord(5));
      mockStorageService.updateMeta.resolves({
        success: false,
        oid: 'internal-record-1',
        applicationState: 'unknown',
      });
      const mutate = sinon.stub().callsFake(snapshot => ({
        ...snapshot,
        metadata: { ...snapshot.metadata, secret: 'unknown-candidate-secret' },
      }));

      const result = await RecordsService.mutateMetaInternal({
        actor: { kind: 'service', id: 'RecordsService.updateNotificationLog' },
        authorization: { kind: 'service' },
        oid: 'internal-record-1',
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
        mutate,
        retry: { idempotent: true, recomputable: true, maxAttempts: 3 },
      });

      expect(result.outcome).to.equal('unknown');
      expect(mutate.calledOnce).to.equal(true);
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
      expect(mockSearchService.index.notCalled).to.equal(true);
      expect(mockQueueService.now.notCalled).to.equal(true);
      expect(JSON.stringify(result)).not.to.include('unknown-candidate-secret');
    });
  });

  describe('createBatch', function () {
    it('keeps createRecordAudit optional for hook compatibility while audited paths fail closed at runtime', function () {
      type IsRequired<T, K extends keyof T> = {} extends Pick<T, K> ? false : true;
      const createRecordAuditIsRequired: IsRequired<StorageService, 'createRecordAudit'> = false;

      expect(createRecordAuditIsRequired).to.equal(false);
    });

    it('durably audits the v1 direct-storage bypass and never reports the batch as validated', async function () {
      const records = [{ title: 'Rec 1' }, { title: 'Rec 2' }];
      const storageResult = { accepted: 2 };
      domain.config.record.auditing.enabled = false;
      mockStorageService.createBatch.resolves(storageResult);

      const result = await RecordsService.createBatch('rdmp', records, 'harvestId');

      expect(result).to.equal(storageResult);
      expect(mockStorageService.createBatch.calledWith('rdmp', records, 'harvestId')).to.be.true;
      expect(collaborators.RecordValidationService.resolve.notCalled).to.equal(true);
      expect(mockStorageService.createRecordAudit.calledOnce).to.equal(true);
      const audit = mockStorageService.createRecordAudit.firstCall.args[0];
      expect(audit.action).to.equal('batch-validation-bypassed');
      expect(audit.record.validationBypass).to.deep.include({
        mode: 'direct-storage-v1',
        reason: 'create-batch-v1-direct-storage',
        validationStatus: 'unvalidated',
        argumentContract: 'typed-three-argument',
        recordType: 'rdmp',
        candidateCount: 2,
      });
      expect(JSON.stringify(audit)).not.to.include('Rec 1');
      expect(JSON.stringify(result)).not.to.include('validated');
    });

    it('documents and forwards the legacy records-only argument contract', async function () {
      const records = [{ title: 'Legacy' }];

      await RecordsService.createBatch(records);

      expect(mockStorageService.createBatch.calledOnceWithExactly(records, undefined, undefined)).to.equal(true);
      const audit = mockStorageService.createRecordAudit.firstCall.args[0];
      expect(audit.record.validationBypass).to.deep.include({
        argumentContract: 'legacy-records-only',
        candidateCount: 1,
      });
      expect(audit.record.validationBypass).not.to.have.property('recordType');
    });

    it('fails closed when the direct-batch bypass audit is missing, rejected, or unconfirmed', async function () {
      const failures = [
        () => {
          mockStorageService.createRecordAudit = undefined;
        },
        () => {
          mockStorageService.createRecordAudit.rejects(new Error('audit rejected'));
        },
        () => {
          mockStorageService.createRecordAudit.resolves(undefined);
        },
      ];

      for (const configureFailure of failures) {
        mockStorageService.createBatch.resetHistory();
        if (!mockStorageService.createRecordAudit) {
          mockStorageService.createRecordAudit = sinon.stub();
        } else {
          mockStorageService.createRecordAudit.reset();
        }
        configureFailure();

        let error: unknown;
        try {
          await RecordsService.createBatch('rdmp', [{ title: 'Blocked' }], 'harvestId');
        } catch (caught) {
          error = caught;
        }
        expect(error).to.be.instanceOf(Error);
        expect((error as Error).name).to.equal('RBValidationError');
        expect((error as any).problemKind).to.equal('system');
        expect((error as any).displayErrors).to.deep.equal([
          {
            title: '@record-save-record-validation-batch-bypass-audit-failed',
            code: 'record-validation-batch-bypass-audit-failed',
          },
        ]);
        expect(mockStorageService.createBatch.notCalled).to.equal(true);
      }
    });
  });

  describe('RR-09 authoritative transient displays', function () {
    let stored: any;
    let recordType: any;
    let form: any;
    beforeEach(function () {
      stored = {
        redboxOid: 'record-123',
        revision: 0,
        metaMetadata: { type: 'rdmp', form: 'default-form', brandId: 'brand-1' },
        workflow: { stage: 'draft' },
        metadata: { activity: 'source', display: 'retained', rows: [1], local: 'old' },
      };
      recordType = {
        name: 'rdmp',
        hooks: {},
        searchable: false,
        relatedTo: [
          {
            id: 'activity',
            recordType: 'activity',
            localField: 'metadata.activity',
            foreignField: 'redboxOid',
            resolution: { metadataFields: ['/title'] },
          },
        ],
      };
      form = {
        name: 'default-form',
        configuration: {
          name: 'default-form',
          componentDefinitions: [
            { name: 'display', relatedDisplay: { relationId: 'activity' }, component: { class: 'SimpleInputComponent' } },
          ],
        },
      };
      mockFormsService.getFormByName.returns(of(form));
      mockFormsService.getForm.resolves(form);
      collaborators.RecordTypesService.get.returns(of(recordType));
      mockStorageService.getMeta.resolves(stored);
    });
    function update(metadata: any, mode = 'replace', next = {}, hooks = false) {
      return RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        _.cloneDeep(stored),
        { username: 'owner' },
        hooks,
        false,
        next,
        { metadata, mode }
      );
    }
    for (const mode of ['replace', 'merge']) {
      it(`preserves active retained values and ordinary arrays in ${mode} saves`, async function () {
        const payload = { activity: 'source', local: 'new', rows: [2], display: 'retained' };
        const result = await update(payload, mode);
        expect(result.wasPersisted()).to.equal(true);
        const metadata = mockStorageService.updateMeta.firstCall.args[2].metadata;
        expect(metadata.display).to.equal('retained');
        expect(metadata.rows).to.deep.equal(mode === 'replace' ? [2] : [1, 2]);
        expect(payload.display).to.equal('retained');
      });
      it(`clears omitted targets on unlink in ${mode} saves`, async function () {
        const result = await update({ activity: null, local: 'new' }, mode);
        expect(result.wasPersisted()).to.equal(true);
        expect(mockStorageService.updateMeta.firstCall.args[2].metadata).not.to.have.property('display');
      });
    }
    it('restores protected values omitted from replacement saves', async function () {
      const result = await update({ activity: 'source', local: 'new' });
      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata.display).to.equal('retained');
    });
    it('preserves authoritative absence and distinguishes null from absence', async function () {
      delete stored.metadata.display;
      let result = await update({ activity: 'source', local: 'new' });
      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).not.to.have.property('display');
      mockStorageService.updateMeta.resetHistory();
      result = await update({ activity: 'source', display: null });
      expect(result.problems[0].issues[0].code).to.equal('related-display-field-not-writable');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      stored.metadata.display = null;
      result = await update({ activity: 'source', local: 'new' });
      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata.display).to.equal(null);
    });
    it('keeps stale CAS diagnostics ahead of display rejection and form lookups', async function () {
      stored.authorization = { edit: ['owner'], view: ['owner'] };
      mockStorageService.getCapabilities = sinon
        .stub()
        .returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION });
      const context = createRecordSaveContext({
        routeFamily: 'api',
        operation: 'update',
        concurrency: { expectedRevision: 1 },
      });
      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        _.cloneDeep(stored),
        { username: 'owner' },
        true,
        false,
        {},
        { metadata: { activity: 'source', display: 'fetched' }, mode: 'replace' },
        context
      );
      expect(result.problems[0].issues[0].code).to.equal('record-revision-stale');
      expect(mockFormsService.getFormByName.notCalled && mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('rejects manipulated API controls before structural validation or hooks', async function () {
      const structural = sinon.spy(RecordsService, 'validateUpdateMetadataStructure');
      const hooks = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      const result = await update({ activity: 'source', display: 'fetched' }, 'replace', {}, true);
      expect(result.problems[0].issues[0].code).to.equal('related-display-field-not-writable');
      expect(structural.notCalled && hooks.notCalled && mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('removes equal echoes before structural validation', async function () {
      const structural = sinon.spy(RecordsService, 'validateUpdateMetadataStructure');
      await update({ activity: 'source', display: 'retained', local: 'new' });
      expect(structural.firstCall.args[0]).not.to.have.property('display');
    });
    it('rejects hook writes and clears a hook resurrection after unlink', async function () {
      sinon.stub(RecordsService, 'triggerPreSaveTriggers').callsFake(async (_oid: any, record: any) => {
        record.metadata.display = 'fetched';
        return record;
      });
      let result = await update({ activity: 'source', local: 'new' }, 'replace', {}, true);
      expect(result.problems[0].issues[0].code).to.equal('related-display-field-not-writable');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
      result = await update({ activity: null, local: 'new' }, 'merge', {}, true);
      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata).not.to.have.property('display');
    });
    for (const kind of ['create', 'update']) {
      for (const phase of ['hook', 'transformation']) {
        it(`retains the source contract when a ${kind} transition ${phase} activates a reference`, async function () {
          stored.metadata.activity = null;
          delete stored.metadata.display;
          mockFormsService.getFormByName.callsFake((name: string) =>
            of(name === 'published-form' ? ({ name, configuration: { componentDefinitions: [] } } as any) : form)
          );
          const activate = (record: any) => ({
            ...record,
            metadata: { ...record.metadata, activity: 'source', display: 'fetched' },
          });
          if (phase === 'hook') {
            sinon
              .stub(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers')
              .callsFake(async (_oid: any, record: any) => activate(record));
          } else {
            mockRecordValidationService.resolve.callsFake(async request => buildResolvedRecordValidationResult(request, {
          shouldBlock: false, mode: 'shadow', diagnostics: [], transformedCandidate: activate(request.candidate),
        }));
          }
          const result =
            kind === 'create'
              ? await RecordsService.create(
                  { id: 'brand-1' },
                  { metadata: { activity: null } },
                  recordType,
                  { username: 'owner' },
                  false,
                  false,
                  'published'
                )
              : await update({ activity: null, local: 'new' }, 'merge', { name: 'published' });
          expect(result.wasPersisted()).to.equal(false);
          expect(result.problems[0].issues[0].code).to.equal('related-display-contract-invalid');
          expect(mockStorageService.create.notCalled && mockStorageService.updateMeta.notCalled).to.equal(true);
          expect(
            mockFormsService.getFormByName.getCalls().filter((call: sinon.SinonSpyCall) => call.args[0] === 'default-form')
          ).to.have.length(1);
          expect(mockFormsService.getFormByName.callCount).to.equal(2);
        });
      }
    }
    it('adds no form reads to an ordinary update whose form has no declarations', async function () {
      form.configuration.componentDefinitions = [];
      delete recordType.relatedTo;
      let result = await update({ activity: 'source', local: 'new' });
      expect(result.wasPersisted()).to.equal(true);
      const baseline = mockFormsService.getFormByName.callCount;
      expect(baseline).to.equal(2);
      mockFormsService.getFormByName.resetHistory();
      recordType.relatedTo = [
        {
          id: 'activity',
          recordType: 'activity',
          localField: 'metadata.activity',
          foreignField: 'redboxOid',
          resolution: { metadataFields: ['/title'] },
        },
      ];
      result = await update({ activity: 'source', local: 'new' });
      expect(result.wasPersisted()).to.equal(true);
      expect(mockFormsService.getFormByName.callCount).to.equal(baseline);
    });
    for (const formName of [undefined, '', 'generated-view-only']) {
      for (const mode of ['merge', 'replace'] as const) {
        it(`allows an API ${mode} update of a resolvable record with no configured form (${formName})`, async function () {
          if (formName === undefined) delete stored.metaMetadata.form;
          else stored.metaMetadata.form = formName;
          stored.authorization = { edit: ['owner'], view: ['owner'] };
          const step = { name: 'draft', config: { form: formName } };
          collaborators.WorkflowStepsService.getFirst.returns(of(step));
          collaborators.WorkflowStepsService.get.returns(of(step));
          mockFormsService.getFormByName.returns(of(null));
          mockFormsService.getForm.resolves(null);
          const context = createRecordSaveContext({ routeFamily: 'api', operation: 'update' });
          const result = await RecordsService.updateMeta(
            { id: 'brand-1' }, 'record-123', _.cloneDeep(stored), { username: 'owner' },
            true, false, {}, { metadata: { activity: 'source', display: 'local', local: 'new' }, mode }, context
          );
          expect(result.wasPersisted(), JSON.stringify(result.problems)).to.equal(true);
          expect(mockStorageService.updateMeta.firstCall.args[2].metadata).to.include({
            activity: 'source', display: 'local', local: 'new',
          });
        });
      }
    }
    it('rejects an unavailable explicitly configured form before saving', async function () {
      mockFormsService.getFormByName.returns(of(null));
      const result = await update({ local: 'new' }, 'merge');
      expect(result.problems[0].issues[0].code).to.equal('related-display-contract-invalid');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('rejects a transition with active transient targets to the generated no-form view', async function () {
      collaborators.WorkflowStepsService.get.withArgs(recordType, 'published').returns(of({
        name: 'published', config: { form: 'generated-view-only' },
      }));
      const result = await update({ local: 'new' }, 'merge', { name: 'published' }, true);
      expect(result.problems[0].issues[0].code).to.equal('related-display-contract-invalid');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('loads a declared authoritative form only once throughout update normalization', async function () {
      const result = await update({ activity: 'source', local: 'new' }, 'replace', {}, true);
      expect(result.wasPersisted()).to.equal(true);
      expect(mockFormsService.getFormByName.callCount).to.equal(1);
    });
    it('shares the authoritative form lookup with the browser fingerprint check', async function () {
      stored.authorization = { edit: ['owner'], view: ['owner'] };
      mockStorageService.getCapabilities = sinon
        .stub()
        .returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION });
      mockStorageService.updateMeta.callsFake(async (_brand: any, oid: string, record: any) => ({
        success: true,
        oid,
        applicationState: 'applied',
        committedRevision: 1,
        committedRecord: { ..._.cloneDeep(record), revision: 1 },
      }));
      const fingerprint = await RecordsService.getRecordFormFingerprint(stored, recordType);
      mockFormsService.getFormByName.resetHistory();
      const context = createRecordSaveContext({
        routeFamily: 'browser',
        operation: 'update',
        concurrency: { expectedRevision: 0, formFingerprint: fingerprint },
      });
      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        _.cloneDeep(stored),
        { username: 'owner' },
        true,
        false,
        {},
        { metadata: { activity: 'source', local: 'new' }, mode: 'replace' },
        context
      );
      expect(result.wasPersisted()).to.equal(true);
      expect(mockFormsService.getFormByName.callCount).to.equal(1);
    });
    it('checks later non-workflow forms before either core batch entry point dispatches', async function () {
      mockFormsService.getFormByName.callsFake((name: string) =>
        of(name === 'declared-extra-form' ? form : ({ name, configuration: { componentDefinitions: [] } } as any))
      );
      const first = _.cloneDeep(stored);
      first.metaMetadata.form = 'ordinary-form';
      first.metadata.activity = null;
      const second = _.cloneDeep(stored);
      second.metaMetadata.form = 'declared-extra-form';
      await rejects(() => RecordsService.createBatch('rdmp', [first, second]), /related-display-batch-not-supported/);
      await rejects(() => RecordsService.createBatch([first, second]), /related-display-batch-not-supported/);
      expect(mockStorageService.createBatch.notCalled && mockStorageService.createRecordAudit.notCalled).to.equal(true);
    });
    it('preflights incompatible transitions before either side-effecting hook', async function () {
      mockFormsService.getFormByName.callsFake((name: string) =>
        of(name === 'published-form' ? ({ name, configuration: { componentDefinitions: [] } } as any) : form)
      );
      const hooks = sinon.spy(RecordsService, 'triggerPreSaveTransitionWorkflowTriggers');
      const result = await update({ local: 'new' }, 'merge', { name: 'published' }, true);
      expect(result.problems[0].issues[0].code).to.equal('related-display-contract-invalid');
      expect(hooks.notCalled && mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('accepts compatible active transitions without materializing displays', async function () {
      const result = await update({ local: 'new' }, 'merge', { name: 'published' });
      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.updateMeta.firstCall.args[2].metadata.display).to.equal('retained');
    });
    it('requires a stored snapshot to preserve configured targets on legacy internal updates', async function () {
      mockStorageService.getMeta.rejects(new Error('unavailable'));
      const result = await update({ activity: 'source', local: 'new' });
      expect(result.problems[0].issues[0].code).to.equal('record-validation-snapshot-unavailable');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('preserves retained displays during normal internal DOI-style writeback with CAS', async function () {
      mockStorageService.getCapabilities = sinon
        .stub()
        .returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION });
      mockStorageService.updateMeta.callsFake(async (_brand: any, oid: string, record: any) => ({
        success: true,
        oid,
        applicationState: 'applied',
        committedRevision: 1,
        committedRecord: { ..._.cloneDeep(record), revision: 1 },
      }));
      const candidate = _.cloneDeep(stored);
      candidate.metadata.doi = '10.1234/local-writeback';
      const result = await RecordsService.updateMetaInternal({
        oid: 'record-123',
        record: candidate,
        actor: { kind: 'service', id: 'test.doi-writeback' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        metadata: { doi: candidate.metadata.doi },
        metadataMode: 'pre-applied',
      });
      expect(result.wasPersisted()).to.equal(true);
      const persisted = mockStorageService.updateMeta.firstCall.args[2];
      expect(persisted.metadata).to.include({ display: 'retained', doi: candidate.metadata.doi });
      expect(mockStorageService.updateMeta.firstCall.args[4].precondition).to.deep.equal({
        requireRevision: true,
        expectedRevision: 0,
      });
    });
    it('rejects changed internal full-record snapshots', async function () {
      mockStorageService.getCapabilities = sinon
        .stub()
        .returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION });
      const candidate = _.cloneDeep(stored);
      candidate.metadata.display = 'fetched';
      const result = await RecordsService.updateMetaInternal({
        oid: 'record-123',
        record: candidate,
        actor: { kind: 'service', id: 'test.display' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
      });
      expect(result.problems[0].issues[0].code).to.equal('related-display-field-not-writable');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('rejects validator transformations that introduce transient values', async function () {
      mockRecordValidationService.resolve.callsFake(async request => buildResolvedRecordValidationResult(request, {
          shouldBlock: false, mode: 'shadow', diagnostics: [], transformedCandidate: { ...request.candidate, metadata: { ...request.candidate.metadata, display: 'fetched' } },
        }));
      const result = await update({ local: 'new' }, 'merge');
      expect(result.problems[0].issues[0].code).to.equal('related-display-field-not-writable');
      expect(mockStorageService.updateMeta.notCalled).to.equal(true);
    });
    it('creates without transient targets and rejects supplied targets before hooks', async function () {
      let result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { activity: 'source' } },
        recordType,
        { username: 'owner' },
        false,
        false
      );
      expect(result.wasPersisted()).to.equal(true);
      expect(mockStorageService.create.firstCall.args[1].metadata).not.to.have.property('display');
      mockStorageService.create.resetHistory();
      const hooks = sinon.spy(RecordsService, 'triggerPreSaveTriggers');
      result = await RecordsService.create(
        { id: 'brand-1' },
        { metadata: { activity: 'source', display: 'fetched' } },
        recordType,
        { username: 'owner' },
        true,
        false
      );
      expect(result.problems[0].issues[0].code).to.equal('related-display-field-not-writable');
      expect(hooks.notCalled && mockStorageService.create.notCalled).to.equal(true);
    });
    it('rejects a whole mixed batch before audit or storage, including legacy arguments', async function () {
      const unlinked = _.cloneDeep(stored);
      unlinked.metadata.activity = null;
      await rejects(() => RecordsService.createBatch('rdmp', [unlinked, stored]), /related-display-batch-not-supported/);
      await rejects(() => RecordsService.createBatch([unlinked, stored]), /related-display-batch-not-supported/);
      expect(mockStorageService.createBatch.notCalled && mockStorageService.createRecordAudit.notCalled).to.equal(true);
    });
    it('keeps unlinked configured batches compatible', async function () {
      stored.metadata.activity = null;
      await RecordsService.createBatch('rdmp', [stored]);
      expect(mockStorageService.createBatch.calledOnce).to.equal(true);
    });
    it('guards post-sync changes while preserving a previous successful commit', async function () {
      recordType.hooks = {
        onUpdate: {
          postSync: [
            { function: defineHook((_oid, record) => ({ ...record, metadata: { ...record.metadata, display: "fetched" } })) },
          ],
        },
      };
      const result = await RecordsService.updateMeta(
        { id: 'brand-1' },
        'record-123',
        _.cloneDeep(stored),
        { username: 'owner' },
        false,
        true,
        {},
        { metadata: { local: 'new' }, mode: 'merge' }
      );
      expect(result.wasPersisted()).to.equal(true);
      expect(result.outcome).to.equal('saved-with-warnings');
      expect(
        result.problems.some((problem: any) =>
          problem.issues.some((issue: any) => issue.code === 'related-display-field-not-writable')
        )
      ).to.equal(true);
      expect(mockStorageService.updateMeta.calledOnce).to.equal(true);
    });
  });

  describe('record type workflowGuards and deleteRoles', function () {
    it('denies hasCreateAccess when target workflow step is outside workflowGuards.initialStages', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const adminRole = { id: 'brand-1-admin', name: 'Admin' };
      const user = { username: 'admin', roles: [adminRole] };
      collaborators.RolesService.getRole = sinon.stub().returns(adminRole);
      collaborators.RecordTypesService.get = sinon.stub().returns(
        of({
          name: 'guardedType',
          packageType: 'guardedType',
          workflowGuards: { initialStages: ['draft', 'reviewing'] },
        })
      );
      collaborators.WorkflowStepsService.getFirst = sinon.stub().returns(
        of({ name: 'draft', starting: true, config: { authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] } } })
      );
      collaborators.WorkflowStepsService.get = sinon.stub().returns(
        of({ name: 'published', config: { authorization: { viewRoles: ['Admin'], editRoles: ['Admin'], transitionRoles: ['Admin'] } } })
      );

      expect(await RecordsService.hasCreateAccess(brand, user, [adminRole], 'guardedType', 'published')).to.equal(false);
      expect(await RecordsService.hasCreateAccess(brand, user, [adminRole], 'guardedType', 'draft')).to.equal(true);
    });

    it('enforces brand-scoped deleteRoles in RecordsService.delete', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const adminRole = { id: 'brand-1-admin', name: 'Admin' };
      const librarianRole = { id: 'brand-1-librarian', name: 'Librarians' };
      collaborators.BrandingService.getBrandById = sinon.stub().withArgs('brand-1').returns(brand);
      collaborators.RolesService.getRole = sinon
        .stub()
        .callsFake((_b: unknown, name: string) => (name === 'Admin' ? adminRole : librarianRole));
      const recordType = { name: 'guardedType', packageType: 'guardedType', deleteRoles: ['Admin'] };
      collaborators.RecordTypesService.get = sinon.stub().returns(of(recordType));
      const stored = {
        redboxOid: 'oid-del-1',
        revision: 1,
        metaMetadata: { brandId: 'brand-1', type: 'guardedType' },
        workflow: { stage: 'draft' },
        authorization: { edit: ['librarian', 'foreign-admin', 'admin'] },
        metadata: {},
      };
      enableLifecycleStorage();
      mockStorageService.getMeta.resolves(stored);
      mockStorageService.removeActiveRecord = sinon.stub().resolves({
        success: true,
        applicationState: 'applied',
        removedRecord: stored,
      });
      mockStorageService.writeTombstone = sinon.stub().resolves({ success: true, applicationState: 'applied', committedRevision: 2 });
      mockStorageService.restoreTombstone = sinon.stub().resolves({ success: true, applicationState: 'applied', committedRevision: 2 });
      mockStorageService.removeTombstone = sinon.stub().resolves({ success: true, applicationState: 'applied', committedRevision: 2 });
      mockStorageService.updateTombstone = sinon.stub().resolves({ success: true, applicationState: 'applied', committedRevision: 2 });

      const asLibrarian = await RecordsService.delete(
        'oid-del-1', false, stored, recordType, { username: 'librarian', roles: [librarianRole] },
        createRecordSaveContext({ routeFamily: 'api', portal: 'rdmp', operation: 'delete' })
      );
      expect(asLibrarian.wasPersisted()).to.equal(false);
      expect(asLibrarian.problems[0]?.issues[0]?.code).to.equal('record-validation-delete-unauthorized');

      const asForeignAdmin = await RecordsService.delete(
        'oid-del-1', false, stored, recordType, { username: 'foreign-admin', roles: [{ id: 'other-admin', name: 'Admin' }] },
        createRecordSaveContext({ routeFamily: 'api', portal: 'rdmp', operation: 'delete' })
      );
      expect(asForeignAdmin.wasPersisted()).to.equal(false);
      expect(asForeignAdmin.problems[0]?.issues[0]?.code).to.equal('record-validation-delete-unauthorized');

      const asBrandAdmin = await RecordsService.delete(
        'oid-del-1', false, stored, recordType, { username: 'admin', roles: [adminRole] },
        createRecordSaveContext({ routeFamily: 'api', portal: 'rdmp', operation: 'delete' })
      );
      expect(asBrandAdmin.wasPersisted()).to.equal(true);
    });

    it('replaces only workflowGuards.managedRoles while preserving other roles on transition', function () {
      const record: any = {
        workflow: { stage: 'draft' },
        authorization: { viewRoles: ['Admin', 'Librarians', 'CustomRole'], editRoles: ['Admin', 'Librarians', 'CustomRole'] },
      };
      const reviewingStep = {
        name: 'reviewing',
        config: {
          workflow: { stage: 'reviewing', stageLabel: 'Reviewing' },
          authorization: { viewRoles: ['Admin', 'Librarians', 'Unmanaged'], editRoles: ['Admin', 'Unmanaged'] },
        },
      };
      RecordsService.transitionWorkflowStepMetadata(record, reviewingStep, {
        workflowGuards: { managedRoles: ['Admin', 'Librarians'] },
      });
      expect(record.authorization.viewRoles).to.deep.equal(['Admin', 'Librarians', 'CustomRole']);
      expect(record.authorization.editRoles).to.deep.equal(['Admin', 'CustomRole']);
    });

    it('evaluates workflowGuards.transitions and allows service-authorized saves to bypass saves rules', async function () {
      const brand = { id: 'brand-1', name: 'default' };
      const adminRole = { id: 'brand-1-admin', name: 'Admin' };
      collaborators.BrandingService.getBrandById = sinon.stub().withArgs('brand-1').returns(brand);
      collaborators.RolesService.getRole = sinon.stub().withArgs(brand, 'Admin').returns(adminRole);
      const recordType = {
        name: 'guardedType',
        packageType: 'guardedType',
        workflowGuards: {
          transitions: {
            draft: {
              published: {
                roles: ['Admin'],
                condition: "<%= metadata.ready === true ? 'true' : '@not-ready' %>",
                pointer: '/metadata/ready',
              },
            },
          },
          saves: {
            published: { roles: ['Admin'] },
          },
        },
      };
      const baseRecord = {
        redboxOid: 'oid-guard-1',
        revision: 1,
        metaMetadata: { brandId: 'brand-1', type: 'guardedType', form: '' },
        workflow: { stage: 'draft' },
        authorization: { edit: ['researcher', 'admin'] },
        metadata: { ready: false },
      };
      let current = { ...baseRecord };
      mockStorageService.getMeta.callsFake(async () => JSON.parse(JSON.stringify(current)));
      mockStorageService.getCapabilities = sinon
        .stub()
        .returns({ recordConcurrency: RECORD_STORAGE_CONCURRENCY_CAPABILITY_VERSION });
      mockStorageService.updateMeta.callsFake(async (_b: unknown, _id: unknown, rec: any) => {
        current = { ...JSON.parse(JSON.stringify(rec)), revision: current.revision + 1 };
        return { success: true, applicationState: 'applied', committedRevision: current.revision };
      });
      collaborators.RecordTypesService.get = sinon.stub().returns(of(recordType));
      collaborators.FormsService = {
        getForm: sinon.stub().resolves({ name: 'form-1', configuration: { componentDefinitions: [] } }),
        getFormByName: sinon.stub().returns(of({ name: 'form-1', configuration: { componentDefinitions: [] } })),
      };
      const publishedStep = { name: 'published', config: { form: 'form-1', workflow: { stage: 'published' }, authorization: { viewRoles: ['Admin'], editRoles: ['Admin'] } } };
      collaborators.WorkflowStepsService.get = sinon.stub().returns(of(publishedStep));

      // Condition fails for Admin when ready is false
      const failedCondition = await RecordsService.updateMeta(
        brand, 'oid-guard-1', JSON.parse(JSON.stringify(current)), { username: 'admin', roles: [adminRole] },
        false, false, publishedStep, { metadata: { ready: false }, mode: 'merge' },
        createRecordSaveContext({ routeFamily: 'api', portal: 'rdmp', operation: 'transition', targetStep: 'published' })
      );
      expect(failedCondition.wasPersisted()).to.equal(false);
      expect(failedCondition.problems[0]?.issues[0]?.message).to.equal('@not-ready');

      // Transition succeeds when ready is true for Admin
      const ok = await RecordsService.updateMeta(
        brand, 'oid-guard-1', JSON.parse(JSON.stringify(current)), { username: 'admin', roles: [adminRole] },
        false, false, publishedStep, { metadata: { ready: true }, mode: 'merge' },
        createRecordSaveContext({ routeFamily: 'api', portal: 'rdmp', operation: 'transition', targetStep: 'published' })
      );
      expect(ok.wasPersisted()).to.equal(true);
      expect(current.workflow.stage).to.equal('published');

      // Same-stage transition is rejected as stale
      const stale = await RecordsService.updateMeta(
        brand, 'oid-guard-1', JSON.parse(JSON.stringify(current)), { username: 'admin', roles: [adminRole] },
        false, false, publishedStep, { metadata: { ready: true }, mode: 'merge' },
        createRecordSaveContext({ routeFamily: 'api', portal: 'rdmp', operation: 'transition', targetStep: 'published' })
      );
      expect(stale.wasPersisted()).to.equal(false);
      expect(stale.problems[0]?.issues[0]?.code).to.equal('record-revision-stale');

      // Ordinary edit by non-Admin in published stage is rejected by saves rule
      const blockedSave = await RecordsService.updateMeta(
        brand, 'oid-guard-1', JSON.parse(JSON.stringify(current)), { username: 'researcher', roles: [] },
        false, false, {}, { metadata: { ready: true }, mode: 'merge' },
        createRecordSaveContext({ routeFamily: 'api', portal: 'rdmp', operation: 'update' })
      );
      expect(blockedSave.wasPersisted()).to.equal(false);
      expect(blockedSave.problems[0]?.issues[0]?.code).to.equal('record-validation-transition-unauthorized');

      // Service-authorized internal mutation (e.g., updateNotificationLog) succeeds in published stage
      const internal = await RecordsService.mutateMetaInternal({
        actor: { kind: 'service', id: 'RecordsService.updateNotificationLog' },
        authorization: { kind: 'service' },
        oid: 'oid-guard-1',
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
        mutate: (snapshot: any) => ({ ...snapshot, notification: { state: 'emailed-published' } }),
      });
      expect(internal.wasPersisted()).to.equal(true);
      expect((current as any).notification.state).to.equal('emailed-published');

      // A service write on behalf of an API user (harvest) opts back into the saves rule
      const harvestCandidate = { ...JSON.parse(JSON.stringify(current)), metadata: { ready: false } };
      const harvestBlocked = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'HarvestRunService.legacyUpdateHarvestRecord' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        enforceWorkflowGuards: true,
        brand,
        oid: 'oid-guard-1',
        record: harvestCandidate,
        user: { username: 'harvester', roles: [] },
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
      });
      expect(harvestBlocked.wasPersisted()).to.equal(false);
      expect(harvestBlocked.problems[0]?.issues[0]?.code).to.equal('record-validation-transition-unauthorized');
      expect((current as any).metadata.ready).to.equal(true);

      const harvestAdmin = await RecordsService.updateMetaInternal({
        actor: { kind: 'service', id: 'HarvestRunService.legacyUpdateHarvestRecord' },
        authorization: { kind: 'service' },
        mutationClass: 'full-record',
        enforceWorkflowGuards: true,
        brand,
        oid: 'oid-guard-1',
        record: { ...JSON.parse(JSON.stringify(current)), metadata: { ready: false } },
        user: { username: 'harvest-admin', roles: [adminRole] },
        triggerPreSaveTriggers: false,
        triggerPostSaveTriggers: false,
      });
      expect(harvestAdmin.wasPersisted()).to.equal(true);
    });
  });

  describe('getRelatedRecords', function () {
    it('should call storage service getRelatedRecords', async function () {
      await RecordsService.getRelatedRecords('oid-1', 'relatedTo');

      expect(mockStorageService.getRelatedRecords.calledWith('oid-1', 'relatedTo')).to.be.true;
    });
  });

  describe('exports', function () {
    it('exposes all public operations on the owned instance', function () {
      const exported = RecordsService;

      expect(exported).to.have.property('create');
      expect(exported).to.have.property('updateMeta');
      expect(exported).to.have.property('updateMetaInternal');
      expect(exported).to.have.property('mutateMetaInternal');
      expect(exported).to.have.property('getMeta');
      expect(exported).to.have.property('getRecordAudit');
      expect(exported).to.have.property('getResolvedPermissionsSummary');
      expect(exported).to.have.property('hasCreateAccess');
      expect(exported).to.have.property('hasEditAccess');
      expect(exported).to.have.property('hasViewAccess');
      expect(exported).to.have.property('delete');
      expect(exported).to.have.property('getRecords');
      expect(exported).to.have.property('getAttachments');
      expect(exported).to.have.property('bootstrapData');
      expect(exported).to.have.property('appendToRecord');
      expect(exported).to.have.property('removeFromRecord');
      expect(exported).to.have.property('storeRecordAudit');
    });
  });
});
