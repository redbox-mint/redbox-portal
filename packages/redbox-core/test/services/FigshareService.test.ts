import { isCurationLocked } from '../../src/integrations/figshare/runtime.js';
const require = createModuleRequire(import.meta.url);

const collaborators: any = {};
let environment: any;
import { createRequire as createModuleRequire } from 'node:module';
import * as sinon from 'sinon';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import type {
  FigshareCategory,
  FigshareFile,
  FigshareSyncState,
  RecordModel,
} from '../../src/services/figshare-v2/types.js';
import type { FigshareClient } from '../../src/services/figshare-v2/http.js';
import type { FigsharePublishingConfigData } from '../../src/configmodels/FigsharePublishing.js';

const testRequire = createRequire(import.meta.filename);
const { agendaQueue } = testRequire('../../src/config/agendaQueue.config');
const { FigsharePublishing, FIGSHARE_PUBLISHING_SCHEMA } = testRequire('../../src/configmodels/FigsharePublishing');
const { restoreRepositoryFixtures, createDomainFixture, installRepositoryFixtures } = testRequire('./testHelper');
let resolveFigsharePublishingConfig: any;
let createRunContext: any;
const { mapCreateArticleResponse } = testRequire(
  '../../src/services/figshare-v2/http'
) as typeof import('../../src/services/figshare-v2/http.js');
let buildMetadataPayload: any, syncMetadataPhase: any;
let syncAssetsPhase: any;
let syncEmbargoPhase: any;
const { getRecordField, setRecordField } = testRequire('../../src/services/figshare-v2/types');
import { RBValidationError } from '../../src/model/RBValidationError.js';
const { createSinonStubLogger } = testRequire('../logger.test') as typeof import('../logger.test.js');

let expect!: Chai.ExpectStatic;

before(async function () {
  ({ expect } = await import('chai'));
});

function buildFigsharePublishingConfig(overrides: Record<string, unknown> = {}) {
  const config = new FigsharePublishing() as unknown as Record<string, unknown>;
  return {
    ...config,
    ...overrides,
    enabled: overrides.enabled ?? true,
    connection: {
      ...(config.connection as Record<string, unknown>),
      baseUrl: 'https://api.figshare.com',
      frontEndUrl: 'https://figshare.com',
      token: 'token',
      timeoutMs: 1000,
      operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
      retry: {
        maxAttempts: 1,
        baseDelayMs: 1,
        maxDelayMs: 1,
        retryOnStatusCodes: [],
        retryOnMethods: ['get', 'put', 'delete'],
      },
      ...(overrides.connection as Record<string, unknown> | undefined),
    },
    article: {
      ...(config.article as Record<string, unknown>),
      itemType: 'dataset',
      publishMode: 'manual',
      republishOnMetadataChange: true,
      republishOnAssetChange: true,
      ...(overrides.article as Record<string, unknown> | undefined),
    },
    record: {
      ...(config.record as Record<string, unknown>),
      articleIdPath: 'metadata.figshare_article_id',
      dataLocationsPath: 'metadata.dataLocations',
      statusPath: 'metadata.figshareStatus',
      errorPath: 'metadata.figshareError',
      syncStatePath: 'metadata.figshareSyncState',
      allFilesUploadedPath: '',
      ...(overrides.record as Record<string, unknown> | undefined),
    },
    selection: {
      ...(config.selection as Record<string, unknown>),
      attachmentMode: 'selectedOnly',
      urlMode: 'selectedOnly',
      selectedFlagPath: 'selected',
      ...(overrides.selection as Record<string, unknown> | undefined),
    },
    authors: {
      ...(config.authors as Record<string, unknown>),
      contributorPaths: ['metadata.contributor_ci', 'metadata.contributors'],
      uniqueBy: 'email',
      externalNameField: 'text_full_name',
      maxInlineAuthors: 10,
      lookup: [],
      ...(overrides.authors as Record<string, unknown> | undefined),
    },
    metadata: {
      ...(config.metadata as Record<string, unknown>),
      title: { kind: 'path', path: 'metadata.title' },
      description: { kind: 'path', path: 'metadata.description' },
      keywords: { kind: 'path', path: 'metadata.keywords' },
      license: { source: { kind: 'path', path: 'metadata.license' }, matchBy: 'urlContains', required: true },
      categories: { source: { kind: 'path', path: 'metadata.forCodes' } },
      customFields: [],
      ...(overrides.metadata as Record<string, unknown> | undefined),
    },
    categories: {
      ...(config.categories as Record<string, unknown>),
      mappingTable: [{ sourceCode: '0101', figshareCategoryId: 10 }],
      allowUnmapped: true,
      ...(overrides.categories as Record<string, unknown> | undefined),
    },
    assets: {
      ...(config.assets as Record<string, unknown>),
      enableHostedFiles: true,
      enableLinkFiles: true,
      ...(overrides.assets as Record<string, unknown> | undefined),
      // Deep-merge staging last so a partial `assets` override (or a partial
      // `assets.staging` override) cannot erase defaults like disk/keyPrefix.
      staging: {
        ...((config.assets as Record<string, unknown>).staging as Record<string, unknown>),
        cleanupPolicy: 'deleteAfterSuccess',
        ...((overrides.assets as Record<string, unknown> | undefined)?.staging as Record<string, unknown> | undefined),
      },
    },
    embargo: {
      ...(config.embargo as Record<string, unknown>),
      mode: 'recordDriven',
      forceSync: true,
      accessRights: { accessRights: { kind: 'path', path: 'metadata.accessRights' } },
      ...(overrides.embargo as Record<string, unknown> | undefined),
    },
    queue: {
      ...(config.queue as Record<string, unknown>),
      publishAfterUploadDelay: 'in 2 minutes',
      uploadedFilesCleanupDelay: 'in 5 minutes',
      ...(overrides.queue as Record<string, unknown> | undefined),
    },
    workflow: {
      ...(config.workflow as Record<string, unknown>),
      ...(overrides.workflow as Record<string, unknown> | undefined),
      // Deep-merge transitionJob last so a partial `workflow` override (or a partial
      // `workflow.transitionJob` override) cannot erase the other transitionJob settings.
      transitionJob: {
        ...((config.workflow as Record<string, unknown>).transitionJob as Record<string, unknown>),
        enabled: false,
        namedQuery: '',
        targetStep: '',
        paramMap: {},
        figshareTargetFieldKey: '',
        figshareTargetFieldValue: '',
        username: '',
        userType: '',
        ...((overrides.workflow as Record<string, unknown> | undefined)?.transitionJob as
          Record<string, unknown> | undefined),
      },
    },
    writeBack: {
      ...(config.writeBack as Record<string, unknown>),
      articleId: 'metadata.figshare_article_id',
      articleUrls: ['metadata.figshare_article_location'],
      extraFields: [],
      ...(overrides.writeBack as Record<string, unknown> | undefined),
    },
  };
}

function buildFigshareDevConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    mode: 'fixture',
    fixtures: {
      article: {
        id: 'fixture-123',
        url: 'https://figshare.com/articles/fixture-123',
      },
      licenses: [{ value: 1, name: 'CC-BY', url: 'https://license.test/cc-by' }],
      categories: [{ id: 10, title: 'Category 10' }],
      articleFiles: [],
    },
    ...overrides,
  };
}

