import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { MongoClient, ObjectId, type CommandStartedEvent, type Db, type Document } from 'mongodb';
import { of } from 'rxjs';
import sinon from 'sinon';
import {
  buildOpenApiDocument, figshareAdminApiRoutes, registerCoreApiRoutes, validateApiRouteRequest,
} from '../../../src/api-routes';
import { FigsharePublishing } from '../../../src/configmodels/FigsharePublishing';
import { WebserviceControllerExports, WebserviceControllerNames } from '../../../src/controllers';
import { figshareAdminSession, getFigshareAdminPrincipal } from '../../../src/policies/figshareAdminSession';
import { validateApiContractRequest } from '../../../src/policies/validateApiContractRequest';
import { adminOids, installFigshareAdminFixture } from '../../fixtures/figshare-admin.fixtures';
import { ensureFigshareQueueIndexes } from '../../../src/services/figshare-v2/admin-queue-indexes';
import { mongoQueueRecords, type QueueRead } from '../../../src/services/figshare-v2/admin-queue-mongo';
import { inspectionSchema, queueSchema, reconciliationSchema } from '../../../src/services/figshare-v2/admin-panel';
import { loadAdminView, resolveAdminReceipt } from '../../../src/services/figshare-v2/admin-inspection';
import { figshareLiveSummary } from '../../../src/services/figshare-v2/status';
import { fc, budget } from '../../services/figshare-v2/properties';

const resume = { snapshot: 'view-1', action: 'resume', reason: 'Case 123', arguments: {}, acknowledgements: {} };
const inputs = {
  inspect: {}, reconcile: { snapshot: 'view-1' }, preview: resume,
  apply: { previewId: 'preview-1' }, outcome: { previewId: 'preview-1' },
};
type Action = keyof typeof inputs | 'queue';
const actions = Object.keys(inputs) as (keyof typeof inputs)[];
const params = { branding: 'north', portal: 'rdmp', oid: adminOids.draft };
function routeFor(action: Action) {
  return figshareAdminApiRoutes.find(route => route.action === action)!;
}
function accepts(action: Action, body: unknown, query = {}) {
  return validateApiRouteRequest({ params, query, body } as unknown as Sails.Req, routeFor(action)).valid;
}

describe('Figshare administration web contracts', () => {
  it('registers the queue and five record routes, exported session actions and Admin metadata', () => {
    const routes = registerCoreApiRoutes().filter(r => r.path.includes('/api/figshare-admin/'));
    assert.deepEqual(routes, figshareAdminApiRoutes);
    assert.deepEqual(routes.map(r => r.action), ['queue', ...actions]);
    assert.ok(WebserviceControllerNames.includes('FigshareAdminController'));
    for (const route of routes) {
      assert.equal(typeof Reflect.get(WebserviceControllerExports.FigshareAdminController as object, route.action), 'function');
      assert.deepEqual(route.extensions?.['x-redbox-roles'], ['Admin']);
      assert.deepEqual(route.security, [{ sessionAuth: [] }]);
      assert.ok(accepts(route.action as Action, route.action === 'queue' ? {} : inputs[route.action as keyof typeof inputs]));
    }
  });

  it('validates queue filters as closed strings with bounded limits, text and encoded cursors', () => {
    const valid = (query: object) => accepts('queue', {}, query);
    assert.ok(valid({ query: 'data', operation: 'files', publication: 'unknown', errorCategory: 'provider',
      status: 'needs_repair', limit: '100' }));
    assert.ok(!accepts('queue', { username: 'spoof' }));
    for (const field of ['username', 'roles', 'brandId', 'oid', 'apply', '__proto__', 'providerUrl'])
      assert.ok(!valid({ [field]: 'spoof' }));
    for (const query of ['', ' ', 'a\nb', 'q'.repeat(257)]) assert.ok(!valid({ query }));
    fc.assert(fc.property(fc.integer({ min: -20, max: 150 }), n => valid({ limit: String(n) }) === (n > 0 && n <= 100)), budget());
    fc.assert(fc.property(fc.constantFrom('query', 'limit', 'cursor', 'status', 'operation', 'publication', 'errorCategory'),
      fc.jsonValue().filter(value => typeof value !== 'string'), (key, value) => !valid({ [key]: value })), budget());
    fc.assert(fc.property(fc.string(), text => {
      for (const key of ['status', 'operation', 'publication', 'errorCategory', 'limit', 'cursor'])
        assert.ok(!valid({ [key]: '!' + text }));
    }), budget());
  });

  it('rejects framed inspect bodies even when the parser supplies no fields', () => {
    const valid = (headers: object) => validateApiRouteRequest(
      { params, query: {}, headers } as unknown as Sails.Req, routeFor('inspect')
    ).valid;
    assert.ok(valid({ 'content-length': '0' }));
    assert.ok(!valid({ 'content-length': '1' }));
    assert.ok(!valid({ 'transfer-encoding': 'chunked' }));
  });

  it('validates representative requests and translated failures against the generated OpenAPI schemas', () => {
    const ajv = new Ajv();
    const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
    type Json = { content: { 'application/json': { schema: object } } };
    for (const route of figshareAdminApiRoutes) {
      const path = route.path.replace(/:(\w+)/g, '{$1}');
      const operation = paths[path][route.method] as {
        parameters: { name: string; schema: object }[];
        requestBody?: Json;
        responses: Record<string, Json>;
      };
      const parameters = new Map(operation.parameters.map(p => [p.name, p.schema]));
      if (route.action === 'queue') {
        assert.ok(!parameters.has('oid'));
        assert.ok(ajv.validate(parameters.get('limit')!, '100'));
        assert.ok(!ajv.validate(parameters.get('limit')!, '101'));
      } else {
        assert.ok(ajv.validate(parameters.get('oid')!, 'fa-absent'));
        assert.ok(!ajv.validate(parameters.get('oid')!, 'bad/oid'));
      }
      if (route.method === 'post') {
        const mediaType = parameters.get('content-type')!;
        assert.ok(ajv.validate(mediaType, 'application/json'));
        assert.ok(ajv.validate(mediaType, 'Application/JSON; charset=utf-8'));
        assert.ok(!ajv.validate(mediaType, 'text/plain'));
        const schema = operation.requestBody!.content['application/json'].schema;
        assert.ok(ajv.validate(schema, inputs[route.action as keyof typeof inputs]), ajv.errorsText());
        if (route.action === 'preview') assert.ok(!ajv.validate(schema, { ...resume, reason: 'Case\n123' }));
      }
      const error = operation.responses[400].content['application/json'].schema;
      assert.ok(ajv.validate(error, { errors: [{ code: 'invalid_input', title: 'Invalid input' }], meta: { correlationId: 'reference' } }));
      assert.ok(!ajv.validate(error, { message: 'legacy' }));
    }
  });

  it('requires the arguments and acknowledgements specific to each correction', () => {
    const file = { receiptRef: 'choice-1', fileId: '67' };
    const article = { articleId: '55', ownerId: '101' };
    const examples = [
      ['resume', {}, {}],
      ['confirm-publication-return', {}, {}],
      ['confirm-publication-return', {}, { permanentReturn: true }],
      ['confirm-metadata-settlement', {}, { workerStopped: true, providerConfirmed: true }],
      ['link', article, {}],
      ['relink', article, { changeBinding: true }],
      ['bind-file', file, {}],
      ['resume-upload', file, { uploaderStopped: true }],
    ] as const;
    for (const [action, args, acknowledgements] of examples) {
      const input = { ...resume, action, arguments: args, acknowledgements };
      assert.ok(accepts('preview', input));
      for (const key of Object.keys(acknowledgements)) {
        for (const value of [false, 'true', 1]) {
          assert.ok(!accepts('preview', { ...input, acknowledgements: { ...acknowledgements, [key]: value } }));
        }
      }
      if (action !== 'confirm-publication-return' && Object.keys(acknowledgements).length)
        assert.ok(!accepts('preview', { ...input, acknowledgements: {} }));
      if (Object.keys(args).length) assert.ok(!accepts('preview', { ...input, arguments: {} }));
    }
    for (const id of [1, '0', '01', '-1', '1'.repeat(21), '1.2', ' 1']) {
      assert.ok(!accepts('preview', { ...resume, action: 'link', arguments: { articleId: id } }));
      assert.ok(!accepts('preview', { ...resume, action: 'bind-file', arguments: { ...file, fileId: id } }));
    }
    const known = new Set<string>(examples.map(([action]) => action));
    fc.assert(fc.property(fc.string().filter(value => !known.has(value)), action =>
      !accepts('preview', { ...resume, action })), budget());
    for (const action of ['abandon', 'abandon-create', 'reset-publish', 'inspect', 'reconcile', 'migrate', '__proto__'])
      assert.ok(!accepts('preview', { ...resume, action }));
  });

  it('rejects extra body, argument, acknowledgement and query fields before legacy projection', () => {
    function reject(key: string, value: unknown) {
      for (const action of actions) {
        const body = inputs[action];
        assert.ok(!accepts(action, body, { [key]: value }));
        if (!Object.hasOwn(body, key)) assert.ok(!accepts(action, { ...body, [key]: value }));
      }
      for (const field of ['arguments', 'acknowledgements']) {
        assert.ok(!accepts('preview', { ...resume, [field]: { [key]: value } }));
      }
    }
    for (const key of ['username', 'userId', 'roles', 'brand', 'branding', 'brandId', 'oid', 'policy', 'apply',
      'confirmedReturn', 'settledMetadata', 'attempt', 'submittedAt', 'receipt', 'providerUrl', '__proto__'])
      reject(key, 'untrusted');
    fc.assert(fc.property(fc.string(), fc.jsonValue(), reject), budget());
  });

  it('bounds opaque references and the trimmed reason, rejecting control characters before trimming', () => {
    const req = { params, query: {}, body: { ...resume, reason: '  Case  ' } } as unknown as Sails.Req;
    const result = validateApiRouteRequest(req, routeFor('preview'));
    assert.ok(result.valid);
    assert.deepEqual(result.body, { ...resume, reason: 'Case' });
    assert.ok(accepts('preview', { ...resume, reason: ' ' + 'x'.repeat(400) }));
    for (const reason of ['', ' ', 'x'.repeat(401), 'x\n', '\tcase', 'a\u0085b', '\0case', 42, null])
      assert.ok(!accepts('preview', { ...resume, reason }));
    for (const value of [null, 1, {}, '', ' ', 'a/b', 'x'.repeat(257)]) {
      assert.ok(!accepts('apply', { previewId: value }));
      assert.ok(!accepts('outcome', { previewId: value }));
      assert.ok(!accepts('reconcile', { snapshot: value }));
    }
  });
});

