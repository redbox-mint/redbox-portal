import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Db, MongoClient as MongoClientType } from 'mongodb';
import type {FigshareSyncRepository} from '../../src/persistence/figshare/FigshareSyncRepository';
import { conflictMessage } from '../../src/persistence/figshare/bindings';
import * as persistence from '../../src/persistence/runtime';
import { prepareSelectedPersistenceIndexes } from '../../src/persistence/maintenance';
import { agendaDatabase, prepareAgendaIndexes } from '../../src/queues/indexes';
import type { Agenda } from 'agenda';
import { of } from 'rxjs';
import { articleReferenceLookup } from '../fixtures/figshare-admin.fixtures';
import { initializeOwnedFigsharePersistence } from '../../src/persistence/figshare/runtime';
import { MongoFigshareAdminPreviewStore } from '../../src/services/figshare-v2/admin-preview-store';
import type { FigshareSyncModel, FigshareSourceIntent } from '../../src/model/storage/FigshareSyncModel';
import type { FigsharePublishingConfigData } from '../../src/configmodels/FigsharePublishing';

const requireTest = createRequire(__filename);
const { fc, budget }: typeof import('./figshare-v2/properties') = requireTest('./figshare-v2/properties');
const { createDomainFixture } = requireTest('./testHelper');
const { MongoClient, Long, Int32, Double, Decimal128 } = requireTest('mongodb');
const { FigshareLeaseLost } = requireTest('../../src/services/figshare-v2/sync-store');
const { FigsharePublishing } = requireTest('../../src/configmodels/FigsharePublishing');
const collaborators: any = {};
let runFigshareWorker: any, importRecordIntent: any, dispatchFigshare: any, figshareAdmin: any;
const { mapCreateArticleResponse, makeLiveClient } = requireTest('../../src/services/figshare-v2/http');
const { resolveCreationOwner } = requireTest('../../src/services/figshare-v2/identity');
const { figshareExecution, workerClient } = requireTest('../../src/services/figshare-v2/execution');
const { FigshareSourceIntents } = requireTest('../../src/records/FigshareSourceIntents');
const { legacyDelayMs } = requireTest('../../src/queries/FigshareStatus');
let sourceIntents = new FigshareSourceIntents({ config: () => undefined, log: createDomainFixture().log });
const currentExecutionEligible = (...args: unknown[]) => sourceIntents.currentExecutionEligible(...args);
const prepareSourceIntent = (...args: unknown[]) => sourceIntents.prepareSourceIntent(...args);
const { scheduleFigshareDelivery } = requireTest('../../src/services/figshare-v2/queue');

const intent = (generation = 1): FigshareSourceIntent => ({ generation, pending: true, readiness: 'ready', saveToken: `save-${generation}`,
  requestedAt: new Date().toISOString(), requestedBy: 'researcher', intents: [{ kind: 'sync', policyId: 'onUpdate.pre.validateFigshareRecord', condition: '<%= record.workflow.stage === "queued" %>' }] });

describe('Figshare queued contracts', () => {
  it('preserves legacy relative delays and requires explicit settings for ambiguous phrases', () => {
    assert.equal(legacyDelayMs('in 2 minutes'), 120000);
    assert.equal(legacyDelayMs('in 3 days'), 259200000);
    assert.throws(() => legacyDelayMs('sometime tomorrow'), /configure processing/);
  });
  it('uses current configured eligibility and does not retain a removed source policy', () => {
    const policies = intent().intents;
    const record = { workflow: { stage: 'queued' } };
    const hook = { function: 'validateFigshareRecord', options: { executionCondition: '<%= record.workflow.stage === "queued" %>' } };
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [hook] } } }, policies, 'oid', record), true);
    hook.options.executionCondition = '<%= false %>';
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [hook] } } }, policies, 'oid', record), false);
    assert.equal(currentExecutionEligible({ hooks: {} }, policies, 'oid', record), false);
  });
  it('keeps default hook policy IDs stable when other hooks are reordered, and honours earlier positional IDs', () => {
    const validate = { function: 'figshare.validateFigshareRecord', options: { executionCondition: '<%= record.workflow.stage === "queued" %>' } };
    const other = { function: 'email.sendNotification' };
    const record = { workflow: { stage: 'queued' } };
    const policies = intent().intents;
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [validate] } } }, policies, 'oid', record), true);
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [other, validate] } } }, policies, 'oid', record), true);
    // Work queued under the earlier position-based default still resolves.
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [validate] } } }, [{ ...policies[0], policyId: 'onUpdate.pre.0' }], 'oid', record), true);
  });
  it('numbers a repeated hook function and warns once that it needs explicit policy IDs', () => {
    const hook = (stage: string) => ({ function: 'validateFigshareRecord', options: { executionCondition: `<%= record.workflow.stage === "${stage}" %>` } });
    const recordType = { hooks: { onTransitionWorkflow: { post: [hook('queued'), hook('published')] } } };
    const policy = (policyId: string) => [{ kind: 'sync' as const, policyId, condition: '' }];
    const warnings: string[] = [];
    const previous = sourceIntents;
    sourceIntents = new FigshareSourceIntents({ config: () => null, log: { warn: (message: string) => warnings.push(message) } });
    try {
      assert.equal(currentExecutionEligible(recordType, policy('onTransitionWorkflow.post.validateFigshareRecord'), 'oid', { workflow: { stage: 'queued' } }), true);
      assert.equal(currentExecutionEligible(recordType, policy('onTransitionWorkflow.post.validateFigshareRecord.1'), 'oid', { workflow: { stage: 'queued' } }), false);
      assert.equal(currentExecutionEligible(recordType, policy('onTransitionWorkflow.post.validateFigshareRecord.1'), 'oid', { workflow: { stage: 'published' } }), true);
    } finally { sourceIntents = previous; }
    assert.equal(warnings.length, 1); assert.match(warnings[0], /policyId/);
  });
  it('parses every supported create response identity without relying on the title', () => {
    for (const response of [{ data: { id: 51 } }, { data: { entity_id: 51 } }, { data: { location: 'https://api.figshare.com/v2/account/articles/51' } }, { headers: { location: 'https://api.figshare.com/v2/account/articles/51' } }]) {
      assert.equal(String(mapCreateArticleResponse(response).id), '51');
    }
  });
  it('generates account and author identities and rejects duplicate investigator matches', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 9999 }), fc.boolean(), async (accountId, duplicate) => {
      const config = new FigsharePublishing(); config.impersonation.enabled = true;
      const account = { id: accountId, user_id: accountId + 10000, institution_user_id: 'ci' };
      const client = { searchInstitutionAccounts: async () => duplicate ? [account, { ...account, id: accountId + 1 }] : [account] };
      const owner = resolveCreationOwner(client, config, { metadata: { contributor_ci: { dc_identifier: 'ci' } } }, '1');
      if (duplicate) await assert.rejects(owner, /exactly one/);
      else assert.equal(await owner, String(accountId));
    }), budget());
  });
  it('uses the institutional account ID, never the different author user_id', async () => {
    const config = new FigsharePublishing(); config.impersonation.enabled = true;
    const client = { searchInstitutionAccounts: async () => [{ id: 101, user_id: 909, institution_user_id: 'ci-1', email: 'ci@example.org' }] };
    assert.equal(await resolveCreationOwner(client, config, { metadata: { contributor_ci: { dc_identifier: 'ci-1', email: 'ci@example.org' } } }, '1'), '101');
    await assert.rejects(resolveCreationOwner(client, config, { metadata: { contributor_ci: { dc_identifier: 'wrong', email: 'ci@example.org' } } }, '1'), /exactly one/);
    await assert.rejects(resolveCreationOwner(client, config, { metadata: { contributor_ci: { dc_identifier: 'ci-1', email: 'other@example.org' } } }, '1'), /Conflicting/);
    config.impersonation.allowEmailFallback = true;
    assert.equal(await resolveCreationOwner(client, config, { metadata: { contributor_ci: { email: 'ci@example.org' } } }, '1'), '101');
  });
});