function makeFakeDisk() {
  const store = new Map<string, Buffer>();
  const calls = {
    put: [] as Array<{ key: string; options?: Record<string, unknown> }>,
    deleted: [] as string[],
  };
  const disk = {
    async putStream(key: string, stream: Readable, options?: Record<string, unknown>) {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      store.set(key, Buffer.concat(chunks));
      calls.put.push({ key, options });
    },
    async getMetaData(key: string) {
      const buffer = store.get(key);
      if (buffer == null) {
        throw new Error(`Missing fake disk key ${key}`);
      }
      return { contentLength: buffer.length, etag: 'fake-etag', lastModified: new Date('2026-01-01T00:00:00.000Z') };
    },
    async getStream(key: string) {
      const buffer = store.get(key);
      if (buffer == null) {
        throw new Error(`Missing fake disk key ${key}`);
      }
      return Readable.from([buffer]);
    },
    async delete(key: string) {
      store.delete(key);
      calls.deleted.push(key);
    },
    async exists(key: string) {
      return store.has(key);
    },
  };
  return { disk, store, calls };
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function buildLiveAssetConfig(overrides: Record<string, unknown> = {}) {
  const base = buildFigsharePublishingConfig() as unknown as FigsharePublishingConfigData & Record<string, unknown>;
  return {
    ...base,
    runtime: { mode: 'live' },
    assets: {
      ...base.assets,
      staging: {
        disk: 'figshare-staging',
        keyPrefix: 'figshare/',
        cleanupPolicy: 'deleteAfterSuccess',
        ...(overrides as { staging?: Record<string, unknown> }).staging,
      },
    },
  } as any;
}

function buildAssetRecord(dataLocations: any[]): RecordModel {
  return {
    redboxOid: 'oid-1',
    harvestId: '',
    metaMetadata: {
      brandId: 'default',
      createdBy: 'admin',
      type: 'dataPublication',
      searchCore: 'default',
      form: 'dataPublication-1.0-review',
      attachmentFields: [],
    },
    metadata: { dataLocations },
    workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
    authorization: {
      view: [],
      edit: [],
      editRoles: [],
      viewRoles: [],
      editPending: [],
      viewPending: [],
      stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
    },
    dateCreated: '',
    lastSaveDate: '',
    id: '',
  };
}

function installDatastreamStub(buffer: Buffer, size?: number) {
  environment.config.record = { datastreamService: 'datastreamservice' };
  environment.collaborators.datastreamservice = {
    getDatastream: sinon.stub().resolves({
      readstream: Readable.from([buffer]),
      ...(size === undefined ? {} : { size }),
    }),
  };
  return environment.collaborators.datastreamservice.getDatastream as sinon.SinonStub;
}

function buildAssetClient(
  parts: Array<{ partNo: number; startOffset: number; endOffset: number }>,
  uploadedParts: Buffer[] = []
): FigshareClient {
  const uploadUrl = 'https://upload.figshare.test/file-1';
  return {
    createArticle: async () => ({ id: 'unused' }),
    updateArticle: async () => ({ id: 'unused' }),
    getArticle: async () => ({ id: 'unused' }),
    listArticleFiles: sinon.stub().resolves([]) as any,
    createArticleFile: sinon.stub().resolves({ location: 'https://api.figshare.test/file-1' }) as any,
    getLocation: sinon.stub().callsFake(async (location: string) => {
      if (location === uploadUrl) {
        return { parts };
      }
      return {
        id: 'figshare-file-1',
        name: 'file.txt',
        upload_url: uploadUrl,
        status: 'available',
        download_url: 'https://figshare.test/file.txt',
      };
    }) as any,
    uploadFilePart: sinon.stub().callsFake(async (_uploadUrl: string, _partNo: number, stream: Readable) => {
      uploadedParts.push(await streamToBuffer(stream));
      return {};
    }) as any,
    completeFileUpload: sinon.stub().resolves({}) as any,
    deleteArticleFile: sinon.stub().resolves({}) as any,
    setEmbargo: async () => ({}),
    clearEmbargo: async () => ({}),
    publishArticle: async () => ({}),
    listLicenses: async () => [],
    searchInstitutionAccounts: async () => [],
  } as unknown as FigshareClient;
}

describe('FigshareService', function () {
  let service: any;
  let getConfigStub: sinon.SinonStub;
  let appConfigByBrandStub: sinon.SinonStub;

  beforeEach(function () {
    environment = createDomainFixture({
      log: createSinonStubLogger(sinon),
    });
    environment.config.queue = { serviceName: 'queueservice' };
    environment.config.figshareDev = buildFigshareDevConfig();
    const mockQueueService = {
      scheduleUnique: sinon.stub(),
      now: sinon.stub(),
      schedule: sinon.stub(),
    };
    environment.collaborators.queueservice = mockQueueService;

    installRepositoryFixtures();
    collaborators.AgendaQueueService = mockQueueService;
    const { Services } = testRequire('../../src/services/FigshareService');

    appConfigByBrandStub = sinon.stub().callsFake((brand: string) => ({
      figsharePublishing: buildFigsharePublishingConfig({
        queue: {
          publishAfterUploadDelay: brand === 'brand-immediate' ? 'immediate' : 'in 2 minutes',
          uploadedFilesCleanupDelay: brand === 'brand-immediate' ? 'immediate' : 'in 5 minutes',
        },
      }),
    }));

    collaborators.BrandingService = {
      getBrand: sinon.stub().returns({ id: 'default-id', name: 'default' }),
      getBrandById: sinon.stub().returns(undefined),
      getDefault: sinon.stub().returns({ id: 'default-id', name: 'default' }),
    };
    collaborators.RecordsService = {
      getMeta: sinon.stub().resolves({}),
      hasEditAccess: sinon.stub().resolves(true),
      updateMetaInternal: sinon.stub().resolves({ success: true, wasPersisted: () => true, isComplete: () => true }),
    };
    collaborators.UsersService = {
      getUserWithUsername: sinon.stub().returns({
        toPromise: sinon.stub().resolves({ username: 'figshare-job-user', type: 'admin', roles: [{ name: 'admin' }] }),
      }),
    };
    collaborators.IntegrationAuditService = {
      startAudit: sinon.stub().callsFake((_oid: string, _action: string, opts: Record<string, unknown>) => ({
        startedAt: '2025-01-01T00:00:00.000Z',
        ...opts,
      })),
      completeAudit: sinon.stub(),
      failAudit: sinon.stub(),
    };
    collaborators.TranslationService = {
      t: sinon.stub().returnsArg(0),
    };
    collaborators.NamedQueryService = {
      getNamedQueryConfig: sinon.stub().resolves({}),
      performNamedQueryFromConfigResults: sinon.stub().resolves([]),
    };
    collaborators.RecordTypesService = {
      get: sinon.stub().returns({ toPromise: sinon.stub().resolves({}) }),
    };
    collaborators.WorkflowStepsService = {
      get: sinon.stub().returns({ toPromise: sinon.stub().resolves({}) }),
    };

    const { createFigshareProvider } = testRequire('../../src/integrations/figshare/provider');
    const configuration = {
      configuration: (name: string) => appConfigByBrandStub(name),
      brandById: (id: string) => collaborators.BrandingService.getBrandById(id),
      brandByName: (name: string) => collaborators.BrandingService.getBrand(name),
      get development() {
        return environment.config.figshareDev;
      },
      get environment() {
        return environment.config.environment;
      },
      log: environment.log,
    };
    const provider = createFigshareProvider({
      configuration,
      get records() {
        return collaborators.RecordsService;
      },
      user: async (name: string) => collaborators.UsersService.getUserWithUsername(name).toPromise(),
      recordType: async (...args: any[]) => collaborators.RecordTypesService.get(...args).toPromise(),
      workflowStep: async (...args: any[]) => collaborators.WorkflowStepsService.get(...args).toPromise(),
      eligible: () => true,
      store: () => {
        throw new Error('No store configured for this scenario');
      },
      datastream: () => environment.collaborators.datastreamservice,
      disks: {
        disk: (...args: any[]) => collaborators.StorageManagerService.disk(...args),
        stagingDisk: () => collaborators.StorageManagerService.stagingDisk(),
      },
      crosswalk: {
        get resolveCrosswalkValues() {
          return collaborators.FigshareVocabularyService?.resolveCrosswalkValues;
        },
      },
      get audit() {
        return collaborators.IntegrationAuditService;
      },
      queue: mockQueueService,
      administrator: () => true,
      log: environment.log,
      translate: (key: string) => collaborators.TranslationService.t(key),
      runWork: (operation: () => any) => operation(),
    });
    service = provider.service;
    resolveFigsharePublishingConfig = require('../../src/integrations/figshare/config').createFigshareConfiguration(
      configuration
    ).resolveFigsharePublishingConfig;
    const context = require('../../src/integrations/figshare/context').createFigshareContext({
      brandName: service.input.brandName,
      branding: collaborators.BrandingService,
    });
    createRunContext = context.createRunContext;
    buildMetadataPayload = service.input.mapping.buildMetadataPayload;
    syncMetadataPhase = service.input.mapping.syncMetadataPhase;
    syncAssetsPhase = service.input.assets.syncAssetsPhase;
    syncEmbargoPhase = service.input.embargo.syncEmbargoPhase;
    getConfigStub = sinon
      .stub(service, 'getConfig')
      .callsFake((record?: any) => resolveFigsharePublishingConfig(record));
  });

  afterEach(function () {
    restoreRepositoryFixtures();
    delete collaborators.BrandingService;
    delete collaborators.RecordsService;
    delete collaborators.UsersService;
    delete collaborators.AgendaQueueService;
    delete collaborators.IntegrationAuditService;
    delete collaborators.TranslationService;
    delete collaborators.NamedQueryService;
    delete collaborators.RecordTypesService;
    delete collaborators.WorkflowStepsService;
    sinon.restore();
  });

  it('exports the canonical figshare lifecycle methods', function () {
    const exports = service as Record<string, unknown>;
    expect(exports).to.have.property('createUpdateFigshareArticle');
    expect(exports).to.have.property('uploadFilesToFigshareArticle');
    expect(exports).to.have.property('publishAfterUploadFilesJob');
    expect(exports).to.have.property('transitionRecordWorkflowFromFigshareArticlePropertiesJob');
    expect(exports).to.have.property('syncRecordWithFigshare');
  });

  it('builds the Figshare v2 embargo payload from configurable bindings', async function () {
    const config = buildFigsharePublishingConfig({
      embargo: {
        mode: 'recordDriven',
        forceSync: false,
        accessRights: {
          accessRights: { kind: 'path', path: 'metadata.embargoActive' },
          embargoType: { kind: 'path', path: 'metadata.embargoType' },
          fullEmbargoUntil: { kind: 'path', path: 'metadata.embargoUntil' },
          reason: { kind: 'path', path: 'metadata.embargoReason' },
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const client = buildAssetClient([]);
    client.getArticle = sinon.stub().resolves({ id: '12345', is_embargoed: false });
    client.setEmbargo = sinon.stub().resolves({});

    await syncEmbargoPhase(
      client,
      config,
      {
        metadata: {
          embargoActive: true,
          embargoType: 'file',
          embargoUntil: '2026-08-31T01:42:13.000Z',
          embargoReason: 'File embargo reason',
        },
      } as unknown as RecordModel,
      '12345'
    );

    expect(
      (client.setEmbargo as sinon.SinonStub).calledOnceWithExactly('12345', {
        is_embargoed: true,
        embargo_type: 'file',
        embargo_date: '2026-08-31T01:42:13.000Z',
        embargo_reason: 'File embargo reason',
      })
    ).to.equal(true);
  });

  it('clears an existing embargo when the active binding is empty', async function () {
    const config = buildFigsharePublishingConfig({
      embargo: {
        mode: 'recordDriven',
        forceSync: false,
        accessRights: {
          accessRights: { kind: 'path', path: 'metadata.embargoActive' },
          embargoType: { kind: 'path', path: 'metadata.embargoType', defaultValue: 'article' },
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const client = buildAssetClient([]);
    client.getArticle = sinon.stub().resolves({ id: '67890', is_embargoed: true });
    client.clearEmbargo = sinon.stub().resolves({});

    await syncEmbargoPhase(client, config, { metadata: {} } as unknown as RecordModel, '67890');

    expect((client.clearEmbargo as sinon.SinonStub).calledOnceWithExactly('67890')).to.equal(true);
  });

  it('does not resend an unchanged Figshare v2 embargo', async function () {
    const config = buildFigsharePublishingConfig({
      embargo: {
        mode: 'recordDriven',
        forceSync: false,
        accessRights: {
          accessRights: { kind: 'path', path: 'metadata.embargoActive' },
          embargoType: { kind: 'path', path: 'metadata.embargoType' },
          fullEmbargoUntil: { kind: 'path', path: 'metadata.embargoUntil' },
          reason: { kind: 'path', path: 'metadata.embargoReason' },
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const client = buildAssetClient([]);
    client.getArticle = sinon.stub().resolves({
      id: '12345',
      is_embargoed: true,
      embargo_type: 'article',
      embargo_date: '2027-01-31T00:00:00.000Z',
      embargo_reason: 'Full embargo reason',
    });
    client.setEmbargo = sinon.stub().resolves({});

    await syncEmbargoPhase(
      client,
      config,
      {
        metadata: {
          embargoActive: 'embargoed',
          embargoType: 'article',
          embargoUntil: '2027-01-31T00:00:00.000Z',
          embargoReason: 'Full embargo reason',
        },
      } as unknown as RecordModel,
      '12345'
    );

    expect((client.setEmbargo as sinon.SinonStub).called).to.equal(false);
  });

  it('rejects an unsupported configured Figshare embargo type', async function () {
    const config = buildFigsharePublishingConfig({
      embargo: {
        mode: 'recordDriven',
        forceSync: false,
        accessRights: {
          accessRights: { kind: 'path', path: 'metadata.embargoActive' },
          embargoType: { kind: 'path', path: 'metadata.embargoType' },
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const client = buildAssetClient([]);
    client.getArticle = sinon.stub().resolves({ id: '12345', is_embargoed: false });

    let thrown: unknown;
    try {
      await syncEmbargoPhase(
        client,
        config,
        {
          metadata: { embargoActive: true, embargoType: 'account' },
        } as unknown as RecordModel,
        '12345'
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).to.be.instanceOf(Error);
    expect((thrown as Error).message).to.contain("Figshare embargo type must be 'article' or 'file'");
  });

  it('infers record oid from the full job id prefix when record fields are empty', function () {
    const context = createRunContext(
      { redboxOid: '', id: '', oid: '', metaMetadata: { brandId: 'default' }, metadata: {} } as unknown as RecordModel,
      buildFigsharePublishingConfig() as unknown as FigsharePublishingConfigData,
      ' rdmp-1_0.test:publish-job '
    );

    expect(context.recordOid).to.equal('rdmp-1_0.test');
  });

  it('keeps record oid field precedence over the job id fallback', function () {
    const context = createRunContext(
      {
        redboxOid: 'record-oid',
        id: 'id-oid',
        oid: 'legacy-oid',
        metaMetadata: { brandId: 'default' },
        metadata: {},
      } as unknown as RecordModel,
      buildFigsharePublishingConfig() as unknown as FigsharePublishingConfigData,
      'job-id:publish-job'
    );

    expect(context.recordOid).to.equal('record-oid');
  });

  it('validates locally in the deprecated pre-save alias without calling Figshare', async function () {
    const record = {
      redboxOid: 'oid',
      metaMetadata: { brandId: 'default' },
      metadata: { title: 'Dataset', description: 'Description', forCodes: ['0101'], license: 'CC-BY' },
      workflow: { stage: 'draft' },
    };
    const remote = sinon.stub(service, 'makeClient').throws(new Error('Must not access Figshare before commit'));
    const result = await service.createUpdateFigshareArticle(
      'oid',
      record,
      { triggerCondition: '<%= record.workflow.stage === "queued" %>' },
      { username: 'researcher' }
    );
    expect(result).to.equal(record);
    expect(remote.called).to.equal(false);
  });

  it('keeps disabled processing compatible with unsupported legacy delays and warns once per brand', async function () {
    appConfigByBrandStub.returns({
      figsharePublishing: buildFigsharePublishingConfig({
        processing: { enabled: false },
        queue: { publishAfterUploadDelay: 'in one minute', uploadedFilesCleanupDelay: 'tomorrow at noon' },
      }),
    });
    const record = {
      redboxOid: 'oid',
      metaMetadata: { brandId: 'default' },
      metadata: {},
      workflow: { stage: 'draft' },
    };
    const wake = sinon.stub(service, 'wakeFigshareRecord').resolves(record);
    await service.createUpdateFigshareArticle('oid', record, { triggerCondition: '<%= false %>' }, {});
    await service.uploadFilesToFigshareArticle('oid', record);
    await service.uploadFilesToFigshareArticle('oid', record);
    const warnings = (environment.log.warn as sinon.SinonStub)
      .getCalls()
      .filter(call => String(call.args[0]).includes('processing.enabled is false'));
    expect(warnings).to.have.length(1);
    expect(warnings[0].args[0]).to.include('default');
    expect(wake.callCount).to.equal(2);
  });
  it('routes post-save and legacy poll jobs through the committed-intent wake-up', async function () {
    const record = { redboxOid: 'oid', metadata: {} };
    const wake = sinon.stub(service, 'wakeFigshareRecord').resolves(record);
    await service.uploadFilesToFigshareArticle('oid', record, {}, {});
    await service.publishAfterUploadFilesJob({
      attrs: { data: { oid: 'oid', articleId: 'stale', user: { username: 'stale' } } },
    });
    await service.deleteFilesFromRedbox({ attrs: { data: { oid: 'oid', articleId: 'stale' } } });
    expect(wake.callCount).to.equal(3);
    expect(wake.secondCall.args).to.deep.equal(['oid']);
    expect(wake.thirdCall.args).to.deep.equal(['oid']);
  });

  it('does not enqueue or delete bytes when the legacy cleanup pre-hook is invoked', async function () {
    const record = { redboxOid: 'oid', metadata: { dataLocations: [{ type: 'attachment', fileId: 'file' }] } };
    const wake = sinon.stub(service, 'wakeFigshareRecord');
    expect(service.deleteFilesFromRedboxTrigger('oid', record, { forceRun: true }, {})).to.equal(record);
    expect(wake.called).to.equal(false);
    expect(record.metadata.dataLocations[0].fileId).to.equal('file');
  });

  it('routes the legacy workflow scanner through the durable dispatcher', async function () {
    const dispatch = sinon.stub(service, 'dispatchSyncJob').resolves();
    await service.transitionRecordWorkflowFromFigshareArticlePropertiesJob({});
    expect(dispatch.calledOnce).to.equal(true);
  });

  it('uses path binding defaults when metadata values are null', async function () {
    const config = buildFigsharePublishingConfig({
      metadata: {
        customFields: [
          {
            figshareField: 'Number and size of Dataset',
            value: { kind: 'path', path: 'metadata.dataset-size', defaultValue: '' },
          },
          {
            figshareField: 'Author Research Institute',
            value: { kind: 'path', path: 'metadata.research-centres', defaultValue: [] },
          },
        ],
      },
    }) as unknown as FigsharePublishingConfigData;
    const record: RecordModel = {
      redboxOid: 'oid-1',
      harvestId: '',
      metaMetadata: {
        brandId: 'default',
        createdBy: 'admin',
        type: 'dataPublication',
        searchCore: 'default',
        form: 'dataPublication-1.0-review',
        attachmentFields: [],
      },
      metadata: {
        title: 'Dataset title',
        description: 'Dataset description',
        keywords: ['one'],
        forCodes: ['0101'],
        license: 'CC-BY',
        'dataset-size': null,
        'research-centres': null,
      },
      workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
      authorization: {
        view: [],
        edit: [],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
        stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
      },
      dateCreated: '',
      lastSaveDate: '',
      id: '',
    };

    const payload = await buildMetadataPayload(config, record);

    expect(payload.custom_fields).to.deep.equal({
      'Number and size of Dataset': '',
      'Author Research Institute': [],
    });
  });

  describe('Figshare legacy category publishing', function () {
    let config: FigsharePublishingConfigData;
    let client: FigshareClient;
    let catalogue: sinon.SinonStub;

    const categories = [
      { id: 26212, title: 'Engineering', is_selectable: false },
      { id: 26848, title: 'Other engineering', is_selectable: false },
      { id: 26860, title: 'Other engineering not elsewhere classified', is_selectable: true },
    ];

    function record(codes: unknown = []): RecordModel {
      return {
        redboxOid: 'record-1',
        metaMetadata: { brandId: 'brand-1' },
        metadata: { title: 'Dataset', description: 'Description', forCodes: codes, figshare_article_id: '34989604' },
      } as unknown as RecordModel;
    }

    beforeEach(function () {
      config = new FigsharePublishing();
      config.metadata.license.required = false;
      config.categories.mappingTable = [
        { sourceCode: '40', figshareCategoryId: 26212 },
        { sourceCode: '4099', figshareCategoryId: 26848 },
        { sourceCode: '409999', figshareCategoryId: 26860 },
      ];
      catalogue = sinon.stub().resolves(categories);
      client = {
        listAccountCategories: catalogue,
        createArticle: sinon.stub().resolves({ id: 'created' }),
        updateArticle: sinon.stub().resolves({ status: 'draft' }),
      } as unknown as FigshareClient;
    });

    it('submits the selectable child, preserving the article binding', async function () {
      const source = record(['40', '4099', '409999']);
      const article = await syncMetadataPhase(client, config, source, {
        action: 'update',
        articleId: '34989604',
        sameJob: true,
        syncState: { status: 'syncing' },
      });
      assert.deepEqual((client.updateArticle as sinon.SinonStub).firstCall.args[1].categories, [26860]);
      assert.equal((client.updateArticle as sinon.SinonStub).firstCall.args[0], '34989604');
      assert.equal(article.id, '34989604');
      assert.equal(source.metadata.figshare_article_id, '34989604');
      assert.equal((client.createArticle as sinon.SinonStub).callCount, 0);
    });

    for (const allowUnmapped of [false, true]) {
      for (const codes of [['40', '4099'], ['unknown']]) {
        it(`requires selectable targets for ${codes.join(',')} (allowUnmapped=${allowUnmapped})`, async function () {
          config.categories.allowUnmapped = allowUnmapped;
          await assert.rejects(
            buildMetadataPayload(config, record(codes), client),
            (error: unknown) =>
              error instanceof RBValidationError &&
              /Choose at least one selectable category/.test(error.displayErrors[0].detail ?? '')
          );
        });
      }
      it(`retains empty selections without fetching a catalogue (allowUnmapped=${allowUnmapped})`, async function () {
        config.categories.allowUnmapped = allowUnmapped;
        for (const codes of [[], undefined, null, '']) {
          assert.deepEqual((await buildMetadataPayload(config, record(codes), client)).categories, []);
        }
        sinon.assert.notCalled(catalogue);
      });
    }

    it('uses flags rather than source code length and retains mapping-table ordering and duplicates', async function () {
      catalogue.resolves(categories.map(category => ({ ...category, is_selectable: category.id !== 26860 })));
      const payload = await buildMetadataPayload(config, record(['4099', '409999', '40', '4099']), client);
      assert.deepEqual(payload.categories, [26848, 26212, 26848]);
    });

    it('keeps selectable matches alongside unmapped selections under either existing policy', async function () {
      for (const allowUnmapped of [false, true]) {
        config.categories.allowUnmapped = allowUnmapped;
        assert.deepEqual(
          (await buildMetadataPayload(config, record(['unknown', '409999']), client)).categories,
          [26860]
        );
      }
    });

    it('treats missing flags and unlisted IDs as selectable, matching the normalizer default', async function () {
      catalogue.resolves([{ id: 26212, title: 'Engineering' }] satisfies FigshareCategory[]);
      assert.deepEqual((await buildMetadataPayload(config, record(['40', '4099']), client)).categories, [26212, 26848]);
    });

    it('propagates catalogue failures and sends no article mutation', async function () {
      catalogue.rejects(new Error('Category catalogue unavailable'));
      await assert.rejects(
        syncMetadataPhase(client, config, record(['40']), {
          action: 'update',
          articleId: '34989604',
          sameJob: true,
          syncState: { status: 'syncing' },
        }),
        /Category catalogue unavailable/
      );
      assert.equal((client.updateArticle as sinon.SinonStub).callCount, 0);
      assert.equal((client.createArticle as sinon.SinonStub).callCount, 0);
    });

    it('documents the local-preview limitation: without a client, legacy IDs have no selectability metadata', async function () {
      assert.deepEqual(
        (await buildMetadataPayload(config, record(['40', '4099', '409999']))).categories,
        [26212, 26848, 26860]
      );
      sinon.assert.notCalled(catalogue);
    });
  });

  it('maps Figshare categories from URI-based source notations', async function () {
    const config = buildFigsharePublishingConfig({
      metadata: {
        categories: {
          source: { kind: 'path', path: 'metadata.anzsrcFor', defaultValue: [] },
        },
      },
      categories: {
        mappingTable: [
          { sourceCode: '300201', figshareCategoryId: 25508 },
          { sourceCode: '300202', figshareCategoryId: 25509 },
        ],
      },
    }) as unknown as FigsharePublishingConfigData;
    const record: RecordModel = {
      redboxOid: 'oid-1',
      harvestId: '',
      metaMetadata: {
        brandId: 'default',
        createdBy: 'admin',
        type: 'dataPublication',
        searchCore: 'default',
        form: 'dataPublication-1.0-review',
        attachmentFields: [],
      },
      metadata: {
        title: 'Dataset title',
        description: 'Dataset description',
        keywords: ['one'],
        anzsrcFor: [
          {
            notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/300201',
            label: '300201 - Agricultural hydrology',
          },
          {
            notation: 'https://linked.data.gov.au/def/anzsrc-for/2020#300202',
            label: '300202 - Agronomy',
          },
        ],
        license: 'CC-BY',
      },
      workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
      authorization: {
        view: [],
        edit: [],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
        stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
      },
      dateCreated: '',
      lastSaveDate: '',
      id: '',
    };

    const payload = await buildMetadataPayload(config, record);

    expect(payload.categories).to.deep.equal([25508, 25509]);
  });

  /**
   * A `crosswalk` binding selects crosswalk resolution. Resolution itself belongs to
   * FigshareVocabularyService and is stubbed here — what these tests protect is the
   * threading of brand and codes into it, and the fail-closed handling of its result.
   */
  describe('crosswalk category bindings', function () {
    let resolveCrosswalkValues: sinon.SinonStub;

    const crosswalkBinding = {
      kind: 'crosswalk',
      source: { kind: 'path', path: 'metadata.forCodes', defaultValue: [] },
      sourceVocabularyId: 'vocab-1',
      crosswalkId: 'crosswalk-1',
      outputs: 'categoryId',
    };

    beforeEach(function () {
      resolveCrosswalkValues = sinon.stub().resolves({
        values: [25508, 25509],
        normalizedCodes: ['0101', '0102'],
        unresolvedCodes: [],
        historicalTargets: [],
      });
      collaborators.FigshareVocabularyService = { resolveCrosswalkValues };
    });

    afterEach(function () {
      delete collaborators.FigshareVocabularyService;
    });

    function buildRecord(metadata: Record<string, unknown> = {}): RecordModel {
      return {
        redboxOid: 'oid-1',
        harvestId: '',
        metaMetadata: {
          brandId: 'default',
          createdBy: 'admin',
          type: 'dataPublication',
          searchCore: 'default',
          form: 'dataPublication-1.0-review',
          attachmentFields: [],
        },
        metadata: {
          title: 'Dataset title',
          description: 'Dataset description',
          keywords: ['one'],
          forCodes: ['0101', '0102'],
          license: 'CC-BY',
          ...metadata,
        },
        workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
        authorization: {
          view: [],
          edit: [],
          editRoles: [],
          viewRoles: [],
          editPending: [],
          viewPending: [],
          stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
        },
        dateCreated: '',
        lastSaveDate: '',
        id: '',
      };
    }

    it('resolves categories through the crosswalk with the record brand threaded through', async function () {
      const config = buildFigsharePublishingConfig({
        metadata: { categories: { source: crosswalkBinding } },
      }) as unknown as FigsharePublishingConfigData;

      const payload = await buildMetadataPayload(config, buildRecord());

      expect(payload.categories).to.deep.equal([25508, 25509]);
      // 'default' is a brand *name*; BrandingService maps it to its id.
      sinon.assert.calledOnceWithExactly(resolveCrosswalkValues, {
        brandId: 'default-id',
        crosswalkId: 'crosswalk-1',
        sourceVocabularyId: 'vocab-1',
        codes: ['0101', '0102'],
        outputs: 'categoryId',
        selectableOnly: true,
      });
    });

    it('rejects a categories binding that does not output category ids', async function () {
      const config = buildFigsharePublishingConfig({
        metadata: { categories: { source: { ...crosswalkBinding, outputs: 'label' } } },
      }) as unknown as FigsharePublishingConfigData;

      try {
        await buildMetadataPayload(config, buildRecord());
        expect.fail('Expected a validation error');
      } catch (error) {
        expect((error as Error).message).to.match(/must use the 'categoryId' output/);
      }
      sinon.assert.notCalled(resolveCrosswalkValues);
    });

    /** Fail closed: an unusable crosswalk must never fall back to the mapping table. */
    it('fails closed when crosswalk resolution throws', async function () {
      resolveCrosswalkValues.rejects(new Error('The configured Figshare crosswalk has no approved revision'));
      const config = buildFigsharePublishingConfig({
        metadata: { categories: { source: crosswalkBinding } },
        categories: { mappingTable: [{ sourceCode: '0101', figshareCategoryId: 10 }], allowUnmapped: true },
      }) as unknown as FigsharePublishingConfigData;

      try {
        await buildMetadataPayload(config, buildRecord());
        expect.fail('Expected a validation error');
      } catch (error) {
        expect((error as Error).message).to.match(
          /Figshare crosswalk category resolution failed: .*no approved revision/
        );
      }
    });

    it('rejects historical crosswalk targets when unmapped categories are not allowed', async function () {
      resolveCrosswalkValues.resolves({
        values: [25508],
        normalizedCodes: ['0101', '0102'],
        unresolvedCodes: [],
        historicalTargets: [{ code: '0102', categoryId: 99, sourceId: 'src-99' }],
      });
      const config = buildFigsharePublishingConfig({
        metadata: { categories: { source: crosswalkBinding } },
        categories: { allowUnmapped: false },
      }) as unknown as FigsharePublishingConfigData;

      try {
        await buildMetadataPayload(config, buildRecord());
        expect.fail('Expected a validation error');
      } catch (error) {
        expect((error as Error).message).to.match(
          /Figshare crosswalk maps to categories removed upstream: 0102 → src-99 \(99\)/
        );
      }
    });

    it('warns but keeps publishing historical targets when unmapped categories are allowed', async function () {
      resolveCrosswalkValues.resolves({
        values: [25508],
        normalizedCodes: ['0101', '0102'],
        unresolvedCodes: [],
        historicalTargets: [{ code: '0102', categoryId: 99, sourceId: 'src-99' }],
      });
      const config = buildFigsharePublishingConfig({
        metadata: { categories: { source: crosswalkBinding } },
        categories: { allowUnmapped: true },
      }) as unknown as FigsharePublishingConfigData;

      const payload = await buildMetadataPayload(config, buildRecord());

      expect(payload.categories).to.deep.equal([25508]);
      sinon.assert.calledWithMatch(environment.log.warn, /omitted historical category targets: 0102 → src-99/);
    });

    it('reports the shared unmapped-categories error when the crosswalk resolves nothing', async function () {
      resolveCrosswalkValues.resolves({
        values: [],
        normalizedCodes: ['0101', '0102'],
        unresolvedCodes: ['0101', '0102'],
        historicalTargets: [],
      });
      const config = buildFigsharePublishingConfig({
        metadata: { categories: { source: crosswalkBinding } },
        categories: { allowUnmapped: false },
      }) as unknown as FigsharePublishingConfigData;

      try {
        await buildMetadataPayload(config, buildRecord());
        expect.fail('Expected a validation error');
      } catch (error) {
        expect((error as Error).message).to.match(/Choose at least one selectable category/);
      }
    });

    /**
     * The headline new capability: a crosswalk is no longer confined to the categories
     * payload, and `label` output makes it useful for free-text fields.
     */
    it('feeds keywords from a label-output crosswalk', async function () {
      resolveCrosswalkValues.resolves({
        values: ['Agricultural hydrology', 'Agronomy'],
        normalizedCodes: ['0101', '0102'],
        unresolvedCodes: [],
        historicalTargets: [],
      });
      const config = buildFigsharePublishingConfig({
        metadata: {
          keywords: { ...crosswalkBinding, outputs: 'label' },
          categories: { source: { kind: 'path', path: 'metadata.nothing', defaultValue: [] } },
        },
      }) as unknown as FigsharePublishingConfigData;

      const payload = await buildMetadataPayload(config, buildRecord());

      expect(payload.keywords).to.deep.equal(['Agricultural hydrology', 'Agronomy']);
      expect(resolveCrosswalkValues.firstCall.args[0].outputs).to.equal('label');
    });

    /**
     * Author lookup rules evaluate against a contributor object, which carries no
     * brand — proving the binding context rather than the target supplies it.
     */
    it('resolves a crosswalk under an author lookup rule using the record brand', async function () {
      resolveCrosswalkValues.resolves({
        values: ['p.hayman@cqu.edu.au'],
        normalizedCodes: ['staff-1'],
        unresolvedCodes: [],
        historicalTargets: [],
      });
      const config = buildFigsharePublishingConfig({
        authors: {
          lookup: [
            {
              matchBy: 'email',
              value: { ...crosswalkBinding, source: { kind: 'path', path: 'staffId' }, outputs: 'sourceId' },
            },
          ],
        },
        metadata: {
          categories: { source: { kind: 'path', path: 'metadata.nothing', defaultValue: [] } },
        },
      }) as unknown as FigsharePublishingConfigData;
      const record = buildRecord({
        contributor_ci: { name: 'Patricia Hayman', email: 'p.hayman@cqu.edu.au', staffId: 'staff-1' },
      });
      const client = {
        listLicenses: async () => [{ value: 1, name: 'CC-BY' }],
        searchInstitutionAccounts: async () => [],
      } as unknown as FigshareClient;

      await buildMetadataPayload(config, record, client);

      // The contributor supplied the code; only the context could supply the brand.
      sinon.assert.calledWithMatch(resolveCrosswalkValues, {
        brandId: 'default-id',
        codes: ['staff-1'],
        outputs: 'sourceId',
      });
    });
  });

  it('maps multiple related data publications into Figshare related materials', async function () {
    const config = buildFigsharePublishingConfig({
      metadata: {
        relatedResource: {
          title: { kind: 'path', path: 'metadata.related_data', defaultValue: [] },
          doi: { kind: 'path', path: 'metadata.related_data', defaultValue: [] },
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const record: RecordModel = {
      redboxOid: 'oid-1',
      harvestId: '',
      metaMetadata: {
        brandId: 'default',
        createdBy: 'admin',
        type: 'dataPublication',
        searchCore: 'default',
        form: 'dataPublication-1.0-review',
        attachmentFields: [],
      },
      metadata: {
        title: 'Dataset title',
        description: 'Dataset description',
        keywords: ['one'],
        forCodes: ['0101'],
        license: 'CC-BY',
        related_data: [
          {
            related_title: 'Related dataset one',
            related_url: '10.1234/related-one',
            related_notes: 'First related data publication',
          },
          {
            related_title: 'Related dataset two',
            related_url: 'https://example.org/related-two',
            related_notes: 'Second related data publication',
          },
          {
            related_title: 'Missing identifier',
            related_url: '',
          },
        ],
      },
      workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
      authorization: {
        view: [],
        edit: [],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
        stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
      },
      dateCreated: '',
      lastSaveDate: '',
      id: '',
    };

    const payload = await buildMetadataPayload(config, record);

    expect(payload.related_materials).to.deep.equal([
      {
        title: 'Related dataset one',
        identifier: '10.1234/related-one',
        identifier_type: 'DOI',
      },
      {
        title: 'Related dataset two',
        identifier: 'https://example.org/related-two',
        identifier_type: 'URL',
      },
    ]);
  });

  it('maps related data publications when only the identifier binding resolves to repeater objects', async function () {
    const config = buildFigsharePublishingConfig({
      metadata: {
        relatedResource: {
          title: { kind: 'path', path: 'metadata.related_titles', defaultValue: [] },
          doi: { kind: 'path', path: 'metadata.related_data', defaultValue: [] },
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const record: RecordModel = {
      redboxOid: 'oid-1',
      harvestId: '',
      metaMetadata: {
        brandId: 'default',
        createdBy: 'admin',
        type: 'dataPublication',
        searchCore: 'default',
        form: 'dataPublication-1.0-review',
        attachmentFields: [],
      },
      metadata: {
        title: 'Dataset title',
        description: 'Dataset description',
        keywords: ['one'],
        forCodes: ['0101'],
        license: 'CC-BY',
        related_data: [
          {
            related_title: 'Related dataset one',
            related_url: 'https://doi.org/10.1234/related-one',
          },
          {
            related_title: 'Related dataset two',
            related_url: 'https://doi.org/10.1234/related-two',
          },
        ],
      },
      workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
      authorization: {
        view: [],
        edit: [],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
        stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
      },
      dateCreated: '',
      lastSaveDate: '',
      id: '',
    };

    const payload = await buildMetadataPayload(config, record);

    expect(payload.related_materials).to.deep.equal([
      {
        title: 'Related dataset one',
        identifier: 'https://doi.org/10.1234/related-one',
        identifier_type: 'URL',
      },
      {
        title: 'Related dataset two',
        identifier: 'https://doi.org/10.1234/related-two',
        identifier_type: 'URL',
      },
    ]);
  });

  it('does not cross-fill scalar related material title and identifier sources', async function () {
    const config = buildFigsharePublishingConfig({
      metadata: {
        relatedResource: {
          title: { kind: 'path', path: 'metadata.related_titles', defaultValue: [] },
          doi: { kind: 'path', path: 'metadata.related_identifiers', defaultValue: [] },
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const record: RecordModel = {
      redboxOid: 'oid-1',
      harvestId: '',
      metaMetadata: {
        brandId: 'default',
        createdBy: 'admin',
        type: 'dataPublication',
        searchCore: 'default',
        form: 'dataPublication-1.0-review',
        attachmentFields: [],
      },
      metadata: {
        title: 'Dataset title',
        description: 'Dataset description',
        keywords: ['one'],
        forCodes: ['0101'],
        license: 'CC-BY',
        related_titles: ['Title only', '', 'Related dataset'],
        related_identifiers: ['', 'https://doi.org/10.1234/identifier-only', 'https://doi.org/10.1234/related'],
      },
      workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
      authorization: {
        view: [],
        edit: [],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
        stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
      },
      dateCreated: '',
      lastSaveDate: '',
      id: '',
    };

    const payload = await buildMetadataPayload(config, record);

    expect(payload.related_materials).to.deep.equal([
      {
        title: 'Related dataset',
        identifier: 'https://doi.org/10.1234/related',
        identifier_type: 'URL',
      },
    ]);
  });

  it('uses institution account user_id values for resolved Figshare authors', async function () {
    const config = buildFigsharePublishingConfig({
      authors: {
        lookup: [{ matchBy: 'email', value: { kind: 'path', path: 'email' } }],
      },
      metadata: {
        license: {
          source: { kind: 'path', path: 'metadata.license' },
          matchBy: 'valueExact',
          required: true,
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    const record: RecordModel = {
      redboxOid: 'oid-1',
      harvestId: '',
      metaMetadata: {
        brandId: 'default',
        createdBy: 'admin',
        type: 'dataPublication',
        searchCore: 'default',
        form: 'dataPublication-1.0-review',
        attachmentFields: [],
      },
      metadata: {
        title: 'Dataset title',
        description: 'Dataset description',
        keywords: ['one'],
        forCodes: ['0101'],
        license: '1',
        contributor_ci: {
          name: 'Patricia Hayman',
          email: 'p.hayman@cqu.edu.au',
        },
        contributors: [
          {
            name: 'Mark Cottman-Fields',
            email: 'm.cottmanfields@cqu.edu.au',
          },
          {
            name: 'External Author',
            email: 'external@example.org',
          },
        ],
      },
      workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
      authorization: {
        view: [],
        edit: [],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
        stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
      },
      dateCreated: '',
      lastSaveDate: '',
      id: '',
    };
    const searchInstitutionAccounts: FigshareClient['searchInstitutionAccounts'] = async payload => {
      if (payload.email === 'p.hayman@cqu.edu.au') {
        return [
          { id: 1897685, user_id: 2544547, email: 'p.hayman@cqu.edu.au', first_name: 'Patricia', last_name: 'Hayman' },
        ];
      }
      if (payload.email === 'm.cottmanfields@cqu.edu.au') {
        return [
          {
            id: 3015702,
            user_id: 4402702,
            email: 'm.cottmanfields@cqu.edu.au',
            first_name: 'Mark',
            last_name: 'Cottman-Fields',
          },
        ];
      }
      return [];
    };
    const client = {
      createArticle: async () => ({ id: 'unused' }),
      updateArticle: async () => ({ id: 'unused' }),
      getArticle: async () => ({ id: 'unused' }),
      listAccountCategories: async () => [],
      listPublicCategories: async () => [],
      listArticleFiles: async () => [],
      createArticleFile: async () => ({ location: '' }),
      getLocation: async () => ({ id: '', upload_url: '' }),
      uploadFilePart: async () => ({}),
      completeFileUpload: async () => ({ id: '', name: '' }),
      deleteArticleFile: async () => ({}),
      setEmbargo: async () => ({}),
      clearEmbargo: async () => ({}),
      publishArticle: async () => ({}),
      listLicenses: async () => [{ value: 1, name: 'CC-BY' }],
      searchInstitutionAccounts,
    } as unknown as FigshareClient;

    const payload = await buildMetadataPayload(config, record, client);

    expect(payload.authors).to.deep.equal([{ id: 2544547 }, { id: 4402702 }, { name: 'External Author' }]);
  });

  it('extracts created article id from the Figshare Location header', async function () {
    const article = mapCreateArticleResponse<{ id?: string; location?: string }>({
      data: {},
      headers: {
        location: 'https://api.figsh.com/v2/account/articles/123456',
      },
    });

    expect(article.id).to.equal('123456');
    expect(article.location).to.equal('https://api.figsh.com/v2/account/articles/123456');
  });

  it('preserves the requested article id when Figshare update responses omit id', async function () {
    const config = buildFigsharePublishingConfig() as unknown as FigsharePublishingConfigData;
    const record: RecordModel = {
      redboxOid: 'oid-1',
      harvestId: '',
      metaMetadata: {
        brandId: 'default',
        createdBy: 'admin',
        type: 'dataPublication',
        searchCore: 'default',
        form: 'dataPublication-1.0-review',
        attachmentFields: [],
      },
      metadata: {
        title: 'Dataset title',
        description: 'Dataset description',
        keywords: ['one'],
        forCodes: ['0101'],
        license: 'CC-BY',
      },
      workflow: { stage: 'queued', stageLabel: 'Queued For Review' },
      authorization: {
        view: [],
        edit: [],
        editRoles: [],
        viewRoles: [],
        editPending: [],
        viewPending: [],
        stored: { view: [], edit: [], editRoles: [], viewRoles: [], editPending: [], viewPending: [] },
      },
      dateCreated: '',
      lastSaveDate: '',
      id: '',
    };
    const client = {
      createArticle: async () => ({ id: 'unused' }),
      updateArticle: async () => ({ status: 'draft' }) as any,
      getArticle: async () => ({ id: 'unused' }),
      listAccountCategories: async () => [],
      listPublicCategories: async () => [],
      listArticleFiles: async () => [],
      createArticleFile: async () => ({ location: '' }),
      getLocation: async () => ({ id: '', upload_url: '' }),
      uploadFilePart: async () => ({}),
      completeFileUpload: async () => ({ id: '', name: '' }),
      deleteArticleFile: async () => ({}),
      setEmbargo: async () => ({}),
      clearEmbargo: async () => ({}),
      publishArticle: async () => ({}),
      listLicenses: async () => [{ value: 1, name: 'CC-BY' }],
      searchInstitutionAccounts: async () => [],
    } as unknown as FigshareClient;

    const article = await syncMetadataPhase(client, config, record, {
      action: 'update',
      articleId: '11389474',
      sameJob: false,
      syncState: { status: 'syncing' },
    });

    expect(article.id).to.equal('11389474');
    expect(article.status).to.equal('draft');
  });

  it('does not throw from getConfig when the record brand cannot be resolved', function () {
    collaborators.BrandingService.getBrand = sinon.stub().returns(undefined);
    collaborators.BrandingService.getBrandById = sinon.stub().returns(undefined);

    const resolved = service.getConfig({
      metaMetadata: { brandId: 'ghost-brand' },
    } as any);

    // Unknown brands keep the graceful fallback contract: config still resolves via the
    // branding configuration defaults path instead of throwing before the enabled check.
    expect(resolved).to.not.equal(null);
    expect(appConfigByBrandStub.calledWith('ghost-brand')).to.be.true;
    expect((environment.log.warn as sinon.SinonStub).called).to.be.true;
  });

  it('resolves live mode when figshareDev is disabled', function () {
    environment.config.figshareDev = { enabled: false, mode: 'fixture' };
    const resolved = service.getConfig({
      metaMetadata: { brandId: 'default' },
    } as any);

    expect(resolved?.runtime.mode).to.equal('live');
  });

  it('resolves fixture mode from figshareDev in non-production environments', function () {
    environment.config.environment = 'development';
    environment.config.figshareDev = buildFigshareDevConfig({
      fixtures: {
        article: { id: 'fixture-dev' },
      },
    });

    const resolved = service.getConfig({
      metaMetadata: { brandId: 'default' },
    } as any);

    expect(resolved?.runtime.mode).to.equal('fixture');
    expect(resolved?.runtime.fixtures?.article?.id).to.equal('fixture-dev');
  });

  it('ignores figshareDev fixture mode in production', function () {
    environment.config.environment = 'production';
    environment.config.figshareDev = buildFigshareDevConfig();

    const resolved = service.getConfig({
      metaMetadata: { brandId: 'default' },
    } as any);

    expect(resolved?.runtime.mode).to.equal('live');
  });

  it('ignores legacy testing data in stored figsharePublishing config', function () {
    appConfigByBrandStub.callsFake(() => ({
      figsharePublishing: {
        ...buildFigsharePublishingConfig(),
        testing: {
          mode: 'fixture',
          fixtures: {
            article: { id: 'legacy-fixture' },
          },
        },
      },
    }));
    environment.config.figshareDev = { enabled: false, mode: 'live' };

    const resolved = service.getConfig({
      metaMetadata: { brandId: 'default' },
    } as any);

    expect(resolved?.runtime.mode).to.equal('live');
    expect(resolved?.runtime.fixtures).to.equal(undefined);
  });

  it('agenda queue targets figshareservice jobs', function () {
    const publishJob = agendaQueue.jobs['Figshare-PublishAfterUpload-Service'];
    const cleanupJob = agendaQueue.jobs['Figshare-UploadedFilesCleanup-Service'];

    expect(publishJob?.fnName).to.equal('figshareservice.publishAfterUploadFilesJob');
    expect(cleanupJob?.fnName).to.equal('figshareservice.deleteFilesFromRedbox');
  });

  it('uses only article.curationLock when checking curation lock state', function () {
    const config = buildFigsharePublishingConfig({
      article: {
        itemType: 'dataset',
        publishMode: 'manual',
        republishOnMetadataChange: true,
        republishOnAssetChange: true,
        curationLock: {
          enabled: true,
          statusField: 'status',
          targetValue: 'public',
        },
      },
    }) as unknown as FigsharePublishingConfigData;
    expect(isCurationLocked(config, { id: 1, status: 'public' })).to.equal(true);
    expect(isCurationLocked(config, { id: 1, status: 'draft' })).to.equal(false);
  });

  describe('syncAssetsPhase (URL-only repeat sync)', function () {
    const url = 'https://example.org/dataset?version=1';
    const existingLink: FigshareFile = {
      id: 123,
      name: '', // Figshare returns an empty name for linked files.
      download_url: url,
      is_link_only: true,
      status: 'available',
    };

    it('creates once across pre-save, post-save and a subsequent save', async function () {
      const client = buildAssetClient([]);
      const files: FigshareFile[] = [];
      client.listArticleFiles = sinon.stub().callsFake(async () => [...files]);
      const create = sinon.stub().callsFake(async () => {
        if (files.length > 0) throw new Error('Cannot add a linked file to an article that already has file(s).');
        files.push(existingLink);
        return { location: 'https://api.figshare.test/file-123' };
      });
      client.createArticleFile = create;
      client.getLocation = sinon.stub().resolves(existingLink);
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'url', location: url, selected: true }]);

      for (const phase of ['pre', 'post', 'next-save']) {
        const state: FigshareSyncState = { status: 'syncing', correlationId: phase };
        const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, state);
        expect(result.uploadedUrls.map((file: FigshareFile) => file.id)).to.deep.equal([123]);
        expect(result.uploadsComplete).to.equal(true);
        expect(state.partialProgress?.uploadedUrlCount).to.equal(1);
      }
      expect(create.calledOnceWithExactly('article-1', { link: url })).to.equal(true);
      expect((client.deleteArticleFile as sinon.SinonStub).called).to.equal(false);
    });

    it('recovers using the remote link after local sync progress has been lost', async function () {
      const client = buildAssetClient([]);
      client.listArticleFiles = sinon.stub().resolves([existingLink]);
      const record = buildAssetRecord([{ type: 'url', location: url, selected: true }]);
      const result = await syncAssetsPhase(client, buildLiveAssetConfig(), record, { id: 'article-1' }, {});
      expect(result.uploadedUrls).to.deep.equal([existingLink]);
      expect((client.createArticleFile as sinon.SinonStub).called).to.equal(false);
      expect((client.deleteArticleFile as sinon.SinonStub).called).to.equal(false);
    });

    it('creates only one link for duplicate selected URL rows', async function () {
      const client = buildAssetClient([]);
      client.getLocation = sinon.stub().resolves(existingLink);
      const record = buildAssetRecord([
        { type: 'url', location: url, selected: true },
        { type: 'url', location: url, selected: true },
      ]);
      const result = await syncAssetsPhase(client, buildLiveAssetConfig(), record, { id: 'article-1' }, {});
      expect(result.uploadedUrls).to.have.length(1);
      expect((client.createArticleFile as sinon.SinonStub).calledOnce).to.equal(true);
    });

    it('omits ignored URLs from fixture results and progress', async function () {
      const client = buildAssetClient([]);
      const config = {
        ...buildLiveAssetConfig(),
        runtime: { mode: 'fixture' },
      } as any;
      const record = buildAssetRecord([
        { type: 'url', location: url, selected: true, ignore: true },
        { type: 'url', location: 'https://example.org/published', selected: true },
      ]);
      const state: FigshareSyncState = { status: 'syncing' };

      const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, state);

      expect(result.urlCount).to.equal(2);
      expect(result.uploadedUrls.map((file: FigshareFile) => file.download_url)).to.deep.equal([
        'https://example.org/published',
      ]);
      expect(state.partialProgress).to.include({ urlCount: 2, uploadedUrlCount: 1 });
    });

    it('deduplicates exact URLs in fixture results and progress', async function () {
      const client = buildAssetClient([]);
      const config = {
        ...buildLiveAssetConfig(),
        runtime: { mode: 'fixture' },
      } as any;
      const record = buildAssetRecord([
        { type: 'url', location: url, selected: true },
        { type: 'url', location: url, selected: true },
      ]);
      const state: FigshareSyncState = { status: 'syncing' };

      const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, state);

      expect(result.urlCount).to.equal(2);
      expect(result.uploadedUrls.map((file: FigshareFile) => file.download_url)).to.deep.equal([url]);
      expect(state.partialProgress).to.include({ urlCount: 2, uploadedUrlCount: 1 });
    });

    it('does not mistake a changed query for an unchanged link or delete the old link on failure', async function () {
      const client = buildAssetClient([]);
      client.listArticleFiles = sinon.stub().resolves([existingLink]);
      client.createArticleFile = sinon.stub().rejects(new Error('Figshare rejected replacement'));
      const record = buildAssetRecord([
        { type: 'url', location: url.replace('version=1', 'version=2'), selected: true },
      ]);
      let error: unknown;
      try {
        await syncAssetsPhase(client, buildLiveAssetConfig(), record, { id: 'article-1' }, {});
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(RBValidationError);
      expect((client.createArticleFile as sinon.SinonStub).called).to.equal(true);
      expect((client.deleteArticleFile as sinon.SinonStub).called).to.equal(false);
    });

    it('deletes only deselected links and retains the selected existing link', async function () {
      const client = buildAssetClient([]);
      client.listArticleFiles = sinon
        .stub()
        .resolves([existingLink, { ...existingLink, id: 456, download_url: 'https://example.org/removed' }]);
      const record = buildAssetRecord([{ type: 'url', location: url, selected: true }]);
      await syncAssetsPhase(client, buildLiveAssetConfig(), record, { id: 'article-1' }, {});
      expect((client.createArticleFile as sinon.SinonStub).called).to.equal(false);
      expect((client.deleteArticleFile as sinon.SinonStub).calledOnceWithExactly('article-1', '456')).to.equal(true);
    });
  });

  describe('syncAssetsPhase (mixed hosted attachments and URLs)', function () {
    const locations = [
      { type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true },
      { type: 'url', location: 'https://example.org/dataset', selected: true },
    ];

    it('gives hosted attachments precedence and keeps the URL as record metadata', async function () {
      installDatastreamStub(Buffer.from('existing attachment'), 19);
      const client = buildAssetClient([]);
      client.listArticleFiles = sinon
        .stub()
        .resolves([{ id: 'hosted-file-1', name: 'file.txt', size: 19, status: 'available', is_link_only: false }]);
      const record = buildAssetRecord(locations);
      const state: FigshareSyncState = { status: 'syncing' };

      const result = await syncAssetsPhase(client, buildLiveAssetConfig(), record, { id: 'article-1' }, state);

      expect(result.uploadedAttachments.map((file: FigshareFile) => file.id)).to.deep.equal(['hosted-file-1']);
      expect(result.uploadedUrls).to.deep.equal([]);
      expect(result.dataLocations).to.deep.equal(locations);
      expect(state.partialProgress).to.include({
        attachmentCount: 1,
        uploadedAttachmentCount: 1,
        urlCount: 1,
        uploadedUrlCount: 0,
        uploadsComplete: true,
      });
      expect((client.createArticleFile as sinon.SinonStub).called).to.equal(false);
      expect((client.deleteArticleFile as sinon.SinonStub).called).to.equal(false);
    });

    it('uses the same attachment precedence in fixture mode', async function () {
      const client = buildAssetClient([]);
      const config = {
        ...buildLiveAssetConfig(),
        runtime: { mode: 'fixture' },
      } as any;
      const record = buildAssetRecord(locations);
      const state: FigshareSyncState = { status: 'syncing' };

      const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, state);

      expect(result.uploadedAttachments).to.have.length(1);
      expect(result.uploadedUrls).to.deep.equal([]);
      expect(result.dataLocations).to.deep.equal(locations);
      expect(state.partialProgress).to.include({ urlCount: 1, uploadedUrlCount: 0 });
    });

    it('still creates a linked file when hosted-file publishing is disabled', async function () {
      const client = buildAssetClient([]);
      client.getLocation = sinon.stub().resolves({
        id: 'linked-file-1',
        name: '',
        status: 'available',
        download_url: 'https://example.org/dataset',
        is_link_only: true,
      });
      const config = buildLiveAssetConfig();
      config.assets.enableHostedFiles = false;
      const record = buildAssetRecord(locations);

      const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, {});

      expect(result.uploadedAttachments).to.deep.equal([]);
      expect(result.uploadedUrls.map((file: FigshareFile) => file.id)).to.deep.equal(['linked-file-1']);
      expect(
        (client.createArticleFile as sinon.SinonStub).calledOnceWithExactly('article-1', {
          link: 'https://example.org/dataset',
        })
      ).to.equal(true);
    });
  });

  describe('syncAssetsPhase (live upload)', function () {
    // Staging keys carry a per-attempt random UUID segment, e.g.
    // `figshare/article-1-oid-1-file-1-<uuid>/file.txt`.
    const STAGING_KEY_PATTERN = /^figshare\/article-1-oid-1-file-1-[0-9a-f-]{36}\/file\.txt$/;

    it('stages attachments through StorageManager and uploads ordered Figshare parts', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      const getDatastreamStub = installDatastreamStub(payload, payload.length);
      const uploadedParts: Buffer[] = [];
      const client = buildAssetClient(
        [
          { partNo: 1, startOffset: 0, endOffset: 3 },
          { partNo: 2, startOffset: 4, endOffset: 7 },
        ],
        uploadedParts
      );
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);
      const syncState: any = { status: 'syncing' };

      const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, syncState);

      const stagingKey = fakeDisk.calls.put[0].key;
      expect(stagingKey).to.match(STAGING_KEY_PATTERN);
      expect(collaborators.StorageManagerService.disk.calledWith('figshare-staging')).to.equal(true);
      expect(getDatastreamStub.calledWith('oid-1', 'file-1')).to.equal(true);
      expect(fakeDisk.calls.put).to.deep.equal([{ key: stagingKey, options: { contentLength: payload.length } }]);
      expect((client.createArticleFile as sinon.SinonStub).firstCall.args[1]).to.deep.equal({
        name: 'file.txt',
        size: payload.length,
      });
      expect((client.uploadFilePart as sinon.SinonStub).getCall(0).args[1]).to.equal(1);
      expect((client.uploadFilePart as sinon.SinonStub).getCall(1).args[1]).to.equal(2);
      expect(uploadedParts.map(part => part.toString())).to.deep.equal(['abcd', 'efgh']);
      expect((client.completeFileUpload as sinon.SinonStub).calledWith('article-1', 'figshare-file-1', {})).to.equal(
        true
      );
      expect(fakeDisk.calls.deleted).to.deep.equal([stagingKey]);
      expect(fakeDisk.store.has(stagingKey)).to.equal(false);
      expect(result.uploadedAttachments).to.have.lengthOf(1);
      expect(syncState.partialProgress?.uploadedAttachmentCountThisRun).to.equal(1);
    });

    it('sanitizes the internal staging filename without changing the Figshare filename', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      installDatastreamStub(payload, payload.length);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'rdmp (2).pdf', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      const stagingKey = fakeDisk.calls.put[0].key;
      expect(stagingKey).to.match(/^figshare\/article-1-oid-1-file-1-[0-9a-f-]{36}\/rdmp-2\.pdf$/);
      expect((client.createArticleFile as sinon.SinonStub).firstCall.args[1]).to.deep.equal({
        name: 'rdmp (2).pdf',
        size: payload.length,
      });
      expect(fakeDisk.calls.deleted).to.deep.equal([stagingKey]);
    });

    it('promotes local datastreams even when Figshare already has a same-named file', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const getDatastreamStub = installDatastreamStub(Buffer.from('abcdefgh'), 8);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      (client.listArticleFiles as sinon.SinonStub).resolves([
        {
          id: 'existing-figshare-file',
          article_id: 'article-1',
          name: 'file.txt',
          status: 'available',
          size: 8,
        },
      ]);
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);
      const syncState: any = { status: 'syncing' };

      const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, syncState);

      expect(getDatastreamStub.calledOnceWithExactly('oid-1', 'file-1')).to.equal(true);
      expect((client.createArticleFile as sinon.SinonStub).called).to.equal(false);
      expect(fakeDisk.calls.put).to.deep.equal([]);
      expect(result.uploadedAttachments).to.have.lengthOf(1);
      expect(result.uploadedAttachments[0].id).to.equal('existing-figshare-file');
      expect(syncState.partialProgress?.uploadedAttachmentCountThisRun).to.equal(0);
      expect(syncState.partialProgress?.uploadedAttachmentCount).to.equal(1);
    });

    it('removes the temporary destroy error handler when an ensured datastream emits finish', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const readstream = new Readable({
        read() {
          /* intentionally empty */
        },
        emitClose: false,
      });
      environment.config.record = { datastreamService: 'datastreamservice' };
      environment.collaborators.datastreamservice = {
        getDatastream: sinon.stub().resolves({ readstream, size: 8 }),
      };
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      (client.listArticleFiles as sinon.SinonStub).resolves([
        {
          id: 'existing-figshare-file',
          article_id: 'article-1',
          name: 'file.txt',
          status: 'available',
          size: 8,
        },
      ]);
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });
      expect(readstream.listenerCount('error')).to.equal(1);

      readstream.emit('finish');

      expect(readstream.listenerCount('error')).to.equal(0);
      expect(readstream.listenerCount('finish')).to.equal(0);
      expect(readstream.listenerCount('close')).to.equal(0);
    });

    it('streams Figshare part content without buffering each full part before upload', async function () {
      const fakeDisk = makeFakeDisk();
      let stagedSourceReads = 0;
      fakeDisk.disk.getStream = async (key: string) => {
        const buffer = fakeDisk.store.get(key);
        if (buffer == null) {
          throw new Error(`Missing fake disk key ${key}`);
        }
        const stagedBuffer = buffer;

        async function* chunks() {
          for (let offset = 0; offset < stagedBuffer.length; offset += 2) {
            stagedSourceReads += 1;
            yield stagedBuffer.subarray(offset, offset + 2);
          }
        }

        return Readable.from(chunks());
      };
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      installDatastreamStub(payload, payload.length);
      const uploadedParts: Buffer[] = [];
      const readsAtUploadStart: number[] = [];
      const client = buildAssetClient(
        [
          { partNo: 1, startOffset: 0, endOffset: 3 },
          { partNo: 2, startOffset: 4, endOffset: 7 },
        ],
        uploadedParts
      );
      (client.uploadFilePart as sinon.SinonStub).callsFake(
        async (_uploadUrl: string, _partNo: number, stream: Readable) => {
          readsAtUploadStart.push(stagedSourceReads);
          uploadedParts.push(await streamToBuffer(stream));
          return {};
        }
      );
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      expect(readsAtUploadStart[0]).to.equal(0);
      expect(uploadedParts.map(part => part.toString())).to.deep.equal(['abcd', 'efgh']);
    });

    it('retains the staged object after success when retainForRetry is configured', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      installDatastreamStub(payload, payload.length);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      const config = buildLiveAssetConfig({ staging: { cleanupPolicy: 'retainForRetry' } });
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      const stagingKey = fakeDisk.calls.put[0].key;
      expect(stagingKey).to.match(STAGING_KEY_PATTERN);
      expect(fakeDisk.calls.deleted).to.deep.equal([]);
      expect(fakeDisk.store.get(stagingKey)?.toString()).to.equal('abcdefgh');
    });

    it('deletes the staged object when a part upload fails regardless of cleanup policy', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      installDatastreamStub(payload, payload.length);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      (client.uploadFilePart as sinon.SinonStub).rejects(new Error('part upload failed'));
      const config = buildLiveAssetConfig({ staging: { cleanupPolicy: 'retainForRetry' } });
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      let error: Error | undefined;
      try {
        await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });
      } catch (err) {
        error = err as Error;
      }

      const stagingKey = fakeDisk.calls.put[0].key;
      expect(stagingKey).to.match(STAGING_KEY_PATTERN);
      expect(error?.message).to.equal('part upload failed');
      expect(fakeDisk.calls.deleted).to.deep.equal([stagingKey]);
      expect(fakeDisk.store.has(stagingKey)).to.equal(false);
    });

    it('uses metadata size when the source size is unknown', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      installDatastreamStub(payload);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      expect(fakeDisk.calls.put[0].options).to.deep.equal({});
      expect((client.createArticleFile as sinon.SinonStub).firstCall.args[1]).to.deep.equal({
        name: 'file.txt',
        size: payload.length,
      });
    });

    it('preserves uneven part boundaries and reports truncated staged objects', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefghij');
      installDatastreamStub(payload, payload.length);
      const uploadedParts: Buffer[] = [];
      const client = buildAssetClient(
        [
          { partNo: 1, startOffset: 0, endOffset: 6 },
          { partNo: 2, startOffset: 7, endOffset: 9 },
        ],
        uploadedParts
      );
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      expect(Buffer.concat(uploadedParts).equals(payload)).to.equal(true);
      expect(uploadedParts.map(part => part.toString())).to.deep.equal(['abcdefg', 'hij']);

      const truncatedDisk = makeFakeDisk();
      truncatedDisk.disk.getStream = async () => Readable.from([Buffer.from('abc')]);
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(truncatedDisk.disk),
        stagingDisk: sinon.stub().returns(truncatedDisk.disk),
      };
      installDatastreamStub(payload, payload.length);
      const truncatedClient = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);

      let error: Error | undefined;
      try {
        await syncAssetsPhase(truncatedClient, config, record, { id: 'article-1' }, { status: 'syncing' });
      } catch (err) {
        error = err as Error;
      }

      expect(error).to.be.instanceOf(RBValidationError);
      expect(error?.message).to.contain('Staged object truncated');
    });

    it('falls back to the configured staging disk when no Figshare disk is named', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      installDatastreamStub(payload, payload.length);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      const config = buildLiveAssetConfig({ staging: { disk: '' } });
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      expect(collaborators.StorageManagerService.disk.called).to.equal(false);
      expect(collaborators.StorageManagerService.stagingDisk.calledOnce).to.equal(true);
    });

    it('falls back to the configured staging disk when the built-in Figshare disk is not registered', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().throws(new Error("disk 'figshare-staging' is not registered")),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      const payload = Buffer.from('abcdefgh');
      installDatastreamStub(payload, payload.length);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      const config = buildLiveAssetConfig();
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      expect(collaborators.StorageManagerService.disk.calledWith('figshare-staging')).to.equal(true);
      expect(collaborators.StorageManagerService.stagingDisk.calledOnce).to.equal(true);
      expect(fakeDisk.calls.put).to.have.lengthOf(1);
      expect((environment.log.warn as sinon.SinonStub).called).to.equal(true);
    });

    it('fails fast when a custom Figshare staging disk is not registered', async function () {
      const fakeDisk = makeFakeDisk();
      const diskError = new Error("disk 'custom-figshare-staging' is not registered");
      collaborators.StorageManagerService = {
        disk: sinon.stub().throws(diskError),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      installDatastreamStub(Buffer.from('abcdefgh'), 8);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      const config = buildLiveAssetConfig({ staging: { disk: 'custom-figshare-staging' } });
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      let error: Error | undefined;
      try {
        await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });
      } catch (err) {
        error = err as Error;
      }

      expect(error).to.equal(diskError);
      expect(collaborators.StorageManagerService.disk.calledWith('custom-figshare-staging')).to.equal(true);
      expect(collaborators.StorageManagerService.stagingDisk.called).to.equal(false);
      expect(fakeDisk.calls.put).to.deep.equal([]);
      expect((environment.log.warn as sinon.SinonStub).called).to.equal(false);
    });

    it('does not touch StorageManager in fixture mode', async function () {
      const fakeDisk = makeFakeDisk();
      collaborators.StorageManagerService = {
        disk: sinon.stub().returns(fakeDisk.disk),
        stagingDisk: sinon.stub().returns(fakeDisk.disk),
      };
      installDatastreamStub(Buffer.from('abcdefgh'), 8);
      const client = buildAssetClient([{ partNo: 1, startOffset: 0, endOffset: 7 }]);
      const config = {
        ...buildLiveAssetConfig(),
        runtime: { mode: 'fixture' },
        article: {
          ...buildLiveAssetConfig().article,
          publishMode: 'afterUploadsComplete',
        },
      } as any;
      const record = buildAssetRecord([{ type: 'attachment', fileId: 'file-1', name: 'file.txt', selected: true }]);

      const result = await syncAssetsPhase(client, config, record, { id: 'article-1' }, { status: 'syncing' });

      expect(collaborators.StorageManagerService.disk.called).to.equal(false);
      expect(collaborators.StorageManagerService.stagingDisk.called).to.equal(false);
      expect(environment.collaborators.datastreamservice.getDatastream.called).to.equal(false);
      expect(result.uploadedAttachments[0].id).to.equal('fixture-attachment-1');
    });
  });

  it('figsharePublishing defaults include queue and transition job fields', function () {
    const config = new FigsharePublishing();
    expect(config.queue.publishAfterUploadDelay).to.equal('in 2 minutes');
    expect(config.queue.uploadedFilesCleanupDelay).to.equal('in 5 minutes');
    expect(config.record.allFilesUploadedPath).to.equal('');
    expect(config.assets.staging.disk).to.equal('figshare-staging');
    expect(config.assets.staging.keyPrefix).to.equal('figshare/');
    expect(config.embargo.accessRights.embargoType).to.deep.equal({
      kind: 'path',
      path: 'metadata.embargoType',
      defaultValue: 'article',
    });
    expect(config.workflow.transitionJob.enabled).to.equal(false);
    expect(config.workflow.transitionJob.namedQuery).to.equal('');

    const schema = FIGSHARE_PUBLISHING_SCHEMA as Record<string, any>;
    expect(schema.properties.queue.properties.publishAfterUploadDelay.default).to.equal('in 2 minutes');
    expect(schema.properties.assets.properties.staging.properties.disk.default).to.equal('figshare-staging');
    expect(schema.properties.assets.properties.staging.properties.keyPrefix.default).to.equal('figshare/');
    expect(
      schema.properties.embargo.properties.accessRights.properties.embargoType.properties.kind.enum
    ).to.include.members(['path', 'handlebars', 'jsonata']);
    expect(schema.properties.workflow.properties.transitionJob.properties.username.default).to.equal('');
    expect(schema.properties.testing).to.equal(undefined);
  });
});

describe('Figshare record field helpers', function () {
  it('should get and set normal nested record fields', function () {
    const record: Record<string, unknown> = { metadata: { title: 'Initial' } };

    expect(getRecordField(record as any, 'metadata.title')).to.equal('Initial');
    setRecordField(record as any, 'metadata.description.text', 'Description');

    expect(getRecordField(record as any, 'metadata.description.text')).to.equal('Description');
  });

  it('should reject empty path segments when writing and return undefined when reading', function () {
    const record: Record<string, unknown> = {};

    expect(getRecordField(record as any, 'metadata..title')).to.equal(undefined);
    expect(() => setRecordField(record as any, 'metadata..title', 'Title')).to.throw('Invalid record field path');
  });

  it('should reject prototype-polluting path segments', function () {
    const record: Record<string, unknown> = {};

    expect(getRecordField(record as any, '__proto__.polluted')).to.equal(undefined);
    expect(() => setRecordField(record as any, '__proto__.polluted', true)).to.throw('Invalid record field path');
    expect(() => setRecordField(record as any, 'constructor.prototype.polluted', true)).to.throw(
      'Invalid record field path'
    );
    expect(() => setRecordField(record as any, 'metadata.prototype.polluted', true)).to.throw(
      'Invalid record field path'
    );
    expect(({} as Record<string, unknown>).polluted).to.equal(undefined);
  });
});