const mongoDescribe = process.env.FIGSHARE_TEST_MONGO_URI ? describe : describe.skip;
mongoDescribe('Figshare administration web authority', function () {
  this.timeout(20_000);
  let client: MongoClient;
  let db: Db;
  let f: Awaited<ReturnType<typeof installFigshareAdminFixture>>;
  let translation: unknown;
  let accounts: sinon.SinonSpy;
  let records: sinon.SinonSpy;
  let sync: sinon.SinonSpy;
  let readsAllowed: boolean;
  before(async () => {
    client = await MongoClient.connect(process.env.FIGSHARE_TEST_MONGO_URI!, { monitorCommands: true });
    db = client.db('fa03_' + randomUUID());
  });
  beforeEach(async () => {
    readsAllowed = false;
    f = await installFigshareAdminFixture(db);
    f.config.administrationEnabled = true;
    translation = Reflect.get(globalThis, 'TranslationService');
    Reflect.set(globalThis, 'TranslationService', { t: (value: string) => value });
    accounts = sinon.spy(f.services.UsersService, 'getUserWithId');
    records = sinon.spy(f.services.RecordsService, 'getMeta');
    sync = sinon.spy(f.services.FigshareSync, 'getDatastore');
  });
  afterEach(async () => {
    sinon.restore();
    Reflect.set(globalThis, 'TranslationService', translation);
    await f.close();
    await db.dropDatabase();
    assert.ok(f.requests.every(request => request.method === 'GET'), 'no provider mutations');
    if (!readsAllowed) {
      assert.deepEqual(f.requests, [], 'guarded HTTP requests must not reach the loopback Figshare provider');
      assert.equal(sync.callCount, 0);
    }
  });
  after(async () => { await client.close(); });

  async function call(action: Action, options: {
    account?: keyof typeof f.users | 'missing' | 'anonymous'; brand?: string; oid?: string;
    csrf?: string; body?: unknown; query?: object; noSession?: boolean;
  } = {}) {
    const route = routeFor(action);
    const { account = 'admin', brand = 'north', oid = adminOids.draft } = options;
    const id = account === 'missing' || account === 'anonymous' ? account : f.users[account].id;
    const path = route.path.replace(':branding', brand).replace(':portal', 'rdmp').replace(':oid', oid);
    const req = {
      method: route.method.toUpperCase(), path, url: path, route: { path: route.path },
      params: { branding: brand, portal: 'rdmp', ...(action === 'queue' ? {} : { oid }) },
      query: options.query ?? {}, body: options.body ?? (action === 'queue' ? {} : inputs[action]),
      session: options.noSession ? {} : { passport: { user: id } },
      // A stale session Admin role must never grant authority.
      user: { id, username: 'stale', roles: f.users.admin.roles }, isAuthenticated: () => account !== 'anonymous',
      headers: { 'x-redbox-api-version': '2.0', 'x-csrf-token': options.csrf ?? '' },
    } as unknown as Sails.Req;
    let status = 0;
    let body: { data?: unknown; errors?: { code: string }[]; meta: { correlationId?: string } } | undefined;
    const headers: Record<string, string> = {};
    const res = {
      status(value: number) { status = value; return this; },
      set(values: object) { Object.assign(headers, values); return this; },
      json(value: typeof body) { body = value; },
      notFound() { status = 404; },
    } as unknown as Sails.Res;
    if (route.method === 'post' && options.csrf === undefined) {
      const issue = { method: 'GET', session: req.session, csrfToken: () => '' };
      require('@sailshq/csurf')()(issue, res, assert.ifError);
      req.headers['x-csrf-token'] = issue.csrfToken();
    }
    let authenticated = false;
    await figshareAdminSession(req, res, () => { authenticated = true; });
    if (authenticated) {
      let valid = false;
      validateApiContractRequest(req, res, () => { valid = true; });
      if (valid) {
        const controller = WebserviceControllerExports.FigshareAdminController as Record<Action, (r: Sails.Req, s: Sails.Res) => Promise<unknown>>;
        await controller[action](req, res);
      }
    }
    if (body) {
      assert.match(headers['Cache-Control'], /no-store/);
      assert.ok(!JSON.stringify(body).includes('sensitive storage details'));
      if (status !== 200) {
        assert.ok(body.meta.correlationId);
        assert.equal(body.meta.correlationId, headers['X-Correlation-ID']);
        assert.ok(!JSON.stringify(body).includes(oid));
      }
    }
    return { status, code: body?.errors?.[0]?.code, req, body };
  }

  it('hides disabled routes before authentication, validation and store access', async () => {
    f.config.administrationEnabled = false;
    for (const action of ['queue', ...actions] as const) {
      const result = await call(action, { account: 'anonymous', csrf: '', body: { apply: true } });
      assert.equal(result.status, 404);
      assert.equal(result.code, undefined);
    }
    assert.equal(accounts.callCount + records.callCount, 0);
  });

  it('requires a session, current active account and the route brand Admin role', async () => {
    for (const account of ['anonymous', 'missing'] as const) assert.equal((await call('inspect', { account })).status, 401);
    assert.equal((await call('inspect', { noSession: true })).status, 401);
    for (const account of ['disabled', 'researcher'] as const)
      assert.equal((await call('reconcile', { account })).code, 'forbidden_role');
    assert.equal((await call('inspect', { brand: 'south' })).code, 'forbidden_role');
    assert.equal(records.callCount, 0);
  });

  it('rejects missing CSRF on all POSTs before account or record reads', async () => {
    for (const action of actions.slice(1)) assert.equal((await call(action, { csrf: '' })).code, 'csrf_invalid');
    assert.equal(accounts.callCount + records.callCount, 0);
  });

  it('rejects forged identities, flags, unknown actions and additional input before record reads', async () => {
    for (const key of ['username', 'userId', 'roles', 'brand', 'apply', 'confirmedReturn', 'extra']) {
      assert.equal((await call('preview', { body: { ...resume, [key]: 'spoof' } })).code, 'invalid_input');
      assert.equal((await call('outcome', { query: { [key]: 'spoof' } })).code, 'invalid_input');
    }
    assert.equal((await call('preview', { body: { ...resume, action: 'abandon' } })).status, 400);
    assert.equal(records.callCount, 0);
  });

  it('gives the same 404 for view-only, missing, foreign and newly inaccessible records on every action', async () => {
    for (const action of actions) {
      for (const options of [{ account: 'viewer' }, { oid: 'missing' }, { oid: adminOids.other }] as const) {
        const result = await call(action, options);
        assert.equal(result.status, 404);
        assert.equal(result.code, 'record_not_found');
      }
    }
    await f.records.updateOne({ redboxOid: adminOids.draft }, { $set: { 'authorization.edit': [] } });
    assert.equal((await call('apply')).code, 'record_not_found');
  });

  it('redacts unexpected storage failures and supplies a correlation reference', async () => {
    f.services.RecordsService.getMeta = async () => { throw new Error('sensitive storage details'); };
    const result = await call('inspect');
    assert.equal(result.status, 503);
    assert.equal(result.code, 'service_unavailable');
  });

  it('uses only a fresh session principal and checks each authorised record before the unavailable stub', async () => {
    const view = sinon.spy(f.services.RecordsService, 'hasViewAccess');
    const edit = sinon.spy(f.services.RecordsService, 'hasEditAccess');
    for (const action of actions.slice(2)) {
      const result = await call(action);
      assert.equal(result.status, 503);
      assert.equal(result.code, 'service_unavailable');
      assert.deepEqual(getFigshareAdminPrincipal(result.req), { user: f.users.admin, brandId: f.home.id });
    }
    assert.equal(view.callCount, actions.length - 2);
    assert.equal(edit.callCount, actions.length - 2);
  });

  describe('authorised Figshare queue', () => {
    const oid = adminOids;
    const reads: CommandStartedEvent[] = [];
    const capture = (event: CommandStartedEvent) => {
      if (['aggregate', 'getMore', 'find'].includes(event.commandName)) reads.push(event);
    };
    beforeEach(async () => {
      readsAllowed = true;
      await ensureFigshareQueueIndexes(db, 'records');
      await f.records.createIndex({ redboxOid: 1 }, { unique: true });
      const storage = f.services.RecordsService.getFigshareIntentStorage();
      Object.assign(storage, {
        figshareQueueRecords: async (request: QueueRead) => mongoQueueRecords(f.records, request)
      });
      client.on('commandStarted', capture);
    });
    afterEach(() => {
      client.off('commandStarted', capture);
      assert.equal(records.callCount, 0, 'per-record getMeta reads');
      assert.deepEqual(f.requests, [], 'queue refresh contacted the Figshare provider');
    });

    async function page(query = {}, account: 'admin' | 'viewer' = 'admin') {
      reads.length = 0;
      const response = await call('queue', { query, account });
      assert.equal(response.status, 200, response.code);
      return queueSchema.parse(response.body!.data);
    }

    it('enforces the session, brand role and strict query before any queue reads', async () => {
      assert.equal((await call('queue', { noSession: true })).status, 401);
      assert.equal((await call('queue', { account: 'researcher' })).status, 403);
      assert.equal((await call('queue', { brand: 'south' })).status, 403);
      assert.equal((await call('queue', { query: { brandId: 'south' } })).status, 400);
      assert.equal((await call('queue', { query: { limit: ['20'] } })).status, 400);
      assert.equal(sync.callCount, 0);
    });

    it('validates a real paginated queue response against the generated OpenAPI contract', async () => {
      const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
      const path = routeFor('queue').path.replace(/:(\w+)/g, '{$1}');
      const operation = paths[path].get as {
        responses: Record<string, { content: { 'application/json': { schema: object } } }>;
      };
      const schema = operation.responses[200].content['application/json'].schema;
      const ajv = new Ajv({ validateFormats: false });
      const response = await call('queue', { query: { limit: '1' } });
      assert.ok(ajv.validate(schema, response.body), ajv.errorsText());
    });

    it('orders all statuses by immutable OID and combines closed operation, publication and error filters', async () => {
      const first = await page();
      assert.deepEqual(first.counts, { all: 5, needsRepair: 4, waiting: 0, synced: 1 });
      assert.deepEqual(first.rows.map(r => r.oid), [oid.draft, oid.metadata, oid.observed, oid.publication, oid.upload]);
      assert.deepEqual(first.rows.map(r => r.operation), ['binding', 'metadata', null, 'publication', 'files']);
      assert.equal(first.partial, false);
      assert.equal(first.total, 5);
      assert.equal(reads.length, 1);
      assert.deepEqual((await page({ operation: 'publication', publication: 'pending', errorCategory: 'repair',
        status: 'needs_repair' })).rows.map(r => r.oid), [oid.publication]);
      assert.deepEqual((await page({ status: 'synced' })).rows.map(r => r.oid), [oid.observed]);
      for (const operation of ['metadata', 'files', 'binding', 'publication'])
        assert.deepEqual((await page({ operation })).rows, first.rows.filter(row => row.operation === operation));
      assert.ok(!JSON.stringify(first).includes('synthetic-'));
    });

    it('folds ready work in once, preserves unresolved failures and prioritises configuration errors', async () => {
      const ready = { ...f.intent, generation: 18, pending: true };
      await f.records.updateMany({ redboxOid: { $in: [oid.draft, oid.noRow, oid.observed] } },
        { $set: { figshareSyncIntent: ready } });
      await f.records.updateOne({ redboxOid: oid.metadata }, { $set: { figshareSyncIntent: { ...ready, generation: 17 } } });
      await f.records.updateOne({ redboxOid: oid.upload }, { $set: { figshareSyncIntent: { ...ready, readiness: 'initialising' } } });
      await f.store.change(oid.publication, state => {
        state.status = 'waiting';
        state.error = { kind: 'sync', terminal: true, count: 1, firstAt: '', lastAt: '', category: 'http:403', message: 'hidden' };
      });
      const result = await page();
      assert.equal(result.total, 6);
      assert.deepEqual(result.rows.map(r => r.status), ['queued', 'repair_required', 'queued', 'queued', 'failed', 'repair_required']);
      const queued = await page({ status: 'queued' });
      assert.deepEqual(queued.rows.map(r => r.oid), [oid.draft, oid.noRow, oid.observed]);
      assert.equal(reads.length, 1);
      const paged: string[] = [];
      let cursor: string | null = null;
      do {
        const current = await page({ limit: '2', ...(cursor ? { cursor } : {}) });
        paged.push(...current.rows.map(row => row.oid));
        cursor = current.nextCursor;
      } while (cursor && paged.length <= 6);
      assert.deepEqual(paged, result.rows.map(row => row.oid));
      assert.deepEqual((await page({ errorCategory: 'permissions' })).rows.map(r => r.oid), [oid.publication]);
      f.config.enabled = false;
      const disabled = await page({ status: 'configuration_error' });
      assert.equal(disabled.total, 6);
      assert.deepEqual((await page({ status: 'needs_repair', errorCategory: 'configuration' })).rows, disabled.rows);
      assert.ok(disabled.rows.every(r => r.errorCategory === 'configuration'));
    });

    it('limits exact ID and scoped literal title matches to visible, editable records including a missing row by OID', async () => {
      assert.deepEqual((await page({ query: ' 51 ' })).rows.map(r => r.oid), [oid.publication]);
      assert.equal(reads.length, 1);
      assert.deepEqual((await page({ query: 'FA-PUB' })).rows.map(r => r.oid), [oid.publication]);
      assert.equal(reads.length, 1);
      assert.equal((await page({ query: '.*' })).total, 0);
      assert.equal((await page({ query: oid.noRow, publication: 'unknown' })).rows[0].status, 'no_row');
      assert.equal((await page({ query: oid.other })).total, 0);
      assert.equal((await page({ query: oid.noRow }, 'viewer')).total, 0);
      await f.records.updateOne({ redboxOid: oid.draft }, { $set: { 'metadata.title': f.remote.articles.draft.title } });
      assert.equal((await page({ query: 'synthetic-hidden' })).total, 0);
      await f.records.updateOne({ redboxOid: oid.publication }, { $set: { 'authorization.edit': [] } });
      assert.deepEqual((await page()).counts, { all: 4, needsRepair: 3, waiting: 0, synced: 1 });
      for (const query of [oid.publication, '51', 'FA-PUB']) assert.equal((await page({ query })).total, 0);
      f.services.RecordsService.hasViewAccess = () => false;
      assert.equal((await page()).total, 0);
    });

    it('does not reveal wrong-brand state, stale title matches or totals through the queue', async () => {
      await f.store.collection.updateOne({ oid: oid.metadata }, { $set: { brandId: f.other.id } });
      assert.equal((await page({ query: oid.metadata })).total, 0);
      Object.assign(f.services.RecordsService.getFigshareIntentStorage(), {
        figshareQueueRecords: async (request: QueueRead) => mongoQueueRecords(f.records, { ...request, filters: {} })
      });
      assert.equal((await page({ query: 'obsolete' })).total, 0);
      assert.deepEqual((await page({}, 'viewer')).counts, { all: 0, needsRepair: 0, waiting: 0, synced: 0 });
    });

    it('uses indexed OID and article lookups on a sparse hit after the title scan times out', async () => {
      const unrelated = Array.from({ length: 1000 }, (_, i) => 'unrelated-' + i);
      const template = (await f.store.get(oid.publication))!;
      await f.records.insertMany(unrelated.map(redboxOid => ({ redboxOid, metaMetadata: { brandId: f.home.id },
        metadata: { title: 'Unrelated' }, authorization: { edit: ['admin'] } })));
      await f.store.collection.insertMany(unrelated.map((id, index) => {
        const articleId = String(1000 + index);
        return { ...template, _id: new ObjectId(), oid: id, articleId, binding: { ...template.binding!, articleId } };
      }));
      const timedOut = f.records.aggregate();
      sinon.stub(timedOut, 'hasNext').rejects(Object.assign(new Error('MaxTimeMSExpired'), { code: 50 }));
      const aggregate = sinon.stub(f.records, 'aggregate').callThrough();
      aggregate.onFirstCall().returns(timedOut);
      const result = await page({ query: '51' });
      assert.deepEqual(result.rows.map(r => r.oid), [oid.publication]);
      assert.ok(result.partial);
      assert.equal(result.total, undefined);
      assert.equal(result.counts, undefined);
      assert.equal(aggregate.callCount, 2);
      assert.ok(JSON.stringify(aggregate.firstCall.args[0]).includes('metadata.title'));
      const fallback = reads[0].command.pipeline;
      assert.ok(!JSON.stringify(fallback).includes('metadata.title'));
      const explain = await f.records.aggregate(fallback, { collation: { locale: 'simple' } }).explain('executionStats');
      const stages: Document[] = explain.stages;
      const byOid = stages.find(stage => stage.$cursor)!.$cursor;
      const byArticle = stages.find(stage => stage.$unionWith)!.$unionWith.pipeline[0].$cursor;
      assert.ok(byOid.executionStats.totalDocsExamined <= 1);
      assert.ok(byOid.executionStats.totalKeysExamined <= 1);
      assert.ok(JSON.stringify(byArticle.queryPlanner.winningPlan).includes('brandId_1_binding.articleId_1_oid_1'));
      assert.equal(byArticle.executionStats.totalKeysExamined, 1);
      assert.ok(byArticle.executionStats.totalDocsExamined <= 1);
      const joins = stages.filter(stage => stage.$lookup);
      assert.equal(joins.length, 2);
      assert.ok(joins.every(stage => stage.totalDocsExamined === 1 && stage.collectionScans === 0));
    });

    it('merges numeric OID, title and binding-only hits across namespaces once in authorised order', async () => {
      await insert(['51', 'a', 'b', 'hidden'], 'synced');
      await f.records.updateMany({ redboxOid: { $in: ['a', 'hidden'] } }, { $set: { 'metadata.title': 'Unrelated' } });
      await f.records.updateOne({ redboxOid: 'hidden' }, { $set: { authorization: {} } });
      for (const id of ['51', 'a', 'hidden']) {
        const binding = { articleId: '51', namespace: 'https://' + id + '.invalid', accountId: '1', ownerId: '2' };
        await f.store.collection.updateOne({ oid: id }, { $set: { binding } });
      }
      const first = await page({ query: '51', limit: '2' });
      assert.deepEqual(first.rows.map(row => row.oid), ['51', 'a']);
      assert.equal(first.rows[1].blockingReason, 'account_mismatch');
      const second = await page({ query: '51', limit: '2', cursor: first.nextCursor });
      assert.deepEqual(second.rows.map(row => row.oid), ['b', oid.publication]);
      assert.equal(second.nextCursor, null);
      assert.equal((await page({ query: '51' })).total, 4);
      await f.records.insertOne({ redboxOid: '123', metaMetadata: { brandId: f.home.id }, authorization: { edit: ['admin'] } });
      assert.equal((await page({ query: '123' })).rows[0].status, 'no_row');
    });

    it('binds the cursor to filters, page size, brand and actor and rechecks access on every page', async () => {
      const first = await page({ limit: '2' });
      const cursor = first.nextCursor!;
      assert.ok(cursor);
      assert.equal(first.counts, undefined);
      assert.equal(first.total, undefined);
      const changed = cursor.startsWith('a') ? 'b' : 'a';
      for (const query of [{ cursor: changed + cursor.slice(1), limit: '2' }, { cursor, limit: '3' },
        { cursor, limit: '2', status: 'needs_repair' }]) assert.equal((await call('queue', { query })).status, 400);
      const query = { cursor, limit: '2' };
      assert.equal((await call('queue', { query, account: 'viewer' })).status, 400);
      f.users.admin.roles.push(f.other.roles[0]);
      assert.equal((await call('queue', { query, brand: 'south' })).status, 400);
      f.users.admin.roles.pop();
      assert.deepEqual((await page(query)).rows.map(r => r.oid), [oid.observed, oid.publication]);
      await f.records.updateOne({ redboxOid: oid.publication }, { $set: { 'authorization.edit': [] } });
      const refreshed = await page(query);
      assert.deepEqual(refreshed.rows.map(r => r.oid), [oid.observed, oid.upload]);
      assert.equal(refreshed.nextCursor, null);
      assert.equal(refreshed.total, undefined);
    });

    async function insert(ids: string[], status: 'synced' | 'waiting' | 'repair_required', authorization: object = { edit: ['admin'] }) {
      const source = await f.store.get(oid.observed);
      await f.store.collection.insertMany(ids.map(id => ({
        ...source!, _id: new ObjectId(), oid: id, status, binding: undefined, namespace: undefined, articleId: undefined,
        publish: undefined, publication: 'private' as const
      })));
      await f.records.insertMany(ids.map(id => ({ redboxOid: id, metaMetadata: { brandId: f.home.id },
        metadata: { title: 'Study 51' }, authorization })));
    }

    it('keeps 199 and 200 hidden repairs and 99 view-only title hits indistinguishable from absence', async () => {
      const before = await page();
      const ids = Array.from({ length: 199 }, (_, i) => 'a' + i);
      await insert(ids, 'repair_required', {});
      assert.deepEqual(await page(), before);
      await insert(['another-hidden'], 'repair_required', {});
      assert.deepEqual(await page(), before);
      await insert(ids.slice(0, 99).map(id => 'view-' + id), 'synced', { view: ['admin'] });
      assert.deepEqual(await page({ query: 'Study' }), await page({ query: 'Nothing' }));
      assert.equal((await page({ query: 'Study' })).total, 0);
    });

    it('does not change an empty filtered search when an inaccessible article joins 98 editable title hits', async () => {
      await insert(Array.from({ length: 98 }, (_, i) => 'title-' + i), 'synced');
      const query = { query: '51', publication: 'published' };
      // The fixture already has article 51. Remove its access and add the hidden binding only after the first read.
      await f.records.updateOne({ redboxOid: oid.publication }, { $set: { authorization: {} } });
      await f.store.change(oid.publication, state => { delete state.binding; });
      const before = await page(query);
      assert.equal(before.total, 0);
      assert.equal(before.nextCursor, null);
      await f.store.change(oid.publication, state => {
        state.binding = { articleId: '51', namespace: f.config.connection.baseUrl, accountId: '1', ownerId: '101' };
        state.publication = 'published';
      });
      assert.deepEqual(await page(query), before);
    });

    it('never repeats an earlier repair when a ready save changes its status between pages', async () => {
      await insert(['a', 'b'], 'repair_required');
      const first = await page({ limit: '1', query: 'Study' });
      assert.deepEqual(first.rows.map(r => r.oid), ['a']);
      await f.records.updateOne({ redboxOid: 'a' }, { $set: { figshareSyncIntent: { ...f.intent, generation: 18, pending: true } } });
      const second = await page({ limit: '1', query: 'Study', cursor: first.nextCursor });
      assert.deepEqual(second.rows.map(r => r.oid), ['b']);
      assert.equal(second.nextCursor, null);
      assert.equal((await page({ query: 'Study' })).rows[0].status, 'queued');
    });

    it('keeps waiting and repair OIDs in place across pages and during a joined read', async () => {
      await insert(['b'], 'repair_required');
      await insert(['a', 'c'], 'waiting');
      const filters = { limit: '1', query: 'Study' };
      const first = await page(filters);
      assert.deepEqual(first.rows.map(r => r.oid), ['a']);
      for (const id of ['a', 'c']) await f.store.change(id, state => { state.status = 'repair_required'; });
      const second = await page({ ...filters, cursor: first.nextCursor });
      const third = await page({ ...filters, cursor: second.nextCursor });
      assert.deepEqual([...second.rows, ...third.rows].map(r => r.oid), ['b', 'c']);
      assert.equal(third.nextCursor, null);

      await f.store.change('a', state => { state.status = 'waiting'; });
      const storage = f.services.RecordsService.getFigshareIntentStorage();
      Object.assign(storage, { figshareQueueRecords: async (request: QueueRead) => {
        await f.store.change('a', state => { state.status = 'repair_required'; });
        return mongoQueueRecords(f.records, request);
      } });
      const changed = await page({ query: 'Study' });
      assert.deepEqual(changed.rows.map(r => r.oid), ['a', 'b', 'c']);
      assert.equal(changed.total, 3);
    });

    it('continues after a module restart without a shared key and strictly validates the plain position', async () => {
      const first = await page({ limit: '1' });
      const position = JSON.parse(Buffer.from(first.nextCursor!, 'base64url').toString());
      assert.equal(position.oid, first.rows[0].oid);
      for (const extra of [{ oid: 'changed' }, { oid: 'x'.repeat(257) }, { version: 2 }, { arbitrary: true }]) {
        const cursor = Buffer.from(JSON.stringify({ ...position, ...extra })).toString('base64url');
        assert.equal((await call('queue', { query: { cursor, limit: '1' } })).status, 400);
      }
      const path = require.resolve('../../../src/services/figshare-v2/admin-queue');
      const cached = require.cache[path];
      try {
        delete require.cache[path];
        const fresh: typeof import('../../../src/services/figshare-v2/admin-queue') = require(path);
        const next = await fresh.listFigshareQueue({ user: f.users.admin, brandId: f.home.id },
          { limit: '1', cursor: first.nextCursor });
        assert.equal(next.rows[0].oid, oid.metadata);
      } finally { require.cache[path] = cached; }
    });

    it('includes manual publication and preserves actual waiting reasons for accepted publication', async () => {
      const reasons = ['manual_publication', 'review', 'curation', 'publication_confirmation'];
      await insert(reasons, 'waiting');
      const publish = (await f.store.get(oid.publication))!.publish!;
      for (const reason of reasons) await f.store.change(reason, state => {
        state.waitingReason = reason;
        if (reason !== 'manual_publication') state.publish = { ...publish, outcome: 'accepted' };
      });
      const filtered = await page({ operation: 'publication', status: 'waiting' });
      assert.equal(filtered.total, 4);
      for (const row of filtered.rows) assert.equal(row.blockingReason, row.oid);
    });

    it('streams bounded batches and rechecks permissions before deciding whether there is another page', async () => {
      const ids = Array.from({ length: 430 }, (_, i) => 'a' + String(i).padStart(4, '0'));
      await insert(ids, 'repair_required');
      const first = await page();
      assert.equal(reads.length, 1);
      assert.equal(reads[0].command.cursor.batchSize, 100);
      assert.equal(first.rows.length, 25);
      assert.equal(first.total, undefined);
      assert.ok(first.partial && first.nextCursor);
      const next = await page({ cursor: first.nextCursor });
      assert.deepEqual(next.rows.map(r => r.oid), ids.slice(25, 50));
      assert.equal((await page({ limit: '100' })).rows.length, 100);
      assert.equal(reads.length, 2);
      assert.deepEqual((await page({ status: 'synced' })).rows.map(row => row.oid), [oid.observed]);
      assert.equal(reads.length, 1);
      await f.records.updateMany({ redboxOid: { $lt: ids[322] } }, { $set: { 'authorization.edit': [] } });
      const sparse = await page();
      assert.equal(reads.length, 1);
      assert.deepEqual(sparse.rows.map(r => r.oid), ids.slice(322, 347));
      f.services.RecordsService.hasEditAccess = (_brand, _user, _roles, record) => record.redboxOid === ids[322];
      const single = await page({ limit: '1' });
      assert.equal(single.total, 1);
      assert.equal(single.nextCursor, null);
    });
  });

  describe('local inspection and read-only draft reconciliation', () => {
    let originalQueue: unknown;
    let enqueue: sinon.SinonSpy;
    beforeEach(() => {
      readsAllowed = true;
      originalQueue = Reflect.get(globalThis, 'AgendaQueueService');
      enqueue = sinon.spy();
      Reflect.set(globalThis, 'AgendaQueueService', { scheduleUnique: enqueue });
    });
    afterEach(() => {
      if (originalQueue === undefined) Reflect.deleteProperty(globalThis, 'AgendaQueueService');
      else Reflect.set(globalThis, 'AgendaQueueService', originalQueue);
      assert.equal(enqueue.callCount, 0);
    });
    const persisted = async () => ({
      records: await f.records.find().sort({ redboxOid: 1 }).toArray(),
      rows: await f.store.collection.find().sort({ oid: 1 }).toArray()
    });
    async function read(oid: string, snapshot?: string) {
      const before = await persisted();
      const at = f.requests.length;
      const result = snapshot === undefined ? await call('inspect', { oid }) :
        await call('reconcile', { oid, body: { snapshot } });
      assert.deepEqual(await persisted(), before, 'inspection and reconciliation must preserve records, work counters and evidence');
      if (snapshot === undefined) assert.equal(f.requests.length, at, 'local inspection contacted Figshare');
      return result;
    }
    async function inspect(oid: string) {
      const response = await read(oid);
      assert.equal(response.status, 200, response.code);
      return inspectionSchema.parse(response.body?.data);
    }
    async function reconcile() {
      const { snapshot } = await inspect(adminOids.draft);
      return read(adminOids.draft, snapshot);
    }

    it('distinguishes absence, unimported ready work and imported generations without creating a row', async () => {
      const oid = adminOids.noRow;
      const panel = await inspect(oid);
      assert.equal(panel.summary.status, 'no_row');
      assert.equal(panel.summary.observedAt, null);
      assert.equal(panel.summary.publication, 'unknown');
      assert.equal(panel.summary.nextAction, 'link');
      assert.equal(panel.summary.sourceIntent, 'none');
      assert.equal(panel.history.workerObservation, null);
      assert.deepEqual(panel.availableActions, ['inspect', 'link']);
      assert.equal(panel.actionBlocks.resume, 'missing_sync_policy');
      assert.equal(Object.keys(panel.actionBlocks).length, 10);
      const intent = { ...f.intent, pending: true };
      await f.records.updateOne({ redboxOid: oid }, { $set: { figshareSyncIntent: intent } });
      const pending = await inspect(oid);
      assert.equal(pending.summary.status, 'queued');
      assert.equal(pending.summary.hasSyncRow, false);
      assert.equal(pending.summary.sourceIntent, 'queued');
      assert.equal(pending.summary.sourceGeneration, 17);
      assert.notEqual(panel.snapshot, pending.snapshot);
      assert.equal(await f.store.get(oid), null);
      await f.records.updateOne({ redboxOid: adminOids.observed }, { $set: { figshareSyncIntent: intent } });
      assert.equal((await inspect(adminOids.observed)).summary.sourceIntent, 'imported');
      await f.records.updateOne({ redboxOid: adminOids.observed }, { $inc: { 'figshareSyncIntent.generation': 1 } });
      assert.equal((await inspect(adminOids.observed)).summary.status, 'queued');
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'figshareSyncIntent.readiness': 'initialising' } });
      assert.equal((await inspect(oid)).summary.sourceIntent, 'initialising');
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'figshareSyncIntent.readiness': 'abandoned' } });
      assert.equal((await inspect(oid)).summary.sourceIntent, 'none');
    });

    it('projects publication, metadata and lease blocks without returning attempts or lease owners', async () => {
      const publication = await inspect(adminOids.publication);
      assert.equal(publication.summary.articleId, '51');
      assert.equal(publication.summary.blockingReason, 'uncertain_publication');
      assert.equal(publication.actionBlocks.relink, 'uncertain_publication');
      assert.equal(publication.actionBlocks['confirm-publication-return'], null);
      assert.equal(publication.publish?.previousVersion, 3);
      assert.equal((await inspect(adminOids.observed)).publish?.observedVersion, 4);
      const metadata = await inspect(adminOids.metadata);
      assert.equal(metadata.summary.nextAction, 'confirm-metadata-settlement');
      assert.equal(metadata.actionBlocks.relink, 'pending_metadata');
      assert.equal(metadata.pendingMetadata, true);
      const until = Date.now() + 60000;
      await f.store.change(adminOids.metadata, s => {
        s.leaseOwner = 'private-worker';
        s.leaseUntil = until;
        s.work.observe.dueAt = until;
      });
      const busy = await inspect(adminOids.metadata);
      assert.equal(busy.summary.leaseActive, true);
      assert.equal(busy.summary.leaseUntil, new Date(until).toISOString());
      assert.equal(busy.summary.nextCheckAt, new Date(until).toISOString());
      assert.equal(busy.summary.blockingReason, 'lease_active');
      assert.equal(busy.actionBlocks['confirm-metadata-settlement'], 'lease_active');
      assert.deepEqual(busy.availableActions, ['inspect']);
      assert.doesNotMatch(JSON.stringify([metadata, busy, publication]), /private-worker|synthetic-put|synthetic-payload|synthetic-publication/);
    });

    it('separates the last 50 local corrections from observation and keeps administration out of Integration Status', async () => {
      const oid = adminOids.observed;
      await f.store.change(oid, s => {
        s.embargoed = true;
        s.observedAt = f.intent.requestedAt;
        s.corrections = Array.from({ length: 51 }, (_, i) => ({
          at: f.intent.requestedAt, actor: 'operator-' + i, action: i ? 'reset-publish' : 'link',
          confirmedAttempt: 'internal-attempt', articleId: '899994',
          ...(i === 50 ? { reason: 'Support case 10', correctionRef: 'case-10' } : {})
        }));
      });
      const panel = await inspect(oid);
      assert.equal(panel.summary.embargoed, true);
      assert.equal(panel.history.limit, 50);
      assert.equal(panel.history.corrections.length, 50);
      assert.equal(panel.history.corrections[0].reason, 'Support case 10');
      assert.equal(panel.history.corrections[0].result, 'publication_cleared');
      assert.equal(panel.history.corrections[1].legacy, true);
      assert.equal(panel.history.workerObservation?.observedAt, f.intent.requestedAt);
      assert.doesNotMatch(JSON.stringify(panel), /operator-0"|899994|internal-attempt/);
      const publicSummary = await figshareLiveSummary(oid, (await f.records.findOne({ redboxOid: oid }))!);
      assert.ok(publicSummary);
      assert.doesNotMatch(JSON.stringify(publicSummary), /operator-|case-10|Support case|snapshot|corrections|receiptRef|availableActions|actionBlocks/);
    });

    it('distinguishes a redacted modern correction from a legacy entry without a stored reason', async () => {
      const oid = adminOids.observed;
      await f.store.change(oid, row => {
        const correction = { at: f.intent.requestedAt, actor: 'operator', action: 'resume' };
        row.corrections = [correction, {
          ...correction, ...{ reason: 'Case https://private/support', correctionRef: 'case-23' }
        }];
      });
      const [modern, legacy] = (await inspect(oid)).history.corrections;
      assert.equal(modern.reason, null);
      assert.equal(modern.correctionRef, 'case-23');
      assert.equal(modern.legacy, false);
      assert.equal(legacy.reason, null);
      assert.equal(legacy.legacy, true);
    });

    it('suppresses independently signed JWTs embedded in titles, reasons and receipt names', async () => {
      const oid = adminOids.upload;
      function syntheticJwt() {
        const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
        const body = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({ jti: randomUUID() });
        return body + '.' + createHmac('sha256', randomBytes(32)).update(body).digest('base64url');
      }
      const title = syntheticJwt();
      const reasons = ['JWT: ' + syntheticJwt(), 'Case 42, attached ' + syntheticJwt() + ' for review'];
      const filename = syntheticJwt();
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'metadata.title': 'Case JWT: ' + title } });
      await f.store.change(oid, row => {
        row.corrections = reasons.map(reason => ({ at: f.intent.requestedAt, actor: 'operator', action: 'resume', reason }));
        row.receipts[0].name = filename;
      });
      const panel = await inspect(oid);
      assert.equal(panel.summary.title, null);
      assert.deepEqual(panel.history.corrections.map(entry => entry.reason), [null, null]);
      assert.equal(panel.receipts[0].name, null);
    });

    it('distinguishes equal-sized interrupted uploads by compound filename while hiding credentials and storage IDs', async () => {
      const oid = adminOids.upload;
      const localId = randomUUID();
      const names = ['measurements.tar.gz', 'release.v2.csv', 'sample.csv',
        localId + '.v2.csv', f.config.connection.token + '.tar.gz', 'private/release.v2.csv'];
      await f.store.change(oid, row => {
        row.receipts = names.map((name, index) => ({
          ...f.receipt, name, state: 'initialising', key: randomUUID(), localId: index ? randomUUID() : localId, fileId: undefined
        }));
      });
      const { receipts } = await inspect(oid);
      assert.ok(receipts.every(r => r.fileId === null && r.size === f.receipt.size));
      assert.deepEqual(receipts.map(r => r.name), [...names.slice(0, 3), null, null, null]);
    });

    it('scopes file choices to the snapshot and bound article and blocks deleting or ineligible files', async () => {
      const oid = adminOids.upload;
      const panel = await inspect(oid);
      const choice = panel.receipts[0];
      assert.equal(choice.name, 'sample.txt');
      assert.equal(choice.fileId, '91');
      assert.equal(panel.actionBlocks.relink, 'active_receipts_block_relink');
      assert.deepEqual(choice.actionBlocks, { 'bind-file': null, 'resume-upload': null });
      const actor = { user: f.users.admin, brandId: f.home.id };
      const view = await loadAdminView(actor, oid, panel.snapshot);
      assert.equal(resolveAdminReceipt(view, choice.receiptRef).key, f.receipt.key);
      await f.store.change(adminOids.observed, s => { s.receipts = [{ ...f.receipt, articleId: '53' }]; });
      const other = await loadAdminView(actor, adminOids.observed);
      assert.throws(() => resolveAdminReceipt(other, choice.receiptRef), /receipt_mismatch/);
      await f.store.change(oid, s => {
        s.receipts[0].state = 'deleting';
        s.receipts.push({ ...f.receipt, key: 'other-key', articleId: '587600', fileId: '876551' });
      });
      const changed = await inspect(oid);
      assert.equal(changed.receipts.length, 1);
      assert.notEqual(changed.receipts[0].receiptRef, choice.receiptRef);
      assert.equal(changed.actionBlocks['bind-file'], 'pending_file_delete');
      assert.equal(changed.actionBlocks['resume-upload'], 'pending_file_delete');
      assert.doesNotMatch(JSON.stringify(changed), /587600|876551|other-key/);
      await assert.rejects(loadAdminView(actor, oid, panel.snapshot), /stale_snapshot/);
    });

    it('blocks missing policy and excludes link or removed receipts from upload repair', async () => {
      const oid = adminOids.upload;
      await f.store.change(oid, state => {
        state.work.sync.policies = [];
        state.receipts.push(
          { ...f.receipt, key: 'link-key', kind: 'link', fileId: '92', name: 'https://private/link' },
          { ...f.receipt, key: 'removed-key', state: 'removed', fileId: '93' }
        );
      });
      const panel = await inspect(oid);
      assert.equal(panel.actionBlocks.resume, 'missing_sync_policy');
      assert.equal(panel.actionBlocks['resume-upload'], 'missing_sync_policy');
      assert.equal(panel.receipts[1].name, null);
      assert.equal(panel.receipts[1].size, null);
      for (const item of panel.receipts.slice(1)) {
        assert.equal(item.actionBlocks['bind-file'], 'receipt_mismatch');
        assert.equal(item.actionBlocks['resume-upload'], 'receipt_mismatch');
      }
    });

    it('validates actual inspection and reconciliation envelopes against the OpenAPI success contracts', async () => {
      const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
      const ajv = new Ajv({ validateFormats: false });
      for (const action of ['inspect', 'reconcile'] as const) {
        const route = routeFor(action);
        const path = route.path.replace(/:(\w+)/g, '{$1}');
        const operation = paths[path][route.method] as {
          responses: Record<string, { content: { 'application/json': { schema: object } } }>;
        };
        const schema = operation.responses[200].content['application/json'].schema;
        const response = action === 'inspect' ? await read(adminOids.upload) : await reconcile();
        assert.ok(ajv.validate(schema, response.body), ajv.errorsText());
      }
    });

    it('rejects mismatched actors, records, source generations, configuration and revised evidence before provider reads', async () => {
      const oid = adminOids.draft;
      const { snapshot } = await inspect(oid);
      assert.equal((await read(adminOids.noRow, snapshot)).status, 409);
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': ['admin', 'viewer'] } });
      assert.equal((await call('reconcile', { oid, account: 'viewer', body: { snapshot } })).code, 'stale_snapshot');
      await f.records.updateOne({ redboxOid: oid }, { $inc: { 'figshareSyncIntent.generation': 1 } });
      assert.equal((await read(oid, snapshot)).code, 'stale_snapshot');
      const second = await inspect(oid);
      f.config.connection.token = 'changed-credential';
      assert.equal((await read(oid, second.snapshot)).code, 'stale_snapshot');
      const third = await inspect(oid);
      await f.store.change(oid, s => { s.create!.token = 'different-attempt'; });
      assert.equal((await read(oid, third.snapshot)).code, 'stale_snapshot');
      assert.deepEqual(f.requests, []);
    });

    it('keeps a hidden draft unresolved and returns only a unique verified ID under the original owner', async () => {
      const panel = await inspect(adminOids.draft);
      assert.equal(panel.summary.nextAction, 'reconcile');
      assert.equal(panel.actionBlocks.link, 'unresolved_create');
      assert.deepEqual((await reconcile()).body?.data, { outcome: 'none' });
      f.remote.hidden = false;
      const found = await reconcile();
      assert.deepEqual(reconciliationSchema.parse(found.body?.data), { outcome: 'unique', articleId: '50' });
      assert.deepEqual(f.requests.map(r => [r.path, r.owner]), [
        ['/account', null], ['/account/articles', '101'],
        ['/account', null], ['/account/articles', '101'], ['/account/articles/50', '101']
      ]);
    });

    it('counts multiple verified drafts without exposing any candidate IDs', async () => {
      f.remote.hidden = false;
      f.remote.articles.target.title = f.remote.articles.draft.title;
      assert.deepEqual((await reconcile()).body?.data, { outcome: 'ambiguous', count: 2 });
    });

    it('rejects the wrong namespace, token account, persisted owner or returned owner', async () => {
      const base = f.config.connection.baseUrl;
      f.config.connection.baseUrl += '/other';
      assert.equal((await reconcile()).code, 'account_mismatch');
      assert.equal(f.requests.length, 0);
      f.config.connection.baseUrl = base;
      f.remote.account.id = 2;
      assert.equal((await reconcile()).code, 'account_mismatch');
      assert.deepEqual(f.requests.map(r => r.path), ['/account']);
      f.remote.account.id = 1;
      f.remote.hidden = false;
      Object.assign(f.remote.articles.draft, { account_id: 740561 });
      const wrong = await reconcile();
      assert.equal(wrong.code, 'owner_mismatch');
      assert.equal(wrong.status, 422);
      assert.doesNotMatch(JSON.stringify(wrong.body), /740561/);
      Object.assign(f.remote.articles.draft, { account_id: 101 });
      f.remote.failures.set('/account/articles/50', { status: 200, body: { ...f.remote.articles.draft, account_id: 740561 } });
      assert.equal((await reconcile()).code, 'owner_mismatch');
      const reads = f.requests.length;
      await f.store.change(adminOids.draft, s => { s.binding!.ownerId = '2'; });
      assert.equal((await reconcile()).code, 'owner_mismatch');
      assert.equal(f.requests.length, reads);
    });

    it('stays in the original API even on redirects and rejects drift after provider access', async () => {
      f.remote.failures.set('/account/articles', { status: 302, location: '/different-api', body: {} });
      assert.equal((await reconcile()).code, 'provider_unavailable');
      assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account/articles']);
      f.remote.failures.clear();
      f.remote.hidden = false;
      const { snapshot } = await inspect(adminOids.draft);
      const getMeta = f.services.RecordsService.getMeta;
      let count = 0;
      f.services.RecordsService.getMeta = async oid => {
        const record = await getMeta(oid);
        return ++count === 1 ? record : { ...record!, recordVersion: 18 };
      };
      assert.equal((await read(adminOids.draft, snapshot)).code, 'stale_snapshot');
    });

    it('distinguishes inaccessible and unavailable reads and refuses evidence owned by another record', async () => {
      f.remote.hidden = false;
      const path = '/account/articles/50';
      for (const status of [403, 404, 503]) {
        f.remote.failures.set(path, { status, body: { error: 'private upstream diagnostics' } });
        const response = await reconcile();
        assert.equal(response.status, status === 503 ? 503 : 422);
        assert.equal(response.code, status === 503 ? 'provider_unavailable' : 'article_inaccessible');
        assert.doesNotMatch(JSON.stringify(response.body), /private upstream/);
      }
      f.remote.failures.clear();
      await f.records.updateOne({ redboxOid: adminOids.other }, { $set: { 'metadata.figshare_article_id': 50 } });
      assert.equal((await reconcile()).code, 'duplicate_binding');
      await f.store.change(adminOids.observed, s => { s.articleId = '50'; });
      assert.equal((await reconcile()).code, 'duplicate_binding');
    });

    it('checks other brands’ paths and disabled publishers and keeps distinct API namespaces separate', async () => {
      f.remote.hidden = false;
      const other = new FigsharePublishing();
      other.connection.baseUrl = f.config.connection.baseUrl.replace('http:', 'HTTP:') + '/';
      other.record.articleIdPath = 'metadata.custom_article_id';
      f.services.AppConfigService.getAppConfigurationForBrand = name => ({
        figsharePublishing: name === f.other.name ? other : f.config
      });
      await f.records.updateOne({ redboxOid: adminOids.other }, { $set: { 'metadata.custom_article_id': '50' } });
      for (const enabled of [true, false]) {
        other.enabled = enabled;
        const response = await reconcile();
        assert.equal(response.code, 'duplicate_binding');
        assert.equal(response.body?.data, undefined);
        assert.doesNotMatch(JSON.stringify(response.body), /fa-other|custom_article_id|brand-south/);
      }
      other.connection.baseUrl += 'other-api';
      assert.deepEqual((await reconcile()).body?.data, { outcome: 'unique', articleId: '50' });
      other.record.articleIdPath = f.config.record.articleIdPath;
      other.connection.baseUrl = f.config.connection.baseUrl;
      await f.records.updateOne({ redboxOid: adminOids.other }, { $set: { 'metadata.figshare_article_id': 50 } });
      assert.equal((await reconcile()).code, 'duplicate_binding');
      for (const invalid of ['', 'invalid namespace']) {
        other.connection.baseUrl = invalid;
        assert.equal((await reconcile()).code, 'service_unavailable');
      }
    });

    it('uses the same bounded reads and public conflict for either hidden path and equivalent sync URLs', async () => {
      f.remote.hidden = false;
      const equivalent = f.config.connection.baseUrl.replace('http:', 'HTTP:');
      const other = new FigsharePublishing();
      other.connection.baseUrl = equivalent;
      other.record.articleIdPath = 'metadata.custom_article_id';
      f.services.AppConfigService.getAppConfigurationForBrand = name => ({
        figsharePublishing: name === f.other.name ? other : f.config
      });
      const storage = f.services.RecordsService.getFigshareIntentStorage();
      const fullRecords = sinon.spy(storage, 'findFigshareArticleRecords');
      async function conflict() {
        const reads: CommandStartedEvent[] = [];
        const capture = (event: CommandStartedEvent) => {
          const filter = event.command.filter;
          if (event.commandName === 'find' && (filter.oid?.$ne || filter.redboxOid?.$ne)) reads.push(event);
        };
        client.on('commandStarted', capture);
        try {
          const response = await reconcile();
          assert.equal(response.status, 422);
          assert.equal(response.code, 'duplicate_binding');
          assert.equal(response.body?.data, undefined);
          assert.doesNotMatch(JSON.stringify(response.body), /hidden-|brand-south|custom_article_id|fa-other/);
          assert.equal(fullRecords.callCount, 0);
          assert.deepEqual(reads.map(e => e.command.find).sort(), ['figsharesync', 'records', 'records']);
          for (const { command } of reads) {
            assert.ok(command.maxTimeMS > 0);
            if (command.find === 'figsharesync') {
              assert.deepEqual(command.projection, { _id: 0, namespace: 1, 'binding.namespace': 1 });
              assert.equal(command.limit, 2);
            } else {
              assert.deepEqual(command.projection, { _id: 1 });
              assert.equal(command.limit, 1);
            }
          }
          return reads.map(e => JSON.stringify(e.command.filter)).sort();
        } finally {
          client.off('commandStarted', capture);
        }
      }
      const plans = [];
      for (const [brandId, field] of [[f.home.id, 'figshare_article_id'], [f.other.id, 'custom_article_id']]) {
        await f.records.insertMany(Array.from({ length: 275 }, (_, i) => ({
          redboxOid: 'hidden-' + i, metaMetadata: { brandId }, metadata: { [field]: '50' },
          authorization: { edit: [], view: [] }
        })));
        plans.push(await conflict());
        await f.records.deleteMany({ redboxOid: /^hidden-/ });
      }
      await f.store.initialise(adminOids.other, f.other.id);
      await f.store.change(adminOids.other, row => {
        row.namespace = equivalent;
        row.articleId = '50';
        row.binding = { namespace: equivalent, accountId: '1', ownerId: '101', articleId: '50' };
      });
      assert.deepEqual(plans[0], plans[1]);
      assert.deepEqual(await conflict(), plans[0]);
      await f.store.change(adminOids.other, row => { delete row.articleId; delete row.namespace; });
      assert.deepEqual(await conflict(), plans[0]);
    });

    it('withholds the ID when a bounded scan cannot rule out another equivalent binding', async () => {
      f.remote.hidden = false;
      for (const oid of [adminOids.metadata, adminOids.observed]) {
        await f.store.change(oid, row => {
          row.articleId = row.binding!.articleId = '50';
          row.namespace = row.binding!.namespace = f.config.connection.baseUrl + '/' + oid;
        });
        if (oid === adminOids.metadata)
          assert.deepEqual((await reconcile()).body?.data, { outcome: 'unique', articleId: '50' });
      }
      assert.equal((await reconcile()).code, 'service_unavailable');
    });

    it('ignores an unrelated catalogue number but fails closed for relevant unknown namespace or brand', async () => {
      f.remote.hidden = false;
      const other = new FigsharePublishing();
      other.connection.baseUrl = '';
      other.record.articleIdPath = 'metadata.custom_article_id';
      f.services.AppConfigService.getAppConfigurationForBrand = name => ({
        figsharePublishing: name === f.other.name ? other : f.config
      });
      const filter = { redboxOid: adminOids.other };
      await f.records.updateOne(filter, { $set: { 'metadata.figshare_article_id': 50 } });
      assert.deepEqual((await reconcile()).body?.data, { outcome: 'unique', articleId: '50' });
      await f.records.updateOne(filter, { $set: { 'metadata.custom_article_id': '50' } });
      assert.equal((await reconcile()).code, 'service_unavailable');
      await f.records.updateOne(filter, { $set: { 'metaMetadata.brandId': 'retired' } });
      other.connection.baseUrl = f.config.connection.baseUrl;
      assert.equal((await reconcile()).code, 'service_unavailable');
    });

    it('withholds the candidate when a configured lookup cannot establish exclusivity', async () => {
      f.remote.hidden = false;
      const storage = f.services.RecordsService.getFigshareIntentStorage();
      sinon.stub(storage, 'hasFigshareArticleReference').rejects(new Error('sensitive storage details'));
      const response = await reconcile();
      assert.equal(response.code, 'service_unavailable');
      assert.equal(response.body?.data, undefined);
    });

    it('reloads the current account, brand role and record rights after remote and legacy reads', async () => {
      f.remote.hidden = false;
      const storage = f.services.RecordsService.getFigshareIntentStorage();
      const search = storage.hasFigshareArticleReference;
      let revoked = false;
      let changes: object = {};
      const lookup = sinon.spy(() => of({ ...f.users.admin, ...(revoked ? changes : {}) }));
      Object.assign(f.services.UsersService, { getUserWithId: lookup });
      storage.hasFigshareArticleReference = async (...args) => {
        revoked = true;
        return search(...args);
      };
      for (const update of [{ loginDisabled: true }, { roles: [] }, { roles: [f.other.roles[0]] }]) {
        revoked = false;
        changes = update;
        const { snapshot } = await inspect(adminOids.draft);
        lookup.resetHistory();
        const response = await read(adminOids.draft, snapshot);
        assert.equal(response.code, 'forbidden_role');
        assert.equal(response.body?.data, undefined);
        assert.equal(lookup.callCount, 2);
      }
      revoked = false;
      changes = {};
      f.services.RecordsService.hasEditAccess = () => !revoked;
      assert.equal((await reconcile()).code, 'record_not_found');
    });

    it('keeps provider diagnostics and provisional titles out of administrative logs', async () => {
      f.remote.hidden = false;
      const log = f.services.sails.log;
      const token = (await f.store.get(adminOids.draft))!.create!.token;
      const diagnostic = randomUUID();
      f.remote.failures.set('/account/articles/50', {
        status: 403, body: { code: diagnostic, message: 'Read denied for ReDBox draft ' + token }
      });
      assert.equal((await reconcile()).code, 'article_inaccessible');
      assert.ok(log.error.called);
      const logged = JSON.stringify([log.debug.args, log.warn.args, log.error.args]);
      for (const secret of [token, 'ReDBox draft', f.config.connection.token, diagnostic])
        assert.ok(!logged.includes(secret));
    });

    it('recomputes opaque choices on independent nodes without a shared session signing secret', async () => {
      const oid = adminOids.upload;
      const actor = { user: f.users.admin, brandId: f.home.id };
      const id = require.resolve('../../../src/services/figshare-v2/admin-inspection');
      const cached = require.cache[id];
      const config = f.services.sails.config;
      config.session = false;
      config.redboxSession = { secret: 'synthetic-session-one' };
      const first = await inspect(oid);
      const second = await inspect(oid);
      assert.notEqual(first.snapshot, second.snapshot);
      assert.notEqual(first.receipts[0].receiptRef, second.receipts[0].receiptRef);
      try {
        delete require.cache[id];
        config.redboxSession.secret = 'synthetic-session-two';
        const node: typeof import('../../../src/services/figshare-v2/admin-inspection') = require(id);
        assert.notEqual(node.loadAdminView, loadAdminView);
        const view = await node.loadAdminView(actor, oid, first.snapshot);
        assert.equal(node.resolveAdminReceipt(view, first.receipts[0].receiptRef).key, f.receipt.key);
        assert.throws(() => node.resolveAdminReceipt(view, second.receipts[0].receiptRef), /receipt_mismatch/);
        const spliced = first.snapshot.slice(0, 43) + second.snapshot.slice(43);
        await assert.rejects(node.loadAdminView(actor, oid, spliced), /stale_snapshot/);
      } finally {
        require.cache[id] = cached;
      }
    });

    it('directs uncertain legacy creates to investigation with and without a sync row', async () => {
      const oid = adminOids.noRow;
      f.config.record.syncStatePath = 'metadata.oldSync';
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'metadata.oldSync': { status: 'failed' } } });
      const unverified = await inspect(oid);
      assert.equal(unverified.summary.hasSyncRow, false);
      assert.equal(unverified.summary.blockingReason, 'uncertain_legacy_create');
      assert.equal(unverified.summary.nextAction, 'inspect');
      assert.equal(unverified.actionBlocks.link, 'uncertain_legacy_create');
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'metadata.figshare_article_id': 50 } });
      assert.equal((await read(oid, unverified.snapshot)).code, 'stale_snapshot');
      assert.equal((await inspect(oid)).actionBlocks.link, null);
      await f.store.importSource(oid, f.home.id, f.intent);
      await f.store.change(oid, state => {
        state.status = 'repair_required';
        state.waitingReason = 'uncertain_legacy_create';
      });
      const quarantined = await inspect(oid);
      assert.equal(quarantined.summary.blockingReason, 'uncertain_legacy_create');
      assert.deepEqual(quarantined.availableActions, ['inspect']);
    });

    it('redacts known credentials even when publishing is disabled or an ID collides with a token', async () => {
      const oid = adminOids.upload;
      const token = randomUUID();
      f.config.enabled = false;
      f.config.connection.token = token;
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'metadata.title': 'Case ' + token } });
      await f.store.change(oid, state => { state.receipts[0].name = state.receipts[0].localId; });
      const panel = await inspect(oid);
      assert.equal(panel.summary.title, null);
      assert.equal(panel.receipts[0].name, null);
      f.config.enabled = true;
      f.config.connection.token = '8506109102';
      f.remote.hidden = false;
      f.remote.articles.draft.id = f.config.connection.token;
      const response = await reconcile();
      assert.equal(response.code, 'evidence_unmet');
      assert.ok(!JSON.stringify(response.body).includes(f.config.connection.token));
    });

    it('walks every response to exclude generated private evidence, provider errors and unowned IDs', async () => {
      function walk(value: unknown, forbidden: string[]) {
        if (value && typeof value === 'object') {
          for (const [key, item] of Object.entries(value)) {
            assert.doesNotMatch(key, /^(token|saveToken|policyId|condition|policies|key|localId|digest|md5|linkUrl|downloadUrl|attempt|hash|confirmedAttempt|leaseOwner|error|accountId)$/);
            walk(item, forbidden);
          }
        } else {
          for (const secret of forbidden) assert.ok(!String(value).includes(secret), 'response leaked private evidence');
        }
      }
      const sensitive = fc.record({
        api: fc.uuid(), create: fc.uuid(), policy: fc.uuid(), message: fc.uuid(), localId: fc.uuid(),
        jsonAccess: fc.uuid(), tokenScheme: fc.uuid(), tokenAssignment: fc.uuid(), basic: fc.uuid(),
        anotherLocalId: fc.uuid(), fingerprint: fc.uuid(), receiptKey: fc.uuid(),
        bearer: fc.uuid(), access: fc.uuid(), attempt: fc.uuid(), provider: fc.uuid(), category: fc.uuid()
      });
      await fc.assert(fc.asyncProperty(sensitive, fc.constantFrom('none', 'unique', 'ambiguous', 'wrong', 'denied', 'offline'),
        async (secret, outcome) => {
          const title = 'ReDBox draft ' + secret.create;
          const forbidden = [...Object.values(secret), 'ReDBox draft', 'https://', '89999401', '79999502',
            'synthetic-save', 'synthetic-put', 'synthetic-payload', 'synthetic-publication', f.receipt.digest, f.receipt.md5!, f.receipt.key];
          f.config.connection.token = secret.api;
          await f.store.change(adminOids.draft, s => {
            s.create!.token = secret.create;
            s.work.sync.policies[0].condition = secret.policy;
            s.waitingReason = secret.category;
            s.error = { category: secret.category, message: secret.message, count: 1, terminal: true,
              firstAt: f.intent.requestedAt, lastAt: f.intent.requestedAt };
            s.corrections = [
              { at: f.intent.requestedAt, actor: 'operator ' + secret.create, action: 'resume', articleId: '89999401',
                confirmedAttempt: secret.attempt, ...{ reason: 'Case ' + secret.policy, correctionRef: 'Ref ' + secret.attempt } },
              { at: f.intent.requestedAt, actor: 'operator', action: 'link', ...{ reason: 'Case ' + secret.message } },
              { at: f.intent.requestedAt, actor: 'operator', action: 'link', ...{ reason: 'Ticket Bearer ' + secret.bearer } }
            ];
          });
          await f.records.updateOne({ redboxOid: adminOids.draft }, { $set: { 'metadata.title': 'Case ' + secret.api } });
          await f.records.updateOne({ redboxOid: adminOids.upload }, { $set: { 'metadata.title': 'Case ' + secret.localId } });
          await f.records.updateOne({ redboxOid: adminOids.metadata }, { $set: { 'metadata.title': 'Case access_token=' + secret.access } });
          await f.records.updateOne({ redboxOid: adminOids.publication }, {
            $set: { 'metadata.title': JSON.stringify({ access_token: secret.jsonAccess }) }
          });
          await f.store.change(adminOids.upload, s => {
            s.receipts = [
              { ...f.receipt, localId: secret.localId, name: 'Report ' + secret.anotherLocalId, downloadUrl: 'https://private/download' },
              { ...f.receipt, key: secret.receiptKey, localId: secret.anotherLocalId, fingerprint: secret.fingerprint }
            ];
            s.corrections = [
              'Case token ' + secret.tokenScheme, 'Case token=' + secret.tokenAssignment, 'Case Basic ' + secret.basic,
              'Case ' + secret.localId, 'Case ' + secret.fingerprint, 'Case ' + secret.receiptKey
            ].map(reason => ({
              at: f.intent.requestedAt, action: 'resume', reason,
              actor: 'operator ' + secret.anotherLocalId, correctionRef: 'Ref ' + secret.localId
            }));
          });
          f.remote.hidden = outcome === 'none';
          f.remote.articles.draft.title = title;
          Object.assign(f.remote.articles.draft, { account_id: outcome === 'wrong' ? 79999502 : 101 });
          f.remote.articles.target.title = outcome === 'ambiguous' ? title : 'Other article';
          f.remote.failures.clear();
          if (outcome === 'denied' || outcome === 'offline')
            f.remote.failures.set('/account/articles/50', { status: outcome === 'denied' ? 403 : 503, body: { message: secret.provider } });
          for (const oid of [adminOids.draft, adminOids.upload, adminOids.publication, adminOids.metadata]) {
            const inspected = await read(oid);
            assert.equal(inspected.status, 200);
            walk(inspected.body, forbidden);
            if (oid === adminOids.draft) {
              const response = await read(oid, inspectionSchema.parse(inspected.body?.data).snapshot);
              assert.equal(response.status, outcome === 'offline' ? 503 : ['denied', 'wrong'].includes(outcome) ? 422 : 200);
              walk(response.body, forbidden);
            }
          }
        }), budget(true));
    });
  });
});
