import { createFigshareStatusReader } from '../../src/queries/FigshareStatus';
import { articleReferenceLookup } from '../fixtures/figshare-admin.fixtures';
import { initializeOwnedFigsharePersistence } from '../../src/persistence/figshare/runtime';
const collaborators: any = {};
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Db, MongoClient as MongoClientType } from 'mongodb';
import type { FigshareSyncRepository } from '../../src/persistence/figshare/FigshareSyncRepository';
import * as sinon from 'sinon';
import * as persistence from '../../src/persistence/runtime';
import type { FigshareSyncModel, FigshareSourceIntent } from '../../src/model/storage/FigshareSyncModel';
import type { FigsharePublishingConfigData } from '../../src/configmodels/FigsharePublishing';

const requireTest = createRequire(__filename);
const { createDomainFixture } = requireTest('./testHelper');
const { MongoClient } = requireTest('mongodb');
const { FigshareLeaseLost } = requireTest('../../src/services/figshare-v2/sync-store');
const { FigsharePublishing } = requireTest('../../src/configmodels/FigsharePublishing');
const { Services } = requireTest('../../src/integrations/Figshare');
let runFigshareWorker: any, importRecordIntent: any, dispatchFigshare: any;
const { mapCreateArticleResponse, makeLiveClient } = requireTest('../../src/services/figshare-v2/http');
const { resolveCreationOwner } = requireTest('../../src/services/figshare-v2/identity');
const { figshareExecution, workerClient } = requireTest('../../src/services/figshare-v2/execution');
const { FigshareSourceIntents } = requireTest('../../src/records/FigshareSourceIntents');
let sourceIntents: any;
const currentExecutionEligible = (...args: unknown[]) => sourceIntents.currentExecutionEligible(...args);
const prepareSourceIntent = (...args: unknown[]) => sourceIntents.prepareSourceIntent(...args);
beforeEach(() => {
  sourceIntents = new FigshareSourceIntents({ config: () => null, log: console });
});

let figshareAdmin: any;
const { legacyDelayMs, summarizeFigshareStatus } = requireTest('../../src/queries/FigshareStatus');

const intent = (generation = 1): FigshareSourceIntent => ({
  generation,
  pending: true,
  readiness: 'ready',
  saveToken: `save-${generation}`,
  requestedAt: new Date().toISOString(),
  requestedBy: 'researcher',
  intents: [
    {
      kind: 'sync',
      policyId: 'onUpdate.pre.validateFigshareRecord',
      condition: '<%= record.workflow.stage === "queued" %>',
    },
  ],
});