if (process.env.CI === 'true' && !process.env.FIGSHARE_TEST_MONGO_URI) {
  throw new Error('CI requires FIGSHARE_TEST_MONGO_URI; durable Figshare tests must not be skipped');
}
const mongoDescribe = process.env.FIGSHARE_TEST_MONGO_URI ? describe : describe.skip;
mongoDescribe('Figshare durable worker against Mongo and controlled HTTP', function () {
  this.timeout(20000);
  let connection: MongoClientType;
  let db: Db;
  let store:FigshareSyncRepository;
  function present<T>(value: T | undefined | null): T {
    assert.ok(value != null);
    return value;
  }
  async function requiredState(oid: string) { const state = await store.get(oid); assert.ok(state); return state; }
  let owner: import('../../src/persistence/owner').PersistenceOwner | undefined;
  let server: Server;
  let config: FigsharePublishingConfigData & Required<Pick<FigsharePublishingConfigData, 'impersonation'>>;
  let service: ReturnType<typeof import('../../src/integrations/figshare/provider').createFigshareProvider>['service'];
  let web: ReturnType<typeof import('../../src/integrations/figshare/provider').createFigshareProvider>['webAdministration'];
  let readStatus: ReturnType<typeof import('../../src/queries/FigshareStatus').createFigshareStatusReader>;
  async function figshareLiveSummary(oid: string, record: Record<string, unknown> | null) {
    assert.ok(record);
    const summary = await readStatus(oid, record);
    assert.ok(summary?.outcome);
    return { ...summary, outcome: summary.outcome };
  }
  let articles: Array<Record<string, unknown>>;
  let requests: Array<{ method: string; path: string; body: Record<string, unknown>; query: URLSearchParams; authorization?: string }>;
  let createMode: 'normal' | 'drop' | 'uncommitted' | 'late';
  let finishCreate: (() => void) | undefined;
  let createFailure: number | undefined;
  let dropPublish: boolean;
  let revealPublication: (() => void) | undefined;
  let publishFailure: number | undefined;
  let metadataFailure: boolean;
  let delayMetadata: boolean;
  let beforeMetadata: (() => Promise<void>) | undefined;
  let deliverMetadata: (() => void) | undefined;
  let failureDetails: Record<string, any>;
  let articleReadFailure: number | undefined;
  let published = false;
  let hideArticles = false;
  let traceStarts = 0;
  let traceFailures = 0;
  let traceCompletions = 0;
  let mutateOnUpdate: (() => Promise<void>) | undefined;
  function setCollaborators(values: Record<string, unknown>) {
    Object.assign(collaborators, values);
  }
  async function seed(generation = 1) {
    const record = { redboxOid: 'record-1', recordVersion: generation, metadata: { title: `title-${generation}`, description: 'test', dataLocations: [] },
      metaMetadata: { brandId: 'brand-1', type: 'dataPublication' }, workflow: { stage: 'queued' }, authorization: {}, figshareSyncIntent: intent(generation) };
    await db.collection('records').replaceOne({ redboxOid: record.redboxOid }, record, { upsert: true });
    return record;
  }
  const job = { attrs: { data: { oid: 'record-1', brandId: 'brand-1' } } };
  async function run() { await runFigshareWorker(service, job, store); }
  const queuesInUse = new Set<import('../../src/queues/AgendaQueue').AgendaQueue>();
  function createQueue() {
    assert.ok(owner);
    const queue = new AgendaQueue({ owner, config: { jobs: [] }, log: collaborators.environment.log, handler: () => undefined });
    queuesInUse.add(queue);
    return queue;
  }
  const { AgendaQueue } = requireTest('../../src/queues/AgendaQueue');
  const queueOptions = { collection: 'agendaJobs' };
  let queuePreparation: Promise<void> | undefined;
  async function prepareQueue() {
    assert.ok(owner);
    assert.ok(![...queuesInUse].some(queue => Reflect.get(queue, 'queueInitialized')));
    await prepareAgendaIndexes(owner, queueOptions, 'ensure');
  }
  async function useMongoQueue(queue = createQueue()): Promise<Agenda> {
    // Concurrent initializers share maintenance after fixture seeding and before any backend opens.
    await (queuePreparation ??= prepareQueue());
    return openMongoQueue(queue);
  }
  async function openMongoQueue(queue: ReturnType<typeof createQueue>): Promise<Agenda> {
    assert.ok(owner);
    const queueDb = await agendaDatabase(owner, queueOptions);
    assert.equal(queueDb.databaseName, db.databaseName);
    const agenda: Agenda = await Reflect.get(queue, 'createAgendaForBackend').call(queue, 'mongodb', queueOptions, queueDb);
    await agenda.ready;
    // Activate before attaching the manually driven backend. Only pendingDelivery claims jobs.
    Reflect.set(queue, 'queueInitialized', true);
    await queue.activate();
    Reflect.set(queue, 'agendas', { mongodb: agenda });
    Reflect.set(queue, 'jobBackendByName', new Map([['Figshare-SyncRecord', 'mongodb']]));
    setCollaborators({ AgendaQueueService: queue });
    agenda.define('Figshare-SyncRecord', delivery => runFigshareWorker(service, delivery, store));
    return agenda;
  }
  async function pendingDelivery(agenda: Agenda, oid = 'record-1') {
    const document = await db.collection('agendaJobs').findOne({ name: 'Figshare-SyncRecord', 'data.oid': oid, nextRunAt: { $type: 'date' } });
    assert.ok(document);
    const { Job, toJobId } = await import('agenda');
    // Acquire through the queue so state saves carry the actual delivery owner.
    const claim = await agenda.db.lockJob({
      name: 'Figshare-SyncRecord', type: 'normal', _id: toJobId(document._id.toHexString()),
      data: document.data, nextRunAt: document.nextRunAt, priority: document.priority,
    }, undefined);
    assert.ok(claim);
    return new Job(agenda, claim);
  }
  before(async () => {
    connection = new MongoClient(process.env.FIGSHARE_TEST_MONGO_URI!); await connection.connect();
    db = connection.db(`figshare_queued_test_${process.pid}`);
    server = createServer(async (req, res) => {
      const url = new URL(req.url!, 'http://localhost');
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = chunks.length && String(req.headers['content-type']).includes('application/json') ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      requests.push({ method: req.method!, path: url.pathname, body, query: url.searchParams, authorization: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json');
      const send = (value: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
      if (url.pathname.startsWith('/upload/')) return send({});
      if (url.pathname === '/account') return send({ id: 1, user_id: 999 });
      if (url.pathname === '/account/institution/accounts/search') return send([{ id: 101, user_id: 909, institution_user_id: 'ci-1', email: 'ci@example.org' }]);
      if (url.pathname === '/account/licenses') return send([]);
      if (url.pathname === '/account/articles' && req.method === 'POST') {
        const article = { ...body, id: articles.length + 51, account_id: body.impersonate ?? 1, files: [], version: 1, is_public: false };
        if (createMode === 'late') finishCreate = () => articles.push(article);
        else if (createMode !== 'uncommitted') articles.push(article);
        if (createMode !== 'normal') return res.destroy();
        return createFailure ? send({ message: 'controlled hidden creation' }, createFailure) : send({ entity_id: article.id }, 201);
      }
      if (url.pathname === '/account/articles') return send(url.searchParams.get('page') === '1' && !hideArticles ? articles : []);
      const id = Number(/\/articles\/(\d+)/.exec(url.pathname)?.[1]);
      const article = articles.find(a => a.id === id);
      if (!article) return send({}, 404);
      if (req.method === 'GET' && url.pathname === `/account/articles/${id}` && articleReadFailure) return send({ message: 'controlled article read failure' }, articleReadFailure);
      if (/\/files\/\d+$/.test(url.pathname)) return send((article.files as Array<Record<string, unknown>>).find(f => String(f.id) === url.pathname.split('/').pop()) ?? {});
      if (url.pathname.endsWith('/files') && req.method === 'POST') {
        const files = article.files as Array<Record<string, unknown>>;
        const file = { id: files.length + 100, is_link_only: true, download_url: body.link };
        files.push(file);
        return send({ entity_id: file.id }, 201);
      }
      if (url.pathname.endsWith('/files')) return send(article.files);
      if (url.pathname.endsWith('/publish')) {
        if (dropPublish) {
          // Figshare accepts the request but the private read still shows the previous version.
          const version = Number(article.version) + 1;
          revealPublication = () => Object.assign(article, { is_public: true, published_date: '2026-01-01', version });
          return res.destroy();
        }
        if (publishFailure) return send({ code: 'BadRequest', message: 'Missing mandatory value: Central Queensland University ROR' }, publishFailure);
        article.is_public = published; if (published) { article.published_date = '2026-01-01'; article.version = Number(article.version) + 1; } return send({});
      }
      if (req.method === 'PUT') {
        if (beforeMetadata) {
          const before = beforeMetadata;
          beforeMetadata = undefined;
          await before();
        }
        if (delayMetadata) {
          deliverMetadata = () => Object.assign(article, body);
          return res.destroy();
        }
        if (metadataFailure) return send({ code: 'EntityNotFound', message: 'Entity not found: Not allowed to set category Other engineering in article.' }, 404);
        Object.assign(article, body); if (mutateOnUpdate) { const callback = mutateOnUpdate; mutateOnUpdate = undefined; await callback(); } return send({}); }
      return send(article);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });
  beforeEach(async () => {
    await db.dropDatabase();
    queuePreparation = undefined;
    {
      const uri=new URL(process.env.FIGSHARE_TEST_MONGO_URI!);uri.pathname='/'+db.databaseName;
      owner = createDomainFixture();
      Object.assign(owner!.config, { datastores: { mongodb: { url: uri.toString() } } });
      persistence.initializeOwnedPersistence(owner!);
      await persistence.ensureFigsharePersistenceIndexes(owner!);
      await initializeOwnedFigsharePersistence(owner!);
      store=persistence.getFigshareSyncRepository(owner!);
    }
    createMode = 'normal'; finishCreate = undefined; dropPublish = false; revealPublication = undefined;
    articles = []; requests = []; createFailure = undefined; publishFailure = undefined; articleReadFailure = undefined; published = false; hideArticles = false; mutateOnUpdate = undefined;
    delayMetadata = false; deliverMetadata = undefined; beforeMetadata = undefined;
    traceStarts = 0; traceFailures = 0; traceCompletions = 0; metadataFailure = false; failureDetails = {};
    config = new FigsharePublishing(); config.enabled = true;
    config.processing = { ...config.processing!, enabled: true, serviceUsername: 'service', serviceUserType: 'local' };
    config.connection.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    config.connection.token = 'test-token'; config.connection.retry.maxAttempts = 1;
    config.metadata.license.required = false; config.categories.allowUnmapped = true; config.authors.contributorPaths = [];
    config.embargo.mode = 'none'; config.article.publishMode = 'afterUploadsComplete';
    const records = db.collection('records');
    const storage = {
      acknowledgeFigshareIntent: async (oid: string, generation: number) => (await records.updateOne({ redboxOid: oid, 'figshareSyncIntent.generation': generation }, { $set: { 'figshareSyncIntent.pending': false } })).matchedCount === 1,
      pendingFigshareIntents: async (limit: number, afterOid = '') => records.find({ redboxOid: { $gt: afterOid }, 'figshareSyncIntent.pending': true, 'figshareSyncIntent.readiness': 'ready' }).sort({ redboxOid: 1 }).limit(limit).toArray(),
      scanFigshareRecords: async (afterOid: string, limit: number) => records.find({ redboxOid: { $gt: afterOid } }).sort({ redboxOid: 1 }).limit(limit).toArray(),
      findFigshareArticleRecords: async (path: string, id: string) => records.find({ [path]: id }).toArray(),
      hasFigshareArticleReference: articleReferenceLookup(db)
    };
    const adminRole = { branding: { id: 'brand-1' }, id: 'brand-1-admin', name: 'Admin' };
    for (const key of Object.keys(collaborators)) delete collaborators[key];
    setCollaborators({
      environment: owner,
      AppConfigService: { getAppConfigurationForBrand: () => ({ figsharePublishing: config }) },
      BrandingService: { getAvailable: () => ['brand'], getBrandById: () => ({ id: 'brand-1', name: 'brand', roles: [adminRole] }), getBrand: () => ({ id: 'brand-1', name: 'brand' }) },
      RecordTypesService: { get: () => ({ toPromise: async () => ({ hooks: { onUpdate: { pre: [{ function: 'figshare.validateFigshareRecord', options: { triggerCondition: '<%= record.workflow.stage === "queued" %>' } }, { function: 'requestFigshareCleanup' }] } } }) }) },
      RolesService: { getAdminFromRoles: (roles: typeof adminRole[]) => roles.find(r => r.name === 'Admin') },
      AgendaQueueService: { scheduleUnique: async () => {} },
      UsersService: { getUserWithUsername: (username: string) => ({ toPromise: async () => ({ id: username, username, type: 'local', roles: username === 'admin' ? [adminRole] : [] }) }) },
      RecordsService: { getMeta: (oid: string) => records.findOne({ redboxOid: oid }), getFigshareIntentStorage: () => storage,
        hasViewAccess: async () => true, hasEditAccess: async () => true,
        setRecordFields: async (oid: string, fields: Record<string, unknown>, version: number) => ({ updated: (await records.updateOne({ redboxOid: oid, recordVersion: version }, { $set: fields, $inc: { recordVersion: 1 } })).matchedCount === 1 }) },
      IntegrationAuditService: {
        startAudit: () => { traceStarts++; return { traceId: `trace-${traceStarts}`, spanId: 'span', startedAt: new Date().toISOString() }; },
        completeAudit: () => { traceCompletions++; }, failAudit: (_ctx: unknown, _error: unknown, details: Record<string, any>) => { traceFailures++; failureDetails = details; }
      },

    });
    sourceIntents = new FigshareSourceIntents({
      config: (record: { metaMetadata?: { brandId: string } }) =>
        collaborators.AppConfigService.getAppConfigurationForBrand(record.metaMetadata?.brandId)?.figsharePublishing,
      log: collaborators.environment.log,
    });
    const { createFigshareProvider } = requireTest('../../src/integrations/figshare/provider');
    const provider = createFigshareProvider({
      configuration: {
        configuration: (name: string) => collaborators.AppConfigService.getAppConfigurationForBrand(name),
        brandById: (id: string) => collaborators.BrandingService.getBrandById(id),
        brandByName: (name: string) => collaborators.BrandingService.getBrand(name),
        get development() { return collaborators.environment.config.figshareDev ?? { enabled: false, mode: 'live' }; },
        get environment() { return collaborators.environment.config.environment ?? 'production'; },
        log: collaborators.environment.log,
      },
      webIdentity: {
        userById: (id: string) => collaborators.UsersService.getUserWithId(id).toPromise(),
        enabled: () => config.administrationEnabled === true,
        adminId: () => adminRole.id,
      },
      records: collaborators.RecordsService,
      user: (name: string) => collaborators.UsersService.getUserWithUsername(name).toPromise(),
      recordType: (...args: unknown[]) => collaborators.RecordTypesService.get(...args).toPromise(),
      workflowStep: async (...args: unknown[]) => collaborators.WorkflowStepsService?.get(...args).toPromise() ?? null,
      eligible: (...args: unknown[]) => sourceIntents.currentExecutionEligible(...args),
      store: () => store,
      datastream: () => undefined,
      disks: {},
      crosswalk: {},
      audit: collaborators.IntegrationAuditService,
      queue: { scheduleUnique: (...args: unknown[]) => collaborators.AgendaQueueService.scheduleUnique(...args), schedule: async () => {} },
      availableBrands: () => collaborators.BrandingService.getAvailable(),
      administrator: (roles: object[]) => collaborators.RolesService.getAdminFromRoles(roles),
      log: collaborators.environment.log,
      translate: (key: string) => key,
      runWork: (operation: () => Promise<unknown>) => persistence.runAcceptedPersistenceWork(owner!, operation),
    });
    web = provider.webAdministration;
    readStatus = requireTest('../../src/queries/FigshareStatus').createFigshareStatusReader((oid: string) => store.get(oid), () => provider);
    service = provider.service;
    runFigshareWorker = provider.service.input.worker.runFigshareWorker;
    importRecordIntent = provider.service.input.worker.importRecordIntent;
    dispatchFigshare = provider.service.input.worker.dispatchFigshare;
    figshareAdmin = provider.administration.figshareAdmin;
    persistence.registerPersistenceResource(owner!, 'figshare-workers', provider);
    await seed();
  });
  afterEach(async () => {
    try {
      await Promise.all([...queuesInUse].map(queue => queue.close()));
    } finally {
      queuesInUse.clear();
      if (owner) await persistence.cleanupPersistence(owner);
      owner = undefined;
    }
  });
  after(async () => {
    await db.dropDatabase(); await connection.close(); await new Promise<void>(resolve => server.close(() => resolve()));
  });
  it('generates delivery, hook and lease sequences against real Mongo and Agenda', async function () {
    this.timeout(180000);
    const { exerciseDelivery } = requireTest('./figshare-v2/delivery');
    const agenda = await useMongoQueue();
    const index = (await db.collection('agendaJobs').indexes()).find(i => i.name === 'agenda_pending_delivery');
    assert.ok(index?.unique && index.partialFilterExpression);
    published = true;
    await exerciseDelivery({
      db, store, save: seed,
      dispatch: () => dispatchFigshare(),
      importIntent: async (oid: string) => importRecordIntent(store, await collaborators.RecordsService.getMeta(oid)),
      reset: () => { articles = []; requests = []; traceStarts = traceFailures = traceCompletions = 0; },
      deliver: async () => {
        await (await pendingDelivery(agenda)).run();
        assert.equal(articles.length, 1);
      }
    });
  });
  it('allows one claim, rejects stale owners, and preserves new requests at completion', async () => {
    await Promise.all(Array.from({ length: 10 }, () => store.initialise('record-1', 'brand-1')));
    await store.importSource('record-1', 'brand-1', intent());
    const claims = await Promise.all(['a', 'b', 'c'].map(owner => store.claim('record-1', 'brand-1', owner, 5000)));
    assert.equal(claims.filter(Boolean).length, 1);
    const owner = claims.find(Boolean)!.leaseOwner!;
    await assert.rejects(store.change('record-1', () => {}, 'wrong'), FigshareLeaseLost);
    await store.importSource('record-1', 'brand-1', intent(2));
    await store.change('record-1', (s: FigshareSyncModel) => { s.work.sync.processed = 1; }, owner);
    const state = await requiredState('record-1'); assert.equal(state.work.sync.requested, 2); assert.ok(state.work.sync.dueAt);
  });
  it('recovers dropped queue delivery and bounds dispatcher duplication without consuming work', async () => {
    let deliveries = 0;
    setCollaborators({ AgendaQueueService: { scheduleUnique: async () => { deliveries++; if (deliveries === 1) throw new Error('queue unavailable'); } } });
    await dispatchFigshare();
    assert.equal((await requiredState('record-1')).work.sync.processed, 0);
    await dispatchFigshare(); assert.equal(deliveries, 1);
    await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
    await dispatchFigshare(); assert.equal(deliveries, 2);
    await run(); assert.equal(articles.length, 1);
  });
  it('keeps one pending delivery across repeated dispatcher intervals', async () => {
    await useMongoQueue();
    for (let interval = 0; interval < 5; interval++) {
      await dispatchFigshare();
      // Each real dispatcher interval is longer than the dispatch claim cooldown.
      await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
    }
    assert.equal(await db.collection('agendaJobs').countDocuments({ name: 'Figshare-SyncRecord' }), 1);
    assert.equal((await requiredState('record-1')).work.sync.processed, 0);
  });
  it('coalesces out-of-order dispatch enqueues after the first dispatch claim expires', async () => {
    const agenda = await useMongoQueue();
    const saveJob = agenda.db.saveJob.bind(agenda.db);
    let first = true;
    let firstRunAt: Date | undefined;
    let entered!: () => void;
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    agenda.db.saveJob = async (...args) => {
      if (first) {
        first = false; firstRunAt = args[0].nextRunAt ?? undefined;
        entered(); await resume;
      }
      return saveJob(...args);
    };
    const firstDispatch = dispatchFigshare();
    try {
      await Promise.race([blocked, firstDispatch.then(() => assert.fail('Dispatcher completed before its enqueue was blocked'))]);
      // The cooldown expires while the original enqueue is still waiting for Mongo.
      await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
      await dispatchFigshare();
      const winner = await db.collection('agendaJobs').findOne({ 'data.oid': 'record-1' });
      assert.ok(winner); assert.ok(firstRunAt);
      assert.ok(winner.nextRunAt.getTime() >= firstRunAt.getTime());
      release(); await firstDispatch;
      const after = await db.collection('agendaJobs').findOne({ _id: winner._id });
      assert.ok(after); assert.equal(after.nextRunAt.getTime(), firstRunAt.getTime());
      assert.deepEqual(after.data, winner.data);
      assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
      assert.equal((await requiredState('record-1')).work.sync.processed, 0);
      await (await pendingDelivery(agenda)).run();
      assert.equal((await requiredState('record-1')).work.sync.processed, 1);
      assert.equal(articles.length, 1);
    } finally { release(); await firstDispatch; agenda.db.saveJob = saveJob; }
  });
  it('advances a delayed save delivery when the dispatcher finds durable work due', async () => {
    const agenda = await useMongoQueue();
    config.processing!.coalesceMs = 900000;
    const requestedAt = Date.now();
    await service.wakeFigshareRecord('record-1');
    const before = await db.collection('agendaJobs').findOne({ 'data.oid': 'record-1' });
    assert.ok(before); assert.ok(before.nextRunAt.getTime() >= requestedAt + 900000);
    assert.ok(before.nextRunAt.getTime() <= Date.now() + 900000);
    await dispatchFigshare();
    const after = await db.collection('agendaJobs').findOne({ _id: before._id });
    assert.ok(after); assert.ok(after.nextRunAt.getTime() <= Date.now());
    assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
    await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 1);
  });
  it('advances only the time of a locked pending delivery and never postpones it', async () => {
    const agenda = await useMongoQueue();
    await scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1', new Date(Date.now() + 900000));
    await pendingDelivery(agenda);
    const before = await db.collection('agendaJobs').findOne({ 'data.oid': 'record-1' });
    assert.ok(before);
    const earlier = new Date(Date.now() + 30000);
    await collaborators.AgendaQueueService.scheduleUnique('Figshare-SyncRecord', earlier, { oid: 'replacement', brandId: 'other' }, before.data.deliveryKey);
    await scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1', new Date(Date.now() + 900000));
    const after = await db.collection('agendaJobs').findOne({ _id: before._id });
    assert.ok(after);
    assert.equal(after.nextRunAt.getTime(), earlier.getTime());
    assert.equal(after.lockedAt.getTime(), before.lockedAt.getTime());
    assert.deepEqual(after.data, before.data);
    assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
  });
  for (const lifecycle of ['running', 'completed']) {
    it(`does not revive a delivery that becomes ${lifecycle} between enqueue and advancement`, async () => {
      const agenda = await useMongoQueue();
      await scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1', new Date(Date.now() + 900000));
      const saveJob = agenda.db.saveJob.bind(agenda.db);
      const now = new Date();
      agenda.db.saveJob = async (...args) => {
        const saved = await saveJob(...args);
        await db.collection('agendaJobs').updateOne({ 'data.oid': 'record-1' }, {
          $set: { nextRunAt: null, lastRunAt: now, lockedAt: lifecycle === 'running' ? now : null,
            ...(lifecycle === 'completed' ? { lastFinishedAt: now } : {}) }
        });
        return saved;
      };
      try { await scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1'); }
      finally { agenda.db.saveJob = saveJob; }
      const after = await db.collection('agendaJobs').findOne({ 'data.oid': 'record-1' });
      assert.ok(after); assert.equal(after.nextRunAt, null);
      assert.equal(after.lockedAt?.getTime() ?? null, lifecycle === 'running' ? now.getTime() : null);
      assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
    });
  }
  it('advances the competing pending delivery after a duplicate-key enqueue race', async () => {
    const agenda = await useMongoQueue();
    await scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1', new Date(Date.now() + 900000));
    const saveJob = agenda.db.saveJob.bind(agenda.db);
    // Compete with the winner on the real partial index so the driver supplies
    // the precise namespace, physical constraint and key pattern.
    agenda.db.saveJob = async job => {
      await db.collection('agendaJobs').insertOne({ name: job.name, data: job.data, nextRunAt: job.nextRunAt });
      throw new Error('Expected the pending delivery index to reject the competing insert.');
    };
    try { await scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1'); }
    finally { agenda.db.saveJob = saveJob; }
    const after = await db.collection('agendaJobs').findOne({ 'data.oid': 'record-1' });
    assert.ok(after); assert.ok(after.nextRunAt.getTime() <= Date.now());
    assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
  });
  it('retains the earliest requested time across concurrent pending wake-ups', async () => {
    await useMongoQueue();
    const now = Date.now();
    const times = [900000, 60000, 30000, 120000].map(delay => new Date(now + delay));
    await Promise.all(times.map(time => scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1', time)));
    const after = await db.collection('agendaJobs').findOne({ 'data.oid': 'record-1' });
    assert.ok(after); assert.equal(after.nextRunAt.getTime(), now + 30000);
    assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
  });
  it('coalesces concurrent dispatch and save wake-ups without modifying a locked pending job', async () => {
    const agenda = await useMongoQueue();
    await dispatchFigshare();
    const delivery = await pendingDelivery(agenda);
    await Promise.all(Array.from({ length: 20 }, () => service.wakeFigshareRecord('record-1')));
    const document = await db.collection('agendaJobs').findOne({ 'data.oid': 'record-1' });
    assert.ok(document);
    assert.equal(document.lockedAt.getTime(), delivery.attrs.lockedAt!.getTime());
    assert.equal(document.nextRunAt.getTime(), delivery.attrs.nextRunAt!.getTime());
    assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
  });
  it('enforces the pending bound across racing Mongo upserts', async () => {
    await useMongoQueue();
    await Promise.all(Array.from({ length: 30 }, () => scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1')));
    assert.equal(await db.collection('agendaJobs').countDocuments({ nextRunAt: { $type: 'date' } }), 1);
  });
  it('coalesces a retry when enqueue committed but its acknowledgement was lost', async () => {
    const agenda = await useMongoQueue();
    const saveJob = agenda.db.saveJob.bind(agenda.db);
    agenda.db.saveJob = async (...args) => {
      const saved = await saveJob(...args);
      agenda.db.saveJob = saveJob;
      throw new Error(`Delivery acknowledgement lost for ${saved.name}`);
    };
    try {
      await dispatchFigshare();
      assert.equal((await requiredState('record-1')).work.sync.processed, 0);
      await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
      await dispatchFigshare();
      assert.equal(await db.collection('agendaJobs').countDocuments({}), 1);
      await (await pendingDelivery(agenda)).run();
      assert.equal(articles.length, 1); assert.equal((await requiredState('record-1')).work.sync.processed, 1);
    } finally { agenda.db.saveJob = saveJob; }
  });
  it('installs the pending index alongside legacy duplicate deliveries', async () => {
    await db.collection('agendaJobs').insertMany(Array.from({ length: 3 }, () => ({ name: 'Figshare-SyncRecord', type: 'normal',
      data: { oid: 'record-1', brandId: 'brand-1' }, nextRunAt: new Date() })));
    await useMongoQueue();
    await Promise.all(Array.from({ length: 10 }, () => scheduleFigshareDelivery(collaborators.AgendaQueueService, 'record-1', 'brand-1')));
    assert.equal(await db.collection('agendaJobs').countDocuments({ 'data.deliveryKey': { $type: 'string' } }), 1);
    assert.equal(await db.collection('agendaJobs').countDocuments({ 'data.deliveryKey': { $exists: false } }), 3);
  });
  it('allows concurrent Mongo queue initialisation with the same required index', async () => {
    await Promise.all(Array.from({ length: 3 }, () => useMongoQueue()));
    const indexes = await db.collection('agendaJobs').listIndexes().toArray();
    const pendingIndex = indexes.find(index => index.name === 'agenda_pending_delivery');
    assert.ok(pendingIndex); assert.equal(pendingIndex.unique, true);
    assert.deepEqual(pendingIndex.key, { name: 1, 'data.deliveryKey': 1 });
    assert.deepEqual(pendingIndex.partialFilterExpression, { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } });
  });
  it('starts with duplicate legacy single jobs and converges on new recurring names', async () => {
    const jobs = db.collection('agendaJobs');
    const name = 'legacy-recurring';
    const lockedAt = new Date();
    const legacy = { name, type: 'single', repeatInterval: '15 seconds', nextRunAt: lockedAt };
    await jobs.insertMany([
      { ...legacy, lockedAt, lastModifiedBy: 'redbox-claim-legacy' },
      { ...legacy, lockedAt: null, lastModifiedBy: 'legacy-worker' },
    ]);
    const snapshot = () => jobs.find({ name }).sort({ _id: 1 }).toArray();
    const before = await snapshot();
    const queues = Array.from({ length: 4 }, () => createQueue());
    try {
      const agents: Agenda[] = await Promise.all(queues.map(queue => useMongoQueue(queue)));
      assert.deepEqual(await snapshot(), before);
      await Promise.all(agents.map(agent => agent.every('15 seconds', name)));
      const after = await snapshot();
      assert.deepEqual(after.map(row => row._id), before.map(row => row._id));
      assert.ok(after.every(row => !Object.hasOwn(row, 'redboxRegistered')));
      assert.equal(after[0].lastModifiedBy, 'redbox-claim-legacy');
      assert.deepEqual(after[0].lockedAt, lockedAt);
      await agents[0].now('ordinary', { value: 1 });
      assert.equal(await jobs.countDocuments({ name: 'ordinary', type: 'normal', 'data.value': 1 }), 1);
      const runs = await Promise.all(agents.map(agent => agent.every('15 seconds', 'new-recurring')));
      assert.equal(new Set(runs.map(run => run.attrs._id)).size, 1);
      assert.equal(await jobs.countDocuments({ name: 'new-recurring' }), 1);
      assert.equal(await jobs.countDocuments({ name: 'new-recurring', redboxRegistered: true }), 1);
    } finally {
      await Promise.all(queues.map(queue => queue.drainWorkers()));
    }
    assert.equal((await snapshot())[0].lastModifiedBy, 'redbox-claim-legacy');
  });

  for (const reclaim of [false, true]) {
    it(`preserves recurring registration ownership across workers (reclaim=${reclaim})`, async () => {
      const { Job } = await import('agenda');
      const queues = [createQueue(), createQueue()];
      const [first, peer] = await Promise.all(queues.map(queue => useMongoQueue(queue)));
      const jobs = db.collection('agendaJobs');
      const name = 'collaborators.RecordsService-DispatchSavedRevisionHooks';
      const acquire = async (agenda: Agenda, deadline: Date) => {
        const claim = await agenda.db.getNextJobToRun(name, new Date(Date.now() + 60000), deadline, undefined, undefined);
        assert.ok(claim);
        return claim;
      };
      try {
        let executions = 0;
        for (const agenda of [first, peer]) {
          agenda.define(name, async delivery => {
            executions++;
            const other = agenda === first ? peer : first;
            await Promise.all([delivery.touch(40), other.every('30 seconds', name, { value: '$lockedAt' })]);
            await delivery.touch(80);
          });
        }
        const registrations = await Promise.all([first.every('15 seconds', name), peer.every('15 seconds', name)]);
        assert.equal(registrations[0].attrs._id, registrations[1].attrs._id);
        const original = await acquire(first, new Date(0));
        const current = reclaim ? await acquire(peer, new Date(Date.now() + 1000)) : original;
        await first.every('15 seconds', name);
        await peer.every('15 seconds', name);
        if (reclaim) {
          assert.notEqual(current.lastModifiedBy, original.lastModifiedBy);
          await assert.rejects(new Job(first, original).run(), { name: 'AgendaClaimLostError' });
          assert.equal(executions, 0);
        }
        const locked = await jobs.findOne({ name });
        assert.equal(locked?.lastModifiedBy, current.lastModifiedBy);
        assert.deepEqual(locked?.lockedAt, current.lockedAt);
        assert.deepEqual(locked?.nextRunAt, current.nextRunAt);
        await new Job(reclaim ? peer : first, current).run();
        assert.equal(executions, 1);
        const finished = await jobs.findOne({ name });
        assert.equal(finished?.lockedAt, null);
        assert.equal(finished?.failReason, null);
        assert.equal(finished?.repeatInterval, '30 seconds');
        assert.deepEqual(finished?.data, { value: '$lockedAt' });
        assert.ok(finished?.nextRunAt instanceof Date);
        const updated = await peer.every('2 minutes', name, undefined, { skipImmediate: true });
        assert.ok(updated.attrs.nextRunAt && updated.attrs.nextRunAt > finished.nextRunAt);
        await first.every('3 minutes', name);
        const final = await jobs.findOne({ name });
        assert.deepEqual(final?.nextRunAt, updated.attrs.nextRunAt);
        assert.equal(final?.repeatInterval, '3 minutes');
        assert.equal(final?.lastModifiedBy, first.attrs.name);
        assert.equal(await jobs.countDocuments({ name }), 1);
      } finally {
        await Promise.all(queues.map(queue => queue.drainWorkers()));
      }
    });
  }

  it('refuses conflicting Agenda indexes without replacing them or opening a backend', async () => {
    const queue = createQueue();
    const jobs = db.collection('agendaJobs');
    await jobs.createIndex({ name: 1 }, { name: 'agenda_pending_delivery' });
    const before = await jobs.indexes();
    await assert.rejects(prepareQueue(), /Conflicting Agenda indexes/);
    await assert.rejects(openMongoQueue(queue), /Agenda indexes are not ready/);
    assert.deepEqual(await jobs.indexes(), before);
    assert.equal(queue.backendResources.size, 0);
    assert.equal(queue.claimReleases.size, 0);
  });
  it('releases failed pending-index attempts and retries on the same queue after repair', async () => {
    const queue = createQueue();
    const jobs = db.collection('agendaJobs');
    await jobs.insertMany(Array.from({ length: 2 }, () => ({ name: 'Figshare-SyncRecord', type: 'normal',
      data: { oid: 'record-1', brandId: 'brand-1', deliveryKey: JSON.stringify(['brand-1', 'record-1']) }, nextRunAt: new Date() })));
    for (let i = 0; i < 3; i++) {
      // Maintenance diagnoses duplicates before DDL. Startup independently refuses missing indexes.
      await assert.rejects(prepareQueue(), /Duplicate Agenda keys require review before ensure: agenda_pending_delivery/);
      await assert.rejects(openMongoQueue(queue), /Agenda indexes are not ready/);
      // Exercise the original driver-level duplicate error separately against the same stopped fixture.
      await assert.rejects(jobs.createIndex({ name: 1, 'data.deliveryKey': 1 }, {
        name: 'agenda_pending_delivery', unique: true,
        partialFilterExpression: { 'data.deliveryKey': { $type: 'string' }, nextRunAt: { $type: 'date' } },
      }), { code: 11000, message: /agenda_pending_delivery/ });
      assert.equal(queue.backendResources.size, 0);
      assert.equal(queue.claimReleases.size, 0);
    }
    assert.equal(await jobs.countDocuments({}), 2);
    await jobs.deleteOne({});
    await useMongoQueue(queue);
    assert.equal(queue.backendResources.size, 1);
    assert.equal(queue.claimReleases.size, 1);
    await queue.drainWorkers();
  });

  for (const race of ['pending', 'earlier', 'started', 'reclaimed', 'applied', 'unrelated'] as const) {
    it(`drains an ambiguous final Figshare write with a same-key successor (${race})`, async () => {
      const queue = createQueue();
      const agenda = await useMongoQueue(queue);
      queue.registerAgendaEvents(agenda, 'mongodb');
      const jobs = db.collection('agendaJobs');
      const name = 'Figshare-SyncRecord';
      const key = JSON.stringify(['brand-1', 'record-1']);
      const data = { brandId: 'brand-1', oid: 'record-1' };
      const scheduled = new Date(Date.now() + (race === 'earlier' ? -60000 : 600000));
      const lockedAt = new Date();
      agenda.define(name, async () => {
        await queue.scheduleUnique(name, scheduled, { ...data, successor: true }, key);
        await jobs.updateOne({ 'data.successor': true }, { $set: { lockedAt, lastModifiedBy: 'other-worker' } });
      });
      await queue.scheduleUnique(name, new Date(), data, key);
      const delivery = await pendingDelivery(agenda);
      const original = await jobs.findOne({});
      assert.ok(original);

      // Inject faults only at the write boundary. The real partial index, Job.run,
      // repository claim, enqueue and drain all use the same Mongo collection.
      const sandbox = sinon.createSandbox();
      const update = jobs.updateOne.bind(jobs);
      let finalWrites = 0;
      let unrelated = race === 'unrelated';
      try {
        // The configured Agenda transport owns a distinct Db handle for this same private database.
        const queueDb: Db = await Reflect.get(agenda.db, 'getDb').call(agenda.db);
        assert.equal(queueDb.databaseName, db.databaseName);
        sandbox.stub(queueDb, 'collection').withArgs('agendaJobs').returns(jobs);
        sandbox.stub(jobs, 'updateOne').callsFake(async (filter, change, options) => {
          if (!Array.isArray(change) && change.$set?.lockedAt === null) {
            finalWrites++;
            if (race === 'applied') await update(filter, change, options);
            throw new Error('lost final acknowledgement');
          }
          if (Array.isArray(change) && unrelated) {
            unrelated = false;
            throw Object.assign(new Error('index: another_unique_index dup key: { value: "index: agenda_pending_delivery dup key:" }'), { code: 11000 });
          }
          if (!Array.isArray(change) && change.$min && filter._id) {
            if (race === 'started') await update({ 'data.successor': true }, { $set: { nextRunAt: null } });
            if (race === 'reclaimed') await update({ _id: original._id }, { $set: { lastModifiedBy: 'new-owner' } });
          }
          return update(filter, change, options);
        });
        await delivery.run();
        assert.equal(finalWrites, 1);
        const successor = await jobs.findOne({ 'data.successor': true });
        assert.ok(successor);
        if (race === 'unrelated') await assert.rejects(queue.drainWorkers(), /another_unique_index/);
        await queue.drainWorkers();
        const old = await jobs.findOne({ _id: original._id });
        const next = await jobs.findOne({ _id: successor._id });
        assert.ok(old && next);
        assert.deepEqual(next.data, successor.data);
        assert.deepEqual(next.lockedAt, lockedAt);
        assert.equal(next.lastModifiedBy, 'other-worker');
        assert.equal(await jobs.countDocuments({ nextRunAt: { $type: 'date' } }), 1);
        if (race === 'reclaimed') {
          assert.equal(old.lastModifiedBy, 'new-owner');
          assert.deepEqual(old.lockedAt, original.lockedAt);
        } else {
          assert.ok(old.lockedAt == null);
        }
        if (race === 'started') {
          assert.equal(next.nextRunAt, null);
          assert.ok(old.nextRunAt instanceof Date && old.nextRunAt.getTime() <= Date.now());
        } else {
          assert.equal(old.nextRunAt, null);
          if (race === 'applied' || race === 'earlier') assert.deepEqual(next.nextRunAt, scheduled);
          else assert.ok(next.nextRunAt instanceof Date && next.nextRunAt.getTime() <= Date.now());
        }
      } finally {
        sandbox.restore();
      }
    });
  }
  it('retains newer work when an older delivery runs between dispatch claim and enqueue', async () => {
    published = true; // The preceding publication is visible before the next delivery.
    const agenda = await useMongoQueue();
    const recordsService = collaborators.RecordsService;
    const getMeta = recordsService.getMeta;
    recordsService.getMeta = async (oid: string) => {
      recordsService.getMeta = getMeta;
      await run(); // An existing delivery wins the worker lease before this dispatcher enqueues.
      await seed(2);
      return getMeta(oid);
    };
    try { await dispatchFigshare(); } finally { recordsService.getMeta = getMeta; }
    await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 2);
    assert.equal(articles.length, 1); assert.equal(articles[0].title, 'title-2');
  });
  it('recovers a lost delivery and ignores retained completed jobs for a newer save', async () => {
    published = true; // The preceding publication is visible before the next delivery.
    const agenda = await useMongoQueue();
    await dispatchFigshare();
    // Loss after enqueue (or a queue restore) cannot acknowledge durable work.
    await db.collection('agendaJobs').deleteMany({ name: 'Figshare-SyncRecord' });
    await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
    await dispatchFigshare();
    await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 1);
    assert.equal(await db.collection('agendaJobs').countDocuments({ nextRunAt: null, lastFinishedAt: { $type: 'date' } }), 1);
    await seed(2); await service.wakeFigshareRecord('record-1');
    await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 2);
    assert.equal(articles.length, 1); assert.equal(articles[0].title, 'title-2');
  });
  it('recovers an Agenda handler failure before the durable lease is acquired', async () => {
    const agenda = await useMongoQueue();
    await dispatchFigshare();
    agenda.define('Figshare-SyncRecord', async () => { throw new Error('worker failed before claim'); });
    await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 0);
    agenda.define('Figshare-SyncRecord', delivery => runFigshareWorker(service, delivery, store));
    await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
    await dispatchFigshare(); await (await pendingDelivery(agenda)).run();
    assert.equal(articles.length, 1); assert.equal((await requiredState('record-1')).work.sync.processed, 1);
  });
  it('retains retry deadlines and recovers an uncertain create without a second article', async () => {
    const agenda = await useMongoQueue();
    createFailure = 503;
    await dispatchFigshare(); await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).status, 'retrying');
    assert.equal(articles.length, 1);
    await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
    await dispatchFigshare();
    assert.equal(await db.collection('agendaJobs').countDocuments({ nextRunAt: { $type: 'date' } }), 0);
    createFailure = undefined;
    await store.change('record-1', (s: FigshareSyncModel) => { s.work.sync.dueAt = 1; });
    await dispatchFigshare(); await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 1);
    assert.equal(articles.length, 1);
    assert.equal(requests.filter(r => r.method === 'POST' && r.path === '/account/articles').length, 1);
  });
  it('recovers an expired worker lease without dispatching behind a live owner', async () => {
    const agenda = await useMongoQueue();
    await dispatchFigshare();
    const lost = await pendingDelivery(agenda);
    // A process died after Agenda started and after it acquired the durable lease.
    await db.collection('agendaJobs').updateOne({ 'data.oid': 'record-1' }, { $set: { nextRunAt: null } });
    await store.claim('record-1', 'brand-1', 'lost-worker', 60000);
    await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
    await dispatchFigshare();
    assert.equal(await db.collection('agendaJobs').countDocuments({ nextRunAt: { $type: 'date' } }), 0);
    assert.equal(await store.dispatchClaim('record-1'), false);
    await db.collection<FigshareSyncModel>('figsharesync').updateOne({ oid: 'record-1' }, { $set: { leaseUntil: 1 }, $inc: { revision: 1 } });
    await dispatchFigshare(); await (await pendingDelivery(agenda)).run();
    await lost.run(); // A stale Agenda redelivery cannot repeat completed durable sync.
    assert.equal(articles.length, 1); assert.equal((await requiredState('record-1')).work.sync.processed, 1);
  });
  it('delivers a newer save while the preceding Agenda job is finishing', async () => {
    published = true; // The preceding publication is visible before the next delivery.
    const agenda = await useMongoQueue();
    let finishWorker!: () => void;
    const workerFinished = new Promise<void>(resolve => { finishWorker = resolve; });
    let finishAgenda!: () => void;
    const agendaFinishing = new Promise<void>(resolve => { finishAgenda = resolve; });
    agenda.define('Figshare-SyncRecord', async delivery => {
      await runFigshareWorker(service, delivery, store);
      finishWorker(); await agendaFinishing;
    });
    await dispatchFigshare();
    const running = (await pendingDelivery(agenda)).run();
    try {
      await workerFinished;
      await seed(2); await service.wakeFigshareRecord('record-1');
      await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
      await dispatchFigshare();
      assert.equal(await db.collection('agendaJobs').countDocuments({ nextRunAt: { $type: 'date' } }), 1);
    } finally { finishAgenda(); await running; }
    agenda.define('Figshare-SyncRecord', delivery => runFigshareWorker(service, delivery, store));
    await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 2);
    assert.equal(articles.length, 1); assert.equal(articles[0].title, 'title-2');
  });
  it('dispatches a newer save imported during execution after the lease is released', async () => {
    const agenda = await useMongoQueue();
    mutateOnUpdate = async () => {
      await seed(2); await importRecordIntent(store, await collaborators.RecordsService.getMeta('record-1'));
      await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
      await dispatchFigshare();
      assert.equal(await db.collection('agendaJobs').countDocuments({ nextRunAt: { $type: 'date' } }), 0);
    };
    await dispatchFigshare(); await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 0);
    await dispatchFigshare(); await (await pendingDelivery(agenda)).run();
    assert.equal((await requiredState('record-1')).work.sync.processed, 2);
    assert.equal(articles.length, 1); assert.equal(articles[0].title, 'title-2');
  });
  it('runs independent records concurrently while retaining per-record lease exclusion', async () => {
    const agenda = await useMongoQueue();
    const source = await seed();
    await db.collection('records').insertOne({ ...source, redboxOid: 'record-2' });
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>(resolve => { releaseFirst = resolve; });
    let enteredFirst!: () => void;
    const firstEntered = new Promise<void>(resolve => { enteredFirst = resolve; });
    mutateOnUpdate = async () => { enteredFirst(); await firstBlocked; };
    await dispatchFigshare();
    const first = (await pendingDelivery(agenda)).run();
    try {
      await firstEntered;
      assert.ok((await requiredState('record-1')).leaseUntil > Date.now());
      await (await pendingDelivery(agenda, 'record-2')).run();
      assert.equal((await requiredState('record-2')).work.sync.processed, 1);
      assert.equal((await requiredState('record-1')).work.sync.processed, 0);
    } finally { releaseFirst(); await first; }
    assert.equal(articles.length, 2); assert.equal((await requiredState('record-1')).work.sync.processed, 1);
  });
  it('stops after losing its lease during an HTTP call and lets the successor reconcile', async () => {
    mutateOnUpdate = async () => { await db.collection('figsharesync').updateOne({ oid: 'record-1' }, { $set: { leaseOwner: 'successor', leaseUntil: Date.now() + 60000 }, $inc: { revision: 1 } }); };
    await run();
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
    assert.equal((await requiredState('record-1')).leaseOwner, 'successor');
    await store.release('record-1', 'successor');
    await run();
    const blocked = await requiredState('record-1');
    assert.equal(blocked.status, 'repair_required');
    assert.equal(publishPosts(), 0);
    await figshareAdmin({ action: 'resume', username: 'admin', oid: 'record-1', apply: true, settledMetadata: present(blocked.pendingMetadata).attempt });
    await run();
    assert.equal(articles.length, 1); assert.equal(publishPosts(), 1);
    assert.equal(requests.filter(r => r.method === 'PUT').length, 1);
  });
  it('prevents a successor writing while the expired worker PUT is still on the wire', async () => {
    let blocked: FigshareSyncModel | undefined;
    beforeMetadata = async () => {
      await store.change('record-1', (s: FigshareSyncModel) => { s.leaseUntil = 0; });
      await seed(2);
      await run();
      blocked = await requiredState('record-1');
    };
    await run();
    assert.equal(blocked?.status, 'repair_required');
    assert.ok(blocked?.pendingMetadata);
    assert.equal(requests.filter(r => r.method === 'PUT').length, 1);
    assert.equal(articles[0].title, 'title-1');
    const after = await requiredState('record-1');
    assert.equal(present(after.pendingMetadata).attempt, present(blocked.pendingMetadata).attempt);
    assert.equal(after.checkpoints.metadata, undefined);
    assert.equal(publishPosts(), 0);
  });
  it('blocks generation 2 while a lost metadata PUT can still arrive', async () => {
    delayMetadata = true;
    await run();
    delayMetadata = false;
    const attempt = present((await requiredState('record-1')).pendingMetadata).attempt;
    await seed(2); await run();
    await admin('resume', true); await run();
    const blocked = await requiredState('record-1');
    assert.equal(present(blocked.pendingMetadata).attempt, attempt);
    assert.equal(blocked.status, 'repair_required');
    assert.equal(blocked.checkpoints.metadata, undefined);
    assert.equal(requests.filter(r => r.method === 'PUT').length, 1);
    assert.equal(publishPosts(), 0);
    const resume = (settledMetadata: string) => figshareAdmin({ action: 'resume', username: 'admin', oid: 'record-1', apply: true, settledMetadata });
    await assert.rejects(resume('wrong-attempt'), /settlement/);
    deliverMetadata!();
    assert.equal(articles[0].title, 'title-1');
    await resume(attempt); await run();
    assert.equal(articles[0].title, 'title-2');
    assert.equal((await requiredState('record-1')).pendingMetadata, undefined);
    assert.equal(publishPosts(), 1);
  });
  it('keeps a matching PUT through web resume, rejects the old review after handover and compares afresh after settlement', async () => {
    const oid = 'record-1';
    config.administrationEnabled = true;
    const user = await collaborators.UsersService.getUserWithUsername('admin').toPromise();
    assert.ok(user);
    const principal = { userId: user.id, username: user.username, brandId: 'brand-1', brandName: 'brand' };
    setCollaborators({ UsersService: { ...collaborators.UsersService, getUserWithId: () => of(user) } });
    const previews = new MongoFigshareAdminPreviewStore(db);
    Object.assign(collaborators.RecordsService.getFigshareIntentStorage(), { getFigshareAdminPreviewStore: () => previews });
    const inspect = () => web.inspect(principal, oid);
    const settlement = async () => web.preview(principal, oid, {
      snapshot: (await inspect()).snapshot, action: 'confirm-metadata-settlement', arguments: {},
      reason: 'Provider case 112', acknowledgements: { workerStopped: true, providerConfirmed: true }
    });
    const apply = (previewId: string) => web.apply(principal, oid, { previewId });

    delayMetadata = true;
    await run();
    const first = (await requiredState(oid)).pendingMetadata;
    assert.ok(first?.startedAt);
    assert.ok(Date.parse(first.startedAt));
    deliverMetadata!();
    const sent = requests.find(r => r.method === 'PUT');
    assert.ok(sent);
    assert.equal(sent.body.title, 'title-1');
    const response = await fetch(config.connection.baseUrl + '/account/articles/51');
    assert.partialDeepStrictEqual(await response.json(), sent.body);
    const panel = await inspect();
    assert.deepEqual(panel.metadata, { articleId: '51', startedAt: first.startedAt, generation: 1 });
    const resume = await web.preview(principal, oid, {
      snapshot: panel.snapshot, action: 'resume', arguments: {}, reason: 'Recheck', acknowledgements: {}
    });
    assert.equal((await apply(resume.previewId)).state, 'applied');
    await run();
    const blocked = await requiredState(oid);
    assert.equal(blocked.status, 'repair_required');
    assert.deepEqual(blocked.pendingMetadata, first);
    assert.equal(blocked.checkpoints.metadata, undefined);
    assert.equal(publishPosts(), 0);

    // Another operator settles this PUT via CLI. The successor loses the next reply.
    const old = await settlement();
    await figshareAdmin({ action: 'resume', username: 'admin', oid, apply: true, settledMetadata: first.attempt });
    await seed(2);
    await run();
    const replacement = await requiredState(oid);
    assert.equal(present(replacement.pendingMetadata).generation, 2);
    assert.notEqual(present(replacement.pendingMetadata).attempt, first.attempt);
    assert.deepEqual(await apply(old.previewId), { state: 'rejected', code: 'stale_snapshot' });
    assert.deepEqual(await requiredState(oid), replacement);

    deliverMetadata!();
    delayMetadata = false;
    const fresh = await settlement();
    assert.equal((await apply(fresh.previewId)).state, 'applied');
    const queued = await requiredState(oid);
    assert.equal(queued.pendingMetadata, undefined);
    assert.equal(queued.checkpoints.metadata, undefined);
    assert.equal(queued.work.sync.requested, replacement.work.sync.requested + 1);
    assert.equal(articles[0].title, 'title-2');
    articles[0].title = 'Changed after settlement';
    await run();
    assert.equal(articles[0].title, 'title-2');
    assert.deepEqual(requests.filter(r => r.method === 'PUT').map(r => r.body.title), ['title-1', 'title-2', 'title-2']);
    assert.equal((await requiredState(oid)).checkpoints.metadata, present(replacement.pendingMetadata).hash);
    assert.equal(publishPosts(), 1);
  });
  it('renews leases and queue visibility throughout a slow remote phase', async () => {
    config.processing!.heartbeatMs = 20; config.processing!.leaseMs = 200;
    let touches = 0;
    mutateOnUpdate = async () => { await new Promise(resolve => setTimeout(resolve, 300)); };
    await runFigshareWorker(service, { ...job, touch: async () => { touches++; } }, store);
    assert.ok(touches >= 3); assert.equal(articles.length, 1);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
  });
  it('drains an accepted HTTP worker through its final checkpoint and refuses new jobs', async () => {
    let release!:()=>void;let reached!:()=>void;
    const held=new Promise<void>(ok=>release=ok);const arrived=new Promise<void>(ok=>reached=ok);
    mutateOnUpdate=async()=>{reached();await held;};
    const active=run();await arrived;
    let done=false;const draining=service.drain().then(()=>{done=true;});
    try{
      await new Promise(ok=>setTimeout(ok,20));assert.equal(done,false);
      await assert.rejects(run(),/draining/);
    }finally{release();}
    await active;await draining;
    const state=await requiredState('record-1');assert.equal(state.leaseOwner,null);assert.equal(state.work.sync.processed,state.work.sync.requested);
    assert.equal(requests.filter(r=>r.path.endsWith('/publish')).length,1);
  });
  it('awaits an applied heartbeat renewal before releasing the worker and touching final queue state', async () => {
    config.processing!.heartbeatMs=10;config.processing!.leaseMs=200;
    let release!:()=>void,reached!:()=>void;
    const held=new Promise<void>(resolve=>release=resolve),entered=new Promise<void>(resolve=>reached=resolve);
    const actualRenew=store.renew.bind(store),actualRelease=store.release.bind(store);
    const renewal=sinon.stub(store,'renew').callsFake(async(...args)=>{await actualRenew(...args);reached();await held;});
    const releasing=sinon.stub(store,'release').callsFake(actualRelease);
    let touches=0,finished=false;
    mutateOnUpdate=async()=>{await entered;};
    const active=runFigshareWorker(service,{...job,touch:async()=>{touches++;}},store).then(()=>{finished=true;});
    try {
      await entered;
      for(let i=0;i<200;i++){
        const state=await requiredState('record-1');
        if(state?.work.sync.processed===state?.work.sync.requested)break;
        await new Promise(resolve=>setTimeout(resolve,5));
      }
      await new Promise(resolve=>setTimeout(resolve,25));
      assert.equal(finished,false);assert.equal(releasing.called,false);assert.equal(touches,0);
    } finally {release();await active;renewal.restore();releasing.restore();}
    assert.equal(touches,1);assert.equal((await requiredState('record-1'))?.leaseOwner,null);
  });
  it('inspects and migrates read-only by default, and rejects wrong-context repairs', async () => {
    await run();
    const before = await requiredState('record-1');
    await figshareAdmin({ action: 'inspect', oid: 'record-1', username: 'admin' });
    await figshareAdmin({ action: 'link', oid: 'record-1', articleId: '51', username: 'admin' });
    assert.deepEqual(await requiredState('record-1'), before);
    await store.change('record-1', (s: FigshareSyncModel) => { present(s.binding).accountId = '999'; });
    await assert.rejects(figshareAdmin({ action: 'resume', oid: 'record-1', username: 'admin', apply: true }), /differs from the persisted binding/);
  });
  it('quarantines uncertain legacy creates and never creates during repeated migration', async () => {
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.figshareSyncState': { status: 'syncing' } } });
    await figshareAdmin({ action: 'migrate', username: 'admin' });
    assert.equal(await store.get('record-1'), null);
    await figshareAdmin({ action: 'migrate', username: 'admin', apply: true });
    await figshareAdmin({ action: 'migrate', username: 'admin', apply: true });
    assert.equal((await requiredState('record-1')).status, 'repair_required'); assert.equal(articles.length, 0);
    await run(); assert.equal(articles.length, 0);
  });
  async function historicalBinding(oid: string, articleId: unknown) {
    const namespace = config.connection.baseUrl;
    await store.initialise(oid, 'brand-1');
    await db.collection('figsharesync').updateOne({ oid }, { $set: {
      namespace, articleId, binding: { articleId, namespace, accountId: '1', ownerId: '1' }, nextActionAt: 1
    } });
  }

  it('warns a minimal persistence owner when quarantining an invalid binding', async () => {
    const warn = sinon.spy();
    const app = { config: { datastores: owner!.config.datastores }, log: { warn } };
    const rows = db.collection('figsharesync');
    await historicalBinding('invalid', new Double(2 ** 53));
    persistence.initializeOwnedPersistence(app);
    try {
      const before = await rows.findOne({ oid: 'invalid' });
      const reports = await persistence.inspectFigsharePersistence(app);
      assert.ok(reports.some(report => report.name === 'oid_1_namespaceKey_1' && report.index === 'missing'));
      assert.deepEqual(await rows.findOne({ oid: 'invalid' }), before);
      sinon.assert.notCalled(warn);

      await persistence.ensureFigsharePersistenceIndexes(app);
      const blocked = await rows.findOne({ oid: 'invalid' });
      assert.equal(blocked?.bindingConflict, true);
      assert.equal(blocked?.status, 'repair_required');
      assert.equal(blocked?.waitingReason, 'invalid_article_id');
      assert.equal(blocked?.articleKey, undefined);
      sinon.assert.calledOnceWithExactly(warn, conflictMessage);
      await persistence.ensureFigsharePersistenceIndexes(app);
      assert.deepEqual(await rows.findOne({ oid: 'invalid' }), blocked);
      sinon.assert.calledOnce(warn);
    } finally {
      await persistence.cleanupPersistence(app);
    }
  });

  it('reports duplicate bindings through the error logger when available', async () => {
    const log = { warn: sinon.spy(), error: sinon.spy() };
    const app = { config: { datastores: owner!.config.datastores }, log };
    const rows = db.collection('figsharesync');
    const bindings = () => rows.find({ oid: { $in: ['55', '055'] } }).sort({ oid: 1 }).toArray();
    persistence.initializeOwnedPersistence(app);
    try {
      await historicalBinding('55', '55');
      await persistence.ensureFigsharePersistenceIndexes(app);
      await historicalBinding('055', '055');
      const before = await bindings();
      const reports = await persistence.inspectFigsharePersistence(app);
      assert.ok(reports.some(report => report.name === 'oid_1_namespaceKey_1' && report.index === 'missing'));
      assert.deepEqual(await bindings(), before);
      sinon.assert.notCalled(log.error);
      sinon.assert.notCalled(log.warn);

      await persistence.ensureFigsharePersistenceIndexes(app);
      const blocked = await bindings();
      assert.equal(blocked.length, 2);
      for (const row of blocked) {
        assert.equal(row.bindingConflict, true);
        assert.equal(row.status, 'repair_required');
        assert.equal(row.waitingReason, 'duplicate_binding');
        assert.equal(row.articleKey, row.oid === '55' ? '55' : undefined);
      }
      assert.equal(await rows.countDocuments({ articleKey: '55' }), 1);
      sinon.assert.calledOnceWithExactly(log.error, conflictMessage);
      sinon.assert.calledOn(log.error, log);
      await persistence.ensureFigsharePersistenceIndexes(app);
      assert.deepEqual(await bindings(), blocked);
      sinon.assert.calledOnce(log.error);
      sinon.assert.notCalled(log.warn);
    } finally {
      await persistence.cleanupPersistence(app);
    }
  });

  it('inspects historical bindings without repairs, then maintains them once across a repository restart', async () => {
    const app = owner!;
    await historicalBinding('historical', new Double(55));
    const rows = db.collection('figsharesync');
    const before = await rows.findOne({ oid: 'historical' });
    const indexes = await rows.indexes();
    const reports = await persistence.inspectFigsharePersistence(app);
    assert.ok(reports.some(report => report.index !== 'ready'));
    assert.deepEqual(await rows.findOne({ oid: 'historical' }), before);
    assert.deepEqual(await rows.indexes(), indexes);
    await persistence.cleanupPersistence(app);
    persistence.initializeOwnedPersistence(app);
    await assert.rejects(initializeOwnedFigsharePersistence(app), /not ready/);
    persistence.initializeOwnedPersistence(app);
    await persistence.ensureFigsharePersistenceIndexes(app);
    await persistence.ensureFigsharePersistenceIndexes(app);
    await initializeOwnedFigsharePersistence(app);
    await assert.rejects(store.get('historical'), /active/);
    const active = persistence.getFigshareSyncRepository(app);
    const after = await active.get('historical');
    assert.equal(after?.revision, before!.revision + 1);
    assert.equal(after?.articleKey, '55');
    assert.equal((await rows.findOne({ oid: 'historical' }, { promoteValues: false }))?.articleId._bsontype, 'Double');
  });

  describe('deployment index maintenance', () => {
    const oid = 'interrupted-backfill';
    const indexName = 'oid_1_namespaceKey_1';
    const rows = () => db.collection('figsharesync');
    const read = () => rows().findOne({ oid }, { promoteValues: false });
    const prepare = (mode: 'inspect' | 'ensure') => prepareSelectedPersistenceIndexes(owner!, mode, { storage: requireTest('@researchdatabox/sails-hook-redbox-storage-mongo/extension') });
    const storage = () => connection.db(db.databaseName + '_storage');

    beforeEach(async function () {
      // Deployment prepares every persistence group across both fresh databases.
      this.timeout(60000);
      await persistence.cleanupPersistence(owner!);
      const url = new URL(process.env.FIGSHARE_TEST_MONGO_URI!);
      url.pathname = '/' + storage().databaseName;
      Object.assign(owner!.config.datastores!, { redboxStorage: { url: url.toString() } });
      assert.equal((await prepare('ensure')).ready, true);
      await initializeOwnedFigsharePersistence(owner!);
      store = persistence.getFigshareSyncRepository(owner!);
      // Reproduce an interruption after DDL with a legacy binding still unindexed.
      await historicalBinding(oid, new Double(55));
      await persistence.cleanupPersistence(owner!);
    });

    afterEach(async () => {
      await storage().dropDatabase();
    });

    it('resumes pending binding backfill through deployment ensure and restarts without rewriting BSON', async () => {
      const before = await read();
      assert.ok(before);
      const indexes = await rows().indexes();
      assert.ok(indexes.some(index => index.name === indexName));
      const inspection = await prepare('inspect');
      assert.equal(inspection.ready, false);
      assert.deepEqual(inspection.groups.filter(group => group.index !== 'ready').map(group =>
        [group.group, group.name, group.index]), [['figshare', indexName, 'missing']]);
      await assert.rejects(initializeOwnedFigsharePersistence(owner!), /not ready/);
      assert.deepEqual(await read(), before);
      assert.deepEqual(await rows().indexes(), indexes);

      assert.equal((await prepare('ensure')).ready, true);
      const after = await read();
      assert.ok(after);
      assert.equal(after.articleKey, '55');
      assert.equal(after.namespaceKey, config.connection.baseUrl);
      assert.equal(Number(after.revision), Number(before.revision) + 1);
      assert.equal(after.articleId._bsontype, 'Double');
      assert.deepEqual(after.articleId, before.articleId);
      assert.deepEqual(after.binding, before.binding);
      assert.equal((await prepare('ensure')).ready, true);
      assert.deepEqual(await read(), after);
      await persistence.cleanupPersistence(owner!);
      persistence.initializeOwnedPersistence(owner!);
      await initializeOwnedFigsharePersistence(owner!);
      const active = persistence.getFigshareSyncRepository(owner!);
      assert.equal((await active.get(oid))?.articleId, '55');
      assert.deepEqual(await read(), after);
    });

    it('blocks deployment ensure on a physical index conflict without backfilling historical rows', async () => {
      await rows().dropIndex(indexName);
      await rows().createIndex({ oid: 1, namespaceKey: 1 }, { name: indexName });
      const before = await read();
      assert.ok(before);
      const indexes = await rows().indexes();
      for (const mode of ['inspect', 'ensure'] as const) {
        const result = await prepare(mode);
        assert.equal(result.ready, false);
        assert.ok(result.groups.some(group =>
          group.group === 'figshare' && group.name === indexName && group.index === 'conflicting'));
        assert.deepEqual(await read(), before);
        assert.deepEqual(await rows().indexes(), indexes);
      }
    });
  });

  it('withholds source acknowledgement on a lost import reply or an incomplete per-kind reread', async () => {
    const record = await seed();
    const storage = collaborators.RecordsService.getFigshareIntentStorage();
    const acknowledge = sinon.spy(storage, 'acknowledgeFigshareIntent');
    const persist = store.importSource.bind(store);
    const lost = sinon.stub(store, 'importSource').callsFake(async (...args) => {
      await persist(...args);
      throw new Error('lost import reply');
    });
    await assert.rejects(importRecordIntent(store, record), /lost import reply/);
    lost.restore();
    const durable = await requiredState('record-1');
    assert.equal(durable.work.sync.requested, 1);
    const incomplete = structuredClone(durable);
    incomplete.work.sync.sourceGeneration = 0;
    const read = sinon.stub(store, 'get').resolves(incomplete);
    await assert.rejects(importRecordIntent(store, record), /acknowledgment withheld/);
    read.restore();
    assert.equal(acknowledge.callCount, 0);
    await importRecordIntent(store, record);
    assert.equal(acknowledge.callCount, 1);
    assert.equal((await requiredState('record-1')).work.sync.requested, 1);
    acknowledge.restore();
  });

  it('rejects unrelated duplicate keys privately without reporting a binding conflict', async () => {
    await store.initialise('private-a', 'brand-1');
    await store.initialise('private-b', 'brand-1');
    await db.collection('figsharesync').createIndex({ waitingReason: 1 }, { unique: true, sparse: true });
    const setReason = (state: FigshareSyncModel) => { state.waitingReason = 'private-value'; };
    await store.change('private-a', setReason);
    await assert.rejects(store.change('private-b', setReason), error => {
      assert.match(String(error), /unknown outcome/);
      assert.doesNotMatch(String(error), /private-value|binding conflict|duplicate key/i);
      return true;
    });
    assert.equal((await requiredState('private-b')).waitingReason, undefined);
  });

  it('retains safe Int32, Long and Double storage types across observation requests and worker leases', async () => {
    for (const value of [new Int32(55), Long.fromString('9007199254740991'), new Double(57)]) {
      const oid = String(value);
      await historicalBinding(oid, value);
      await persistence.ensureFigsharePersistenceIndexes(owner!);
      await store.request(oid, 'observe', 1);
      const locked = await store.claim(oid, 'brand-1', 'worker', 60000);
      assert.ok(locked);
      assert.equal(present(locked.binding).articleId, oid);
      await store.change(oid, () => {}, 'worker');
      const saved = await db.collection('figsharesync').findOne({ oid }, { promoteValues: false });
      assert.equal(saved?.articleKey, oid);
      for (const id of [saved?.articleId, saved && present(saved.binding).articleId]) {
        assert.equal(id._bsontype, value._bsontype);
        assert.equal(String(id), oid);
      }
    }
  });

  for (const value of [Long.fromString('9007199254740992'), Long.fromString('9007199254740993'), new Double(2 ** 53),
    Decimal128.fromString('55'), new Double(55.5)]) {
    it('quarantines historical ' + value._bsontype + ' ' + value + ' without rewriting its type or allowing a competing publish', async () => {
      await historicalBinding('prior', value);
      await persistence.ensureFigsharePersistenceIndexes(owner!);
      await assert.rejects(store.request('prior', 'observe'), /binding conflict/);
      const saved = await db.collection('figsharesync').findOne({ oid: 'prior' }, { promoteValues: false });
      assert.equal(saved?.articleKey, undefined);
      assert.equal(saved?.status, 'repair_required');
      assert.match(saved?.error.message, /safe integer/);
      for (const id of [saved?.articleId, saved && present(saved.binding).articleId]) {
        assert.equal(id._bsontype, value._bsontype);
        assert.equal(String(id), String(value));
      }
      articles.push({ id: 55, account_id: 1, files: [], version: 1, is_public: false });
      await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { [config.record.articleIdPath]: String(value) } });
      await run();
      const current = await requiredState('record-1');
      assert.equal(current.status, 'repair_required');
      assert.equal(current.binding, undefined);
      assert.ok(requests.every(request => request.method === 'GET'));
    });
  }

  for (const ids of [['055', '55'], ['55', '055']]) {
    it('reserves 55 and blocks both historical rows in order ' + ids.join(', '), async () => {
      for (const id of ids) await historicalBinding(id, id);
      await persistence.ensureFigsharePersistenceIndexes(owner!);
      assert.equal(await db.collection('figsharesync').countDocuments({ articleKey: '55' }), 1);
      for (const oid of ids) {
        const row = await requiredState(oid);
        assert.equal(row.status, 'repair_required');
        assert.equal(row.bindingConflict, true);
        assert.equal(row.articleId, oid);
        assert.equal(await store.claim(oid, 'brand-1', 'worker', 60000), null);
      }
    });
  }

  it('reserves a padded historical ID against a fresh worker importing its canonical ID', async () => {
    await historicalBinding('prior', '055');
    await persistence.ensureFigsharePersistenceIndexes(owner!);
    articles.push({ id: 55, account_id: 1, files: [], version: 1, is_public: false });
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { [config.record.articleIdPath]: '55' } });
    await run();
    const prior = await requiredState('prior');
    assert.equal(prior.articleKey, '55');
    assert.equal(prior.status, 'repair_required');
    const competing = await requiredState('record-1');
    assert.equal(competing.status, 'repair_required');
    assert.equal(competing.binding, undefined);
    assert.ok(requests.every(request => request.method === 'GET'));
  });

  it('refuses to publish an existing binding whose record contains a padded legacy reference', async () => {
    await historicalBinding('record-1', '55');
    await persistence.ensureFigsharePersistenceIndexes(owner!);
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { [config.record.articleIdPath]: '055' } });
    await run();
    assert.equal((await requiredState('record-1')).status, 'repair_required');
    assert.ok(requests.every(request => request.method === 'GET'));
  });

  it('excludes unbound rows from exclusive namespace/article binding and prevents owner-based duplicates', async () => {
    await store.initialise('a', 'brand-1'); await store.initialise('b', 'brand-1');
    await store.change('a', (s: FigshareSyncModel) => { s.namespace = 'HTTPS://EXAMPLE.ORG:443/api/'; s.articleId = '51'; });
    await assert.rejects(store.change('b', (s: FigshareSyncModel) => {
      s.namespace = 'https://example.org/api'; s.articleId = '51';
    }), /duplicate key/);
    assert.equal((await requiredState('a')).namespaceKey, 'https://example.org/api');
    await store.change('a', (s: FigshareSyncModel) => { delete s.articleId; });
    assert.equal((await requiredState('a')).namespaceKey, undefined);
    await store.change('b', (s: FigshareSyncModel) => { s.namespace = 'https://example.org/api'; s.articleId = '51'; });
  });
  it('replays imported generations idempotently after an acknowledgment crash', async () => {
    const record = await seed(); await store.importSource('record-1', 'brand-1', record.figshareSyncIntent);
    await importRecordIntent(store, record); await importRecordIntent(store, record);
    assert.equal((await requiredState('record-1')).work.sync.requested, 1);
  });
  it('imports beyond paused brands and isolates invalid configuration before delivering due work', async () => {
    const source = await seed();
    await db.collection('records').insertMany(Array.from({ length: 100 }, (_, i) => ({ ...source, redboxOid: `paused-${String(i).padStart(3, '0')}`, metaMetadata: { ...source.metaMetadata, brandId: 'paused' } })));
    await db.collection('records').insertOne({ ...source, redboxOid: 'bad-config', metaMetadata: { ...source.metaMetadata, brandId: 'bad' } });
    await store.initialise('bad-import', 'previous-brand');
    await db.collection('records').insertOne({ ...source, redboxOid: 'bad-import' });
    setCollaborators({ BrandingService: { getBrandById: (id: string) => ({ id, name: id }), getBrand: () => ({ name: 'brand-1' }) },
      AppConfigService: { getAppConfigurationForBrand: (name: string) => ({ figsharePublishing: name === 'paused' ? { ...config, processing: { ...config.processing, enabled: false } } : name === 'bad' ? { ...config, processing: { ...config.processing, observationMs: undefined }, queue: { ...config.queue, publishAfterUploadDelay: 'tomorrow at noon' } } : config }) } });
    let deliveries = 0;
    setCollaborators({ AgendaQueueService: { scheduleUnique: async () => { deliveries++; } } });
    await dispatchFigshare();
    assert.equal(deliveries, 1);
    assert.ok(await requiredState('record-1'));
    assert.equal(await db.collection('records').countDocuments({ 'figshareSyncIntent.pending': true }), 102);
  });
  it('dispatches eligible work queued behind more than a page of paused due records', async () => {
    const source = await seed();
    await importRecordIntent(store, source);
    await db.collection('records').insertMany(Array.from({ length: 120 }, (_, i) => ({ ...source, redboxOid: `bad-${String(i).padStart(3, '0')}`, metaMetadata: { ...source.metaMetadata, brandId: 'bad' } })));
    for (let i = 0; i < 120; i++) {
      const oid = `bad-${String(i).padStart(3, '0')}`;
      await store.initialise(oid, 'bad'); await store.change(oid, (s: FigshareSyncModel) => { s.work.sync.dueAt = 1; });
    }
    setCollaborators({ BrandingService: { getBrandById: (id: string) => ({ id, name: id }), getBrand: () => ({ name: 'brand-1' }) },
      AppConfigService: { getAppConfigurationForBrand: (name: string) => ({ figsharePublishing: name === 'bad' ? { ...config, processing: { ...config.processing, observationMs: undefined }, queue: { ...config.queue, publishAfterUploadDelay: 'tomorrow at noon' } } : config }) } });
    const delivered: string[] = [];
    setCollaborators({ AgendaQueueService: { scheduleUnique: async (_name: string, _schedule: string | Date, data: { oid: string }) => { delivered.push(data.oid); } } });
    await dispatchFigshare();
    assert.deepEqual(delivered, ['record-1']);
    assert.ok((await requiredState('bad-000')).dispatchUntil > Date.now() + 60000);
  });
  it('keeps paging past visited due rows after their dispatch cooldown expires mid-run', async () => {
    await importRecordIntent(store, await seed());
    for (let i = 0; i < 120; i++) {
      const oid = `slow-${String(i).padStart(3, '0')}`;
      await store.initialise(oid, 'brand-1'); await store.change(oid, (s: FigshareSyncModel) => { s.work.sync.dueAt = 1; });
    }
    const claim=store.dispatchClaim;
    // Simulate a cooldown that has already lapsed by the time the next page is read.
    store.dispatchClaim = async function (oid: string) {
      await claim(oid);await db.collection('figsharesync').updateOne({oid},{$set:{dispatchUntil:0}}); return true;
    };
    const delivered: string[] = [];
    setCollaborators({ AgendaQueueService: { scheduleUnique: async (_name: string, _schedule: string | Date, data: { oid: string }) => { delivered.push(data.oid); } } });
    try { await dispatchFigshare(); } finally { store.dispatchClaim=claim; }
    assert.equal(delivered.length, 121); assert.ok(delivered.includes('record-1'));
  });
  for (const [setting, legacy] of [['observationMs', 'publishAfterUploadDelay'], ['cleanupMs', 'uploadedFilesCleanupDelay']] as const) {
    for (const imported of [false, true]) {
      it(`pauses invalid ${setting} configuration without losing ${imported ? 'imported' : 'pending'} work, and resumes after correction`, async () => {
        if (imported) await importRecordIntent(store, await seed());
        const processing = { ...config.processing! };
        Reflect.deleteProperty(processing, setting);
        config.queue[legacy] = 'tomorrow at noon';
        setCollaborators({ AppConfigService: { getAppConfigurationForBrand: () => ({ figsharePublishing: { ...config, processing } }) } });
        let deliveries = 0;
        setCollaborators({ AgendaQueueService: { scheduleUnique: async () => { deliveries++; } } });
        for (let attempt = 0; attempt < 3; attempt++) {
          await service.wakeFigshareRecord('record-1'); await dispatchFigshare(); await run();
        }
        assert.equal(deliveries, 0); assert.equal(requests.length, 0); assert.equal(traceStarts, 0); assert.equal(traceFailures, 0);
        const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
        assert.equal(record.figshareSyncIntent.pending, !imported);
        if (imported) assert.equal((await requiredState('record-1')).work.sync.processed, 0);

        const summary = await figshareLiveSummary('record-1', record);
        assert.equal(summary.status, 'failed'); assert.equal(summary.outcome.state, 'configuration_error');
        assert.ok(summary.message); assert.match(summary.message, new RegExp(`processing.${setting}`));
        assert.ok(!JSON.stringify(summary).includes('test-token'));
        processing[setting] = 900000;
        await run();
        assert.equal(articles.length, 1); assert.equal((await requiredState('record-1')).work.sync.processed, 1);
        const fresh = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
        assert.equal((await figshareLiveSummary('record-1', fresh)).outcome.state, 'review');
      });
    }
  }
  it('requires and verifies an explicit owner for an unbound article with owner-based reads', async () => {
    config.impersonation.enabled = true; config.impersonation.operations.read = 'owner';
    articles.push({ id: 51, account_id: 101, title: 'Existing private article', files: [], version: 1, is_public: false });
    const options = { action: 'link', oid: 'record-1', articleId: '51', username: 'admin' };
    await assert.rejects(figshareAdmin(options), /requires --owner-id/);
    await assert.rejects(figshareAdmin({ ...options, ownerId: 'not-an-account' }), /numeric/);
    await assert.rejects(figshareAdmin({ ...options, ownerId: '202', apply: true }), /owner does not match/);
    assert.equal(await store.get('record-1'), null);
    const preview = await figshareAdmin({ ...options, ownerId: '101' });
    assert.equal(preview.ownerId, '101'); assert.equal(preview.dryRun, true);
    assert.equal(await store.get('record-1'), null);
    await figshareAdmin({ ...options, ownerId: '101', apply: true });
    assert.equal(present((await requiredState('record-1')).binding).ownerId, '101');
    assert.equal(requests.filter(r => r.path === '/account/articles/51').at(-1)!.query.get('impersonate'), '101');
    assert.ok(requests.every(r => r.method === 'GET'));
  });
  it('reuses the verified owner for the same article even after the record CI changes', async () => {
    config.impersonation.enabled = true; config.impersonation.operations.read = 'owner';
    articles.push({ id: 51, account_id: 101, title: 'Original owner', files: [], version: 1, is_public: false });
    const options = { action: 'link', oid: 'record-1', articleId: '51', username: 'admin', apply: true };
    await figshareAdmin({ ...options, ownerId: '101' });
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.contributor_ci': { dc_identifier: 'different-ci', email: 'other@example.org' } } });
    await figshareAdmin(options);
    assert.equal(present((await requiredState('record-1')).binding).ownerId, '101');
    await assert.rejects(figshareAdmin({ ...options, ownerId: '202' }), /differs from the verified binding/);
    assert.equal(requests.filter(r => r.path === '/account/articles/51').at(-1)!.query.get('impersonate'), '101');
    assert.ok(requests.every(r => r.method === 'GET'));
  });
  it('requires the new article owner on relink and rejects missing remote ownership evidence', async () => {
    config.impersonation.enabled = true; config.impersonation.operations.read = 'owner';
    articles.push({ id: 51, account_id: 101, title: 'Original', files: [], version: 1, is_public: false });
    articles.push({ id: 52, account_id: 202, title: 'Replacement', files: [], version: 1, is_public: false });
    await figshareAdmin({ action: 'link', oid: 'record-1', articleId: '51', ownerId: '101', username: 'admin', apply: true });
    const options = { action: 'relink', oid: 'record-1', articleId: '52', username: 'admin', apply: true };
    await assert.rejects(figshareAdmin(options), /requires --owner-id/);
    await assert.rejects(figshareAdmin({ ...options, ownerId: '101' }), /owner does not match/);
    delete articles[1].account_id;
    await assert.rejects(figshareAdmin({ ...options, ownerId: '202' }), /owner does not match/);
    assert.equal(present((await requiredState('record-1')).binding).articleId, '51');
    articles[1].account_id = 202;
    await figshareAdmin({ ...options, ownerId: '202' });
    assert.equal(present((await requiredState('record-1')).binding).articleId, '52');
    assert.equal(present((await requiredState('record-1')).binding).ownerId, '202');
    assert.equal(requests.filter(r => r.path === '/account/articles/52').at(-1)!.query.get('impersonate'), '202');
    assert.ok(requests.every(r => r.method === 'GET'));
  });
  it('clears an observed publication checkpoint when relinking a different article', async () => {
    await run();
    await store.change('record-1', (s: FigshareSyncModel) => { present(s.publish).outcome = 'observed'; });
    articles.push({ id: 52, account_id: 1, title: 'Replacement', files: [], version: 1, is_public: false });
    const mutationCount = requests.filter(r => r.method !== 'GET').length;
    await figshareAdmin({ action: 'relink', oid: 'record-1', articleId: '52', username: 'admin', apply: true });
    const state = await requiredState('record-1');
    assert.equal(present(state.binding).articleId, '52');
    assert.equal(state.publish, undefined);
    assert.equal(state.publication, 'private');
    assert.equal(requests.filter(r => r.method !== 'GET').length, mutationCount);
  });
  it('checks live mutations once at transport and still guards customer overrides', async () => {
    articles.push({ id: 51, account_id: 1, title: 'Initial', files: [], version: 1, is_public: false });
    const operations: string[] = [];
    await figshareExecution.run({ signal: new AbortController().signal,
      guard: async (operation: string) => { operations.push(operation); },
      metadata: async (_id: string, payload: unknown, send: (payload: unknown) => Promise<unknown>) => send(payload)
    }, async () => {
      const raw = makeLiveClient(config, { brandId: 'brand-1', recordOid: 'record-1' });
      const client = workerClient(raw);
      await client.updateArticle('51', { title: 'Updated' });
      await client.uploadFilePart(`${config.connection.baseUrl}/upload/parts`, 1, Buffer.from('bytes'));
      await client.publishArticle('51');
      assert.deepEqual(operations, ['metadata', 'assets', 'publish']);
      const custom = workerClient({ ...raw, updateArticle: async () => ({ id: 51 }) });
      await custom.updateArticle('51', { title: 'Custom' });
      assert.deepEqual(operations, ['metadata', 'assets', 'publish', 'metadata']);
    });
  });
  it('coalesces duplicate deliveries into one create and one publish', async () => {
    await Promise.all([run(), run(), run()]);
    assert.equal(articles.length, 1); assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
    assert.equal(present((await requiredState('record-1')).binding).articleId, '51');
    await run(); assert.equal(articles.length, 1); assert.equal(traceStarts, 1); assert.equal(traceFailures, 0);
  });
  it('preserves category rejection diagnostics from the metadata request through the worker catch', async () => {
    metadataFailure = true;
    await run();
    const state = await requiredState('record-1');
    assert.equal(state.status, 'failed');
    assert.equal(state.error!.category, 'http:404');
    assert.equal(traceFailures, 1);
    assert.equal(failureDetails.httpStatusCode, 404);
    assert.match(failureDetails.errorDetail, /Not allowed to set category Other engineering in article/);
    assert.equal(failureDetails.responseSummary.articleId, '51');
    assert.equal(failureDetails.responseSummary.attempts, 1);
    assert.deepEqual(failureDetails.responseSummary.error, {
      code: 'EntityNotFound', message: 'Entity not found: Not allowed to set category Other engineering in article.',
      method: 'put', endpoint: '/account/articles/51',
    });
  });
  it('recovers an article hidden behind HTTP 400, retains failure, and updates it after correction', async () => {
    createFailure = 400; await run();
    let state = await requiredState('record-1'); assert.equal(state.status, 'failed'); assert.equal(present(state.binding).articleId, '51'); assert.equal(present(state.create).outcome, 'failed');
    assert.equal(traceFailures, 1); assert.equal(requests.filter(r => r.method === 'PUT').length, 0);
    createFailure = undefined; await seed(2); await run();
    state = await requiredState('record-1'); assert.equal(articles.length, 1); assert.equal(articles[0].title, 'title-2'); assert.equal(present(state.create).outcome, 'failed');
    assert.equal(traceStarts, 2); assert.equal(traceCompletions, 1);
  });
  it('reuses its article after a rejected publish and retries only after a corrected source save', async () => {
    publishFailure = 400;
    await run();
    let state = await requiredState('record-1');
    assert.equal(state.status, 'failed');
    assert.equal(present(state.publish).outcome, 'rejected');
    assert.equal(present(state.binding).articleId, '51');
    assert.equal(articles.length, 1);

    publishFailure = undefined;
    await seed(2);
    await run();
    state = await requiredState('record-1');
    assert.equal(articles.length, 1);
    assert.equal(articles[0].title, 'title-2');
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 2);
    assert.equal(state.status, 'waiting');
    assert.equal(present(state.publish).outcome, 'accepted');
  });
  it('does not publish a generation superseded during metadata update', async () => {
    mutateOnUpdate = async () => { await seed(2); };
    await run(); assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
    await run(); assert.equal(articles.length, 1); assert.equal(articles[0].title, 'title-2'); assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
  });
  for (const publishMode of ['immediate', 'afterUploadsComplete', 'manual'] as const) {
    it(`waits quietly for a private article through repeated legacy scans (${publishMode})`, async () => {
      config.article.publishMode = publishMode;
      config.workflow.transitionJob = { ...config.workflow.transitionJob, enabled: true, targetStep: 'published', figshareTargetFieldKey: 'status', figshareTargetFieldValue: 'public' };
      await run();
      articles[0].status = 'private';
      const mutations = requests.filter(r => r.method !== 'GET').length;
      setCollaborators({ AgendaQueueService: { scheduleUnique: async (name: string) => { assert.equal(name, 'Figshare-SyncRecord'); await run(); } } });
      for (let day = 0; day < 20; day++) {
        await store.change('record-1', (s: FigshareSyncModel) => { s.work.observe.dueAt = Date.now() - 1; s.dispatchUntil = 0; });
        await service.transitionRecordWorkflowFromFigshareArticlePropertiesJob({});
      }
      const state = await requiredState('record-1');
      const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;

      const summary = await figshareLiveSummary('record-1', record);
      assert.equal(state.status, 'waiting'); assert.equal(state.error, undefined);
      assert.equal(state.waitingReason, publishMode === 'manual' ? 'manual_publication' : 'review');
      assert.equal(summary.status, 'pending'); assert.equal(summary.outcome.severity, 'pending');
      assert.equal(record.workflow.stage, 'queued');
      assert.equal(traceStarts, 1); assert.equal(traceFailures, 0); assert.equal(traceCompletions, 1);
      assert.equal(requests.filter(r => r.method !== 'GET').length, mutations);
      assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, publishMode === 'manual' ? 0 : 1);
    });
  }
  for (const status of [503, 403]) {
    it(`clears a recovered observation error before waiting for private article review (${status})`, async () => {
      await run(); articles[0].status = 'private';
      articleReadFailure = status;
      await store.change('record-1', (s: FigshareSyncModel) => { s.work.observe.dueAt = Date.now() - 1; });
      await run();
      let state = await requiredState('record-1');
      assert.equal(state.status, status === 503 ? 'retrying' : 'failed');
      assert.equal(state.error!.kind, 'observe'); assert.equal(state.error!.count, 1);
      articleReadFailure = undefined;
      await store.request('record-1', 'observe', Date.now() - 1);
      await run();
      state = await requiredState('record-1');
      assert.equal(state.status, 'waiting'); assert.equal(state.waitingReason, 'review');
      assert.equal(state.error, undefined); assert.equal(traceStarts, 1); assert.equal(traceFailures, 0);

      const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
      assert.equal((await figshareLiveSummary('record-1', record)).status, 'pending');
      articleReadFailure = status;
      await store.change('record-1', (s: FigshareSyncModel) => { s.work.observe.dueAt = Date.now() - 1; });
      await run();
      assert.equal((await requiredState('record-1')).error!.count, 1);
    });
  }
  it('keeps a genuine terminal source failure visible during private article polling', async () => {
    await run();
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.sync.requested++; s.work.sync.dueAt = null; s.work.observe.dueAt = Date.now() - 1;
      s.error = { kind: 'sync', category: 'http:400', message: 'invalid metadata', count: 1, firstAt: '', lastAt: '', terminal: true };
    });
    await run();

    const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
    assert.equal((await requiredState('record-1')).error!.message, 'invalid metadata');
    assert.equal((await figshareLiveSummary('record-1', record)).status, 'failed');
    assert.equal(traceStarts, 1); assert.equal(traceFailures, 0);
  });
  it('does no work for an incomplete create save', async () => {
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'figshareSyncIntent.readiness': 'initialising' } });
    await run(); assert.equal(requests.length, 0); assert.equal(articles.length, 0);
  });
  it('keeps cleanup-only intent from authorising metadata or publication', async () => {
    const source = intent(); source.intents = [{ kind: 'cleanup', policyId: 'cleanup', condition: '' }];
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { figshareSyncIntent: source } });
    await run(); assert.equal(requests.filter(r => r.method !== 'GET').length, 0);
  });
  it('creates as the researcher but updates and publishes with the token account', async () => {
    config.impersonation = { ...new FigsharePublishing().impersonation, enabled: true };
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.contributor_ci': { dc_identifier: 'ci-1', email: 'ci@example.org' } } });
    await run();
    const create = requests.find(r => r.method === 'POST' && r.path === '/account/articles')!;
    assert.equal(create.body.impersonate, '101');
    for (const request of requests.filter(r => r.method === 'PUT' || r.path.endsWith('/publish'))) assert.equal(request.body.impersonate, undefined);
    const recoveredReads = requests.filter(r => r.method === 'GET' && r.query.has('impersonate'));
    assert.ok(recoveredReads.some(r => r.query.get('impersonate') === '101'));
  });
  it('places owner identity in GET/DELETE queries and JSON bodies, leaving uploader traffic untouched', async () => {
    config.impersonation = { ...new FigsharePublishing().impersonation, enabled: true, operations: { create: 'owner', recovery: 'owner', read: 'owner', metadata: 'owner', assets: 'owner', embargo: 'owner', publish: 'owner' } };
    articles.push({ id: 51, title: 'article', files: [{ id: 11 }] });
    const client = makeLiveClient(config, { oid: 'record-1', brandId: 'brand-1', correlationId: 'transport', triggerSource: 'test' });
    await figshareExecution.run({ binding: { namespace: config.connection.baseUrl, accountId: '1', ownerId: '101', articleId: '51' }, signal: new AbortController().signal,
      guard: async () => {}, metadata: async (_id: string, payload: unknown, send: (value: unknown) => Promise<unknown>) => send(payload)
    }, async () => {
      await client.getArticle('51'); await client.deleteArticleFile('51', '11'); await client.updateArticle('51', { title: 'updated' });
      await client.uploadFilePart(`${config.connection.baseUrl}/upload/token`, 1, Buffer.from('binary payload'));
    });
    for (const request of requests.filter(r => ['GET', 'DELETE'].includes(r.method))) assert.equal(request.query.get('impersonate'), '101');
    assert.equal(requests.find(r => r.method === 'PUT' && r.path.includes('/account/'))!.body.impersonate, '101');
    const upload = requests.find(r => r.path.startsWith('/upload/'))!;
    assert.equal(upload.query.has('impersonate'), false); assert.equal(upload.authorization, undefined);
  });
  it('recovers under the original owner after delayed visibility and a changed CI', async () => {
    config.impersonation = { ...new FigsharePublishing().impersonation, enabled: true };
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.contributor_ci': { dc_identifier: 'ci-1' } } });
    createFailure = 400; hideArticles = true; await run();
    assert.equal(present((await requiredState('record-1')).binding).articleId, undefined);
    createFailure = undefined; hideArticles = false; await seed(2);
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.contributor_ci': { dc_identifier: 'different-ci' } } });
    await run();
    assert.equal(articles.length, 1); assert.equal(present((await requiredState('record-1')).binding).ownerId, '101');
    assert.ok(requests.some(r => r.path === '/account/articles' && r.method === 'GET' && r.query.get('impersonate') === '101'));
  });
  it('refuses to bind or resume a file targeted by a pending delete', async () => {
    await run();
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.receipts.push({ key: 'receipt', articleId: '51', fileId: '11', localId: 'local', digest: 'sha256',
        size: 10, name: 'data', kind: 'hosted', state: 'deleting', desired: false });
    });
    for (const action of ['bind-file', 'resume-upload']) {
      await assert.rejects(figshareAdmin({ action, username: 'admin', oid: 'record-1', receipt: 'receipt', fileId: '11', apply: true }), /unresolved deletion/);
    }
    assert.equal((await requiredState('record-1')).receipts[0].state, 'deleting');
  });
  it('requires matching file evidence and a free lease for an explicit upload repair', async () => {
    config.impersonation.enabled = true;
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.contributor_ci': { dc_identifier: 'ci-1', email: 'ci@example.org' } } });
    await run();
    config.impersonation.operations.assets = 'owner';
    const md5 = '0123456789abcdef0123456789abcdef';
    articles[0].files = [{ id: 11, size: 10, status: 'created', supplied_md5: md5 }];
    await store.change('record-1', (s: FigshareSyncModel) => { s.receipts.push({ key: 'receipt', articleId: '51', localId: 'local', digest: 'sha256', md5, size: 10, name: 'data', kind: 'hosted', state: 'initialising', desired: true }); });
    await assert.rejects(figshareAdmin({ action: 'bind-file', username: 'admin', oid: 'record-1', receipt: 'receipt', fileId: '11', apply: true }), /resume-upload/);
    await figshareAdmin({ action: 'resume-upload', username: 'admin', oid: 'record-1', receipt: 'receipt', fileId: '11' });
    assert.equal((await requiredState('record-1')).receipts[0].fileId, undefined);
    await figshareAdmin({ action: 'resume-upload', username: 'admin', oid: 'record-1', receipt: 'receipt', fileId: '11', apply: true });
    assert.equal((await requiredState('record-1')).receipts[0].resumeApproved, true);
    assert.equal(requests.filter(r => r.path === '/account/articles/51/files/11').at(-1)!.query.get('impersonate'), '101');
    await store.claim('record-1', 'brand-1', 'running', 60000);
    await assert.rejects(figshareAdmin({ action: 'resume-upload', username: 'admin', oid: 'record-1', receipt: 'receipt', fileId: '11', apply: true }), /active worker/);
  });
  it('shows unimported work and terminal sync failure without exposing operation identities', async () => {

    let record: Record<string, unknown> = await seed();
    let summary = await figshareLiveSummary('record-1', record);
    assert.equal(summary.outcome.state, 'queued');
    await run();
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.sync.requested++; s.status = 'waiting'; s.error = { category: 'repair', message: 'needs repair', count: 1, firstAt: '', lastAt: '', terminal: true };
    });
    record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
    summary = await figshareLiveSummary('record-1', record);
    assert.equal(summary.outcome.state, 'repair_required');
    for (const secret of ['ownerId', 'accountId', 'token', 'receipts']) assert.equal(JSON.stringify(summary).includes(secret), false);
  });
  it('reports a rejected publication instead of waiting for confirmation and preserves genuine waits', async () => {

    await run();
    const record = await db.collection('records').findOne({ redboxOid: 'record-1' });
    const summary = () => figshareLiveSummary('record-1', record);
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.status = 'waiting';
      s.waitingReason = 'publication_confirmation';
    });
    assert.equal((await summary()).outcome.labelKey, '@figshare-live-publication_confirmation');
    await store.change('record-1', (s: FigshareSyncModel) => { present(s.publish).outcome = 'rejected'; });
    const rejected = await summary();
    assert.equal(rejected.outcome.state, 'publication_rejected');
    assert.equal(rejected.outcome.labelKey, '@figshare-live-publication_rejected');
    assert.equal(present(rejected.keyResult).publication, 'pending');
    await store.change('record-1', (s: FigshareSyncModel) => { s.waitingReason = 'curation'; });
    assert.equal((await summary()).outcome.labelKey, '@figshare-live-curation');
  });
  it('keeps a rejected resubmission visible when the next observation changes the wait to review', async () => {

    const oid = 'record-1';
    config.article.curationLock = { enabled: true, statusField: 'status', targetValue: 'curating' };
    await run();
    articles[0].status = 'returned';
    const confirmedReturn = present((await requiredState(oid)).publish).submittedAt;
    await figshareAdmin({ action: 'reset-publish', username: 'admin', oid, apply: true, confirmedReturn });
    publishFailure = 400;
    await seed(2);
    await run();
    assert.equal(present((await requiredState(oid)).publish).outcome, 'rejected');
    await figshareAdmin({ action: 'resume', username: 'admin', oid, apply: true });
    await run();
    const record = await db.collection('records').findOne({ redboxOid: oid });
    const { work, waitingReason } = await requiredState(oid);
    assert.equal(waitingReason, 'publication_confirmation');
    assert.equal((await figshareLiveSummary(oid, record)).outcome.state, 'publication_rejected');

    // Run the scheduled observation before the next sync, without rewriting either deadline.
    const observationDue = present(work.observe.dueAt);
    assert.ok(observationDue < present(work.sync.dueAt));
    const now = Date.now;
    try {
      Date.now = () => observationDue;
      await run();
    } finally {
      Date.now = now;
    }
    const observed = await requiredState(oid);
    assert.equal(observed.waitingReason, 'review');
    assert.equal(present(observed.publish).outcome, 'rejected');
    const summary = await figshareLiveSummary(oid, record);
    assert.equal(summary.outcome.state, 'publication_rejected');
    assert.equal(summary.outcome.labelKey, '@figshare-live-publication_rejected');
  });
  it('observes manual publication once and does not submit or grow audit history on later polls', async () => {
    config.article.publishMode = 'manual'; await run();
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
    Object.assign(articles[0], { is_public: true, published_date: '2026-01-01', version: 2 });
    for (let observation = 0; observation < 5; observation++) {
      await store.change('record-1', (s: FigshareSyncModel) => { s.work.observe.requested++; s.work.observe.dueAt = Date.now() - 1; });
      await run();
    }
    assert.equal((await requiredState('record-1')).status, 'synced'); assert.equal(traceStarts, 2); assert.equal(traceFailures, 0);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
  });
  it('freezes every mutation while the configured curation lock is present', async () => {
    await run();
    config.article.curationLock = { enabled: true, statusField: 'status', targetValue: 'curating' };
    articles[0].status = 'curating'; await seed(2); const before = requests.filter(r => r.method !== 'GET').length;
    await run(); assert.equal(requests.filter(r => r.method !== 'GET').length, before);
    assert.ok(['curation', 'publication_confirmation'].includes((await requiredState('record-1')).waitingReason!));
  });
  it('separates source actor authorization from execution conditions and maintenance writes', async () => {
    const record = await seed();
    const recordType = { hooks: { onUpdate: { pre: [{ function: 'figshare.validateFigshareRecord', options: {
      triggerCondition: '<%= user.username === "researcher" %>', executionCondition: '<%= record.workflow.stage === "queued" %>'
    } }] } } };
    const prepared = prepareSourceIntent(record, recordType, ['onUpdate'], { username: 'researcher' }, false);
    assert.equal(prepared.intents.length, 1); assert.equal(prepared.requestedBy, 'researcher');
    assert.equal(prepareSourceIntent(record, recordType, ['onUpdate'], { username: 'service' }, false).intents.length, 0);
    assert.equal(prepareSourceIntent(record, recordType, ['onUpdate'], { username: 'researcher' }, false, true), undefined);
  });
  it('completes publication observation after a failed save abandons its only intent', async () => {
    await run();
    Object.assign(articles[0], { is_public: true, published_date: '2026-01-01', version: 2 });
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { 'figshareSyncIntent.generation': 2, 'figshareSyncIntent.pending': true, 'figshareSyncIntent.readiness': 'abandoned' } });
    await store.change('record-1', (s: FigshareSyncModel) => { s.work.observe.dueAt = Date.now() - 1; });
    await run();
    const state = await requiredState('record-1');
    assert.equal(state.status, 'synced'); assert.equal(state.waitingReason, undefined); assert.equal(present(state.publish).outcome, 'observed');
  });
  it('backs off due work for a paused brand instead of redelivering it on every dispatch', async () => {
    await importRecordIntent(store, await seed());
    config.processing!.enabled = false;
    let deliveries = 0;
    setCollaborators({ AgendaQueueService: { scheduleUnique: async () => { deliveries++; } } });
    await dispatchFigshare();
    assert.equal(deliveries, 0); assert.ok((await requiredState('record-1')).dispatchUntil > Date.now() + 60000);
    config.processing!.enabled = true;
    await store.change('record-1', (s: FigshareSyncModel) => { s.dispatchUntil = 0; });
    await dispatchFigshare(); assert.equal(deliveries, 1);
  });
  it('discards a create refused before sending and creates once for the newer save', async () => {
    const change = store.change.bind(store);
    let saved = false;
    store.change = async (oid: string, fn: (s: FigshareSyncModel) => void, owner?: string) => {
      const result = await change(oid, fn, owner);
      // A researcher saves between persisting the create operation and sending it.
      if (result.create && !result.binding?.articleId && !saved) { saved = true; await seed(2); }
      return result;
    };
    await run();
    let state = await requiredState('record-1');
    assert.equal(requests.filter(r => r.method === 'POST' && r.path === '/account/articles').length, 0);
    assert.equal(state.create, undefined); assert.equal(state.binding, undefined); assert.equal(state.waitingReason, 'newer_save');
    await store.change('record-1', (s: FigshareSyncModel) => { s.work.sync.dueAt = Date.now() - 1; });
    await run();
    state = await requiredState('record-1');
    assert.equal(articles.length, 1); assert.equal(articles[0].title, 'title-2'); assert.equal(present(state.binding).articleId, '51');
  });
  for (const field of ['pendingMetadata', 'publish'] as const) {
    it(`removes ${field} evidence when a newer save refuses the call before transport`, async () => {
      const change = store.change.bind(store);
      let saved = false;
      store.change = async (oid: string, fn: (s: FigshareSyncModel) => void, owner?: string) => {
        const result = await change(oid, fn, owner);
        if (result[field] && !saved) { saved = true; await seed(2); }
        return result;
      };
      await run();
      const state = await requiredState('record-1');
      assert.equal(state[field], undefined);
      assert.equal(state.waitingReason, 'newer_save');
      assert.equal(publishPosts(), 0);
      await run();
      assert.equal(articles[0].title, 'title-2');
      assert.equal(publishPosts(), 1);
    });
  }
  const admin = (action: string, apply = false) => figshareAdmin({ action, oid: 'record-1', username: 'admin', apply });
  const createPosts = () => requests.filter(r => r.method === 'POST' && r.path === '/account/articles').length;
  it('verifies the provisional title and account for a queued fixture draft without live HTTP', async () => {
    Object.assign(collaborators.environment.config, { environment: 'test', figshareDev: { enabled: true, mode: 'fixture' } });
    await run();
    const state = await requiredState('record-1');
    assert.match(present(state.binding).articleId ?? '', /^\d+$/);
    assert.equal(present(state.create).verifiedId, present(state.binding).articleId);
    assert.equal(present(state.binding).ownerId, '101');
    assert.equal(state.work.sync.processed, 1);
    assert.deepEqual(requests, []);
  });
  it('completes assets for duplicate selected URLs and reuses the link on re-save', async () => {
    const row = { type: 'url', selected: true, location: 'https://example.org/0' };
    published = true;
    let writes = 0;
    for (const generation of [1, 2]) {
      await seed(generation);
      await db.collection('records').updateOne({}, { $set: { 'metadata.dataLocations': [row, row], 'metadata.title': 'unchanged' } });
      await run();
      const state = await requiredState('record-1');
      assert.equal(state.work.sync.processed, generation);
      assert.equal(state.receipts.length, 1);
      assert.notEqual(state.status, 'repair_required');
      assert.equal(requests.filter(r => r.method !== 'GET' && r.path.includes('/files')).length, 1);
      const mutations = requests.filter(r => r.method !== 'GET').length;
      if (generation === 1) writes = mutations;
      else assert.equal(mutations, writes);
    }
  });
  for (const mode of ['drop', 'uncommitted', 'http', 'late'] as const) {
    for (const trigger of ['resume', 'save']) {
      it(`retains create evidence after ${mode} through abandonment and ${trigger}`, async () => {
        hideArticles = true;
        if (mode === 'http') createFailure = 400;
        else createMode = mode;
        await run();
        const original = present((await requiredState('record-1')).create).token;
        async function check(status: string, drafts: number, bound = false) {
          const state = await requiredState('record-1');
          assert.equal(present(state.create).token, original);
          assert.equal(present(state.binding).articleId, bound ? '51' : undefined);
          assert.equal(state.status, status);
          assert.equal(createPosts(), 1);
          assert.equal(articles.length, drafts);
        }
        const committed = mode === 'drop' || mode === 'http';
        await check(mode === 'http' ? 'failed' : 'retrying', Number(committed));
        createFailure = undefined; createMode = 'normal';
        await store.change('record-1', (s: FigshareSyncModel) => { s.work.sync.dueAt = 1; });
        await run();
        await check('repair_required', Number(committed));
        const before = await requiredState('record-1');

        const summary = await figshareLiveSummary('record-1', await db.collection('records').findOne({}));
        assert.ok(summary.message); assert.match(summary.message, /repository administrator/);
        assert.ok(!JSON.stringify(summary).includes(original));
        await admin('inspect', true);
        assert.deepEqual((await admin('reconcile', true)).candidates, []);
        for (const apply of [false, true]) await assert.rejects(admin('abandon-create', apply), /Cannot abandon/);
        await admin('resume');
        assert.deepEqual(await requiredState('record-1'), before);
        if (trigger === 'resume') {
          hideArticles = false;
          await admin('resume', true);
          assert.equal(present(present((await requiredState('record-1')).corrections).at(-1)).actor, 'admin');
          await check('queued', Number(committed));
        } else {
          await seed(2);
          await check('repair_required', Number(committed));
        }
        await run();
        if (!committed || hideArticles) {
          await check('repair_required', Number(committed));
          finishCreate?.();
          hideArticles = false;
          const candidates = (await admin('reconcile')).candidates;
          assert.equal(candidates.length, mode === 'uncommitted' ? 0 : 1);
          await admin('resume', true);
          await run();
        }
        if (mode === 'uncommitted') await check('repair_required', 0);
        else {
          await check('waiting', 1, true);
          assert.equal(present((await requiredState('record-1')).create).verifiedId, '51');
        }
      });
    }
  }
  it('rejects a token change between the recovery read and worker checkpoint', async () => {
    createMode = 'drop'; hideArticles = true; await run();
    hideArticles = false;
    await admin('resume', true);
    const change = store.change.bind(store);
    let changed = false;
    store.change = async (oid: string, fn: (s: FigshareSyncModel) => void, owner?: string) => {
      if (!changed && requests.some(r => r.path === '/account/articles/51')) {
        changed = true;
        await change(oid, (s: FigshareSyncModel) => { present(s.create).token = 'replacement'; });
      }
      return change(oid, fn, owner);
    };
    await run();
    const state = await requiredState('record-1');
    assert.equal(state.status, 'repair_required');
    assert.equal(present(state.create).token, 'replacement');
    assert.equal(present(state.binding).articleId, undefined);
    assert.equal(createPosts(), 1);
  });
  it('refuses ambiguous, wrong-owner and inaccessible draft matches without bypassing the token', async () => {
    hideArticles = true; createMode = 'drop'; await run();
    hideArticles = false;
    const before = await requiredState('record-1');
    await assert.rejects(figshareAdmin({ action: 'link', oid: 'record-1', articleId: '51', username: 'admin', apply: true }), /original create/);
    articles.push({ ...articles[0], id: 52 });
    await assert.rejects(admin('reconcile'), /Multiple articles/);
    articles.pop();
    articleReadFailure = 404;
    await assert.rejects(admin('reconcile'), /HTTP request failed/);
    articleReadFailure = undefined;
    articles[0].account_id = 999;
    await assert.rejects(admin('reconcile'), /owner and token/);
    assert.deepEqual(await requiredState('record-1'), before);
    await seed(2);
    await db.collection('records').updateOne({}, { $set: { 'metadata.figshare_article_id': '51' } });
    await run();
    const after = await requiredState('record-1');
    assert.equal(after.status, 'repair_required');
    assert.equal(present(after.binding).articleId, undefined);
    assert.equal(present(after.create).token, present(before.create).token);
    assert.equal(createPosts(), 1);
  });
  for (const race of ['token', 'binding', 'permission', 'lease']) {
    it(`rejects resume after concurrent change to ${race}`, async () => {
      createMode = 'drop'; hideArticles = true; await run();
      let checks = 0;
      const records = collaborators.RecordsService;
      records.hasEditAccess = async () => {
        if (++checks === 2) {
          if (race === 'permission') return false;
          await store.change('record-1', (s: FigshareSyncModel) => {
            if (race === 'token') present(s.create).token = 'other';
            if (race === 'binding') present(s.binding).ownerId = '99';
            if (race === 'lease') { s.leaseOwner = 'successor'; s.leaseUntil = Date.now() + 60000; }
          });
        }
        return true;
      };
      await assert.rejects(admin('resume', true), /changed during verification|lease was lost/);
      const after = await requiredState('record-1');
      assert.equal(after.corrections, undefined);
      assert.equal(after.work.sync.requested, 1);
      assert.equal(createPosts(), 1);
    });
  }
  for (const field of ['accountId', 'namespace'] as const) {
    it(`does not recover an unresolved create under a different ${field}`, async () => {
      createMode = 'drop'; hideArticles = true; await run();
      await store.change('record-1', (s: FigshareSyncModel) => {
        present(s.create).binding[field] = 'different';
        s.work.sync.dueAt = 1;
      });
      hideArticles = false;
      const before = requests.length;
      await assert.rejects(admin('reconcile'), /original context/);
      await run();
      assert.equal((await requiredState('record-1')).status, 'repair_required');
      assert.ok(requests.slice(before).every(r => r.path === '/account'));
      assert.equal(createPosts(), 1);
    });
  }
  const publishPosts = () => requests.filter(r => r.path.endsWith('/publish')).length;
  for (const retry of ['newer save', 'reset-publish', 'visible before reset']) {
    it(`protects a lost publish reply with delayed success and ${retry}`, async () => {
      dropPublish = true; await run(); dropPublish = false;
      assert.equal(present((await requiredState('record-1')).publish).outcome, 'uncertain');
      assert.equal(publishPosts(), 1);
      config.article.curationLock = { enabled: true, statusField: 'status', targetValue: 'curating' };
      articles[0].status = 'curating';
      await assert.rejects(admin('reset-publish', true), /under curation/);
      await seed(2); await run();
      assert.equal(publishPosts(), 1);
      assert.equal((await requiredState('record-1')).waitingReason, 'curation');
      articles[0].status = 'private';
      if (retry === 'visible before reset') {
        revealPublication!();
        await assert.rejects(admin('reset-publish', true), /published the article/);
        assert.equal(publishPosts(), 1);
        return;
      }
      if (retry === 'reset-publish') {
        await assert.rejects(admin('reset-publish'), /confirmed-return/);
        await assert.rejects(admin('reset-publish', true), /confirmed-return/);
        await admin('resume', true);
      } else await seed(3);
      const before = requests.length;
      await run();
      assert.ok(requests.slice(before).every(r => r.method === 'GET'));
      assert.equal(publishPosts(), 1);
      assert.equal(articles[0].title, 'title-1');
      assert.equal(present((await requiredState('record-1')).publish).generation, 1);
      revealPublication!();
      await admin('resume', true); await run();
      assert.equal(publishPosts(), 2);
      const pending = await requiredState('record-1');
      assert.equal(pending.publication, 'pending');
      assert.equal(pending.status, 'waiting');
      const next = present(pending.publish);
      assert.equal(next.previousVersion, 2);
      assert.equal(next.outcome, 'accepted');
      await admin('resume', true); await run();
      assert.equal(present((await requiredState('record-1')).publish).outcome, 'accepted');
      assert.equal(publishPosts(), 2);
    });
  }
  it('retains the version floor through a refused reset and resume when an older publication reappears', async () => {
    const oid = 'record-1';
    published = true;
    await run();
    const first = { ...articles[0] };
    assert.equal(first.version, 2);
    published = false;
    await seed(2);
    await run();
    const before = await requiredState(oid);
    assert.equal(present(before.publish).previousVersion, 2);
    assert.equal(present(before.publish).outcome, 'accepted');

    Object.assign(articles[0], { version: 1, is_public: false });
    await assert.rejects(figshareAdmin({ action: 'reset-publish', oid, username: 'admin', apply: true,
      confirmedReturn: present(before.publish).submittedAt }), /verify Figshare evidence/);
    assert.deepEqual(await requiredState(oid), before);
    await admin('resume', true);
    await run();
    assert.deepEqual((await requiredState(oid)).publish, before.publish);

    Object.assign(articles[0], first);
    await store.change(oid, (row: FigshareSyncModel) => { row.work.observe.dueAt = 1; });
    await run();
    assert.deepEqual((await requiredState(oid)).publish, before.publish);
    assert.equal(publishPosts(), 2);

    // A genuinely newer version settles generation 2 and sets the next submission floor.
    articles[0].version = 3;
    await seed(3);
    await run();
    const next = present((await requiredState(oid)).publish);
    assert.equal(next.generation, 3);
    assert.equal(next.previousVersion, 3);
    assert.equal(next.outcome, 'accepted');
    assert.equal(publishPosts(), 3);
  });
  it('resubmits after a curator returns a private article for changes', async () => {
    config.article.curationLock = { enabled: true, statusField: 'status', targetValue: 'curating' };
    await run();
    articles[0].status = 'curating';
    await seed(2); await run();
    assert.equal(publishPosts(), 1);
    articles[0].status = 'returned';
    const submittedAt = present((await requiredState('record-1')).publish).submittedAt;
    const confirm = (confirmedReturn: string) => figshareAdmin({ action: 'reset-publish', username: 'admin', oid: 'record-1', apply: true, confirmedReturn });
    await assert.rejects(confirm('older-attempt'), /confirmed-return/);
    await confirm(submittedAt);
    assert.equal(present(present((await requiredState('record-1')).corrections).at(-1)).confirmedAttempt, submittedAt);
    await seed(3); await run();
    assert.equal(articles[0].title, 'title-3');
    assert.equal(publishPosts(), 2);
  });
  it('waits for a confirmed version and preserves a concurrent workflow edit', async () => {
    Object.assign(config.workflow.transitionJob, { enabled: true, targetStep: 'published', figshareTargetFieldKey: 'status', figshareTargetFieldValue: 'public' });
    setCollaborators({ WorkflowStepsService: { get: () => ({ toPromise: async () => ({ name: 'published' }) }) } });
    let transitions = 0;
    collaborators.RecordsService.updateMetaInternal = async () => {
      transitions++;
      await seed(2);
      return { problems: [{ issues: [{ code: 'record-revision-stale' }] }] };
    };
    await run();
    const poll = async () => {
      await store.change('record-1', (s: FigshareSyncModel) => { s.work.observe.dueAt = 1; });
      await run();
    };
    Object.assign(articles[0], { is_public: true, published_date: '2026-01-01', status: 'public' });
    await poll();
    assert.equal(transitions, 0);
    assert.equal((await requiredState('record-1')).waitingReason, 'publication_confirmation');
    articles[0].version = 2;
    await poll();
    assert.equal(transitions, 1);
    assert.equal((await requiredState('record-1')).waitingReason, 'record_changed');
    assert.equal((await db.collection('records').findOne({}))!.metadata.title, 'title-2');
  });
  it('keeps an accepted publication intact when a newer save reads the same private version', async () => {
    await run();
    assert.equal(present((await requiredState('record-1')).publish).outcome, 'accepted');
    await seed(2); await run();
    const state = await requiredState('record-1');
    assert.equal(articles[0].title, 'title-1'); assert.equal(publishPosts(), 1);
    assert.equal(present(state.publish).outcome, 'accepted'); assert.equal(present(state.publish).generation, 1);
    assert.equal(state.waitingReason, 'publication_confirmation');
  });
  it('reports an uncertain publication for repair and resubmits only after reset-publish', async () => {
    publishFailure = 503; await run();
    let state = await requiredState('record-1');
    assert.equal(present(state.publish).outcome, 'uncertain'); assert.equal(state.status, 'retrying');
    publishFailure = undefined;
    await store.change('record-1', (s: FigshareSyncModel) => { s.work.sync.dueAt = Date.now() - 1; });
    await run();
    state = await requiredState('record-1');
    assert.equal(state.status, 'repair_required'); assert.match(state.error!.message, /reset-publish/);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);

    const summary = await figshareLiveSummary('record-1', (await db.collection('records').findOne({ redboxOid: 'record-1' }))!);
    assert.equal(summary.status, 'failed'); assert.equal(summary.outcome.state, 'repair_required');
    await figshareAdmin({ action: 'reset-publish', oid: 'record-1', username: 'admin', confirmedReturn: present(state.publish).submittedAt });
    assert.equal(present((await requiredState('record-1')).publish).outcome, 'uncertain');
    await figshareAdmin({ action: 'reset-publish', oid: 'record-1', username: 'admin', apply: true, confirmedReturn: present(state.publish).submittedAt });
    assert.equal((await requiredState('record-1')).publish, undefined);
    await figshareAdmin({ action: 'resume', oid: 'record-1', username: 'admin', apply: true });
    await run();
    state = await requiredState('record-1');
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 2); assert.equal(present(state.publish).outcome, 'accepted');
  });
  it('records an immediately published article as synced without waiting for the next observation', async () => {
    config.article.publishMode = 'immediate'; published = true;
    await run();
    const state = await requiredState('record-1');
    assert.equal(state.status, 'synced'); assert.equal(state.waitingReason ?? undefined, undefined); assert.equal(present(state.publish).outcome, 'accepted');
  });
  it('migrates page by page, finding duplicates across pages without a per-record binding scan', async () => {
    const source = await seed();
    const records = db.collection('records');
    await records.insertMany(Array.from({ length: 118 }, (_, i) => ({ ...source, redboxOid: `plain-${String(i).padStart(3, '0')}` })));
    await records.insertMany(['dup-a', 'zz-dup'].map(redboxOid => ({ ...source, redboxOid, metadata: { ...source.metadata, figshare_article_id: '61' } })));
    await records.updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.figshare_article_id': '52' } });
    articles.push({ id: 52, account_id: 1, title: 'Existing article', files: [], version: 1, is_public: false });
    const storage = collaborators.RecordsService.getFigshareIntentStorage();
    const scan = storage.scanFigshareRecords;
    let scans = 0; let bindingScans = 0;
    storage.scanFigshareRecords = async (afterOid: string, limit: number) => { scans++; return scan(afterOid, limit); };
    storage.findFigshareArticleRecords = async () => { bindingScans++; return []; };
    const report = await figshareAdmin({ action: 'migrate', username: 'admin' }) as Array<Record<string, unknown>>;
    assert.deepEqual(report.filter(r => r.status === 'duplicate_binding').map(r => r.oid), ['dup-a', 'zz-dup']);
    assert.equal((report.find(r => r.oid === 'record-1')!.result as { articleId: unknown }).articleId, 52);
    assert.equal(scans, 4); assert.equal(bindingScans, 0);
  });
  it('reports an interrupted managed upload for repair, but waits quietly on a foreign pending upload', async () => {
    published = true; await run();
    articles[0].files = [{ id: 11, size: 10, status: 'created' }];
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.receipts.push({ key: 'receipt', articleId: '51', localId: 'local', digest: 'sha256', size: 10, name: 'data', kind: 'hosted', state: 'uploading', fileId: '11', desired: true });
      s.work.sync.requested++; s.work.sync.dueAt = Date.now() - 1;
    });
    await run();
    let state = await requiredState('record-1');
    assert.equal(state.status, 'repair_required'); assert.match(state.error!.message, /resume-upload/);
    await store.change('record-1', (s: FigshareSyncModel) => { s.receipts = []; delete s.error; s.work.sync.dueAt = Date.now() - 1; });
    await run();
    state = await requiredState('record-1');
    assert.equal(state.status, 'waiting'); assert.equal(state.waitingReason, 'uploads');
  });
});