describe('Figshare queued contracts', () => {
  it('preserves legacy relative delays and requires explicit settings for ambiguous phrases', () => {
    assert.equal(legacyDelayMs('in 2 minutes'), 120000);
    assert.equal(legacyDelayMs('in 3 days'), 259200000);
    assert.throws(() => legacyDelayMs('sometime tomorrow'), /configure processing/);
  });
  it('uses current configured eligibility and does not retain a removed source policy', () => {
    const policies = intent().intents;
    const record = { workflow: { stage: 'queued' } };
    const hook = {
      function: 'validateFigshareRecord',
      options: { executionCondition: '<%= record.workflow.stage === "queued" %>' },
    };
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [hook] } } }, policies, 'oid', record), true);
    hook.options.executionCondition = '<%= false %>';
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [hook] } } }, policies, 'oid', record), false);
    assert.equal(currentExecutionEligible({ hooks: {} }, policies, 'oid', record), false);
  });
  it('keeps default hook policy IDs stable when other hooks are reordered, and honours earlier positional IDs', () => {
    const validate = {
      function: 'figshare.validateFigshareRecord',
      options: { executionCondition: '<%= record.workflow.stage === "queued" %>' },
    };
    const other = { function: 'email.sendNotification' };
    const record = { workflow: { stage: 'queued' } };
    const policies = intent().intents;
    assert.equal(currentExecutionEligible({ hooks: { onUpdate: { pre: [validate] } } }, policies, 'oid', record), true);
    assert.equal(
      currentExecutionEligible({ hooks: { onUpdate: { pre: [other, validate] } } }, policies, 'oid', record),
      true
    );
    // Work queued under the earlier position-based default still resolves.
    assert.equal(
      currentExecutionEligible(
        { hooks: { onUpdate: { pre: [validate] } } },
        [{ ...policies[0], policyId: 'onUpdate.pre.0' }],
        'oid',
        record
      ),
      true
    );
  });
  it('numbers a repeated hook function and warns once that it needs explicit policy IDs', () => {
    const hook = (stage: string) => ({
      function: 'validateFigshareRecord',
      options: { executionCondition: `<%= record.workflow.stage === "${stage}" %>` },
    });
    const recordType = { hooks: { onTransitionWorkflow: { post: [hook('queued'), hook('published')] } } };
    const policy = (policyId: string) => [{ kind: 'sync' as const, policyId, condition: '' }];
    const warnings: string[] = [];
    sourceIntents = new FigshareSourceIntents({
      config: () => null,
      log: { warn: (message: string) => warnings.push(message) },
    });
    {
      assert.equal(
        currentExecutionEligible(recordType, policy('onTransitionWorkflow.post.validateFigshareRecord'), 'oid', {
          workflow: { stage: 'queued' },
        }),
        true
      );
      assert.equal(
        currentExecutionEligible(recordType, policy('onTransitionWorkflow.post.validateFigshareRecord.1'), 'oid', {
          workflow: { stage: 'queued' },
        }),
        false
      );
      assert.equal(
        currentExecutionEligible(recordType, policy('onTransitionWorkflow.post.validateFigshareRecord.1'), 'oid', {
          workflow: { stage: 'published' },
        }),
        true
      );
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /policyId/);
  });
  it('parses every supported create response identity without relying on the title', () => {
    for (const response of [
      { data: { id: 51 } },
      { data: { entity_id: 51 } },
      { data: { location: 'https://api.figshare.com/v2/account/articles/51' } },
      { headers: { location: 'https://api.figshare.com/v2/account/articles/51' } },
    ]) {
      assert.equal(String(mapCreateArticleResponse(response).id), '51');
    }
  });
  it('uses the institutional account ID, never the different author user_id', async () => {
    const config = new FigsharePublishing();
    config.impersonation.enabled = true;
    const client = {
      searchInstitutionAccounts: async () => [
        { id: 101, user_id: 909, institution_user_id: 'ci-1', email: 'ci@example.org' },
      ],
    };
    assert.equal(
      await resolveCreationOwner(
        client,
        config,
        { metadata: { contributor_ci: { dc_identifier: 'ci-1', email: 'ci@example.org' } } },
        '1'
      ),
      '101'
    );
    await assert.rejects(
      resolveCreationOwner(
        client,
        config,
        { metadata: { contributor_ci: { dc_identifier: 'wrong', email: 'ci@example.org' } } },
        '1'
      ),
      /exactly one/
    );
    await assert.rejects(
      resolveCreationOwner(
        client,
        config,
        { metadata: { contributor_ci: { dc_identifier: 'ci-1', email: 'other@example.org' } } },
        '1'
      ),
      /Conflicting/
    );
    config.impersonation.allowEmailFallback = true;
    assert.equal(
      await resolveCreationOwner(client, config, { metadata: { contributor_ci: { email: 'ci@example.org' } } }, '1'),
      '101'
    );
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
  function present<T>(value: T): NonNullable<T> {
    assert(value != null);
    return value;
  }
  let store: FigshareSyncRepository;
  let owner: import('../../src/persistence/owner').PersistenceOwner | undefined;
  let repositoryStub: sinon.SinonStub | undefined;
  let server: Server;
  let config: FigsharePublishingConfigData;
  let service: InstanceType<typeof Services.FigshareService>;
  let statusProvider: ReturnType<typeof import('../../src/integrations/figshare/provider').createFigshareProvider>;
  let articles: Array<Record<string, unknown>>;
  let requests: Array<{
    method: string;
    path: string;
    body: Record<string, unknown>;
    query: URLSearchParams;
    authorization?: string;
  }>;
  let createFailure: number | undefined;
  let publishFailure: number | undefined;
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
    const record = {
      redboxOid: 'record-1',
      recordVersion: generation,
      metadata: { title: `title-${generation}`, description: 'test', dataLocations: [] },
      metaMetadata: { brandId: 'brand-1', type: 'dataPublication' },
      workflow: { stage: 'queued' },
      authorization: {},
      figshareSyncIntent: intent(generation),
    };
    await db.collection('records').replaceOne({ redboxOid: record.redboxOid }, record, { upsert: true });
    return record;
  }
  const job = { attrs: { data: { oid: 'record-1', brandId: 'brand-1' } } };
  async function run() {
    await runFigshareWorker(service, job, store);
  }
  before(async () => {
    connection = new MongoClient(process.env.FIGSHARE_TEST_MONGO_URI!);
    await connection.connect();
    db = connection.db(`figshare_queued_test_${process.pid}`);
    server = createServer(async (req, res) => {
      const url = new URL(req.url!, 'http://localhost');
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body =
        chunks.length && String(req.headers['content-type']).includes('application/json')
          ? JSON.parse(Buffer.concat(chunks).toString())
          : {};
      requests.push({
        method: req.method!,
        path: url.pathname,
        body,
        query: url.searchParams,
        authorization: req.headers.authorization,
      });
      res.setHeader('Content-Type', 'application/json');
      const send = (value: unknown, status = 200) => {
        res.statusCode = status;
        res.end(JSON.stringify(value));
      };
      if (url.pathname.startsWith('/upload/')) return send({});
      if (url.pathname === '/account') return send({ id: 1, user_id: 999 });
      if (url.pathname === '/account/institution/accounts/search')
        return send([{ id: 101, user_id: 909, institution_user_id: 'ci-1', email: 'ci@example.org' }]);
      if (url.pathname === '/account/licenses') return send([]);
      if (url.pathname === '/account/articles' && req.method === 'POST') {
        const article = {
          ...body,
          id: articles.length + 51,
          account_id: body.impersonate ?? 1,
          files: [],
          version: 1,
          is_public: false,
        };
        articles.push(article);
        return createFailure
          ? send({ message: 'controlled hidden creation' }, createFailure)
          : send({ entity_id: article.id }, 201);
      }
      if (url.pathname === '/account/articles')
        return send(url.searchParams.get('page') === '1' && !hideArticles ? articles : []);
      const id = Number(/\/articles\/(\d+)/.exec(url.pathname)?.[1]);
      const article = articles.find(a => a.id === id);
      if (!article) return send({}, 404);
      if (req.method === 'GET' && url.pathname === `/account/articles/${id}` && articleReadFailure)
        return send({ message: 'controlled article read failure' }, articleReadFailure);
      if (/\/files\/\d+$/.test(url.pathname))
        return send(
          (article.files as Array<Record<string, unknown>>).find(f => String(f.id) === url.pathname.split('/').pop()) ??
            {}
        );
      if (url.pathname.endsWith('/files')) return send(article.files);
      if (url.pathname.endsWith('/publish')) {
        if (publishFailure)
          return send(
            { code: 'BadRequest', message: 'Missing mandatory value: Central Queensland University ROR' },
            publishFailure
          );
        article.is_public = published;
        if (published) {
          article.published_date = '2026-01-01';
          article.version = Number(article.version) + 1;
        }
        return send({});
      }
      if (req.method === 'PUT') {
        Object.assign(article, body);
        if (mutateOnUpdate) {
          const callback = mutateOnUpdate;
          mutateOnUpdate = undefined;
          await callback();
        }
        return send({});
      }
      return send(article);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });
  beforeEach(async () => {
    await db.dropDatabase();
    {
      const uri = new URL(process.env.FIGSHARE_TEST_MONGO_URI!);
      uri.pathname = '/' + db.databaseName;
      owner = createDomainFixture({ config: { datastores: { mongodb: { url: uri.toString() } } } });
      persistence.initializeOwnedPersistence(owner!);
      await persistence.ensureFigsharePersistenceIndexes(owner!);
      await initializeOwnedFigsharePersistence(owner!);
      store = persistence.getFigshareSyncRepository(owner!);
    }
    repositoryStub = sinon
      .stub(require('../../src/persistence/figshare/runtime'), 'getFigshareSyncRepository')
      .returns(store);
    articles = [];
    requests = [];
    createFailure = undefined;
    publishFailure = undefined;
    articleReadFailure = undefined;
    published = false;
    hideArticles = false;
    mutateOnUpdate = undefined;
    traceStarts = 0;
    traceFailures = 0;
    traceCompletions = 0;
    config = new FigsharePublishing();
    config.enabled = true;
    config.processing = { ...config.processing!, enabled: true, serviceUsername: 'service', serviceUserType: 'local' };
    config.connection.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    config.connection.token = 'test-token';
    config.connection.retry.maxAttempts = 1;
    config.metadata.license.required = false;
    config.categories.allowUnmapped = true;
    config.authors.contributorPaths = [];
    config.embargo.mode = 'none';
    config.article.publishMode = 'afterUploadsComplete';
    const records = db.collection('records');
    const storage = {
      acknowledgeFigshareIntent: async (oid: string, generation: number) =>
        (
          await records.updateOne(
            { redboxOid: oid, 'figshareSyncIntent.generation': generation },
            { $set: { 'figshareSyncIntent.pending': false } }
          )
        ).matchedCount === 1,
      pendingFigshareIntents: async (limit: number, afterOid = '') =>
        records
          .find({
            redboxOid: { $gt: afterOid },
            'figshareSyncIntent.pending': true,
            'figshareSyncIntent.readiness': 'ready',
          })
          .sort({ redboxOid: 1 })
          .limit(limit)
          .toArray(),
      scanFigshareRecords: async (afterOid: string, limit: number) =>
        records
          .find({ redboxOid: { $gt: afterOid } })
          .sort({ redboxOid: 1 })
          .limit(limit)
          .toArray(),
      hasFigshareArticleReference: articleReferenceLookup(db),
      findFigshareArticleRecords: async (path: string, id: string) => records.find({ [path]: id }).toArray(),
    };
    const adminRole = { id: 'brand-1-admin', name: 'Admin' };
    setCollaborators({
      environment: createDomainFixture(),
      AppConfigService: { getAppConfigurationForBrand: () => ({ figsharePublishing: config }) },
      BrandingService: { getAvailable: () => ['brand'], getBrandById: () => ({ id: 'brand-1', name: 'brand', roles: [adminRole] }), getBrand: () => ({ id: 'brand-1', name: 'brand' }) },
      RecordTypesService: {
        get: () => ({
          toPromise: async () => ({
            hooks: {
              onUpdate: {
                pre: [
                  {
                    function: 'figshare.validateFigshareRecord',
                    options: { triggerCondition: '<%= record.workflow.stage === "queued" %>' },
                  },
                ],
              },
            },
          }),
        }),
      },
      RolesService: { getAdminFromRoles: (roles: typeof adminRole[]) => roles.find(r => r.name === 'Admin') },
      AgendaQueueService: { scheduleUnique: async () => {} },
      UsersService: { getUserWithUsername: (username: string) => ({ toPromise: async () => ({ id: username, username, type: 'local', roles: username === 'admin' ? [adminRole] : [] }) }) },
      RecordsService: {
        getMeta: (oid: string) => records.findOne({ redboxOid: oid }),
        getFigshareIntentStorage: () => storage,
        hasViewAccess: async () => true,
        hasEditAccess: async () => true,
        setRecordFields: async (oid: string, fields: Record<string, unknown>, version: number) => ({
          updated:
            (
              await records.updateOne(
                { redboxOid: oid, recordVersion: version },
                { $set: fields, $inc: { recordVersion: 1 } }
              )
            ).matchedCount === 1,
        }),
      },
      IntegrationAuditService: {
        startAudit: () => {
          traceStarts++;
          return { traceId: `trace-${traceStarts}`, spanId: 'span', startedAt: new Date().toISOString() };
        },
        completeAudit: () => {
          traceCompletions++;
        },
        failAudit: () => {
          traceFailures++;
        },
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
        development: { enabled: false, mode: 'live' },
        environment: 'production',
        log: collaborators.environment.log,
      },
      records: collaborators.RecordsService,
      user: (name: string) => collaborators.UsersService.getUserWithUsername(name).toPromise(),
      recordType: (...args: unknown[]) => collaborators.RecordTypesService.get(...args).toPromise(),
      workflowStep: async () => null,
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
      runWork: (operation: () => Promise<unknown>) => persistence.runAcceptedPersistenceWork(present(owner), operation),
    });
    statusProvider = provider;
    service = provider.service;
    runFigshareWorker = service.input.worker.runFigshareWorker;
    importRecordIntent = service.input.worker.importRecordIntent;
    dispatchFigshare = service.input.worker.dispatchFigshare;
    figshareAdmin = provider.administration.figshareAdmin;
    persistence.registerPersistenceResource(present(owner), 'figshare-workers', provider);
    await seed();
  });
  afterEach(async () => {
    repositoryStub?.restore();
    repositoryStub = undefined;
    if (owner) {
      await persistence.cleanupPersistence(owner);
      owner = undefined;
    }
  });
  after(async () => {
    await db.dropDatabase();
    await connection.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  it('allows one claim, rejects stale owners, and preserves new requests at completion', async () => {
    await Promise.all(Array.from({ length: 10 }, () => store.initialise('record-1', 'brand-1')));
    await store.importSource('record-1', 'brand-1', intent());
    const claims = await Promise.all(['a', 'b', 'c'].map(owner => store.claim('record-1', 'brand-1', owner, 5000)));
    assert.equal(claims.filter(Boolean).length, 1);
    const owner = claims.find(Boolean)!.leaseOwner!;
    await assert.rejects(
      store.change('record-1', () => {}, 'wrong'),
      FigshareLeaseLost
    );
    await store.importSource('record-1', 'brand-1', intent(2));
    await store.change(
      'record-1',
      (s: FigshareSyncModel) => {
        s.work.sync.processed = 1;
      },
      owner
    );
    const state = await store.get('record-1');
    assert(state);
    assert.equal(state.work.sync.requested, 2);
    assert.ok(state.work.sync.dueAt);
  });
  it('recovers dropped queue delivery and bounds dispatcher duplication without consuming work', async () => {
    let deliveries = 0;
    setCollaborators({
      AgendaQueueService: {
        scheduleUnique: async () => {
          deliveries++;
          if (deliveries === 1) throw new Error('queue unavailable');
        },
      },
    });
    await dispatchFigshare();
    assert.equal(present((await store.get('record-1'))).work.sync.processed, 0);
    await dispatchFigshare();
    assert.equal(deliveries, 1);
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.dispatchUntil = 0;
    });
    await dispatchFigshare();
    assert.equal(deliveries, 2);
    await run();
    assert.equal(articles.length, 1);
  });
  it('stops after losing its lease during an HTTP call and lets the successor reconcile', async () => {
    mutateOnUpdate = async () => {
      await db
        .collection('figsharesync')
        .updateOne(
          { oid: 'record-1' },
          { $set: { leaseOwner: 'successor', leaseUntil: Date.now() + 60000 }, $inc: { revision: 1 } }
        );
    };
    await run();
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
    assert.equal(present((await store.get('record-1'))).leaseOwner, 'successor');
    await store.release('record-1', 'successor');
    await run();
    const blocked = present(await store.get('record-1'));
    assert.equal(blocked.status, 'repair_required');
    assert.ok(blocked.pendingMetadata);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
    await figshareAdmin({
      action: 'resume', oid: 'record-1', username: 'admin', apply: true,
      settledMetadata: blocked.pendingMetadata.attempt,
    });
    assert.equal(present(await store.get('record-1')).pendingMetadata, undefined);
    await run();
    assert.equal(present(await store.get('record-1')).pendingMetadata, undefined);
    assert.equal(requests.filter(r => r.method === 'PUT').length, 1);
    assert.equal(articles.length, 1);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
  });
  it('renews leases and queue visibility throughout a slow remote phase', async () => {
    config.processing!.heartbeatMs = 20;
    config.processing!.leaseMs = 200;
    let touches = 0;
    mutateOnUpdate = async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
    };
    await runFigshareWorker(
      service,
      {
        ...job,
        touch: async () => {
          touches++;
        },
      },
      store
    );
    assert.ok(touches >= 3);
    assert.equal(articles.length, 1);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
  });
  it('drains an accepted HTTP worker through its final checkpoint and refuses new jobs', async () => {
    let release!: () => void;
    let reached!: () => void;
    const held = new Promise<void>(ok => (release = ok));
    const arrived = new Promise<void>(ok => (reached = ok));
    mutateOnUpdate = async () => {
      reached();
      await held;
    };
    const active = run();
    await arrived;
    let done = false;
    const draining = service.drain().then(() => {
      done = true;
    });
    try {
      await new Promise(ok => setTimeout(ok, 20));
      assert.equal(done, false);
      await assert.rejects(run(), /draining/);
    } finally {
      release();
    }
    await active;
    await draining;
    const state = await store.get('record-1');
    assert(state);
    assert.equal(state.leaseOwner, null);
    assert.equal(state.work.sync.processed, state.work.sync.requested);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
  });
  it('awaits an applied heartbeat renewal before releasing the worker and touching final queue state', async () => {
    config.processing!.heartbeatMs = 10;
    config.processing!.leaseMs = 200;
    let release!: () => void, reached!: () => void;
    const held = new Promise<void>(resolve => (release = resolve)),
      entered = new Promise<void>(resolve => (reached = resolve));
    const actualRenew = store.renew.bind(store),
      actualRelease = store.release.bind(store);
    const renewal = sinon.stub(store, 'renew').callsFake(async (...args: Parameters<typeof actualRenew>) => {
      await actualRenew(...args);
      reached();
      await held;
    });
    const releasing = sinon.stub(store, 'release').callsFake(actualRelease);
    let touches = 0,
      finished = false;
    mutateOnUpdate = async () => {
      await entered;
    };
    const active = runFigshareWorker(
      service,
      {
        ...job,
        touch: async () => {
          touches++;
        },
      },
      store
    ).then(() => {
      finished = true;
    });
    try {
      await entered;
      for (let i = 0; i < 200; i++) {
        const state = await store.get('record-1');
        if (state?.work.sync.processed === state?.work.sync.requested) break;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(finished, false);
      assert.equal(releasing.called, false);
      assert.equal(touches, 0);
    } finally {
      release();
      await active;
      renewal.restore();
      releasing.restore();
    }
    assert.equal(touches, 1);
    assert.equal((await store.get('record-1'))?.leaseOwner, null);
  });
  it('inspects and migrates read-only by default, and rejects wrong-context repairs', async () => {
    await run();
    const before = await store.get('record-1');
    await figshareAdmin({ action: 'inspect', oid: 'record-1', username: 'admin' });
    await figshareAdmin({ action: 'link', oid: 'record-1', articleId: '51', username: 'admin' });
    assert.deepEqual(await store.get('record-1'), before);
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.binding!.accountId = '999';
    });
    await assert.rejects(
      figshareAdmin({ action: 'resume', oid: 'record-1', username: 'admin', apply: true }),
      /differs from the persisted binding/
    );
  });
  it('quarantines uncertain legacy creates and never creates during repeated migration', async () => {
    await db
      .collection('records')
      .updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.figshareSyncState': { status: 'syncing' } } });
    await figshareAdmin({ action: 'migrate', username: 'admin' });
    assert.equal(await store.get('record-1'), null);
    await figshareAdmin({ action: 'migrate', username: 'admin', apply: true });
    await figshareAdmin({ action: 'migrate', username: 'admin', apply: true });
    assert.equal(present((await store.get('record-1'))).status, 'repair_required');
    assert.equal(articles.length, 0);
    await run();
    assert.equal(articles.length, 0);
  });
  it('excludes unbound rows from exclusive namespace/article binding and prevents owner-based duplicates', async () => {
    await store.initialise('a', 'brand-1');
    await store.initialise('b', 'brand-1');
    await store.change('a', (s: FigshareSyncModel) => {
      s.namespace = 'api';
      s.articleId = '51';
    });
    await assert.rejects(
      store.change('b', (s: FigshareSyncModel) => {
        s.namespace = 'api';
        s.articleId = '51';
      }),
      /duplicate key/
    );
  });
  it('replays imported generations idempotently after an acknowledgment crash', async () => {
    const record = await seed();
    await store.importSource('record-1', 'brand-1', record.figshareSyncIntent);
    await importRecordIntent(store, record);
    await importRecordIntent(store, record);
    assert.equal(present((await store.get('record-1'))).work.sync.requested, 1);
  });
  it('imports beyond paused brands and isolates invalid configuration before delivering due work', async () => {
    const source = await seed();
    await db
      .collection('records')
      .insertMany(
        Array.from({ length: 100 }, (_, i) => ({
          ...source,
          redboxOid: `paused-${String(i).padStart(3, '0')}`,
          metaMetadata: { ...source.metaMetadata, brandId: 'paused' },
        }))
      );
    await db
      .collection('records')
      .insertOne({ ...source, redboxOid: 'bad-config', metaMetadata: { ...source.metaMetadata, brandId: 'bad' } });
    await store.initialise('bad-import', 'previous-brand');
    await db.collection('records').insertOne({ ...source, redboxOid: 'bad-import' });
    setCollaborators({
      BrandingService: { getBrandById: (id: string) => ({ id, name: id }), getBrand: () => ({ name: 'brand-1' }) },
      AppConfigService: {
        getAppConfigurationForBrand: (name: string) => ({
          figsharePublishing:
            name === 'paused'
              ? { ...config, processing: { ...config.processing, enabled: false } }
              : name === 'bad'
                ? {
                    ...config,
                    processing: { ...config.processing, observationMs: undefined },
                    queue: { ...config.queue, publishAfterUploadDelay: 'tomorrow at noon' },
                  }
                : config,
        }),
      },
    });
    let deliveries = 0;
    setCollaborators({
      AgendaQueueService: {
        scheduleUnique: async () => {
          deliveries++;
        },
      },
    });
    await dispatchFigshare();
    assert.equal(deliveries, 1);
    assert.ok(await store.get('record-1'));
    assert.equal(await db.collection('records').countDocuments({ 'figshareSyncIntent.pending': true }), 102);
  });
  it('dispatches eligible work queued behind more than a page of paused due records', async () => {
    const source = await seed();
    await importRecordIntent(store, source);
    await db
      .collection('records')
      .insertMany(
        Array.from({ length: 120 }, (_, i) => ({
          ...source,
          redboxOid: `bad-${String(i).padStart(3, '0')}`,
          metaMetadata: { ...source.metaMetadata, brandId: 'bad' },
        }))
      );
    for (let i = 0; i < 120; i++) {
      const oid = `bad-${String(i).padStart(3, '0')}`;
      await store.initialise(oid, 'bad');
      await store.change(oid, (s: FigshareSyncModel) => {
        s.work.sync.dueAt = 1;
      });
    }
    setCollaborators({
      BrandingService: { getBrandById: (id: string) => ({ id, name: id }), getBrand: () => ({ name: 'brand-1' }) },
      AppConfigService: {
        getAppConfigurationForBrand: (name: string) => ({
          figsharePublishing:
            name === 'bad'
              ? {
                  ...config,
                  processing: { ...config.processing, observationMs: undefined },
                  queue: { ...config.queue, publishAfterUploadDelay: 'tomorrow at noon' },
                }
              : config,
        }),
      },
    });
    const delivered: string[] = [];
    setCollaborators({
      AgendaQueueService: {
        scheduleUnique: async (_name: string, _date: Date, data: { oid: string }) => {
          delivered.push(data.oid);
        },
      },
    });
    await dispatchFigshare();
    assert.deepEqual(delivered, ['record-1']);
    assert.ok(present((await store.get('bad-000'))).dispatchUntil > Date.now() + 60000);
  });
  it('keeps paging past visited due rows after their dispatch cooldown expires mid-run', async () => {
    await importRecordIntent(store, await seed());
    for (let i = 0; i < 120; i++) {
      const oid = `slow-${String(i).padStart(3, '0')}`;
      await store.initialise(oid, 'brand-1');
      await store.change(oid, (s: FigshareSyncModel) => {
        s.work.sync.dueAt = 1;
      });
    }
    const claim = store.dispatchClaim;
    // Simulate a cooldown that has already lapsed by the time the next page is read.
    store.dispatchClaim = async function (oid: string) {
      await claim(oid);
      await db.collection('figsharesync').updateOne({ oid }, { $set: { dispatchUntil: 0 } });
      return true;
    };
    const delivered: string[] = [];
    setCollaborators({
      AgendaQueueService: {
        scheduleUnique: async (_name: string, _date: Date, data: { oid: string }) => {
          delivered.push(data.oid);
        },
      },
    });
    try {
      await dispatchFigshare();
    } finally {
      store.dispatchClaim = claim;
    }
    assert.equal(delivered.length, 121);
    assert.ok(delivered.includes('record-1'));
  });
  it('reads live status lazily and reports the current brand delay without requiring a token', async () => {
    const record = await seed();
    const names: string[] = [];
    const processing = { ...config.processing! };
    Reflect.deleteProperty(processing, 'observationMs');
    setCollaborators({
      AppConfigService: {
        getAppConfigurationForBrand(name: string) {
          names.push(name);
          return {
            figsharePublishing: {
              ...config, processing, connection: { ...config.connection, token: '' },
              queue: { ...config.queue, publishAfterUploadDelay: 'private-delay' },
            },
          };
        },
      },
    });
    const provider = sinon.spy(() => statusProvider);
    const read = createFigshareStatusReader(oid => store.get(oid), provider);
    assert.equal(await read('unrelated', { metaMetadata: record.metaMetadata }), null);
    for (const change of [{ pending: false }, { readiness: 'initialising' }, { generation: 0 }]) {
      assert.equal(await read('record-1', {
        ...record, figshareSyncIntent: { ...record.figshareSyncIntent, ...change },
      }), null);
    }
    sinon.assert.notCalled(provider);
    assert.deepEqual(names, []);
    const live = await read('record-1', record);
    sinon.assert.calledOnce(provider);
    assert.deepEqual(names, ['brand']);
    assert.equal(live?.status, 'failed');
    assert.equal(live?.outcome?.state, 'configuration_error');
    assert.equal(live?.message,
      'Cannot convert queue.publishAfterUploadDelay to milliseconds; configure processing.observationMs explicitly.');
    assert.doesNotMatch(JSON.stringify(live), /private-delay|test-token/);
    assert.equal(requests.length, 0);
  });

  for (const [setting, legacy] of [
    ['observationMs', 'publishAfterUploadDelay'],
    ['cleanupMs', 'uploadedFilesCleanupDelay'],
  ] as const) {
    for (const imported of [false, true]) {
      it(`pauses invalid ${setting} configuration without losing ${imported ? 'imported' : 'pending'} work, and resumes after correction`, async () => {
        if (imported) await importRecordIntent(store, await seed());
        const processing = { ...config.processing! };
        Reflect.deleteProperty(processing, setting);
        config.queue[legacy] = 'tomorrow at noon';
        setCollaborators({
          AppConfigService: { getAppConfigurationForBrand: () => ({ figsharePublishing: { ...config, processing } }) },
        });
        let deliveries = 0;
        setCollaborators({
          AgendaQueueService: {
            scheduleUnique: async () => {
              deliveries++;
            },
          },
        });
        for (let attempt = 0; attempt < 3; attempt++) {
          await service.wakeFigshareRecord('record-1');
          await dispatchFigshare();
          await run();
        }
        assert.equal(deliveries, 0);
        assert.equal(requests.length, 0);
        assert.equal(traceStarts, 0);
        assert.equal(traceFailures, 0);
        const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
        assert.equal(record.figshareSyncIntent.pending, !imported);
        if (imported) assert.equal(present((await store.get('record-1'))).work.sync.processed, 0);
        const figshareLiveSummary = async (oid: string, record: Record<string, unknown>) =>
          summarizeFigshareStatus(
            oid,
            record,
            await store.get(oid),
            service.input.configuration(record, { requireToken: false })?.processingError
          );
        const summary = await figshareLiveSummary('record-1', record);
        assert.equal(summary.status, 'failed');
        assert.equal(summary.outcome.state, 'configuration_error');
        assert.match(summary.message, new RegExp(`processing.${setting}`));
        assert.ok(!JSON.stringify(summary).includes('test-token'));
        processing[setting] = 900000;
        await run();
        assert.equal(articles.length, 1);
        assert.equal(present((await store.get('record-1'))).work.sync.processed, 1);
        const fresh = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
        assert.equal((await figshareLiveSummary('record-1', fresh)).outcome.state, 'review');
      });
    }
  }
  it('requires and verifies an explicit owner for an unbound article with owner-based reads', async () => {
    present(config.impersonation).enabled = true;
    present(config.impersonation).operations.read = 'owner';
    articles.push({
      id: 51,
      account_id: 101,
      title: 'Existing private article',
      files: [],
      version: 1,
      is_public: false,
    });
    const options = { action: 'link', oid: 'record-1', articleId: '51', username: 'admin' };
    await assert.rejects(figshareAdmin(options), /requires --owner-id/);
    await assert.rejects(figshareAdmin({ ...options, ownerId: 'not-an-account' }), /numeric/);
    await assert.rejects(figshareAdmin({ ...options, ownerId: '202', apply: true }), /owner does not match/);
    assert.equal(await store.get('record-1'), null);
    const preview = await figshareAdmin({ ...options, ownerId: '101' });
    assert.equal(preview.ownerId, '101');
    assert.equal(preview.dryRun, true);
    assert.equal(await store.get('record-1'), null);
    await figshareAdmin({ ...options, ownerId: '101', apply: true });
    assert.equal(present(present((await store.get('record-1'))).binding).ownerId, '101');
    assert.equal(
      requests
        .filter(r => r.path === '/account/articles/51')
        .at(-1)!
        .query.get('impersonate'),
      '101'
    );
    assert.ok(requests.every(r => r.method === 'GET'));
  });
  it('reuses the verified owner for the same article even after the record CI changes', async () => {
    present(config.impersonation).enabled = true;
    present(config.impersonation).operations.read = 'owner';
    articles.push({ id: 51, account_id: 101, title: 'Original owner', files: [], version: 1, is_public: false });
    const options = { action: 'link', oid: 'record-1', articleId: '51', username: 'admin', apply: true };
    await figshareAdmin({ ...options, ownerId: '101' });
    await db
      .collection('records')
      .updateOne(
        { redboxOid: 'record-1' },
        { $set: { 'metadata.contributor_ci': { dc_identifier: 'different-ci', email: 'other@example.org' } } }
      );
    await figshareAdmin(options);
    assert.equal(present(present((await store.get('record-1'))).binding).ownerId, '101');
    await assert.rejects(figshareAdmin({ ...options, ownerId: '202' }), /differs from the verified binding/);
    assert.equal(
      requests
        .filter(r => r.path === '/account/articles/51')
        .at(-1)!
        .query.get('impersonate'),
      '101'
    );
    assert.ok(requests.every(r => r.method === 'GET'));
  });
  it('requires the new article owner on relink and rejects missing remote ownership evidence', async () => {
    present(config.impersonation).enabled = true;
    present(config.impersonation).operations.read = 'owner';
    articles.push({ id: 51, account_id: 101, title: 'Original', files: [], version: 1, is_public: false });
    articles.push({ id: 52, account_id: 202, title: 'Replacement', files: [], version: 1, is_public: false });
    await figshareAdmin({
      action: 'link',
      oid: 'record-1',
      articleId: '51',
      ownerId: '101',
      username: 'admin',
      apply: true,
    });
    const options = { action: 'relink', oid: 'record-1', articleId: '52', username: 'admin', apply: true };
    await assert.rejects(figshareAdmin(options), /requires --owner-id/);
    await assert.rejects(figshareAdmin({ ...options, ownerId: '101' }), /owner does not match/);
    delete articles[1].account_id;
    await assert.rejects(figshareAdmin({ ...options, ownerId: '202' }), /owner does not match/);
    assert.equal(present(present((await store.get('record-1'))).binding).articleId, '51');
    articles[1].account_id = 202;
    await figshareAdmin({ ...options, ownerId: '202' });
    assert.equal(present(present((await store.get('record-1'))).binding).articleId, '52');
    assert.equal(present(present((await store.get('record-1'))).binding).ownerId, '202');
    assert.equal(
      requests
        .filter(r => r.path === '/account/articles/52')
        .at(-1)!
        .query.get('impersonate'),
      '202'
    );
    assert.ok(requests.every(r => r.method === 'GET'));
  });
  it('clears an observed publication checkpoint when relinking a different article', async () => {
    await run();
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.publish!.outcome = 'observed';
    });
    articles.push({ id: 52, account_id: 1, title: 'Replacement', files: [], version: 1, is_public: false });
    const mutationCount = requests.filter(r => r.method !== 'GET').length;
    await figshareAdmin({ action: 'relink', oid: 'record-1', articleId: '52', username: 'admin', apply: true });
    const state = await store.get('record-1');
    assert(state);
    assert.equal(present(state.binding).articleId, '52');
    assert.equal(state.publish, undefined);
    assert.equal(state.publication, 'private');
    assert.equal(requests.filter(r => r.method !== 'GET').length, mutationCount);
  });
  it('checks live mutations once at transport and still guards customer overrides', async () => {
    articles.push({ id: 51, account_id: 1, title: 'Initial', files: [], version: 1, is_public: false });
    const operations: string[] = [];
    await figshareExecution.run(
      {
        signal: new AbortController().signal,
        guard: async (operation: string) => {
          operations.push(operation);
        },
        metadata: async (_id: string, payload: unknown, send: (payload: unknown) => Promise<unknown>) => send(payload),
      },
      async () => {
        const raw = makeLiveClient(config, { brandId: 'brand-1', recordOid: 'record-1' });
        const client = workerClient(raw);
        await client.updateArticle('51', { title: 'Updated' });
        await client.uploadFilePart(`${config.connection.baseUrl}/upload/parts`, 1, Buffer.from('bytes'));
        await client.publishArticle('51');
        assert.deepEqual(operations, ['metadata', 'assets', 'publish']);
        const custom = workerClient({ ...raw, updateArticle: async () => ({ id: 51 }) });
        await custom.updateArticle('51', { title: 'Custom' });
        assert.deepEqual(operations, ['metadata', 'assets', 'publish', 'metadata']);
      }
    );
  });
  it('coalesces duplicate deliveries into one create and one publish', async () => {
    await Promise.all([run(), run(), run()]);
    assert.equal(articles.length, 1);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
    assert.equal(present(present((await store.get('record-1'))).binding).articleId, '51');
    await run();
    assert.equal(articles.length, 1);
    assert.equal(traceStarts, 1);
    assert.equal(traceFailures, 0);
  });
  it('recovers an article hidden behind HTTP 400, retains failure, and updates it after correction', async () => {
    createFailure = 400;
    await run();
    let state = await store.get('record-1');
    assert(state);
    assert.equal(state.status, 'failed');
    assert.equal(present(state.binding).articleId, '51');
    assert.equal(present(state.create).outcome, 'failed');
    assert.equal(traceFailures, 1);
    assert.equal(requests.filter(r => r.method === 'PUT').length, 0);
    createFailure = undefined;
    await seed(2);
    await run();
    state = await store.get('record-1');
    assert(state);
    assert.equal(articles.length, 1);
    assert.equal(articles[0].title, 'title-2');
    assert.equal(present(state.create).outcome, 'failed');
    assert.equal(traceStarts, 2);
    assert.equal(traceCompletions, 1);
  });
  it('reuses its article after a rejected publish and retries only after a corrected source save', async () => {
    publishFailure = 400;
    await run();
    let state = await store.get('record-1');
    assert(state);
    assert.equal(state.status, 'failed');
    assert.equal(present(state.publish).outcome, 'rejected');
    assert.equal(present(state.binding).articleId, '51');
    assert.equal(articles.length, 1);

    publishFailure = undefined;
    await seed(2);
    await run();
    state = await store.get('record-1');
    assert(state);
    assert.equal(articles.length, 1);
    assert.equal(articles[0].title, 'title-2');
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 2);
    assert.equal(state.status, 'waiting');
    assert.equal(present(state.publish).outcome, 'accepted');
  });
  it('does not publish a generation superseded during metadata update', async () => {
    mutateOnUpdate = async () => {
      await seed(2);
    };
    await run();
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
    await run();
    assert.equal(articles.length, 1);
    assert.equal(articles[0].title, 'title-2');
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
  });
  for (const publishMode of ['immediate', 'afterUploadsComplete', 'manual'] as const) {
    it(`waits quietly for a private article through repeated legacy scans (${publishMode})`, async () => {
      config.article.publishMode = publishMode;
      config.workflow.transitionJob = {
        ...config.workflow.transitionJob,
        enabled: true,
        targetStep: 'published',
        figshareTargetFieldKey: 'status',
        figshareTargetFieldValue: 'public',
      };
      await run();
      articles[0].status = 'private';
      const mutations = requests.filter(r => r.method !== 'GET').length;
      setCollaborators({
        AgendaQueueService: {
          scheduleUnique: async (name: string) => {
            assert.equal(name, 'Figshare-SyncRecord');
            await run();
          },
        },
      });
      for (let day = 0; day < 20; day++) {
        await store.change('record-1', (s: FigshareSyncModel) => {
          s.work.observe.dueAt = Date.now() - 1;
          s.dispatchUntil = 0;
        });
        await service.transitionRecordWorkflowFromFigshareArticlePropertiesJob({});
      }
      const state = await store.get('record-1');
      assert(state);
      const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
      const figshareLiveSummary = async (oid: string, record: Record<string, unknown>) =>
        summarizeFigshareStatus(
          oid,
          record,
          await store.get(oid),
          service.input.configuration(record, { requireToken: false })?.processingError
        );
      const summary = await figshareLiveSummary('record-1', record);
      assert.equal(state.status, 'waiting');
      assert.equal(state.error, undefined);
      assert.equal(state.waitingReason, publishMode === 'manual' ? 'manual_publication' : 'review');
      assert.equal(summary.status, 'pending');
      assert.equal(summary.outcome.severity, 'pending');
      assert.equal(record.workflow.stage, 'queued');
      assert.equal(traceStarts, 1);
      assert.equal(traceFailures, 0);
      assert.equal(traceCompletions, 1);
      assert.equal(requests.filter(r => r.method !== 'GET').length, mutations);
      assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, publishMode === 'manual' ? 0 : 1);
    });
  }
  for (const status of [503, 403]) {
    it(`clears a recovered observation error before waiting for private article review (${status})`, async () => {
      await run();
      articles[0].status = 'private';
      articleReadFailure = status;
      await store.change('record-1', (s: FigshareSyncModel) => {
        s.work.observe.dueAt = Date.now() - 1;
      });
      await run();
      let state = await store.get('record-1');
      assert(state);
      assert.equal(state.status, status === 503 ? 'retrying' : 'failed');
      assert.equal(present(state.error).kind, 'observe');
      assert.equal(present(state.error).count, 1);
      articleReadFailure = undefined;
      await store.request('record-1', 'observe', Date.now() - 1);
      await run();
      state = await store.get('record-1');
      assert(state);
      assert.equal(state.status, 'waiting');
      assert.equal(state.waitingReason, 'review');
      assert.equal(state.error, undefined);
      assert.equal(traceStarts, 1);
      assert.equal(traceFailures, 0);
      const figshareLiveSummary = async (oid: string, record: Record<string, unknown>) =>
        summarizeFigshareStatus(
          oid,
          record,
          await store.get(oid),
          service.input.configuration(record, { requireToken: false })?.processingError
        );
      const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
      assert.equal((await figshareLiveSummary('record-1', record)).status, 'pending');
      articleReadFailure = status;
      await store.change('record-1', (s: FigshareSyncModel) => {
        s.work.observe.dueAt = Date.now() - 1;
      });
      await run();
      assert.equal(present(present((await store.get('record-1'))).error).count, 1);
    });
  }
  it('keeps a genuine terminal source failure visible during private article polling', async () => {
    await run();
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.sync.requested++;
      s.work.sync.dueAt = null;
      s.work.observe.dueAt = Date.now() - 1;
      s.error = {
        kind: 'sync',
        category: 'http:400',
        message: 'invalid metadata',
        count: 1,
        firstAt: '',
        lastAt: '',
        terminal: true,
      };
    });
    await run();
    const figshareLiveSummary = async (oid: string, record: Record<string, unknown>) =>
      summarizeFigshareStatus(
        oid,
        record,
        await store.get(oid),
        service.input.configuration(record, { requireToken: false })?.processingError
      );
    const record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
    assert.equal(present(present((await store.get('record-1'))).error).message, 'invalid metadata');
    assert.equal((await figshareLiveSummary('record-1', record)).status, 'failed');
    assert.equal(traceStarts, 1);
    assert.equal(traceFailures, 0);
  });
  it('does no work for an incomplete create save', async () => {
    await db
      .collection('records')
      .updateOne({ redboxOid: 'record-1' }, { $set: { 'figshareSyncIntent.readiness': 'initialising' } });
    await run();
    assert.equal(requests.length, 0);
    assert.equal(articles.length, 0);
  });
  it('keeps cleanup-only intent from authorising metadata or publication', async () => {
    const source = intent();
    source.intents = [{ kind: 'cleanup', policyId: 'cleanup', condition: '' }];
    await db.collection('records').updateOne({ redboxOid: 'record-1' }, { $set: { figshareSyncIntent: source } });
    await run();
    assert.equal(requests.filter(r => r.method !== 'GET').length, 0);
  });
  it('creates as the researcher but updates and publishes with the token account', async () => {
    config.impersonation = { ...new FigsharePublishing().impersonation, enabled: true };
    await db
      .collection('records')
      .updateOne(
        { redboxOid: 'record-1' },
        { $set: { 'metadata.contributor_ci': { dc_identifier: 'ci-1', email: 'ci@example.org' } } }
      );
    await run();
    const create = requests.find(r => r.method === 'POST' && r.path === '/account/articles')!;
    assert.equal(create.body.impersonate, '101');
    for (const request of requests.filter(r => r.method === 'PUT' || r.path.endsWith('/publish')))
      assert.equal(request.body.impersonate, undefined);
    const recoveredReads = requests.filter(r => r.method === 'GET' && r.query.has('impersonate'));
    assert.ok(recoveredReads.some(r => r.query.get('impersonate') === '101'));
  });
  it('places owner identity in GET/DELETE queries and JSON bodies, leaving uploader traffic untouched', async () => {
    config.impersonation = {
      ...new FigsharePublishing().impersonation,
      enabled: true,
      operations: {
        create: 'owner',
        recovery: 'owner',
        read: 'owner',
        metadata: 'owner',
        assets: 'owner',
        embargo: 'owner',
        publish: 'owner',
      },
    };
    articles.push({ id: 51, title: 'article', files: [{ id: 11 }] });
    const client = makeLiveClient(config, {
      oid: 'record-1',
      brandId: 'brand-1',
      correlationId: 'transport',
      triggerSource: 'test',
    });
    await figshareExecution.run(
      {
        binding: { namespace: config.connection.baseUrl, accountId: '1', ownerId: '101', articleId: '51' },
        signal: new AbortController().signal,
        guard: async () => {},
        metadata: async (_id: string, payload: unknown, send: (value: unknown) => Promise<unknown>) => send(payload),
      },
      async () => {
        await client.getArticle('51');
        await client.deleteArticleFile('51', '11');
        await client.updateArticle('51', { title: 'updated' });
        await client.uploadFilePart(`${config.connection.baseUrl}/upload/token`, 1, Buffer.from('binary payload'));
      }
    );
    for (const request of requests.filter(r => ['GET', 'DELETE'].includes(r.method)))
      assert.equal(request.query.get('impersonate'), '101');
    assert.equal(requests.find(r => r.method === 'PUT' && r.path.includes('/account/'))!.body.impersonate, '101');
    const upload = requests.find(r => r.path.startsWith('/upload/'))!;
    assert.equal(upload.query.has('impersonate'), false);
    assert.equal(upload.authorization, undefined);
  });
  it('recovers under the original owner after delayed visibility and a changed CI', async () => {
    config.impersonation = { ...new FigsharePublishing().impersonation, enabled: true };
    await db
      .collection('records')
      .updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.contributor_ci': { dc_identifier: 'ci-1' } } });
    createFailure = 400;
    hideArticles = true;
    await run();
    assert.equal(present(present((await store.get('record-1'))).binding).articleId, undefined);
    createFailure = undefined;
    hideArticles = false;
    await seed(2);
    await db
      .collection('records')
      .updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.contributor_ci': { dc_identifier: 'different-ci' } } });
    await run();
    assert.equal(articles.length, 1);
    assert.equal(present(present((await store.get('record-1'))).binding).ownerId, '101');
    assert.ok(
      requests.some(r => r.path === '/account/articles' && r.method === 'GET' && r.query.get('impersonate') === '101')
    );
  });
  it('requires matching file evidence and a free lease for an explicit upload repair', async () => {
    present(config.impersonation).enabled = true;
    await db
      .collection('records')
      .updateOne(
        { redboxOid: 'record-1' },
        { $set: { 'metadata.contributor_ci': { dc_identifier: 'ci-1', email: 'ci@example.org' } } }
      );
    await run();
    present(config.impersonation).operations.assets = 'owner';
    const md5 = '0123456789abcdef0123456789abcdef';
    articles[0].files = [{ id: 11, size: 10, status: 'created', supplied_md5: md5 }];
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.receipts.push({
        key: 'receipt',
        articleId: '51',
        localId: 'local',
        digest: 'sha256',
        md5,
        size: 10,
        name: 'data',
        kind: 'hosted',
        state: 'initialising',
        desired: true,
      });
    });
    await assert.rejects(
      figshareAdmin({
        action: 'bind-file',
        username: 'admin',
        oid: 'record-1',
        receipt: 'receipt',
        fileId: '11',
        apply: true,
      }),
      /resume-upload/
    );
    await figshareAdmin({
      action: 'resume-upload',
      username: 'admin',
      oid: 'record-1',
      receipt: 'receipt',
      fileId: '11',
    });
    assert.equal(present((await store.get('record-1'))).receipts[0].fileId, undefined);
    await figshareAdmin({
      action: 'resume-upload',
      username: 'admin',
      oid: 'record-1',
      receipt: 'receipt',
      fileId: '11',
      apply: true,
    });
    assert.equal(present((await store.get('record-1'))).receipts[0].resumeApproved, true);
    assert.equal(
      requests
        .filter(r => r.path === '/account/articles/51/files/11')
        .at(-1)!
        .query.get('impersonate'),
      '101'
    );
    await store.claim('record-1', 'brand-1', 'running', 60000);
    await assert.rejects(
      figshareAdmin({
        action: 'resume-upload',
        username: 'admin',
        oid: 'record-1',
        receipt: 'receipt',
        fileId: '11',
        apply: true,
      }),
      /active worker/
    );
  });
  it('shows unimported work and terminal sync failure without exposing operation identities', async () => {
    const figshareLiveSummary = async (oid: string, record: Record<string, unknown>) =>
      summarizeFigshareStatus(
        oid,
        record,
        await store.get(oid),
        service.input.configuration(record, { requireToken: false })?.processingError
      );
    let record: Record<string, unknown> = await seed();
    let summary = await figshareLiveSummary('record-1', record);
    assert.equal(summary.outcome.state, 'queued');
    await run();
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.sync.requested++;
      s.status = 'waiting';
      s.error = { category: 'repair', message: 'needs repair', count: 1, firstAt: '', lastAt: '', terminal: true };
    });
    record = (await db.collection('records').findOne({ redboxOid: 'record-1' }))!;
    summary = await figshareLiveSummary('record-1', record);
    assert.equal(summary.outcome.state, 'repair_required');
    for (const secret of ['ownerId', 'accountId', 'token', 'receipts'])
      assert.equal(JSON.stringify(summary).includes(secret), false);
  });
  it('observes manual publication once and does not submit or grow audit history on later polls', async () => {
    config.article.publishMode = 'manual';
    await run();
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
    Object.assign(articles[0], { is_public: true, published_date: '2026-01-01', version: 2 });
    for (let observation = 0; observation < 5; observation++) {
      await store.change('record-1', (s: FigshareSyncModel) => {
        s.work.observe.requested++;
        s.work.observe.dueAt = Date.now() - 1;
      });
      await run();
    }
    assert.equal(present((await store.get('record-1'))).status, 'synced');
    assert.equal(traceStarts, 2);
    assert.equal(traceFailures, 0);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 0);
  });
  it('freezes every mutation while the configured curation lock is present', async () => {
    await run();
    config.article.curationLock = { enabled: true, statusField: 'status', targetValue: 'curating' };
    articles[0].status = 'curating';
    await seed(2);
    const before = requests.filter(r => r.method !== 'GET').length;
    await run();
    assert.equal(requests.filter(r => r.method !== 'GET').length, before);
    assert.ok(['curation', 'publication_confirmation'].includes(present(present((await store.get('record-1'))).waitingReason)));
  });
  it('separates source actor authorization from execution conditions and maintenance writes', async () => {
    const record = await seed();
    const recordType = {
      hooks: {
        onUpdate: {
          pre: [
            {
              function: 'figshare.validateFigshareRecord',
              options: {
                triggerCondition: '<%= user.username === "researcher" %>',
                executionCondition: '<%= record.workflow.stage === "queued" %>',
              },
            },
          ],
        },
      },
    };
    const prepared = prepareSourceIntent(record, recordType, ['onUpdate'], { username: 'researcher' }, false);
    assert.equal(prepared.intents.length, 1);
    assert.equal(prepared.requestedBy, 'researcher');
    assert.equal(
      prepareSourceIntent(record, recordType, ['onUpdate'], { username: 'service' }, false).intents.length,
      0
    );
    assert.equal(
      prepareSourceIntent(record, recordType, ['onUpdate'], { username: 'researcher' }, false, true),
      undefined
    );
  });
  it('completes publication observation after a failed save abandons its only intent', async () => {
    await run();
    Object.assign(articles[0], { is_public: true, published_date: '2026-01-01', version: 2 });
    await db
      .collection('records')
      .updateOne(
        { redboxOid: 'record-1' },
        {
          $set: {
            'figshareSyncIntent.generation': 2,
            'figshareSyncIntent.pending': true,
            'figshareSyncIntent.readiness': 'abandoned',
          },
        }
      );
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.observe.dueAt = Date.now() - 1;
    });
    await run();
    const state = await store.get('record-1');
    assert(state);
    assert.equal(state.status, 'synced');
    assert.equal(state.waitingReason, undefined);
    assert.equal(present(state.publish).outcome, 'observed');
  });
  it('backs off due work for a paused brand instead of redelivering it on every dispatch', async () => {
    await importRecordIntent(store, await seed());
    config.processing!.enabled = false;
    let deliveries = 0;
    setCollaborators({
      AgendaQueueService: {
        scheduleUnique: async () => {
          deliveries++;
        },
      },
    });
    await dispatchFigshare();
    assert.equal(deliveries, 0);
    assert.ok(present((await store.get('record-1'))).dispatchUntil > Date.now() + 60000);
    config.processing!.enabled = true;
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.dispatchUntil = 0;
    });
    await dispatchFigshare();
    assert.equal(deliveries, 1);
  });
  it('discards a create refused before sending and creates once for the newer save', async () => {
    const change = store.change.bind(store);
    let saved = false;
    store.change = async (oid: string, fn: (s: FigshareSyncModel) => void, owner?: string) => {
      const result = await change(oid, fn, owner);
      // A researcher saves between persisting the create operation and sending it.
      if (result.create && !result.binding?.articleId && !saved) {
        saved = true;
        await seed(2);
      }
      return result;
    };
    await run();
    let state = await store.get('record-1');
    assert(state);
    assert.equal(requests.filter(r => r.method === 'POST' && r.path === '/account/articles').length, 0);
    assert.equal(state.create, undefined);
    assert.equal(state.binding, undefined);
    assert.equal(state.waitingReason, 'newer_save');
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.sync.dueAt = Date.now() - 1;
    });
    await run();
    state = await store.get('record-1');
    assert(state);
    assert.equal(articles.length, 1);
    assert.equal(articles[0].title, 'title-2');
    assert.equal(present(state.binding).articleId, '51');
  });
  it('refuses to abandon an unresolved create and recovers only the original draft', async () => {
    const createPosts = () => requests.filter(r => r.method === 'POST' && r.path === '/account/articles').length;
    const admin = (action: string, apply = false) =>
      figshareAdmin({ action, oid: 'record-1', username: 'admin', apply });
    createFailure = 503;
    hideArticles = true;
    await run();
    createFailure = undefined;
    assert.equal(createPosts(), 1);
    assert.equal(articles.length, 1);
    const draft = articles[0];
    const original = await store.get('record-1');
    assert(original);
    const operation = present(original.create);
    assert.ok(operation.token);
    assert.equal(present(original.binding).articleId, undefined);
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.sync.dueAt = Date.now() - 1;
    });
    await run();
    const blocked = await store.get('record-1');
    assert(blocked);
    assert.equal(blocked.status, 'repair_required');
    assert.match(present(blocked.error).message, /Draft creation is unresolved/);
    assert.deepEqual(blocked.create, operation);
    assert.deepEqual(blocked.binding, original.binding);
    assert.deepEqual((await admin('reconcile')).candidates, []);
    assert.deepEqual(await store.get('record-1'), blocked);
    for (const apply of [false, true]) {
      await assert.rejects(admin('abandon-create', apply), /Cannot abandon/);
      assert.deepEqual(await store.get('record-1'), blocked);
    }
    hideArticles = false;
    const { candidates } = await admin('reconcile');
    assert.equal(candidates.length, 1);
    assert.equal(String(candidates[0].articleId), String(draft.id));
    assert.equal(candidates[0].title, draft.title);
    await assert.rejects(admin('abandon-create', true), /Cannot abandon/);
    assert.deepEqual(await store.get('record-1'), blocked);
    await admin('resume', true);
    await run();
    const recovered = await store.get('record-1');
    assert(recovered);
    assert.equal(recovered.status, 'waiting');
    assert.equal(recovered.error, undefined);
    assert.equal(present(recovered.create).token, operation.token);
    assert.equal(present(recovered.create).verifiedId, String(draft.id));
    assert.equal(present(recovered.binding).articleId, '51');
    assert.equal(present(recovered.binding).articleId, String(draft.id));
    assert.equal(articles.length, 1);
    assert.equal(articles[0], draft);
    assert.equal(createPosts(), 1);
  });
  it('keeps an accepted publication intact when a newer save reads the same private version', async () => {
    await run();
    const accepted = present(present(await store.get('record-1')).publish);
    assert.equal(accepted.outcome, 'accepted');
    assert.equal(accepted.generation, 1);
    assert.equal(articles[0].title, 'title-1');
    const writes = requests.filter(r => r.method !== 'GET').length;
    await seed(2);
    await run();
    const state = await store.get('record-1');
    assert(state);
    assert.equal(articles[0].title, 'title-1');
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
    assert.equal(requests.filter(r => r.method !== 'GET').length, writes);
    assert.equal(present(state.publish).outcome, 'accepted');
    assert.equal(present(state.publish).generation, 1);
    assert.equal(present(state.publish).submittedAt, accepted.submittedAt);
    assert.equal(state.waitingReason, 'publication_confirmation');
  });
  it('reports an uncertain publication for repair and resubmits only after reset-publish', async () => {
    publishFailure = 503;
    await run();
    let state = await store.get('record-1');
    assert(state);
    assert.equal(present(state.publish).outcome, 'uncertain');
    assert.equal(state.status, 'retrying');
    publishFailure = undefined;
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.work.sync.dueAt = Date.now() - 1;
    });
    await run();
    state = await store.get('record-1');
    assert(state);
    assert.equal(state.status, 'repair_required');
    assert.match(present(state.error).message, /reset-publish/);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 1);
    const figshareLiveSummary = async (oid: string, record: Record<string, unknown>) =>
      summarizeFigshareStatus(
        oid,
        record,
        await store.get(oid),
        service.input.configuration(record, { requireToken: false })?.processingError
      );
    const summary = await figshareLiveSummary(
      'record-1',
      (await db.collection('records').findOne({ redboxOid: 'record-1' }))!
    );
    assert.equal(summary.status, 'failed');
    assert.equal(summary.outcome.state, 'repair_required');
    const confirmedReturn = present(state.publish).submittedAt;
    const reset = (apply: boolean, confirmation?: string) =>
      figshareAdmin({ action: 'reset-publish', oid: 'record-1', username: 'admin', apply, confirmedReturn: confirmation });
    const wrongReturn = new Date(Date.parse(confirmedReturn) + 1).toISOString();
    for (const apply of [false, true]) {
      await assert.rejects(reset(apply), /confirmed-return/);
      assert.deepEqual(await store.get('record-1'), state);
      await assert.rejects(reset(apply, wrongReturn), /confirmed-return/);
      assert.deepEqual(await store.get('record-1'), state);
    }
    await reset(false, confirmedReturn);
    assert.deepEqual(await store.get('record-1'), state);
    assert.equal(present(present((await store.get('record-1'))).publish).outcome, 'uncertain');
    await reset(true, confirmedReturn);
    assert.equal(present((await store.get('record-1'))).publish, undefined);
    await figshareAdmin({ action: 'resume', oid: 'record-1', username: 'admin', apply: true });
    await run();
    state = await store.get('record-1');
    assert(state);
    assert.equal(requests.filter(r => r.path.endsWith('/publish')).length, 2);
    assert.equal(present(state.publish).outcome, 'accepted');
  });
  it('records an immediately published article as synced without waiting for the next observation', async () => {
    config.article.publishMode = 'immediate';
    published = true;
    await run();
    const state = await store.get('record-1');
    assert(state);
    assert.equal(state.status, 'synced');
    assert.equal(state.waitingReason ?? undefined, undefined);
    assert.equal(present(state.publish).outcome, 'accepted');
  });
  it('migrates page by page, finding duplicates across pages without a per-record binding scan', async () => {
    const source = await seed();
    const records = db.collection('records');
    await records.insertMany(
      Array.from({ length: 118 }, (_, i) => ({ ...source, redboxOid: `plain-${String(i).padStart(3, '0')}` }))
    );
    await records.insertMany(
      ['dup-a', 'zz-dup'].map(redboxOid => ({
        ...source,
        redboxOid,
        metadata: { ...source.metadata, figshare_article_id: '61' },
      }))
    );
    await records.updateOne({ redboxOid: 'record-1' }, { $set: { 'metadata.figshare_article_id': '52' } });
    articles.push({ id: 52, account_id: 1, title: 'Existing article', files: [], version: 1, is_public: false });
    const storage = Reflect.get(collaborators, 'RecordsService').getFigshareIntentStorage();
    const scan = storage.scanFigshareRecords;
    let scans = 0;
    let bindingScans = 0;
    storage.scanFigshareRecords = async (afterOid: string, limit: number) => {
      scans++;
      return scan(afterOid, limit);
    };
    storage.findFigshareArticleRecords = async () => {
      bindingScans++;
      return [];
    };
    const report = (await figshareAdmin({ action: 'migrate', username: 'admin' })) as Array<Record<string, unknown>>;
    assert.deepEqual(
      report.filter(r => r.status === 'duplicate_binding').map(r => r.oid),
      ['dup-a', 'zz-dup']
    );
    assert.equal((report.find(r => r.oid === 'record-1')!.result as { articleId: unknown }).articleId, 52);
    assert.equal(scans, 4);
    assert.equal(bindingScans, 0);
  });
  it('reports an interrupted managed upload for repair, but waits quietly on a foreign pending upload', async () => {
    published = true;
    await run();
    articles[0].files = [{ id: 11, size: 10, status: 'created' }];
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.receipts.push({
        key: 'receipt',
        articleId: '51',
        localId: 'local',
        digest: 'sha256',
        size: 10,
        name: 'data',
        kind: 'hosted',
        state: 'uploading',
        fileId: '11',
        desired: true,
      });
      s.work.sync.requested++;
      s.work.sync.dueAt = Date.now() - 1;
    });
    await run();
    let state = await store.get('record-1');
    assert(state);
    assert.equal(state.status, 'repair_required');
    assert.match(present(state.error).message, /resume-upload/);
    await store.change('record-1', (s: FigshareSyncModel) => {
      s.receipts = [];
      delete s.error;
      s.work.sync.dueAt = Date.now() - 1;
    });
    await run();
    state = await store.get('record-1');
    assert(state);
    assert.equal(state.status, 'waiting');
    assert.equal(state.waitingReason, 'uploads');
  });
});
