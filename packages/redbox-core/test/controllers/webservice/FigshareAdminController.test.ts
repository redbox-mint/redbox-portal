import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { Decimal128, Double, Int32, Long, MongoClient, ObjectId, type CommandStartedEvent, type Db, type Document } from 'mongodb';
import { firstValueFrom, of } from 'rxjs';
import sinon from 'sinon';
import {
  buildOpenApiDocument, figshareAdminApiRoutes, registerCoreApiRoutes, validateApiRouteRequest,
} from '../../../src/api-routes';
import { FigsharePublishing } from '../../../src/configmodels/FigsharePublishing';
import { once } from 'node:events';
import express from 'express';
import { portalHttpPolicies } from '../../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../../src/http/express/csrf';
import { createFigshareBoundary, figshareRecordRoutes, mountFigshareRecords } from '../../../src/http/express/figshareRecords';
import { createHttpPolicies } from '../../../src/http/express/policies';
import { httpPolicyFixture } from '../../helpers/httpPolicyFixture';
import { createWebAdministration } from '../../../src/integrations/figshare/web-administration';
import { adminOids, installFigshareAdminFixture } from '../../services/figshare-v2/administration';

import { ensureFigshareQueueIndexes } from '../../../src/services/figshare-v2/admin-queue-indexes';
import { mongoQueueRecords, queueRecordAllowed, type QueueRead } from '../../../src/services/figshare-v2/owned-queue-mongo';
import { inspectionSchema, queueSchema, reconciliationSchema, reviewSchema } from '../../../src/services/figshare-v2/admin-panel';
import { MongoFigshareAdminPreviewStore } from '../../../src/services/figshare-v2/admin-preview-store';
import { configurationUnavailable, queueSummary, resolveAdminReceipt } from '../../../src/services/figshare-v2/owned-inspection';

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
  return validateApiRouteRequest({ params, query, body }, routeFor(action)).valid;
}

describe('Figshare administration web contracts', () => {
  it('registers the queue and five record routes, exported session actions and Admin metadata', () => {
    const routes = registerCoreApiRoutes().filter(r => r.path.includes('/api/figshare-admin/'));
    assert.deepEqual(routes, figshareAdminApiRoutes);
    assert.deepEqual(routes.map(r => r.action), ['queue', ...actions]);
    assert.equal(figshareRecordRoutes, figshareAdminApiRoutes);
    for (const route of routes) {
      assert.ok(figshareRecordRoutes.some(entry => entry.action === route.action && entry.method === route.method && entry.path === route.path));
      assert.deepEqual(route.extensions?.['x-redbox-roles'], ['Admin']);
      assert.deepEqual(route.security, [{ sessionAuth: [] }]);
      assert.ok(accepts(route.action as Action, route.action === 'queue' ? {} : inputs[route.action as keyof typeof inputs]));
    }
  });

  it('validates queue filters as closed strings with bounded limits, text and encoded cursors', async () => {
    const valid = (query: object) => accepts('queue', {}, query);
    assert.ok(valid({ query: 'data', operation: 'files', publication: 'unknown', errorCategory: 'provider',
      status: 'needs_repair', limit: '100' }));
    assert.ok(!accepts('queue', { username: 'spoof' }));
    for (const field of ['username', 'roles', 'brandId', 'oid', 'apply', '__proto__', 'providerUrl'])
      assert.ok(!valid({ [field]: 'spoof' }));
    for (const query of ['', ' ', 'a\nb', 'q'.repeat(257)]) assert.ok(!valid({ query }));
    await fc.assert(fc.property(fc.integer({ min: -20, max: 150 }), n => valid({ limit: String(n) }) === (n > 0 && n <= 100)), budget());
    await fc.assert(fc.property(fc.constantFrom('query', 'limit', 'cursor', 'status', 'operation', 'publication', 'errorCategory'),
      fc.jsonValue().filter(value => typeof value !== 'string'), (key, value) => !valid({ [key]: value })), budget());
    await fc.assert(fc.property(fc.string(), text => {
      for (const key of ['status', 'operation', 'publication', 'errorCategory', 'limit', 'cursor'])
        assert.ok(!valid({ [key]: '!' + text }));
    }), budget());
  });

  it('rejects framed inspect bodies even when the parser supplies no fields', () => {
    const valid = (headers: Record<string, string>) => validateApiRouteRequest(
      { params, query: {}, headers }, routeFor('inspect')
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

  it('requires the arguments and acknowledgements specific to each correction', async () => {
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
      for (const action of ['link', 'relink']) {
        const acknowledgements = action === 'link' ? {} : { changeBinding: true };
        for (const key of ['articleId', 'ownerId'])
          assert.ok(!accepts('preview', { ...resume, action, acknowledgements, arguments: { ...article, [key]: id } }));
      }
      assert.ok(!accepts('preview', { ...resume, action: 'bind-file', arguments: { ...file, fileId: id } }));
    }
    const known = new Set<string>(examples.map(([action]) => action));
    await fc.assert(fc.property(fc.string().filter(value => !known.has(value)), action =>
      !accepts('preview', { ...resume, action })), budget());
    for (const action of ['abandon', 'abandon-create', 'reset-publish', 'inspect', 'reconcile', 'migrate', '__proto__'])
      assert.ok(!accepts('preview', { ...resume, action }));
  });

  it('rejects extra body, argument, acknowledgement and query fields before legacy projection', async () => {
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
    await fc.assert(fc.property(fc.string(), fc.jsonValue(), reject), budget());
  });

  it('bounds opaque references and the trimmed reason, rejecting control characters before trimming', () => {
    const req = { params, query: {}, body: { ...resume, reason: '  Case  ' } };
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
  let previews: MongoFigshareAdminPreviewStore;

  let accounts: sinon.SinonSpy;
  let records: sinon.SinonSpy;
  let sync: sinon.SinonStub;
  let syncRead: sinon.SinonSpy;
  let readsAllowed: boolean;
  before(async () => {
    client = await MongoClient.connect(process.env.FIGSHARE_TEST_MONGO_URI!, { monitorCommands: true });
    db = client.db('fa03_' + randomUUID());
  });
  beforeEach(async () => {
    readsAllowed = false;
    f = await installFigshareAdminFixture(db);
    f.config.administrationEnabled = true;
    previews = new MongoFigshareAdminPreviewStore(db);
    Object.assign(f.services.RecordsService.getFigshareIntentStorage(), { getFigshareAdminPreviewStore: () => previews });

    accounts = sinon.spy(f.services.UsersService, 'getUserWithId');
    records = sinon.spy(f.services.RecordsService, 'getMeta');
    sync = sinon.stub(f, 'syncDatabase').callThrough();
    syncRead = sinon.spy(f.store, 'get');
  });
  afterEach(async () => {
    sinon.restore();

    await f.close();
    await db.dropDatabase();
    assert.ok(f.requests.every(request => request.method === 'GET'), 'no provider mutations');
    if (!readsAllowed) {
      assert.deepEqual(f.requests, [], 'guarded HTTP requests must not reach the loopback Figshare provider');
      assert.equal(sync.callCount, 0);
      assert.equal(syncRead.callCount, 0);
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
    const policy = httpPolicyFixture();
    const scope = f.services.BrandingService.getBrand(brand);
    assert.ok(scope);
    policy.getBrand.resolves(scope);
    const current = Object.values(f.users).find(user => user.id === id);
    const actor = current && {
      ...policy.actor, id, username: current.username,
      roles: current.roles.map(role => ({ id: role.id, name: role.name, brandId: role.branding.id })),
    };
    policy.authenticate.resolves(actor ?? false);
    const origin = 'https://portal.example';
    const csrf = createHttpCsrf({ origins: [origin], authenticateBearer: sinon.stub().throws() });
    const boundary = createFigshareBoundary({
      csrf, portals: ['rdmp'], enabled: name => name === scope.name && f.config.administrationEnabled === true,
      translate: (_brand, _language, key) => key,
      diagnostic: correlationId => f.services.environment.log.error('Figshare administration request failed', { correlationId }),
    });
    const load = sinon.spy(f.operations.loadFigshareAdminRecord);
    const domain = createWebAdministration({
      ...f.operations, ...f.deps, loadFigshareAdminRecord: load,
      storage: () => f.deps.records.getFigshareIntentStorage(), access: f.deps.records,
      identity: {
        userById: key => firstValueFrom(f.services.UsersService.getUserWithId(key)),
        enabled: () => f.config.administrationEnabled === true,
        adminId: value => f.services.RolesService.getAdminFromRoles(value.roles)?.id,
      },
      corrections: { ...f.operations, previewStore: () => previews },
    });
    const router = express.Router();
    router.use(boundary.visibility);
    router.use((req, _res, next) => {
      Reflect.set(req, 'session', options.noSession ? {} : {
        branding: brand, portal: 'rdmp', authenticationVersion: 6, passport: { user: id },
      });
      if (req.method === 'POST') req.headers['x-csrf-token'] = options.csrf ?? csrf.generateToken(req);
      next();
    });
    router.use(boundary.beforePassportSession);
    router.use((req, _res, next) => {
      Reflect.set(req, 'user', actor);
      Reflect.set(req, 'isAuthenticated', () => !!actor);
      next();
    });
    mountFigshareRecords(router, {
      boundary, administration: () => domain, adminId: () => f.services.RolesService.getAdminFromRoles(scope.roles)?.id,
      policyConfiguration: portalHttpPolicies(), policies: createHttpPolicies({ ...policy.input, portals: ['rdmp'] }),
    });
    router.use(boundary.errors);
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (Array.isArray(value)) for (const item of value) query.append(key + '[]', String(item));
      else query.append(key, String(value));
    }
    const server = express().use(router).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const response = await fetch('http://127.0.0.1:' + address.port + path + '?' + query, {
        method: route.method.toUpperCase(),
        headers: { origin, 'content-type': 'application/json', 'x-redbox-api-version': '2.0' },
        body: route.method === 'post' ? JSON.stringify(options.body ?? inputs[action as keyof typeof inputs]) : undefined,
      });
      const status = response.status;
      const text = await response.text();
      const body: { data?: unknown; errors?: { code: string }[]; meta: { correlationId?: string } } | undefined =
        text ? JSON.parse(text) : undefined;
      const headers = { 'Cache-Control': response.headers.get('Cache-Control') ?? '',
        'X-Correlation-ID': response.headers.get('X-Correlation-ID') };

      if (body) {
        assert.match(headers['Cache-Control'], /no-store/);
        assert.ok(!JSON.stringify(body).includes('sensitive storage details'));
        if (status !== 200) {
          assert.ok(body.meta.correlationId);
          assert.equal(body.meta.correlationId, headers['X-Correlation-ID']);
          assert.ok(!JSON.stringify(body).includes(oid));
        }
      }
      return { status, code: body?.errors?.[0]?.code, principal: load.firstCall?.args[0], body };
    } finally {
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    }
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
    const log = f.services.environment.log;
    log.error.resetHistory();
    const result = await call('inspect');
    assert.equal(result.status, 503);
    assert.equal(result.code, 'service_unavailable');
    // Support can match the administrator's reference to a diagnostic that omits the cause's details.
    const entry = log.error.args.find(([message]: unknown[]) => message === 'Figshare administration request failed');
    assert.ok(entry);
    assert.deepEqual(entry, ['Figshare administration request failed', { correlationId: result.body?.meta.correlationId }]);
    assert.ok(!JSON.stringify(log.error.args).includes('sensitive storage details'));
  });

  describe('reviewed resume', () => {
    beforeEach(() => { readsAllowed = true; });
    async function input(oid: string) {
      const panel = await call('inspect', { oid });
      return { ...resume, snapshot: inspectionSchema.parse(panel.body?.data).snapshot };
    }
    async function review(oid: string) {
      const response = await call('preview', { oid, body: await input(oid) });
      assert.equal(response.status, 200, response.code);
      return reviewSchema.parse(response.body?.data);
    }
    const apply = (oid: string, previewId: string) => call('apply', { oid, body: { previewId } });
    const outcome = (oid: string, previewId: string) => call('outcome', { oid, body: { previewId } });
    const success = (correctionRef: string) => ({ state: 'applied', correctionRef, effect: 'sync_queued', refresh: true });

    for (const failed of [false, true]) {
      it('binds the reviewed provider account for unbound ' + (failed ? 'failed' : 'queued') + ' work', async () => {
        const oid = adminOids.noRow;
        await f.store.importSource(oid, f.home.id, f.intent);
        if (failed) {
          await f.records.updateOne({ redboxOid: oid }, { $set: { figshareSyncIntent: f.intent } });
          await f.store.change(oid, row => { row.status = 'failed'; row.work.sync.dueAt = null; });
        }
        const before = await f.store.get(oid);
        const data = await review(oid);
        const stored = await previews.lookup({ userId: f.users.admin.id, brandId: f.home.id, oid }, data.previewId);
        assert.equal(stored?.state, 'ready');
        assert.equal(stored.review.accountId, String(f.remote.account.id));
        assert.ok(Object.isFrozen(stored.review));
        assert.doesNotMatch(JSON.stringify(data), /accountId|ownerId/);
        f.remote.account.id++;
        const denied = await apply(oid, data.previewId);
        assert.equal(denied.status, 422);
        assert.equal(denied.code, 'account_mismatch');
        assert.deepEqual((await outcome(oid, data.previewId)).body?.data, { state: 'rejected', code: 'account_mismatch' });
        const after = await f.store.get(oid);
        assert.deepEqual(after?.work, before?.work);
        assert.equal(after?.status, before?.status);
        assert.equal(after?.nextActionAt, before?.nextActionAt);
        assert.equal(after?.corrections, undefined);
        assert.equal(after?.leaseOwner, null);
        assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account']);
      });
    }

    for (const [providerStatus, payload, status, code] of [
      [200, null, 422, 'evidence_unmet'],
      [429, { message: 'private upstream error' }, 429, 'rate_limited']
    ] as const) {
      it('rejects ' + code + ' at preview and apply, scrubs the review and retains the outcome', async () => {
        const oid = adminOids.metadata;
        const before = await f.store.get(oid);
        const { previewId } = await review(oid);
        f.remote.failures.set('/account', { status: providerStatus, body: payload });
        const preview = await call('preview', { oid, body: await input(oid) });
        const applied = await apply(oid, previewId);
        const result = await outcome(oid, previewId);
        assert.deepEqual(result.body?.data, { state: 'rejected', code });
        const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
        const ajv = new Ajv({ validateFormats: false });
        for (const [action, response] of [['preview', preview], ['apply', applied], ['outcome', result]] as const) {
          if (action !== 'outcome') {
            assert.equal(response.status, status);
            assert.equal(response.code, code);
          }
          assert.doesNotMatch(JSON.stringify(response.body), /private upstream error|Case 123/);
          const path = routeFor(action).path.replace(/:(\w+)/g, '{$1}');
          const operation = paths[path].post as {
            responses: Record<string, { content: { 'application/json': { schema: object } } }>;
          };
          assert.ok(ajv.validate(operation.responses[response.status].content['application/json'].schema, response.body),
            ajv.errorsText());
        }
        const stored = await db.collection('figshareadminpreview').findOne({ oid });
        assert.equal(stored?.state, 'rejected');
        assert.ok(stored.retainUntil instanceof Date && stored.retainUntil.getTime() > Date.now());
        assert.ok(!('review' in stored) && !('nonce' in stored));
        assert.equal(await db.collection('figshareadminpreview').countDocuments(), 1);
        const after = await f.store.get(oid);
        assert.equal(after?.corrections, undefined);
        assert.deepEqual(after?.work, before?.work);
        assert.deepEqual(after?.pendingMetadata, before?.pendingMetadata);
      });
    }

    it('shows a dotted username while withholding JWTs, credentials and dotted text in other fields', async () => {
      const oid = adminOids.metadata;
      const name = 'sam.jo.admin';
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'metadata.title': name } });
      for (const username of [name, 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signed', f.config.connection.token]) {
        f.users.admin.username = username;
        await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': [username] } });
        const response = await call('preview', { oid, body: await input(oid) });
        if (username === name) {
          assert.equal(response.status, 200);
          const data = reviewSchema.parse(response.body?.data);
          assert.equal(data.actor, name);
          assert.equal(data.target.title, null);
          assert.deepEqual((await apply(oid, data.previewId)).body?.data, success(data.previewId));
          const inspected = inspectionSchema.parse((await call('inspect', { oid })).body?.data);
          assert.equal(inspected.history.corrections[0].actor, name);
        } else {
          assert.equal(response.code, 'evidence_unmet');
          assert.ok(!JSON.stringify(response.body).includes(username));
        }
      }
    });

    it('uses the inspected effective status for an unimported save and an unfinished terminal repair', async () => {
      await f.records.updateOne({ redboxOid: adminOids.observed }, {
        $set: { 'figshareSyncIntent.generation': 18, 'figshareSyncIntent.pending': true }
      });
      await f.store.change(adminOids.publication, row => {
        row.status = 'waiting';
        row.error = { kind: 'sync', terminal: true, category: 'repair', message: 'synthetic failure',
          count: 1, firstAt: f.intent.requestedAt, lastAt: f.intent.requestedAt };
      });
      for (const [oid, expected] of [[adminOids.observed, 'queued'], [adminOids.publication, 'repair_required']]) {
        const panel = inspectionSchema.parse((await call('inspect', { oid })).body?.data);
        assert.equal(panel.summary.status, expected);
        const preview = await call('preview', { oid, body: { ...resume, snapshot: panel.snapshot } });
        assert.equal(reviewSchema.parse(preview.body?.data).before.status, panel.summary.status);
      }
    });

    it('requires a fresh review if the displayed actor changes even with the same user ID and access', async () => {
      const oid = adminOids.metadata;
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': ['admin', 'renamed'] } });
      const { previewId } = await review(oid);
      const before = await f.store.get(oid);
      f.users.admin.username = 'renamed';
      const response = await apply(oid, previewId);
      assert.equal(response.status, 409);
      assert.equal(response.code, 'stale_snapshot');
      assert.deepEqual(await f.store.get(oid), before);
    });

    it('serialises two authorised operators reviewing the same revision through separate sessions', async () => {
      const oid = adminOids.metadata;
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': ['admin', 'viewer'] } });
      const first = await review(oid);
      const session = { oid, account: 'viewer' as const };
      const { snapshot } = inspectionSchema.parse((await call('inspect', session)).body?.data);
      const second = await call('preview', { ...session, body: { ...resume, snapshot } });
      const { actor, previewId } = reviewSchema.parse(second.body?.data);
      assert.equal(actor, 'viewer');
      const results = await Promise.all([apply(oid, first.previewId), call('apply', { ...session, body: { previewId } })]);
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      assert.equal(results.find(r => r.status === 409)?.code, 'stale_snapshot');
      const row = await f.store.get(oid);
      assert.equal(row?.work.sync.requested, 2);
      assert.equal(row.corrections?.length, 1);
      assert.equal(f.requests.length, 3);
    });

    for (const change of ['save', 'edit', 'role', 'edit during verification']) {
      it('refuses changed access or record state after review on ' + change, async () => {
        const oid = adminOids.metadata;
        const { previewId } = await review(oid);
        const before = await f.store.get(oid);
        const revoke = () => f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': [] } });
        if (change === 'save') await f.records.updateOne({ redboxOid: oid }, { $inc: { recordVersion: 1 } });
        if (change === 'role') f.users.admin.roles = [];
        if (change === 'edit') await revoke();
        if (change === 'edit during verification') {
          const getMeta = f.services.RecordsService.getMeta;
          f.services.RecordsService.getMeta = async target => {
            if (f.requests.length === 2) await revoke();
            return getMeta(target);
          };
        }
        const response = await apply(oid, previewId);
        assert.equal(response.status, change === 'save' ? 409 : change === 'role' ? 403 : 404);
        const after = await f.store.get(oid);
        assert.equal(after?.leaseOwner, null);
        assert.equal(after?.corrections, undefined);
        assert.deepEqual(after?.work, before?.work);
        assert.equal(f.requests.length, change === 'edit during verification' ? 2 : 1);
      });
    }

    it('keeps a known outcome indistinguishable from an unknown ID after a brand change', async () => {
      const oid = adminOids.metadata;
      const { previewId } = await review(oid);
      assert.deepEqual((await apply(oid, previewId)).body?.data, success(previewId));
      f.users.admin.roles.push(f.other.roles[0]);
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'metaMetadata.brandId': f.other.id } });
      for (const id of [previewId, randomBytes(32).toString('base64url')]) {
        const r = await call('outcome', { oid, brand: 'south', body: { previewId: id } });
        assert.deepEqual(r.body?.data, { state: 'unresolved' });
      }
    });

    it('projects the current actor and verified changes into closed OpenAPI envelopes', async () => {
      const oid = adminOids.metadata;
      const body = await input(oid);
      const preview = await call('preview', { oid, body });
      assert.deepEqual(preview.principal, { user: f.users.admin, brandId: f.home.id });
      const data = reviewSchema.parse(preview.body?.data);
      assert.equal(data.actor, f.users.admin.username);
      assert.ok(Date.parse(data.expiresAt) > Date.now());
      assert.deepEqual(data.target, { oid, title: 'Synthetic ' + oid, articleId: '52' });
      assert.deepEqual(data.before, { status: 'repair_required', syncRequested: 1, pendingCreation: false,
        pendingPublication: false, pendingMetadata: true, fileReceipts: 0 });
      assert.deepEqual(data.after, { ...data.before, status: 'queued', syncRequested: 2 });
      assert.deepEqual(data.checks, ['record_access', 'sync_policy', 'account_verified']);
      assert.deepEqual(data.warnings, ['evidence_retained', 'repair_possible']);
      assert.deepEqual(data.work, { kind: 'sync', increment: 1 });
      assert.equal(data.nextStep, 'await_worker');
      const { previewId } = data;
      for (const route of ['apply', 'outcome'] as const) {
        assert.equal((await call(route, { oid, body: { ...body, previewId } })).status, 400);
        assert.equal((await call(route, { oid, body: { previewId, reason: 'changed' } })).status, 400);
      }
      const pending = await outcome(oid, previewId);
      assert.deepEqual(pending.body?.data, { state: 'pending' });
      const saved = await apply(oid, previewId);
      const recovered = await outcome(oid, previewId);
      assert.deepEqual(saved.body?.data, success(previewId));
      assert.deepEqual(recovered.body?.data, success(previewId));
      const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
      const ajv = new Ajv({ validateFormats: false });
      for (const [action, response] of [['preview', preview], ['apply', saved], ['outcome', pending], ['outcome', recovered]] as const) {
        const path = routeFor(action).path.replace(/:(\w+)/g, '{$1}');
        const operation = paths[path].post as {
          responses: Record<string, { content: { 'application/json': { schema: object } } }>;
        };
        const schema = operation.responses[200].content['application/json'].schema;
        assert.ok(ajv.validate(schema, response.body), ajv.errorsText());
        assert.doesNotMatch(JSON.stringify(response.body), /synthetic-|Case 123|policyId|attempt|condition|snapshot|accountId/);
      }
    });

    for (const oid of [adminOids.draft, adminOids.publication, adminOids.metadata, adminOids.upload]) {
      it('queues only sync and retains all evidence for ' + oid, async () => {
        const record = await f.records.findOne({ redboxOid: oid });
        const before = await f.store.get(oid);
        assert.ok(before);
        const { previewId } = await review(oid);
        assert.deepEqual(await f.store.get(oid), before);
        assert.deepEqual((await apply(oid, previewId)).body?.data, success(previewId));
        const saved = await f.store.get(oid);
        assert.ok(saved);
        assert.equal(saved.status, 'queued');
        assert.ok(saved.work.sync.dueAt);
        assert.deepEqual(saved.work, { ...before.work, sync: { ...before.work.sync,
          requested: before.work.sync.requested + 1, dueAt: saved.work.sync.dueAt } });
        for (const key of ['binding', 'create', 'createGeneration', 'createRequest', 'publish', 'pendingMetadata', 'receipts'] as const)
          assert.deepEqual(saved[key], before[key]);
        assert.deepEqual(await f.records.findOne({ redboxOid: oid }), record);
        assert.equal(saved.corrections?.length, 1);
        assert.equal(saved.corrections[0].reason, resume.reason);
        assert.deepEqual(f.requests.map(r => r.method + ' ' + r.path), ['GET /account', 'GET /account']);
      });
    }

    it('commits once for simultaneous double submit and two tabs reviewing the same revision', async () => {
      const oid = adminOids.metadata;
      const [a, b] = await Promise.all([review(oid), review(oid)]);
      const ids = [a.previewId, b.previewId];
      const results = await Promise.all(ids.flatMap(id => [apply(oid, id), apply(oid, id)]));
      assert.ok(results.every(r => r.status === 200 || r.code === 'stale_snapshot'));
      const row = await f.store.get(oid);
      assert.equal(row?.work.sync.requested, 2);
      assert.equal(row.corrections?.length, 1);
      const winner = row.corrections[0].correctionRef!;
      assert.ok(ids.includes(winner));
      assert.deepEqual((await apply(oid, winner)).body?.data, success(winner));
      const loser = ids.find(id => id !== winner)!;
      assert.equal((await apply(oid, loser)).status, 409);
      assert.deepEqual((await outcome(oid, loser)).body?.data, { state: 'rejected', code: 'stale_snapshot' });
      assert.deepEqual(await f.store.get(oid), row);
      assert.equal(f.requests.length, 3);
    });

    it('refuses absent and cleanup-only policies and invalidates a review when sync policy disappears', async () => {
      const oid = adminOids.metadata;
      const stale = await input(oid);
      const { previewId } = await review(oid);
      await f.store.change(oid, row => { row.work.sync.policies[0].kind = 'cleanup'; });
      const before = await f.store.get(oid);
      assert.equal((await call('preview', { oid, body: stale })).code, 'stale_snapshot');
      for (const target of [oid, adminOids.noRow]) {
        const denied = await call('preview', { oid: target, body: await input(target) });
        assert.equal(denied.status, 422);
        assert.equal(denied.code, 'missing_sync_policy');
      }
      assert.equal((await apply(oid, previewId)).code, 'stale_snapshot');
      assert.deepEqual(await f.store.get(oid), before);
      assert.equal(await f.store.get(adminOids.noRow), null);
      assert.equal(await db.collection('figshareadminpreview').countDocuments(), 1);
      assert.equal(f.requests.length, 1);
    });

    it('refuses an existing policy-free review at apply even when its snapshot still matches', async () => {
      const oid = adminOids.noRow;
      const scope = { userId: f.users.admin.id, brandId: f.home.id, oid };
      const { previewId } = await previews.insert(scope, {
        input: { ...await input(oid), action: 'resume' }, syncRevision: null
      });
      const denied = await apply(oid, previewId);
      assert.equal(denied.status, 422);
      assert.equal(denied.code, 'missing_sync_policy');
      assert.deepEqual((await outcome(oid, previewId)).body?.data, { state: 'rejected', code: 'missing_sync_policy' });
      assert.equal(await f.store.get(oid), null);
      assert.deepEqual(f.requests, []);
    });

    it('blocks a busy row and rechecks the account under the lease before queuing work', async () => {
      const oid = adminOids.draft;
      await f.store.change(oid, row => { row.leaseUntil = Date.now() + 60000; row.leaseOwner = 'worker'; });
      const busy = await call('preview', { oid, body: await input(oid) });
      assert.equal(busy.status, 409);
      assert.equal(busy.code, 'lease_active');
      assert.deepEqual(f.requests, []);
      await f.store.release(oid, 'worker');
      const { previewId } = await review(oid);
      const before = await f.store.get(oid);
      f.remote.account.id++;
      const refused = await apply(oid, previewId);
      assert.equal(refused.status, 422);
      assert.equal(refused.code, 'account_mismatch');
      assert.deepEqual((await outcome(oid, previewId)).body?.data, { state: 'rejected', code: 'account_mismatch' });
      assert.equal((await call('preview', { oid, body: await input(oid) })).code, 'account_mismatch');
      const after = await f.store.get(oid);
      assert.deepEqual(after?.work, before?.work);
      assert.deepEqual(after?.create, before?.create);
      assert.equal(after?.corrections, undefined);
      assert.equal(await db.collection('figshareadminpreview').countDocuments(), 1);
    });

    it('redacts draft evidence and provider diagnostics from reviews, failures and logs', async () => {
      const oid = adminOids.draft;
      const title = f.remote.articles.draft.title;
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'metadata.title': title } });
      const data = await review(oid);
      assert.equal(data.target.title, null);
      const diagnostic = randomUUID();
      f.remote.failures.set('/account', { status: 503, body: { code: diagnostic, message: title } });
      const failed = await call('preview', { oid, body: await input(oid) });
      const rejected = await apply(oid, data.previewId);
      for (const response of [failed, rejected]) {
        assert.equal(response.status, 503);
        assert.equal(response.code, 'provider_unavailable');
      }
      const log = f.services.environment.log;
      const visible = JSON.stringify([data, failed.body, rejected.body, log.debug.args, log.warn.args, log.error.args]);
      for (const secret of [diagnostic, 'ReDBox draft', 'synthetic-hidden-draft', f.config.connection.token, resume.reason])
        assert.ok(!visible.includes(secret));
      assert.equal((await f.store.get(oid))?.corrections, undefined);
    });

    it('reports unresolved when access is revoked after a committed correction loses its reply', async () => {
      const oid = adminOids.metadata;
      const { previewId } = await review(oid);
      const roles = f.users.admin.roles;
      const change = f.store.change;
      try {
        f.store.change = async function (...args) {
          await change.call(this, ...args);
          f.users.admin.roles = [];
          throw new Error('lost sync response');
        };
        const result = await apply(oid, previewId);
        assert.equal(result.status, 200);
        assert.deepEqual(result.body?.data, { state: 'unresolved' });
        assert.equal((await outcome(oid, previewId)).code, 'forbidden_role');
      } finally {
        f.store.change = change;
        f.users.admin.roles = roles;
      }
      const saved = await f.store.get(oid);
      assert.equal(saved?.work.sync.requested, 2);
      assert.deepEqual(saved?.corrections?.map(entry => entry.correctionRef), [previewId]);
      assert.deepEqual((await outcome(oid, previewId)).body?.data, success(previewId));
      assert.deepEqual(await f.store.get(oid), saved);
      assert.equal(f.requests.length, 2);
    });

    it('recovers a lost outcome write from the correction without another apply or provider call', async () => {
      const oid = adminOids.publication;
      const { previewId } = await review(oid);
      sinon.stub(previews, 'finish').onFirstCall().rejects(new Error('lost reply')).callThrough();
      assert.deepEqual((await apply(oid, previewId)).body?.data, { state: 'unresolved' });
      const row = await f.store.get(oid);
      assert.equal(row?.work.sync.requested, 2);
      for (let i = 0; i < 2; i++) assert.deepEqual((await outcome(oid, previewId)).body?.data, success(previewId));
      assert.deepEqual(await f.store.get(oid), row);
      assert.equal(f.requests.length, 2);
    });

    it('limits outcome disclosure to the reviewing user and record with current edit rights', async () => {
      const oid = adminOids.metadata;
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': ['admin', 'viewer'] } });
      const { previewId } = await review(oid);
      for (const action of ['apply', 'outcome'] as const) {
        for (const options of [{ oid, account: 'viewer' }, { oid: adminOids.upload }] as const) {
          const result = await call(action, { ...options, body: { previewId } });
          assert.deepEqual(result.body?.data, { state: 'unresolved' });
        }
      }
      assert.deepEqual((await apply(oid, previewId)).body?.data, success(previewId));
      await f.records.updateOne({ redboxOid: oid }, { $set: { 'authorization.edit': [] } });
      assert.equal((await outcome(oid, previewId)).status, 404);
      assert.equal((await apply(oid, previewId)).status, 404);
    });

    it('refuses expired reviews and reports their outcome without a claim', async () => {
      const oid = adminOids.draft;
      const { previewId } = await review(oid);
      await db.collection<{ _id: string }>('figshareadminpreview').updateOne({ _id: previewId },
        { $set: { expiresAt: new Date(Date.now() - 1000) } });
      const result = await apply(oid, previewId);
      assert.equal(result.status, 409);
      assert.equal(result.code, 'preview_expired');
      assert.deepEqual((await outcome(oid, previewId)).body?.data, { state: 'expired' });
      assert.equal(f.requests.length, 1);
    });
  });

  describe('reviewed managed file repairs', () => {
    const oid = adminOids.upload;
    const actions = ['bind-file', 'resume-upload'] as const;
    const inspect = async () => inspectionSchema.parse((await call('inspect', { oid })).body?.data);
    const apply = (previewId: string) => call('apply', { oid, body: { previewId } });
    const outcome = (previewId: string) => call('outcome', { oid, body: { previewId } });
    async function input(action: typeof actions[number]) {
      const { snapshot, receipts } = await inspect();
      return { ...resume, snapshot, action, arguments: { receiptRef: receipts[0]?.receiptRef ?? 'missing', fileId: '91' },
        acknowledgements: action === 'bind-file' ? {} : { uploaderStopped: true } };
    }
    function complete() {
      Object.assign(f.remote.file, { status: 'completed', computed_md5: f.receipt.md5!.toUpperCase(), supplied_md5: 'ignored' });
    }
    beforeEach(() => { readsAllowed = true; });

    for (const action of actions) {
      it(action + ' verifies only the selected file twice and queues one sync with safe review outcomes', async () => {
        const bind = action === 'bind-file';
        if (bind) complete();
        f.config.impersonation.enabled = true;
        f.config.impersonation.operations.assets = 'owner';
        f.config.impersonation.operations.read = 'owner';
        const secret = 'https://private/upload?signed=secret';
        Object.assign(f.remote.file, { upload_url: secret, download_url: secret });
        const before = await f.store.change(oid, row => {
          const selected = row.receipts[0];
          selected.fingerprint = 'private-fingerprint';
          selected.downloadUrl = secret;
          selected.name = '/storage/private/name';
          if (bind) selected.state = 'initialising';
          row.receipts.push({ ...f.receipt, key: 'private-other-key', fileId: '92' });
        });
        const panel = await inspect();
        assert.deepEqual(panel.receipts[0].availableActions, actions);
        const body = await input(action);
        const response = await call('preview', { oid, body });
        assert.equal(response.status, 200, response.code);
        const review = reviewSchema.parse(response.body?.data);
        assert.equal(review.action, action);
        assert.equal(review.target.articleId, '54');
        assert.deepEqual(review.before, { status: 'repair_required', syncRequested: 1, name: null, size: f.receipt.size,
          fileId: '91', state: bind ? 'initialising' : 'uploading', resumeApproved: false });
        assert.deepEqual(review.after, { ...review.before, status: 'queued', syncRequested: 2, fileId: '91',
          state: bind ? 'available' : 'uploading', resumeApproved: !bind });
        assert.deepEqual(review.checks.slice(-3), ['file_id_matched', 'file_size_matched', 'checksum_matched']);
        assert.deepEqual(review.work, { kind: 'sync', increment: 1 });
        const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
        const path = routeFor('preview').path.replace(/:(\w+)/g, '{$1}');
        const operation = paths[path].post as { responses: Record<string, { content: { 'application/json': { schema: object } } }> };
        const ajv = new Ajv({ validateFormats: false });
        assert.ok(ajv.validate(operation.responses[200].content['application/json'].schema, response.body), ajv.errorsText());
        assert.deepEqual(await f.store.get(oid), before);
        const { previewId } = review;
        const saved = await apply(previewId);
        assert.deepEqual(saved.body?.data, { state: 'applied', correctionRef: previewId, effect: 'sync_queued', refresh: true });
        assert.deepEqual((await apply(previewId)).body, saved.body);
        assert.deepEqual((await outcome(previewId)).body, saved.body);
        const row = await f.store.get(oid);
        assert.deepEqual(row?.receipts, [{ ...before.receipts[0], fileId: '91', state: bind ? 'available' : 'uploading',
          resumeApproved: !bind }, before.receipts[1]]);
        assert.equal(row?.work.sync.requested, 2);
        assert.ok(row.work.sync.dueAt);
        assert.deepEqual(row.corrections?.[0].attestations, bind ? [] : ['uploaderStopped']);
        const refreshed = await inspect();
        assert.equal(refreshed.summary.status, 'queued');
        assert.deepEqual(panel.receipts.map(r => r.resumeApproved), [false, false]);
        assert.deepEqual(refreshed.receipts.map(r => r.resumeApproved), [!bind, false]);
        const inspectPath = routeFor('inspect').path.replace(/:(\w+)/g, '{$1}');
        const get = paths[inspectPath].get as typeof operation;
        const schema = get.responses[200].content['application/json'].schema;
        assert.ok(ajv.validate(schema, { data: refreshed, meta: {} }), ajv.errorsText());
        const invalid = { ...refreshed, receipts: [{ ...refreshed.receipts[0], resumeApproved: 'true' }] };
        assert.ok(!ajv.validate(schema, { data: invalid, meta: {} }));
        const visible = JSON.stringify([panel, review, saved.body, refreshed]);
        for (const value of [secret, '/storage/', 'private-', f.receipt.key, f.receipt.md5!, f.receipt.digest])
          assert.ok(!visible.includes(value));
        const reads = ['/account', '/account/articles/54', '/account/articles/54/files/91'];
        assert.deepEqual(f.requests.map(r => r.path), [...reads, ...reads]);
        assert.ok(f.requests.filter(r => r.path !== '/account').every(r => r.owner === '101'));
      });

      it(action + ' refuses a different stored upload ID, a foreign selection and a missing policy before provider reads', async () => {
        const body = await input(action);
        const preview = (args: object) => call('preview', { oid, body: { ...body, arguments: args } });
        assert.equal((await preview({ ...body.arguments, fileId: '92' })).code, 'receipt_mismatch');
        assert.equal((await preview({ ...body.arguments, receiptRef: f.receipt.key })).code, 'receipt_mismatch');
        const foreign = await inspect();
        assert.equal((await preview({ ...body.arguments, receiptRef: foreign.receipts[0].receiptRef })).code, 'receipt_mismatch');
        await f.store.change(oid, row => { row.work.sync.policies[0].kind = 'cleanup'; });
        assert.equal((await inspect()).receipts[0].actionBlocks[action], 'missing_sync_policy');
        assert.equal((await call('preview', { oid, body: await input(action) })).code, 'missing_sync_policy');
        await f.store.change(oid, row => { row.receipts[0].articleId = '99'; });
        assert.deepEqual((await inspect()).receipts, []);
        assert.equal((await call('preview', { oid, body: await input(action) })).code, 'receipt_mismatch');
        assert.deepEqual(f.requests, []);
      });

      it(action + ' cannot adopt a same-content curator file after losing the initialisation reply', async () => {
        if (action === 'bind-file') complete();
        Object.assign(f.remote.file, { name: 'independent-curator-copy.txt', article_id: 54 });
        const before = await f.store.change(oid, row => {
          row.receipts[0].state = 'initialising';
          delete row.receipts[0].fileId;
        });
        const panel = await inspect();
        assert.deepEqual(panel.receipts[0].availableActions, []);
        assert.equal(panel.receipts[0].actionBlocks[action], 'file_identity_unknown');
        assert.equal(panel.actionBlocks[action], 'file_identity_unknown');
        assert.ok(!panel.availableActions.includes(action));
        const refused = await call('preview', { oid, body: await input(action) });
        assert.equal(refused.status, 422);
        assert.equal(refused.code, 'file_identity_unknown');
        assert.equal(await db.collection('figshareadminpreview').countDocuments({ oid }), 0);
        assert.deepEqual(await f.store.get(oid), before);
        assert.deepEqual(f.requests, []);
      });

      it(action + ' refuses an earlier review with a matching fingerprint but no recorded file ID under the lease', async () => {
        const before = await f.store.change(oid, row => {
          row.receipts[0].state = 'initialising';
          delete row.receipts[0].fileId;
        });
        const { snapshot, receipts } = await inspect();
        const command = { snapshot, reason: resume.reason, arguments: { receiptRef: receipts[0].receiptRef, fileId: '91' } };
        const { previewId } = await previews.insert({ userId: f.users.admin.id, brandId: f.home.id, oid }, {
          input: action === 'bind-file' ? { ...command, action, acknowledgements: {} } :
            { ...command, action, acknowledgements: { uploaderStopped: true } },
          syncRevision: before.revision, accountId: '1', actor: f.users.admin.username,
          file: { articleId: '54', fileId: '91',
            receiptFingerprint: createHash('sha256').update(JSON.stringify(before.receipts[0])).digest('base64url') }
        });
        assert.equal((await apply(previewId)).code, 'file_identity_unknown');
        assert.deepEqual((await outcome(previewId)).body?.data, { state: 'rejected', code: 'file_identity_unknown' });
        const saved = await f.store.get(oid);
        assert.equal(saved?.leaseOwner, null);
        assert.deepEqual(saved.receipts, before.receipts);
        assert.deepEqual(saved.work, before.work);
        assert.equal(saved.corrections, undefined);
        assert.deepEqual(f.requests, []);
      });

      for (const state of ['deleting', 'available'] as const) {
        it(action + ' blocks padded and numeric copies of a file ID on another ' + state + ' receipt', async () => {
          const code = state === 'deleting' ? 'pending_file_delete' : 'receipt_mismatch';
          for (const fileId of ['91', '091', 91, Long.fromNumber(91)]) {
            await db.collection('figsharesync').updateOne({ oid }, {
              $set: { receipts: [f.receipt, { ...f.receipt, key: 'other', fileId, state }] }
            });
            const panel = await inspect();
            assert.deepEqual(panel.receipts[0].availableActions, []);
            assert.equal(panel.receipts[0].actionBlocks[action], code);
            assert.equal((await call('preview', { oid, body: await input(action) })).code, code);
          }
          assert.deepEqual(f.requests, []);
        });
      }

      it(action + ' rejects unsafe or unrecognisable stored IDs on the selected or another receipt', async () => {
        for (const fileId of ['0', 'abc', '9007199254740992', 91.5, Decimal128.fromString('91')]) {
          const invalid = { ...f.receipt, key: 'invalid', fileId };
          for (const receipts of [[invalid], [f.receipt, invalid]]) {
            const rows = db.collection('figsharesync');
            await rows.updateOne({ oid }, { $set: { receipts } });
            const before = await rows.findOne({ oid }, { promoteValues: false });
            assert.equal((await inspect()).receipts[0].actionBlocks[action], 'file_identity_unknown');
            assert.equal((await call('preview', { oid, body: await input(action) })).code, 'file_identity_unknown');
            if (fileId instanceof Decimal128) {
              await assert.rejects(f.store.change(oid, () => {}), /plain JSON/);
            }
            assert.deepEqual(await rows.findOne({ oid }, { promoteValues: false }), before);
          }
        }
        assert.deepEqual(f.requests, []);
      });

      it(action + ' projects a safe numeric receipt ID as a string and preserves its identity on apply', async () => {
        if (action === 'bind-file') complete();
        await db.collection('figsharesync').updateOne({ oid }, { $set: { 'receipts.0.fileId': 91 } });
        assert.equal((await inspect()).receipts[0].fileId, '91');
        const review = reviewSchema.parse((await call('preview', { oid, body: await input(action) })).body?.data);
        assert.ok(review.action === 'bind-file' || review.action === 'resume-upload');
        assert.equal(review.before.fileId, '91');
        assert.equal(review.after.fileId, '91');
        assert.equal((await apply(review.previewId)).status, 200);
        assert.equal((await f.store.get(oid))?.receipts[0].fileId, '91');
      });

      for (const change of ['receipt replacement', 'pending delete', 'policy loss', 'changed article']) {
        it(action + ' rejects ' + change + ' between preview and apply without a revision bump', async () => {
          if (action === 'bind-file') complete();
          const { previewId } = reviewSchema.parse((await call('preview', { oid, body: await input(action) })).body?.data);
          const edits = change === 'receipt replacement' ? { 'receipts.0.localId': 'new-source' } :
            change === 'pending delete' ? { 'receipts.0.state': 'deleting' } :
            change === 'policy loss' ? { 'work.sync.policies': [] } : { 'binding.articleId': '999' };
          await db.collection('figsharesync').updateOne({ oid }, { $set: edits });
          const before = await f.store.get(oid);
          assert.equal((await apply(previewId)).code, 'stale_snapshot');
          assert.deepEqual((await outcome(previewId)).body?.data, { state: 'rejected', code: 'stale_snapshot' });
          assert.deepEqual(await f.store.get(oid), before);
          assert.equal(f.requests.length, 3);
        });
      }

      for (const [change, code] of [
        ['id', 'file_id_mismatch'], ['size', 'file_descriptor_mismatch'], ['checksum', 'file_descriptor_mismatch'],
        ['link', 'file_descriptor_mismatch'], ['unknown status', 'file_descriptor_mismatch'],
        ['article', 'file_descriptor_mismatch'], ['owner', 'owner_mismatch'],
        ['completion', action === 'bind-file' ? 'file_not_completed' : 'file_completed']
      ] as const) {
        it(action + ' rechecks ' + change + ' on the provider at preview and under the lease', async () => {
          const bind = action === 'bind-file';
          if (bind) complete();
          const body = await input(action);
          const { previewId } = reviewSchema.parse((await call('preview', { oid, body })).body?.data);
          const file = f.remote.file;
          if (change === 'id') file.id = 92;
          if (change === 'size') file.size = f.receipt.size + 1;
          if (change === 'link') file.is_link_only = true;
          if (change === 'unknown status') file.status = 'failed';
          if (change === 'article') file.article_id = 555;
          if (change === 'owner') f.remote.articles.upload.account_id = 999;
          if (change === 'checksum') {
            file.computed_md5 = bind ? '0'.repeat(32) : f.receipt.md5;
            file.supplied_md5 = bind ? f.receipt.md5 : '0'.repeat(32);
          }
          if (change === 'completion') {
            if (bind) file.status = 'created';
            else complete();
          }
          for (const rejection of [await call('preview', { oid, body }), await apply(previewId)]) {
            assert.equal(rejection.status, 422);
            assert.equal(rejection.code, code);
          }
          assert.deepEqual((await outcome(previewId)).body?.data, { state: 'rejected', code });
          const row = await f.store.get(oid);
          assert.equal(row?.leaseOwner, null);
          assert.deepEqual(row?.receipts, [f.receipt]);
          assert.equal(row?.work.sync.requested, 1);
          assert.equal(row?.corrections, undefined);
        });
      }
    }

    it('refuses an unconfirmed uploader, a live worker lease and a stored review missing file evidence', async () => {
      const body = await input('resume-upload');
      for (const acknowledgements of [{}, { uploaderStopped: false }, { uploaderStopped: 'true' }])
        assert.equal((await call('preview', { oid, body: { ...body, acknowledgements } })).status, 400);
      const row = await f.store.get(oid);
      const { previewId } = await previews.insert({ userId: f.users.admin.id, brandId: f.home.id, oid }, {
        syncRevision: row!.revision, input: { ...body, action: 'bind-file', acknowledgements: {} }
      });
      assert.equal((await apply(previewId)).code, 'stale_snapshot');
      await f.store.change(oid, row => { row.leaseOwner = 'worker'; row.leaseUntil = Date.now() + 60000; });
      assert.equal((await call('preview', { oid, body: await input('resume-upload') })).code, 'lease_active');
      assert.deepEqual(f.requests, []);
    });

    it('excludes unsupported and ambiguous receipts from inspection actions and direct submissions', async () => {
      for (const state of ['available', 'completing', 'removed', 'deleting', 'uploading'] as const) {
        await f.store.change(oid, row => {
          row.receipts = [{ ...f.receipt, state }];
          if (state === 'uploading') row.receipts.push({ ...f.receipt, fileId: '92' });
        });
        const panel = await inspect();
        assert.deepEqual(panel.receipts[0].availableActions, []);
        for (const action of actions) {
          const code = state === 'deleting' ? 'pending_file_delete' : 'receipt_mismatch';
          assert.equal(panel.receipts[0].actionBlocks[action], code);
          assert.equal((await call('preview', { oid, body: await input(action) })).code, code);
        }
      }
      assert.deepEqual(f.requests, []);
    });
  });

  describe('reviewed article bindings', () => {
    const { noRow, observed, other } = adminOids;
    beforeEach(() => { readsAllowed = true; });
    async function inspect(oid: string) {
      return inspectionSchema.parse((await call('inspect', { oid })).body?.data);
    }
    async function preview(oid: string, action: 'link' | 'relink', args: object = { articleId: '55' }) {
      const { snapshot } = await inspect(oid);
      const acknowledgements = action === 'link' ? {} : { changeBinding: true };
      return call('preview', { oid, body: { ...resume, snapshot, action, arguments: args, acknowledgements } });
    }
    const apply = (oid: string, previewId: string) => call('apply', { oid, body: { previewId } });
    const outcome = (oid: string, previewId: string) => call('outcome', { oid, body: { previewId } });

    for (const [action, oid] of [['link', noRow], ['relink', observed]] as const) {
      it(action + ' verifies the proposed owner twice, schedules only observation and returns a replayable result', async () => {
        f.config.impersonation.enabled = true;
        f.config.impersonation.operations.read = 'owner';
        Object.assign(f.remote.articles.target, { title: 'private-provider-title', email: 'private@example.invalid',
          is_embargoed: true, authors: [{ user_id: 787878 }] });
        const panel = await inspect(oid);
        assert.equal(panel.summary.ownerIdRequiredForLink, true);
        assert.equal(panel.actionBlocks[action], null);
        assert.equal((await preview(oid, action)).code, 'owner_id_required');
        assert.equal(f.requests.length, 0);
        const before = await f.store.get(oid);
        const source = await f.records.findOne({ redboxOid: oid });
        const result = await preview(oid, action, { articleId: '55', ownerId: '101' });
        assert.equal(result.status, 200, result.code);
        const review = reviewSchema.parse(result.body?.data);
        assert.equal(review.action, action);
        assert.equal(review.target.articleId, panel.summary.articleId);
        assert.deepEqual(review.before, {
          articleId: panel.summary.articleId, ownerId: panel.summary.ownerId, publication: panel.summary.publication,
          status: panel.summary.status, embargoed: null, syncRequested: before?.work.sync.requested ?? 0, observeRequested: 0
        });
        assert.deepEqual(review.after, { articleId: '55', ownerId: '101', publication: 'private', embargoed: true,
          status: 'synced', syncRequested: review.before.syncRequested, observeRequested: 1 });
        assert.deepEqual(review.work, { kind: 'observe', increment: 1 });
        assert.deepEqual(review.checks, ['record_access', 'account_verified', 'target_verified', 'binding_exclusive']);
        assert.deepEqual(review.warnings, action === 'link' ? ['binding_observation_only'] :
          ['binding_replaced', 'binding_observation_only']);
        assert.deepEqual(await f.store.get(oid), before);
        const { previewId } = review;
        const applied = await apply(oid, previewId);
        assert.deepEqual(applied.body?.data, { state: 'applied', correctionRef: previewId, effect: 'article_bound', refresh: true });
        assert.deepEqual((await apply(oid, previewId)).body?.data, applied.body?.data);
        const recovered = await outcome(oid, previewId);
        assert.deepEqual(recovered.body?.data, applied.body?.data);
        const saved = await f.store.get(oid);
        assert.deepEqual(saved?.binding, { namespace: f.config.connection.baseUrl, accountId: '1', ownerId: '101', articleId: '55' });
        assert.equal(saved?.publish, undefined);
        assert.equal(saved?.work.sync.requested, review.before.syncRequested);
        assert.equal(saved?.work.observe.requested, 1);
        assert.ok(saved?.work.observe.dueAt && saved.nextActionAt === saved.work.observe.dueAt);
        assert.equal(saved.corrections?.length, 1);
        assert.deepEqual(saved.corrections[0].attestations, action === 'link' ? [] : ['changeBinding']);
        assert.deepEqual(await f.records.findOne({ redboxOid: oid }), source);
        assert.deepEqual(f.requests.map(r => [r.path, r.owner]), Array(2).fill([['/account', null], ['/account/articles/55', '101']]).flat());
        const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
        const ajv = new Ajv({ validateFormats: false });
        for (const [route, response] of [['preview', result], ['apply', applied], ['outcome', recovered]] as const) {
          const path = routeFor(route).path.replace(/:(\w+)/g, '{$1}');
          const operation = paths[path].post as {
            responses: Record<string, { content: { 'application/json': { schema: object } } }>;
          };
          assert.ok(ajv.validate(operation.responses[200].content['application/json'].schema, response.body), ajv.errorsText());
          assert.doesNotMatch(JSON.stringify(response.body), /private-provider|example.invalid|787878|accountId|namespace|synthetic-/);
        }
      });

      it(action + ' rejects a binding taken by another brand between preview and apply', async () => {
        const before = await f.store.get(oid);
        const { previewId } = reviewSchema.parse((await preview(oid, action)).body?.data);
        await f.store.initialise(other, f.other.id);
        await f.store.change(other, row => {
          row.articleId = '55';
          row.namespace = f.config.connection.baseUrl;
          row.binding = { namespace: row.namespace, articleId: '55', accountId: '707070', ownerId: '606060' };
        });
        const conflict = await f.store.get(other);
        for (const result of [await preview(oid, action), await apply(oid, previewId)]) {
          assert.equal(result.status, 422);
          assert.equal(result.code, 'duplicate_binding');
          assert.doesNotMatch(JSON.stringify(result.body), /fa-other|brand-south|707070|606060/);
        }
        assert.deepEqual((await outcome(oid, previewId)).body?.data, { state: 'rejected', code: 'duplicate_binding' });
        const saved = await f.store.get(oid);
        assert.deepEqual(saved?.binding, before?.binding);
        assert.equal(saved?.corrections, undefined);
        assert.equal(saved?.work.observe.requested, 0);
        assert.deepEqual(await f.store.get(other), conflict);
      });
    }

    it('requires an existing different target for relink and matching acknowledgement', async () => {
      assert.equal((await preview(noRow, 'relink')).code, 'no_binding');
      assert.equal((await preview(observed, 'link')).code, 'relink_required');
      assert.equal((await preview(observed, 'relink', { articleId: '53' })).code, 'same_article');
      const body = { ...resume, action: 'relink', arguments: { articleId: '55' }, snapshot: (await inspect(observed)).snapshot };
      assert.equal((await call('preview', { oid: observed, body })).code, 'invalid_input');
      assert.deepEqual(f.requests, []);
    });

    for (const [oid, code] of [[adminOids.publication, 'uncertain_publication'], [adminOids.metadata, 'pending_metadata'],
      [adminOids.upload, 'active_receipts_block_relink'], [adminOids.draft, 'unresolved_create']] as const) {
      it('blocks both actions even without the current article for ' + code, async () => {
        for (const unbound of [false, true]) {
          if (unbound) await f.store.change(oid, row => { delete row.articleId; delete row.binding; delete row.namespace; });
          const before = await f.store.get(oid);
          const panel = await inspect(oid);
          for (const action of ['link', 'relink'] as const) {
            assert.equal(panel.actionBlocks[action], code);
            assert.equal((await preview(oid, action)).code, code);
          }
          assert.deepEqual(await f.store.get(oid), before);
        }
        assert.deepEqual(f.requests, []);
      });
    }

    it('blocks a legacy create without a verified article before either action reads Figshare', async () => {
      await f.records.updateOne({ redboxOid: noRow }, { $set: { 'metadata.figshareSyncState': { status: 'syncing' } } });
      const panel = await inspect(noRow);
      for (const action of ['link', 'relink'] as const) {
        assert.equal(panel.actionBlocks[action], 'uncertain_legacy_create');
        assert.equal((await preview(noRow, action)).code, 'unresolved_create');
      }
      assert.deepEqual(f.requests, []);
    });

    for (const [action, oid] of [['link', noRow], ['relink', observed]] as const) {
      it(action + ' preserves operations that appear after preview even without a revision increment', async () => {
        await f.store.initialise(oid, f.home.id);
        for (const [source, field] of [[adminOids.draft, 'create'], [adminOids.publication, 'publish'],
          [adminOids.metadata, 'pendingMetadata'], [adminOids.upload, 'receipts']] as const) {
          const original = await f.store.get(oid);
          const { previewId } = reviewSchema.parse((await preview(oid, action)).body?.data);
          const evidence = (await f.store.get(source))![field];
          await f.collection.updateOne({ oid }, { $set: { [field]: evidence } });
          const changed = await f.store.get(oid);
          const requests = f.requests.length;
          assert.equal((await apply(oid, previewId)).code, 'stale_snapshot');
          assert.equal(f.requests.length, requests);
          assert.deepEqual(await f.store.get(oid), changed);
          await f.collection.replaceOne({ oid }, original!);
        }
      });
    }

    it('checks every active receipt and preserves removed receipts and an already scheduled observation', async () => {
      for (const state of ['initialising', 'uploading', 'completing', 'available', 'deleting', 'removed'] as const) {
        await f.store.change(observed, row => { row.receipts = [{ ...f.receipt, state, kind: 'link' }]; });
        if (state !== 'removed') assert.equal((await preview(observed, 'relink')).code, 'active_receipts_block_relink');
      }
      await f.store.request(observed, 'observe', Date.now() + 60000);
      const before = await f.store.get(observed);
      const review = reviewSchema.parse((await preview(observed, 'relink')).body?.data);
      assert.deepEqual(review.work, { kind: 'observe', increment: 0 });
      assert.equal((await apply(observed, review.previewId)).status, 200);
      const saved = await f.store.get(observed);
      assert.deepEqual(saved?.work, before?.work);
      assert.deepEqual(saved?.receipts, before?.receipts);
    });

    it('refuses token account drift before reading the target and changed namespaces', async () => {
      assert.equal((await inspect(noRow)).summary.ownerIdRequiredForLink, false);
      const { previewId } = reviewSchema.parse((await preview(noRow, 'link')).body?.data);
      f.remote.account.id++;
      assert.equal((await apply(noRow, previewId)).code, 'account_mismatch');
      assert.equal((await preview(observed, 'relink')).code, 'account_mismatch');
      assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account/articles/55', '/account', '/account']);
      f.remote.account.id--;
      await f.collection.updateOne({ oid: observed }, { $set: { 'binding.namespace': 'https://elsewhere.invalid' } });
      assert.equal((await preview(observed, 'relink')).code, 'account_mismatch');
      assert.equal((await f.store.get(noRow))?.binding, undefined);
      assert.equal((await f.store.get(observed))?.binding?.articleId, '53');
    });

    it('verifies and preserves the replacement owner without transferring either article', async () => {
      f.config.impersonation.enabled = true;
      f.config.impersonation.operations.read = 'owner';
      f.remote.articles.target.account_id = 202;
      const args = { articleId: '55', ownerId: '202' };
      const review = reviewSchema.parse((await preview(observed, 'relink', args)).body?.data);
      assert.equal(review.action, 'relink');
      assert.equal(review.before.ownerId, '101');
      assert.equal(review.after.ownerId, '202');
      assert.equal((await apply(observed, review.previewId)).status, 200);
      const saved = await f.store.get(observed);
      assert.deepEqual(saved?.binding, { namespace: f.config.connection.baseUrl, articleId: '55', accountId: '1', ownerId: '202' });
      assert.deepEqual(f.requests.map(r => [r.method, r.path, r.owner]),
        Array(2).fill([['GET', '/account', null], ['GET', '/account/articles/55', '202']]).flat());
    });

    it('rejects replacement owner drift even when the optional owner input is omitted', async () => {
      f.remote.articles.target.account_id = 202;
      const review = reviewSchema.parse((await preview(observed, 'relink')).body?.data);
      f.remote.articles.target.account_id = 101;
      assert.equal((await apply(observed, review.previewId)).code, 'stale_snapshot');
      assert.equal((await f.store.get(observed))?.binding?.articleId, '53');
    });

    for (const source of ['sync', 'legacy']) {
      it('withholds owner, author and token identity for an inaccessible ' + source + ' conflict', async () => {
        if (source === 'sync') {
          await f.store.initialise(other, f.other.id);
          await f.store.change(other, row => { row.articleId = '55'; row.namespace = f.config.connection.baseUrl; });
        } else await f.records.updateOne({ redboxOid: other }, { $set: { 'metadata.figshare_article_id': '55' } });
        f.remote.articles.target.authors = [{ user_id: 887766 }];
        const lookup = sinon.spy(f.services.RecordsService.getFigshareIntentStorage(), 'hasFigshareArticleReference');
        for (const ownerId of [undefined, '101', String(f.remote.account.user_id), '887766', '887765']) {
          lookup.resetHistory();
          f.requests.length = 0;
          const result = await preview(noRow, 'link', { articleId: '55', ...(ownerId && { ownerId }) });
          assert.equal(result.status, 422);
          assert.equal(result.code, 'duplicate_binding');
          assert.doesNotMatch(JSON.stringify(result.body), /brand-south|fa-other|887766|887765/);
          assert.deepEqual(f.requests.map(r => r.path), ['/account']);
          assert.equal(lookup.callCount, 2);
        }
        assert.equal(await db.collection('figshareadminpreview').countDocuments(), 0);
      });
    }

    for (const stage of ['preview', 'apply']) {
      it('gives revocation during a conflicting legacy read priority at ' + stage, async () => {
        const { previewId } = reviewSchema.parse((await preview(noRow, 'link')).body?.data);
        const storage = f.services.RecordsService.getFigshareIntentStorage();
        const original = storage.hasFigshareArticleReference;
        await f.records.updateOne({ redboxOid: other }, { $set: { 'metadata.figshare_article_id': '55' } });
        storage.hasFigshareArticleReference = async (...args) => {
          const found = await original(...args);
          if (found) f.users.admin.loginDisabled = true;
          return found;
        };
        const result = stage === 'preview' ? await preview(noRow, 'link') : await apply(noRow, previewId);
        assert.equal(result.status, 403);
        assert.equal(result.code, 'forbidden_role');
        const state = await f.store.get(noRow);
        assert.ok(!state?.leaseOwner && !state?.binding);
      });
    }

    it('reauthorises after the account read before previewing the proposed article', async () => {
      Object.assign(f.remote.account, { toJSON() { f.users.admin.loginDisabled = true; return { id: 1 }; } });
      assert.equal((await preview(noRow, 'link')).code, 'forbidden_role');
      assert.deepEqual(f.requests.map(r => r.path), ['/account']);
    });

    it('returns generic account guidance for any incorrect owner input', async () => {
      f.remote.articles.target.authors = [{ user_id: 12345 }, { id: 676767 }];
      for (const ownerId of ['12345', '676767', String(f.remote.account.user_id)]) {
        const result = await preview(noRow, 'link', { articleId: '55', ownerId });
        assert.equal(result.code, 'owner_mismatch');
        assert.ok(!JSON.stringify(result.body).includes(ownerId));
      }
      assert.equal((await preview(noRow, 'link', { articleId: '55', ownerId: '909' })).code, 'owner_mismatch');
      delete f.remote.articles.target.account_id;
      assert.equal((await preview(noRow, 'link')).code, 'evidence_unmet');
      assert.equal(await f.store.get(noRow), null);
    });

    for (const field of ['articleId', 'binding.articleId', 'metadata.figshare_article_id']) {
      it('blocks exact numeric and ambiguous ' + field + ' references without rounding neighbouring integers', async () => {
        const collection = db.collection('figsharesync');
        for (const [id, stored] of [
          ['55', new Int32(55)], ['55', new Double(55)], ['55', '055'], ['55', new Double(55.2)],
          ['55', new Double(2 ** 53)], ['55', Long.fromString('9007199254740992')], ['55', Long.fromString('9007199254740993')],
          ['9007199254740991', Long.fromString('9007199254740991')], ['55', Decimal128.fromString('56')],
          ['55', Decimal128.fromString('99999999999999999999')]
        ] as const) {
          f.remote.articles.target.id = id;
          const args = { articleId: id };
          const review = reviewSchema.parse((await preview(noRow, 'link', args)).body?.data);
          const namespace = f.config.connection.baseUrl;
          if (field.startsWith('metadata')) {
            await f.records.updateOne({ redboxOid: other }, { $set: { [field]: stored } });
          } else {
            await f.store.initialise(other, f.other.id);
            await collection.updateOne({ oid: other }, { $set: { [field]: stored, namespace, 'binding.namespace': namespace } });
          }
          assert.equal((await preview(noRow, 'link', args)).code, 'duplicate_binding', String(stored));
          assert.equal((await apply(noRow, review.previewId)).code, 'duplicate_binding', String(stored));
          assert.equal((await f.store.get(noRow))?.articleId, undefined);
          await collection.deleteOne({ oid: other });
          await f.records.updateOne({ redboxOid: other }, { $unset: { [field]: '' } });
        }
        const neighbour = Long.fromString('9007199254740990');
        const namespace = f.config.connection.baseUrl;
        if (field.startsWith('metadata')) await f.records.updateOne({ redboxOid: other }, { $set: { [field]: neighbour } });
        else {
          await f.store.initialise(other, f.other.id);
          await collection.updateOne({ oid: other }, { $set: { [field]: neighbour, namespace, 'binding.namespace': namespace } });
        }
        f.remote.articles.target.id = '9007199254740991';
        const review = reviewSchema.parse((await preview(noRow, 'link', { articleId: '9007199254740991' })).body?.data);
        assert.equal((await apply(noRow, review.previewId)).status, 200);
      });
    }

    it('scopes malformed sync evidence to the proposed API before the two-row limit', async () => {
      const initial = reviewSchema.parse((await preview(noRow, 'link')).body?.data);
      for (const [oid, articleId] of [['first', '022'], ['second', '034']]) {
        const namespace = 'https://' + oid + '.invalid/api';
        await f.store.initialise(oid, f.other.id);
        await f.store.change(oid, state => {
          state.articleId = articleId;
          state.namespace = namespace;
          state.binding = { namespace, articleId, ownerId: '1', accountId: '1' };
        });
        assert.equal((await f.store.get(oid))?.namespaceKey, namespace);
      }
      for (const oid of ['third', 'fourth']) {
        const namespace = 'https://' + oid + '.invalid/api';
        await f.store.initialise(oid, f.other.id);
        await db.collection('figsharesync').updateOne({ oid }, { $set: { namespace, articleId: Decimal128.fromString('55') } });
      }
      await f.maintain();
      assert.equal((await preview(noRow, 'link')).status, 200);
      assert.equal((await apply(noRow, initial.previewId)).status, 200);
    });

    it('blocks malformed local metadata and quarantined historical rows without provider reads', async () => {
      const path = f.config.record.articleIdPath;
      for (const id of ['055', 1.5, Long.fromString('9007199254740992'), Decimal128.fromString('55')]) {
        await f.records.updateOne({ redboxOid: noRow }, { $set: { [path]: id } });
        assert.equal((await inspect(noRow)).actionBlocks.link, 'evidence_unmet');
        assert.equal((await preview(noRow, 'link')).code, 'evidence_unmet');
      }
      await db.collection('figsharesync').updateOne({ oid: observed }, {
        $unset: { namespaceKey: '', articleKey: '' },
        $set: { articleId: '053', 'binding.articleId': '053' }
      });
      await f.maintain();
      assert.equal((await inspect(observed)).actionBlocks.relink, 'evidence_unmet');
      assert.equal((await preview(observed, 'relink')).code, 'evidence_unmet');
      assert.deepEqual(f.requests, []);
    });

    it('compares safe numeric stored IDs as strings across review and the guarded replacement', async () => {
      await db.collection('figsharesync').updateOne({ oid: observed }, {
        $set: { articleId: Long.fromString('53'), 'binding.articleId': new Double(53) }
      });
      const review = reviewSchema.parse((await preview(observed, 'relink')).body?.data);
      assert.equal(review.action, 'relink');
      assert.equal(review.before.articleId, '53');
      assert.equal((await apply(observed, review.previewId)).status, 200);
      assert.equal((await f.store.get(observed))?.articleId, '55');
    });

    it('accepts a safe article ID and a 20-digit account string and refuses unsafe article inputs', async () => {
      for (const articleId of ['055', '9007199254740992', '9007199254740993', '99999999999999999999'])
        assert.equal((await preview(noRow, 'link', { articleId })).code, 'invalid_input');
      assert.deepEqual(f.requests, []);
      const articleId = '9007199254740991';
      const ownerId = '88888888888888888888';
      Object.assign(f.remote.articles.target, { id: articleId, account_id: ownerId });
      const review = reviewSchema.parse((await preview(noRow, 'link', { articleId, ownerId })).body?.data);
      assert.equal((await apply(noRow, review.previewId)).status, 200);
      assert.equal((await f.store.get(noRow))?.binding?.articleId, articleId);
      Object.assign(f.remote.articles.target, { id: 55, account_id: Number(ownerId) });
      assert.equal((await preview(observed, 'relink')).code, 'evidence_unmet');
    });

    for (const [change, code] of [['legacy', 'duplicate_binding'], ['unavailable', 'service_unavailable'],
      ['timeout', 'service_unavailable'], ['identity', 'article_mismatch'], ['inaccessible', 'article_inaccessible'],
      ['publication', 'stale_snapshot'], ['embargo', 'stale_snapshot']] as const) {
      it('rechecks the reviewed target under the lease after ' + change, async () => {
        const { previewId } = reviewSchema.parse((await preview(observed, 'relink')).body?.data);
        const storage = f.services.RecordsService.getFigshareIntentStorage();
        const path = '/account/articles/55';
        if (change === 'legacy') {
          const disabled = new FigsharePublishing();
          disabled.enabled = false;
          disabled.connection.baseUrl = f.config.connection.baseUrl.replace('http:', 'HTTP:') + '/';
          disabled.record.articleIdPath = 'metadata.custom_article_id';
          f.services.AppConfigService.getAppConfigurationForBrand = name => ({
            figsharePublishing: name === f.other.name ? disabled : f.config
          });
          await f.records.updateOne({ redboxOid: other }, { $set: { 'metadata.custom_article_id': 55 } });
        }
        if (change === 'unavailable') Reflect.deleteProperty(storage, 'hasFigshareArticleReference');
        if (change === 'timeout') storage.hasFigshareArticleReference = async () => { throw new Error('sensitive storage details'); };
        if (change === 'identity') f.remote.failures.set(path, { status: 200, body: { id: 56, account_id: 101 } });
        if (change === 'inaccessible') f.remote.failures.set(path, { status: 403, body: { message: 'private-provider' } });
        if (change === 'publication') Object.assign(f.remote.articles.target, { is_public: true, published_date: f.intent.requestedAt });
        if (change === 'embargo') f.remote.articles.target.is_embargoed = true;
        if (code !== 'stale_snapshot') assert.equal((await preview(observed, 'relink')).code, code);
        const response = await apply(observed, previewId);
        assert.equal(response.code, code);
        assert.doesNotMatch(JSON.stringify(response.body), /fa-other|brand-south|private-provider/);
        assert.deepEqual((await outcome(observed, previewId)).body?.data, { state: 'rejected', code });
        const saved = await f.store.get(observed);
        assert.equal(saved?.binding?.articleId, '53');
        assert.equal(saved?.publish?.observedVersion, 4);
        assert.equal(saved?.corrections, undefined);
        assert.equal(saved?.work.observe.requested, 0);
      });
    }
  });

  describe('reviewed metadata settlement', () => {
    const oid = adminOids.metadata;
    const action = 'confirm-metadata-settlement';
    const acknowledgements = { workerStopped: true, providerConfirmed: true };
    beforeEach(() => { readsAllowed = true; });
    async function inspect() {
      return inspectionSchema.parse((await call('inspect', { oid })).body?.data);
    }
    const input = (snapshot: string) => ({ ...resume, action, snapshot, acknowledgements });
    const preview = (body: object) => call('preview', { oid, body });
    const apply = (previewId: string) => call('apply', { oid, body: { previewId } });
    const outcome = (previewId: string) => call('outcome', { oid, body: { previewId } });

    it('requires both explicit confirmations and a reason and refuses caller-selected PUTs and articles', async () => {
      const before = await f.store.get(oid);
      const body = input((await inspect()).snapshot);
      for (const invalid of [{}, { workerStopped: true }, { providerConfirmed: true },
        { ...acknowledgements, providerConfirmed: false }, { ...acknowledgements, workerStopped: 'true' }])
        assert.equal((await preview({ ...body, acknowledgements: invalid })).status, 400);
      for (const extra of [{ attempt: before!.pendingMetadata!.attempt }, { articleId: '52' }, { settledMetadata: 'old' }]) {
        assert.equal((await preview({ ...body, arguments: extra })).status, 400);
        assert.equal((await preview({ ...body, ...extra })).status, 400);
      }
      assert.equal((await preview({ ...body, reason: '   ' })).status, 400);
      assert.equal((await preview({ ...body, action: 'resume' })).status, 400);
      assert.deepEqual(await f.store.get(oid), before);
      assert.deepEqual(f.requests, []);
      assert.equal(await db.collection('figshareadminpreview').countDocuments(), 0);
    });

    it('blocks missing or inconsistent markers and withholds the mismatched article', async () => {
      for (const update of [{ articleId: '987654321' }, { articleId: '52', attempt: ' ' }, { attempt: 'put', hash: '' }, null]) {
        await f.store.change(oid, row => {
          if (update) Object.assign(row.pendingMetadata!, update);
          else delete row.pendingMetadata;
        });
        const panel = await inspect();
        assert.equal(panel.pendingMetadata, !!update);
        assert.equal(panel.metadata, null);
        assert.equal(panel.actionBlocks[action], 'metadata_mismatch');
        assert.ok(!panel.availableActions.includes(action));
        assert.doesNotMatch(JSON.stringify(panel), /987654321/);
        const denied = await preview(input(panel.snapshot));
        assert.equal(denied.status, 422);
        assert.equal(denied.code, 'metadata_mismatch');
      }
      assert.deepEqual(f.requests, []);
    });

    it('binds the private PUT to a read-only review and queues just one comparison on replay', async () => {
      const startedAt = '2026-01-10T00:00:00.000Z';
      const before = await f.store.change(oid, row => {
        Object.assign(row.pendingMetadata!, { startedAt, generation: 16 });
        row.publish = { generation: 15, previousVersion: 2, outcome: 'uncertain', submittedAt: startedAt, hash: 'synthetic-other' };
        row.receipts = [{ ...f.receipt, articleId: '52' }];
        row.checkpoints.metadata = 'prior-checkpoint';
      });
      const panel = await inspect();
      assert.deepEqual(panel.metadata, { articleId: '52', startedAt, generation: 16 });
      assert.equal(panel.actionBlocks[action], null);
      assert.ok(panel.availableActions.includes(action));
      const response = await preview(input(panel.snapshot));
      const data = reviewSchema.parse(response.body?.data);
      assert.equal(data.action, action);
      assert.equal(data.target.articleId, '52');
      assert.deepEqual(data.before, { status: 'repair_required', syncRequested: 1, metadata: panel.metadata });
      assert.deepEqual(data.after, { status: 'queued', syncRequested: 2, metadata: null });
      assert.deepEqual(data.checks, ['record_access', 'sync_policy', 'account_verified', 'metadata_matched']);
      assert.deepEqual(data.warnings, ['settlement_relies_on_confirmation', 'repair_possible']);
      assert.deepEqual(data.work, { kind: 'sync', increment: 1 });
      assert.equal(data.nextStep, 'await_worker');
      const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
      const operation = paths[routeFor('preview').path.replace(/:(\w+)/g, '{$1}')].post as {
        responses: Record<string, { content: { 'application/json': { schema: object } } }>;
      };
      const ajv = new Ajv({ validateFormats: false });
      assert.ok(ajv.validate(operation.responses[200].content['application/json'].schema, response.body), ajv.errorsText());
      assert.deepEqual(await f.store.get(oid), before);
      const { previewId } = data;
      const stored = await previews.lookup({ userId: f.users.admin.id, brandId: f.home.id, oid }, previewId);
      assert.ok(stored?.state === 'ready');
      assert.deepEqual(stored.review.settlement, { attempt: before.pendingMetadata!.attempt, articleId: '52' });
      const saved = await apply(previewId);
      const result = await outcome(previewId);
      assert.deepEqual(saved.body?.data, { state: 'applied', effect: 'sync_queued', correctionRef: previewId, refresh: true });
      assert.deepEqual(result.body?.data, saved.body?.data);
      assert.deepEqual((await apply(previewId)).body?.data, saved.body?.data);
      const after = await f.store.get(oid);
      assert.ok(after?.work.sync.dueAt);
      assert.equal(after.pendingMetadata, undefined);
      assert.equal(after.status, 'queued');
      assert.deepEqual(after.work, { ...before.work, sync: { ...before.work.sync, requested: 2, dueAt: after.work.sync.dueAt } });
      for (const key of ['publish', 'binding', 'receipts', 'checkpoints'] as const) assert.deepEqual(after[key], before[key]);
      assert.equal(after.corrections?.length, 1);
      assert.equal(after.corrections[0].confirmedAttempt, before.pendingMetadata!.attempt);
      assert.equal(after.corrections[0].reason, resume.reason);
      assert.deepEqual(after.corrections[0].attestations, Object.keys(acknowledgements));
      const fresh = await inspect();
      assert.equal(fresh.pendingMetadata, false);
      assert.equal(fresh.metadata, null);
      assert.equal(fresh.history.corrections[0].action, action);
      assert.equal(fresh.history.corrections[0].result, 'sync_queued');
      assert.doesNotMatch(JSON.stringify([panel, data, saved.body, result.body, fresh]), /synthetic-|prior-checkpoint|confirmedAttempt/);
      assert.deepEqual(f.requests.map(r => r.path), ['/account', '/account']);
    });

    for (const change of ['attempt', 'article', 'policy']) {
      it('invalidates inspection and review on an unversioned change of ' + change, async () => {
        const panel = await inspect();
        assert.deepEqual(panel.metadata, { articleId: '52', startedAt: null, generation: null });
        const body = input(panel.snapshot);
        const { previewId } = reviewSchema.parse((await preview(body)).body?.data);
        const fields = change === 'attempt' ? { 'pendingMetadata.attempt': 'replacement' } :
          change === 'article' ? { 'binding.articleId': '55' } : { 'work.sync.policies': [] };
        await f.collection.updateOne({ oid }, { $set: fields });
        const before = await f.store.get(oid);
        assert.equal((await preview(body)).code, 'stale_snapshot');
        assert.equal((await apply(previewId)).code, 'stale_snapshot');
        assert.deepEqual((await outcome(previewId)).body?.data, { state: 'rejected', code: 'stale_snapshot' });
        const fresh = await inspect();
        if (change !== 'attempt') {
          const code = change === 'article' ? 'metadata_mismatch' : 'missing_sync_policy';
          assert.equal(fresh.actionBlocks[action], code);
          assert.equal((await preview(input(fresh.snapshot))).code, code);
        }
        assert.deepEqual(await f.store.get(oid), before);
        assert.equal(f.requests.length, 1);
      });
    }
  });

  describe('reviewed publication return', () => {
    const oid = adminOids.publication;
    const action = 'confirm-publication-return';
    const path = '/account/articles/51';
    beforeEach(() => { readsAllowed = true; });
    async function inspect(id: string = oid) {
      return inspectionSchema.parse((await call('inspect', { oid: id })).body?.data);
    }
    const input = (snapshot: string) => ({ ...resume, action, snapshot, acknowledgements: { permanentReturn: true } });
    async function review() {
      const body = input((await inspect()).snapshot);
      const result = await call('preview', { oid, body });
      assert.equal(result.status, 200, result.code);
      return reviewSchema.parse(result.body?.data);
    }
    const apply = (previewId: string) => call('apply', { oid, body: { previewId } });
    const outcome = (previewId: string) => call('outcome', { oid, body: { previewId } });

    it('rejects client submission details and requires a reason and permanent return for every ambiguous outcome', async () => {
      for (const value of ['submitted', 'accepted', 'uncertain'] as const) {
        await f.store.change(oid, state => { state.publish!.outcome = value; });
        const panel = await inspect();
        assert.equal(panel.publish?.confirmationRequired, true);
        const body = input(panel.snapshot);
        for (const extra of [{ submittedAt: panel.publish?.submittedAt }, { generation: 17 }, { previousVersion: 3 }]) {
          assert.equal((await call('preview', { oid, body: { ...body, arguments: extra } })).status, 400);
          assert.equal((await call('preview', { oid, body: { ...body, ...extra } })).status, 400);
        }
        assert.equal((await call('preview', { oid, body: { ...body, reason: '  ' } })).status, 400);
        const refused = await call('preview', { oid, body: { ...body, acknowledgements: {} } });
        assert.equal(refused.status, 422);
        assert.equal(refused.code, 'return_unconfirmed');
      }
      assert.deepEqual(f.requests, []);
      assert.equal(await db.collection('figshareadminpreview').countDocuments(), 0);
    });

    it('blocks observed and unbound requests locally, even with an acknowledgement', async () => {
      await f.store.change(oid, row => { delete row.binding; });
      for (const id of [oid, adminOids.observed]) {
        const panel = await inspect(id);
        assert.equal(panel.actionBlocks[action], 'no_publication');
        assert.ok(!panel.availableActions.includes(action));
        const denied = await call('preview', { oid: id, body: input(panel.snapshot) });
        assert.equal(denied.status, 422);
        assert.equal(denied.code, 'no_publication');
      }
      assert.deepEqual(f.requests, []);
    });

    for (const rejected of [false, true]) {
      it('clears only the reviewed request after ' + (rejected ? 'worker rejection' : 'permanent return') + ', with resume separate', async () => {
        f.config.impersonation.enabled = true;
        f.config.impersonation.operations.read = 'owner';
        await f.store.change(oid, row => {
          if (rejected) row.publish!.outcome = 'rejected';
          row.pendingMetadata = { attempt: 'synthetic-put', hash: 'synthetic-hash', articleId: '51' };
          row.receipts = [{ ...f.receipt, articleId: '51' }];
        });
        const before = await f.store.get(oid);
        assert.ok(before?.publish);
        const panel = await inspect();
        assert.equal(panel.actionBlocks[action], null);
        assert.deepEqual(panel.publish, { generation: 17, previousVersion: 3, submittedAt: before.publish.submittedAt,
          observedVersion: null, outcome: before.publish.outcome, confirmationRequired: !rejected });
        const body = { ...input(panel.snapshot), acknowledgements: rejected ? {} : { permanentReturn: true } };
        assert.equal((await call('preview', { oid, body: { ...body, reason: '' } })).status, 400);
        const preview = await call('preview', { oid, body });
        const data = reviewSchema.parse(preview.body?.data);
        assert.equal(data.action, action);
        assert.deepEqual(data.before, { status: before.status, syncRequested: 1, publish: panel.publish });
        assert.deepEqual(data.after, { ...data.before, publish: null });
        assert.deepEqual(data.work, { kind: 'none', increment: 0 });
        assert.deepEqual(data.warnings, rejected ? [] : ['return_relies_on_confirmation']);
        assert.equal(data.nextStep, 'resume_separately');
        assert.deepEqual(await f.store.get(oid), before);
        const { previewId } = data;
        const saved = await apply(previewId);
        const recovered = await outcome(previewId);
        const expected = { state: 'applied', effect: 'publication_cleared', correctionRef: previewId, refresh: true };
        assert.deepEqual(saved.body?.data, expected);
        assert.deepEqual(recovered.body?.data, expected);
        assert.deepEqual((await apply(previewId)).body?.data, expected);
        const { paths } = buildOpenApiDocument(figshareAdminApiRoutes, { title: 'Figshare', version: '1' });
        const ajv = new Ajv({ validateFormats: false });
        for (const [route, response] of [['preview', preview], ['apply', saved], ['outcome', recovered]] as const) {
          const operation = paths[routeFor(route).path.replace(/:(\w+)/g, '{$1}')].post as {
            responses: Record<string, { content: { 'application/json': { schema: object } } }>;
          };
          assert.ok(ajv.validate(operation.responses[200].content['application/json'].schema, response.body), ajv.errorsText());
          assert.doesNotMatch(JSON.stringify(response.body), /synthetic-|Case 123|policyId|attempt|condition|snapshot|accountId/);
        }
        assert.deepEqual(f.requests.map(r => [r.path, r.owner]), [
          ['/account', null], [path, '101'], ['/account', null], [path, '101']
        ]);
        const after = await f.store.get(oid);
        assert.ok(after);
        const { publish, ...retained } = before;
        assert.deepEqual(after, { ...retained, revision: after.revision, corrections: after.corrections });
        assert.equal(after.corrections?.length, 1);
        assert.equal(after.corrections[0].confirmedAttempt, publish.submittedAt);
        assert.equal(after.corrections[0].reason, body.reason);
        assert.deepEqual(after.corrections[0].attestations, rejected ? [] : ['permanentReturn']);
        const fresh = await inspect();
        assert.equal(fresh.publish, null);
        assert.equal(fresh.history.corrections[0].result, 'publication_cleared');
        const next = await call('preview', { oid, body: { ...resume, snapshot: fresh.snapshot } });
        const nextId = reviewSchema.parse(next.body?.data).previewId;
        assert.equal((await apply(nextId)).status, 200);
        assert.equal((await f.store.get(oid))?.work.sync.requested, 2);
      });
    }

    for (const change of [{ submittedAt: '2026-01-02T03:04:05.001Z' }, { generation: 18 }, { previousVersion: 4 }]) {
      it('rejects a replacement with only ' + Object.keys(change)[0] + ' changed at the same revision', async () => {
        const { previewId } = await review();
        const before = await f.store.get(oid);
        assert.ok(before?.publish);
        const publish = { ...before.publish, ...change };
        await f.collection.updateOne({ oid }, { $set: { publish } });
        const result = await apply(previewId);
        assert.equal(result.status, 409);
        assert.equal(result.code, 'stale_snapshot');
        assert.deepEqual((await outcome(previewId)).body?.data, { state: 'rejected', code: 'stale_snapshot' });
        assert.deepEqual(await f.store.get(oid), { ...before, publish });
        assert.deepEqual(f.requests.map(r => r.path), ['/account', path]);
      });
    }

    for (const [code, change, status] of [
      ['newer_version_visible', { version: 4, is_public: true, published_date: '2026-01-03' }, 200],
      ['newer_version_visible', { version: 4 }, 200],
      ['newer_version_visible', { version: '4' }, 200],
      ['evidence_unmet', { version: 2 }, 200],
      ['evidence_unmet', { version: '2' }, 200],
      ['curation_locked', { status: 'curating' }, 200],
      ['evidence_unmet', { status: undefined }, 200],
      ['evidence_unmet', { status: null }, 200],
      ['evidence_unmet', { status: { value: 'curating' } }, 200],
      ['evidence_unmet', { status: ' ' }, 200],
      ['evidence_unmet', { status: 'curating ' }, 200],
      ['owner_mismatch', { account_id: 102 }, 200],
      ['article_mismatch', { id: 52 }, 200],
      ['article_inaccessible', {}, 403],
      ['evidence_unmet', { version: null }, 200],
      ['provider_unavailable', {}, 503]
    ] as const) {
      it('retains the request on ' + code + ' after preview ' + JSON.stringify(change), async () => {
        const before = await f.store.get(oid);
        const { previewId } = await review();
        f.remote.failures.set(path, { status, body: { ...f.remote.articles.publication, ...change, message: 'private-provider-message' } });
        const result = await apply(previewId);
        assert.equal(result.status, status === 503 ? 503 : 422);
        assert.equal(result.code, code);
        const recovered = await outcome(previewId);
        assert.deepEqual(recovered.body?.data, { state: 'rejected', code });
        const after = await f.store.get(oid);
        assert.deepEqual(after, { ...before, revision: after?.revision });
        const blocked = await call('preview', { oid, body: input((await inspect()).snapshot) });
        assert.equal(blocked.code, code);
        assert.equal(blocked.status, result.status);
        assert.equal(await db.collection('figshareadminpreview').countDocuments({ oid }), 1);
        assert.deepEqual(await f.store.get(oid), after);
        const log = f.services.environment.log;
        assert.doesNotMatch(JSON.stringify([result.body, recovered.body, blocked.body, log.error.args, log.warn.args]),
          /private-provider-message/);
      });
    }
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
        figshareQueueRecords: async (request: QueueRead) => mongoQueueRecords(f.records, request, f.syncDatabase(), f.deps.records)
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
      assert.equal(syncRead.callCount, 0);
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

    for (const source of ['memory', 'Mongo']) {
      it('keeps a bound duplicate under Binding, but excludes invalid IDs and stale waits via ' + source, async () => {
        const id = oid.observed;
        const filter = { operation: 'binding', query: id };
        const record = await f.records.findOne({ redboxOid: id });
        assert.ok(record);
        if (source === 'memory') {
          Object.assign(f.services.RecordsService.getFigshareIntentStorage(), {
            figshareQueueRecords: async () => [{ record, state: await f.store.get(id) }]
          });
        }
        await f.collection.updateOne({ oid: id }, { $set: {
          status: 'repair_required', bindingConflict: true, waitingReason: 'duplicate_binding'
        } });
        const { rows, counts } = await page(filter);
        assert.deepEqual(counts, { all: 1, needsRepair: 1, waiting: 0, synced: 0 });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].articleId, '53');
        assert.equal(rows[0].operation, 'binding');
        assert.equal(rows[0].blockingReason, 'duplicate_binding');
        await f.collection.updateOne({ oid: id }, { $unset: { bindingConflict: '' } });
        const filtered = await page(filter);
        assert.deepEqual(filtered.rows, []);
        assert.deepEqual(filtered.counts, { all: 0, needsRepair: 0, waiting: 0, synced: 0 });
        const [cleared] = (await page({ query: id })).rows;
        assert.equal(cleared.operation, null);
        assert.equal(cleared.blockingReason, 'repair_required');
        await f.collection.updateOne({ oid: id }, { $set: { bindingConflict: true, waitingReason: 'invalid_article_id' } });
        assert.deepEqual((await page(filter)).rows, []);
        assert.equal((await page({ query: id })).rows[0].blockingReason, 'evidence_unmet');
      });
    }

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
      await f.collection.updateOne({ oid: oid.metadata }, { $set: { brandId: f.other.id } });
      assert.equal((await page({ query: oid.metadata })).total, 0);
      Object.assign(f.services.RecordsService.getFigshareIntentStorage(), {
        figshareQueueRecords: async (request: QueueRead) => mongoQueueRecords(f.records, { ...request, filters: {} }, f.syncDatabase(), f.deps.records)
      });
      assert.equal((await page({ query: 'obsolete' })).total, 0);
      assert.deepEqual((await page({}, 'viewer')).counts, { all: 0, needsRepair: 0, waiting: 0, synced: 0 });
    });

    it('uses authoritative split state for membership, filters, draft redaction and exact fallback', async () => {
      const remote = client.db('split_' + randomUUID());
      try {
        const states = remote.collection('figsharesync');
        const draft = await f.store.get(oid.draft);
        assert.ok(draft?.create);
        await states.insertMany(await f.collection.find().toArray());
        await f.records.updateOne({ redboxOid: oid.draft }, { $set: { 'metadata.title': 'Project ' + draft.create.token } });
        await f.collection.deleteMany({});
        await f.store.initialise(oid.noRow, f.home.id);
        sync.returns(remote);
        const exact = await page({ query: oid.draft });
        assert.equal(exact.rows[0].hasSyncRow, true);
        assert.equal(exact.rows[0].title, null);
        assert.doesNotMatch(JSON.stringify(exact), /synthetic-hidden-draft/);
        assert.deepEqual((await page({ operation: 'binding' })).rows, exact.rows);
        assert.equal((await page({ query: 'synthetic-hidden' })).total, 0);
        assert.equal((await page({ query: oid.noRow })).rows[0].hasSyncRow, false);
        assert.equal((await page()).total, 5);
        await f.records.updateOne({ redboxOid: oid.noRow }, { $set: { figshareSyncIntent: { ...f.intent, pending: true } } });
        assert.deepEqual((await page({ status: 'queued' })).rows.map(row => row.oid), [oid.noRow]);
        await states.updateOne({ oid: oid.noRow }, { $set: { brandId: f.other.id, revision: 1 } }, { upsert: true });
        assert.equal((await page({ query: oid.noRow })).total, 0);
        await f.records.updateOne({ redboxOid: oid.observed }, { $set: {
          'metadata.title': 'Study 51', figshareSyncIntent: { ...f.intent, generation: 18, pending: true }
        } });
        const search = sinon.stub(f.records, 'find').callThrough();
        search.onFirstCall().throws(new Error('title timeout'));
        const fallback = await page({ query: '51' });
        assert.equal(fallback.partial, true);
        assert.deepEqual(fallback.rows.map(row => row.oid), [oid.publication]);
        search.restore();
        await states.insertOne({ oid: oid.draft, brandId: f.home.id, revision: 2 });
        assert.equal((await call('queue', { query: { query: oid.draft } })).status, 503);
        await states.deleteMany({ oid: oid.draft });
        await states.insertOne({ oid: oid.draft, brandId: f.home.id, revision: 'malformed' });
        assert.equal((await page({ query: oid.draft })).total, 0);
        sinon.stub(remote, 'collection').returns(states);
        sinon.stub(states, 'find').throws(new Error('synthetic read failure'));
        const failed = await call('queue', { query: { query: oid.draft } });
        assert.equal(failed.status, 503);
        assert.doesNotMatch(JSON.stringify(failed.body), /synthetic|Project/);
      } finally {
        await remote.dropDatabase();
      }
    });

    it('filters imported and superseded generations before shared Mongo cursor batches', async () => {
      const ids = Array.from({ length: 5100 }, (_, i) => 'intent-' + i);
      await insert(ids, 'synced');
      for (const [generation, status] of [[17, 'queued'], [18, 'synced']] as const) {
        await f.records.updateMany({ redboxOid: /^intent-/ }, {
          $set: { figshareSyncIntent: { ...f.intent, generation, pending: true } }
        });
        const result = await page({ query: 'Study', status, limit: '1' });
        assert.equal(result.total, 0);
        assert.deepEqual(reads.map(read => read.commandName), ['aggregate']);
        const opposite = await page({ query: 'Study', status: status === 'queued' ? 'synced' : 'queued', limit: '1' });
        assert.equal(opposite.rows.length, 1);
        assert.ok(opposite.nextCursor);
      }
    });

    it('filters completed receipts before shared Mongo cursor batches and retains upload waits', async () => {
      const ids = Array.from({ length: 5100 }, (_, i) => 'file-' + i);
      await insert(ids, 'synced');
      const upload = (await f.store.get(oid.upload))!;
      const receipt = upload.receipts[0];
      const files = { operation: 'files', query: 'Study', limit: '1' };
      for (const state of ['available', 'removed'] as const) {
        await f.collection.updateMany({ oid: /^file-/ }, { $set: {
          receipts: [{ ...receipt, state }], ...(state === 'removed' && { binding: upload.binding })
        } });
        assert.equal((await page(files)).total, 0);
        assert.deepEqual(reads.map(read => read.commandName), ['aggregate']);
      }
      await f.collection.updateOne({ oid: ids[0] }, { $set: { waitingReason: 'uploads' } });
      assert.deepEqual((await page(files)).rows.map(row => row.oid), [ids[0]]);
    });

    describe('split queue discovery and hydration', () => {
      let remote: Db;
      beforeEach(async () => {
        remote = client.db('split_' + randomUUID());
        await remote.collection('figsharesync').insertMany(await f.collection.find().toArray());
        await ensureFigshareQueueIndexes(db, 'records', remote);
      });
      afterEach(async () => { await remote.dropDatabase(); });

      for (const split of [true, false]) it('finds historical numeric article IDs without a title hit, split=' + split, async () => {
        const manager = split ? remote : db;
        sync.returns(manager);
        const states = manager.collection('figsharesync');
        for (const articleId of [new Int32(53), Long.fromNumber(53), new Double(53)]) {
          await states.updateOne({ oid: oid.observed }, { $set: { articleId, 'binding.articleId': articleId } });
          const exact = await page({ query: oid.observed });
          assert.equal(exact.rows[0].articleId, '53');
          assert.deepEqual((await page({ query: '53' })).rows, exact.rows);
        }
        await states.updateOne({ oid: oid.observed }, { $set: { 'binding.articleId': '053' } });
        assert.equal((await page({ query: '53' })).total, 0);
      });

      it('makes a malformed article hit indistinguishable from absence without edit access', async () => {
        sync.returns(remote);
        const query = { query: '813' };
        const empty = await page(query);
        const id = 'hidden';
        await remote.collection('figsharesync').insertOne({
          brandId: f.home.id, oid: id, binding: { articleId: '813' }, revision: 'invalid'
        });
        assert.deepEqual(await page(query), empty);
        await f.records.insertOne({ redboxOid: id, metaMetadata: { brandId: f.home.id }, authorization: { edit: [] } });
        assert.deepEqual(await page(query), empty);
        await f.records.updateOne({ redboxOid: id }, { $set: { 'authorization.edit': ['admin'] } });
        f.services.RecordsService.hasViewAccess = () => false;
        assert.deepEqual(await page(query), empty);
      });

      const study = (i: number, title = 'Study 813') => ({
        redboxOid: 'sample-' + String(i).padStart(5, '0'), metaMetadata: { brandId: f.home.id },
        authorization: { edit: ['admin'] }, metadata: { title }
      });

      it('matches Unicode titles identically across split and shared storage', async () => {
        for (const [title, query] of [['İstanbul', 'i\u0307stanbul'], ['Cafe\u0301', 'CAFÉ'], ['Kelvin', 'kelvin']]) {
          await f.records.updateOne({ redboxOid: oid.observed }, { $set: { 'metadata.title': title } });
          sync.returns(remote);
          const result = await page({ query });
          assert.deepEqual(result.rows.map(row => row.oid), [oid.observed]);
          sync.returns(db);
          assert.deepEqual(await page({ query }), result);
        }
      });

      it('skips a malformed revision regardless of a hidden title hit on either layout', async () => {
        for (const manager of [remote, db]) {
          sync.returns(manager);
          await manager.collection('figsharesync').updateOne({ oid: oid.draft }, { $set: { revision: -1 } });
          const query = { query: 'secretword' };
          await f.records.updateOne({ redboxOid: oid.draft }, { $set: { 'metadata.title': 'ReDBox draft otherword' } });
          const empty = await page(query);
          assert.equal(empty.total, 0);
          await f.records.updateOne({ redboxOid: oid.draft }, { $set: { 'metadata.title': 'ReDBox draft secretword' } });
          assert.deepEqual(await page(query), empty);
          assert.equal((await page()).total, 4);
        }
      });

      for (const early of [false, true]) it('restarts after the entire boundary loses access, early match=' + early, async () => {
        sync.returns(remote);
        await f.records.deleteMany({});
        const data = Array.from({ length: 1001 }, (_, i) => study(i, (early && i === 0) || i === 1000 ? 'Needle' : 'Other'));
        await f.records.insertMany(data);
        const source = (await f.store.get(oid.observed))!;
        await remote.collection('figsharesync').insertMany(data.map(row => ({
          ...source, _id: new ObjectId(), oid: row.redboxOid
        })));
        const find = f.records.find.bind(f.records);
        const stub = sinon.stub(f.records, 'find').callsFake((filter, options) => {
          const cursor = find(filter, options);
          if (filter.redboxOid?.$in?.includes(data[999].redboxOid)) {
            const read = cursor.toArray.bind(cursor);
            cursor.toArray = async () => {
              const records = await read();
              await f.records.updateMany({ redboxOid: { $lt: data[1000].redboxOid } }, { $set: { authorization: {} } });
              return records;
            };
          }
          return cursor;
        });
        const result = await page({ query: 'Needle' });
        stub.restore();
        assert.deepEqual(result.rows.map(row => row.oid), [data[1000].redboxOid]);
        assert.deepEqual(result, await page({ query: 'Needle' }));
      });

      it('retreats past a legacy OID that would invalidate the scan cursor', async () => {
        sync.returns(remote);
        await f.records.deleteMany({});
        const data = Array.from({ length: 10001 }, (_, i) => study(i));
        data[9999].redboxOid += ' legacy';
        await f.records.insertMany(data);
        const source = (await f.store.get(oid.observed))!;
        const last = data[10000].redboxOid;
        await remote.collection('figsharesync').insertOne({ ...source, _id: new ObjectId(), oid: last, status: 'waiting' });
        const filters = { query: 'Study', status: 'waiting' };
        const first = await page(filters);
        assert.ok(first.nextCursor);
        assert.equal(JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString()).oid, data[9998].redboxOid);
        const next = await page({ ...filters, cursor: first.nextCursor });
        assert.deepEqual(next.rows.map(row => row.oid), [last]);
        assert.equal(next.nextCursor, null);
      });

      it('keeps a denied article hit out of the 1,000-candidate search budget', async () => {
        sync.returns(remote);
        await f.records.insertMany(Array.from({ length: 1000 }, (_, i) => study(i)));
        const query = { query: '813' };
        const empty = await page(query);
        const denied = study(1000, 'Other');
        const access = f.services.RecordsService.hasViewAccess;
        f.services.RecordsService.hasViewAccess = (...args) => args[3].redboxOid !== denied.redboxOid && access(...args);
        await f.records.insertOne(denied);
        assert.deepEqual(await page(query), empty);
        await remote.collection('figsharesync').insertOne({
          oid: denied.redboxOid, brandId: f.home.id, revision: 'invalid', binding: { articleId: '813' }
        });
        assert.deepEqual(await page(query), empty);
      });

      it('never charges a redacted draft title as an extra search hit at the budget boundary', async () => {
        sync.returns(remote);
        await f.records.insertMany(Array.from({ length: 1000 }, (_, i) => study(i)));
        const empty = await page({ query: '813' });
        assert.equal(empty.total, 0);
        const token = 'synthetic-hidden-813';
        await remote.collection('figsharesync').updateOne({ oid: oid.draft }, { $set: { 'create.token': token } });
        await f.records.updateOne({ redboxOid: oid.draft }, { $set: { 'metadata.title': 'Project ' + token } });
        assert.equal((await page({ query: oid.draft })).rows[0].title, null);
        assert.deepEqual(await page({ query: '813' }), empty);
      });

      it('does not fail or reveal the denied 1,000th key among 1,001 raw title matches', async () => {
        sync.returns(remote);
        const rows = Array.from({ length: 1001 }, (_, i) => study(i));
        const denied = rows.splice(999, 1)[0];
        await f.records.insertMany(rows);
        const empty = await page({ query: '813' });
        assert.equal(empty.total, 0);
        const access = f.services.RecordsService.hasViewAccess;
        f.services.RecordsService.hasViewAccess = (...args) => args[3].redboxOid !== denied.redboxOid && access(...args);
        await f.records.insertOne(denied);
        assert.deepEqual(await page({ query: '813' }), empty);
      });

      it('redacts a pending attempt committed between binding discovery and record hydration', async () => {
        sync.returns(remote);
        const attempt = randomUUID();
        const find = f.records.find.bind(f.records);
        const stub = sinon.stub(f.records, 'find').callsFake((filter, options) => {
          const cursor = find(filter, options);
          if (filter.redboxOid?.$in) {
            const read = cursor.toArray.bind(cursor);
            cursor.toArray = async () => {
              await remote.collection('figsharesync').updateOne({ oid: oid.observed }, {
                $inc: { revision: 1 }, $set: { pendingMetadata: { attempt, articleId: '53', hash: 'synthetic-hash' } }
              });
              await f.records.updateOne({ redboxOid: oid.observed }, { $set: { 'metadata.title': 'Project ' + attempt } });
              return read();
            };
          }
          return cursor;
        });
        const result = await page({ query: '53' });
        stub.restore();
        assert.equal(result.rows[0].operation, 'metadata');
        assert.equal(result.rows[0].title, null);
        assert.ok(!JSON.stringify(result).includes(attempt));
        assert.deepEqual(await page({ query: '53' }), result);
      });

      it('bounds reads across 10,000 unrelated records and continues past an empty scan window', async () => {
        sync.returns(remote);
        const data = Array.from({ length: 10200 }, (_, i) => ({
          redboxOid: 'item-' + String(i).padStart(5, '0'), metaMetadata: { brandId: f.home.id },
          authorization: { edit: ['admin'] }, metadata: { title: 'Other' }
        }));
        const filters = { status: 'waiting', limit: '1' };
        await f.records.insertMany(data.slice(0, 10000));
        assert.equal((await page(filters)).total, 0);
        assert.ok(reads.length <= 12);
        await f.records.insertMany(data.slice(10000));
        const last = data.at(-1)!.redboxOid;
        const source = (await f.store.get(oid.observed))!;
        await remote.collection('figsharesync').insertOne({ ...source, _id: new ObjectId(), oid: last, status: 'waiting' });
        const partial = await page(filters);
        assert.ok(reads.length <= 13);
        assert.ok(partial.partial && partial.nextCursor);
        assert.deepEqual(partial.rows, []);
        assert.equal(partial.total, undefined);
        const next = await page({ ...filters, cursor: partial.nextCursor });
        assert.deepEqual(next.rows.map(row => row.oid), [last]);
        assert.equal(next.nextCursor, null);

        // Exhaust ten hydration batches in the fifth key window, mid-group.
        // An unimported ready intent is not itself a waiting result.
        const candidates = [200, 2200, 4200, 6200, ...Array.from({ length: 601 }, (_, i) => 8200 + i)];
        await f.records.updateMany({ redboxOid: { $in: candidates.map(i => data[i].redboxOid) } },
          { $set: { figshareSyncIntent: { ...f.intent, pending: true } } });
        const dense = await page(filters);
        assert.ok(dense.partial && dense.nextCursor);
        assert.equal(reads.length, 33);
        assert.equal(JSON.parse(Buffer.from(dense.nextCursor, 'base64url').toString()).oid, data[8799].redboxOid);
        const resumed = await page({ ...filters, cursor: dense.nextCursor });
        assert.deepEqual(resumed.rows.map(row => row.oid), [last]);

        // Revoke a matching boundary after it has passed discovery and hydration.
        await remote.collection('figsharesync').insertOne({
          ...source, _id: new ObjectId(), oid: data[8799].redboxOid, status: 'waiting',
          namespaceKey: undefined, articleKey: undefined
        });
        const access = f.services.RecordsService.hasViewAccess;
        let checks = 0;
        f.services.RecordsService.hasViewAccess = (...args) =>
          (args[3].redboxOid !== data[8799].redboxOid || ++checks < 3) && access(...args);
        const revoked = await page(filters);
        assert.ok(revoked.partial && revoked.nextCursor);
        assert.deepEqual(revoked.rows, []);
        assert.equal(JSON.parse(Buffer.from(revoked.nextCursor, 'base64url').toString()).oid, data[8798].redboxOid);
        const continued = await page({ ...filters, cursor: revoked.nextCursor });
        assert.deepEqual(continued.rows.map(row => row.oid), [last]);
      });
    });

    it('merges 201 split article and title matches in OID order with one state read per hydrated batch', async () => {
      const remote = client.db('split_' + randomUUID());
      try {
        const states = remote.collection('figsharesync');
        await ensureFigshareQueueIndexes(db, 'records', remote);
        const template = (await f.store.get(oid.observed))!;
        const ids = Array.from({ length: 201 }, (_, i) => 'item-' + String(i).padStart(3, '0'));
        await f.records.insertMany(ids.map((redboxOid, index) => ({
          redboxOid, metaMetadata: { brandId: f.home.id }, authorization: { edit: ['admin'] },
          metadata: { title: index % 3 ? 'Study' : 'Study 61' }
        })).reverse());
        await states.insertMany(ids.map((id, index) => ({
          ...template, _id: new ObjectId(), oid: id,
          binding: { ...template.binding!, articleId: index % 2 && !(index % 3) ? '53' : '61' }
        })).reverse());
        sync.returns(remote);
        let cursor: string | null = null;
        const ordered: string[] = [];
        for (const count of [2, 2, 1]) {
          const result = await page({ query: '61', limit: '100', ...(cursor && { cursor }) });
          const queries = reads.filter(event => event.databaseName === remote.databaseName && event.command.find);
          assert.equal(queries.length, count + 1);
          assert.deepEqual(queries[0].command.projection, { _id: 0, oid: 1 });
          assert.ok(queries.slice(1).every(event => event.command.limit <= 101 && event.command.filter.oid.$in.length <= 100));
          ordered.push(...result.rows.map(row => row.oid));
          cursor = result.nextCursor;
        }
        assert.equal(cursor, null);
        assert.deepEqual(ordered, ids);
        await f.records.updateOne({ redboxOid: ids[0] }, { $set: { authorization: {} } });
        assert.equal((await page({ query: '61', limit: '1' })).rows[0].oid, ids[1]);
      } finally {
        await remote.dropDatabase();
      }
    });

    it('uses indexed OID and article lookups on a sparse hit after the title scan times out', async () => {
      const unrelated = Array.from({ length: 1000 }, (_, i) => 'unrelated-' + i);
      const template = (await f.store.get(oid.publication))!;
      await f.records.insertMany(unrelated.map(redboxOid => ({ redboxOid, metaMetadata: { brandId: f.home.id },
        metadata: { title: 'Unrelated' }, authorization: { edit: ['admin'] } })));
      await f.collection.insertMany(unrelated.map((id, index) => {
        const articleId = String(1000 + index);
        return { ...template, _id: new ObjectId(), oid: id, articleId, articleKey: articleId, binding: { ...template.binding!, articleId } };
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
      // Two indexed seeks cover the string ID and historical BSON numbers.
      assert.ok(byArticle.executionStats.totalKeysExamined <= 3);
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
        await f.collection.updateOne({ oid: id }, { $set: { binding } });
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
      await f.collection.insertMany(ids.map(id => ({
        ...source!, _id: new ObjectId(), oid: id, status, binding: undefined, namespace: undefined, articleId: undefined, namespaceKey: undefined, articleKey: undefined,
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
        return mongoQueueRecords(f.records, request, f.syncDatabase(), f.deps.records);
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
      const path = require.resolve('../../../src/services/figshare-v2/owned-admin-queue');
      const cached = require.cache[path];
      try {
        delete require.cache[path];
        const fresh: typeof import('../../../src/services/figshare-v2/owned-admin-queue') = require(path);
        const list = fresh.createAdminQueue({
          ...f.operations, ...f.deps, configurationUnavailable, queueSummary,
          storage: () => f.deps.records.getFigshareIntentStorage(),
          allowed: (request, record) => queueRecordAllowed(request, record, f.deps.records),
        });
        const next = await list({ user: f.users.admin, brandId: f.home.id },
          { limit: '1', cursor: first.nextCursor });
        assert.equal(next.rows[0].oid, oid.metadata);
      } finally { require.cache[path] = cached; }
    });

    for (const wait of ['curation', 'publication_confirmation', 'review'] as const) {
      it('projects a pending article with a retained rejection during a ' + wait + ' wait', async () => {
        await f.store.change(oid.publication, state => {
          state.status = 'waiting';
          state.waitingReason = wait;
          state.publication = 'pending';
          state.publish!.outcome = 'rejected';
        });
        const result = await page({ operation: 'publication', status: 'waiting', publication: 'pending' });
        assert.deepEqual(result.rows.map(row => [row.oid, row.status, row.publication, row.blockingReason]),
          [[oid.publication, 'waiting', 'pending', wait === 'curation' ? 'curation' : 'rejected']]);
        assert.equal(reads.length, 1);
        assert.equal((await page()).counts?.waiting, 1);
      });
    }

    it('suppresses only approved queued uploads and still flags another interrupted file', async () => {
      const filter = { operation: 'files', status: 'queued' };
      await f.store.change(oid.upload, state => {
        state.status = 'queued';
        state.receipts[0].resumeApproved = true;
      });
      const result = await page(filter);
      assert.deepEqual(result.rows.map(row => [row.oid, row.blockingReason]), [[oid.upload, null]]);
      assert.equal(reads.length, 1);
      await f.store.change(oid.upload, state => {
        state.receipts.push({ ...f.receipt, key: 'other', fileId: '92' });
      });
      assert.equal((await page(filter)).rows[0].blockingReason, 'interrupted_upload');
      await f.store.change(oid.upload, state => {
        state.receipts.pop();
        state.status = 'repair_required';
      });
      assert.equal((await page({ operation: 'files' })).rows[0].blockingReason, 'interrupted_upload');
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
    const writes: string[] = [];
    const captureWrites = (event: CommandStartedEvent) => {
      if (['insert', 'update', 'delete', 'findAndModify', 'bulkWrite'].includes(event.commandName)) writes.push(event.commandName);
    };
    beforeEach(() => { readsAllowed = true; });

    const persisted = async () => ({
      records: await f.records.find().sort({ redboxOid: 1 }).toArray(),
      rows: await f.collection.find().sort({ oid: 1 }).toArray()
    });
    async function read(oid: string, snapshot?: string) {
      const before = await persisted();
      const at = f.requests.length;
      writes.length = 0;
      client.on('commandStarted', captureWrites);
      f.syncClient.on('commandStarted', captureWrites);
      let result: Awaited<ReturnType<typeof call>>;
      try {
        result = snapshot === undefined ? await call('inspect', { oid }) :
          await call('reconcile', { oid, body: { snapshot } });
      } finally {
        client.off('commandStarted', captureWrites);
        f.syncClient.off('commandStarted', captureWrites);
        assert.deepEqual(writes, [], 'read-only requests must not enqueue work or write to Mongo');
      }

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

    it('distinguishes permission failures from other HTTP and transport failures in worker history', async () => {
      const oid = adminOids.observed;
      for (const [category, expected] of [
        ['http:401', 'permissions'], ['http:403', 'permissions'], ['http:500', 'http'], ['http:transport', 'transport']
      ]) {
        await f.collection.updateOne({ oid }, { $set: { 'error.category': category } });
        assert.equal((await inspect(oid)).history.workerObservation?.errorCategory, expected);
      }
    });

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
      assert.equal(Object.keys(panel.actionBlocks).length, 9);
      assert.equal('migrate' in panel.actionBlocks, false);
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
      const publicSummary = await f.operations.figshareLiveSummary(oid, (await f.records.findOne({ redboxOid: oid }))!);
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
        const initial = { ...f.receipt };
        delete initial.fileId;
        row.receipts = names.map((name, index) => ({
          ...initial, name, state: 'initialising', key: randomUUID(), localId: index ? randomUUID() : localId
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
      const view = await f.operations.loadAdminView(actor, oid, panel.snapshot);
      assert.equal(resolveAdminReceipt(view, choice.receiptRef).key, f.receipt.key);
      await f.store.change(adminOids.observed, s => { s.receipts = [{ ...f.receipt, articleId: '53' }]; });
      const other = await f.operations.loadAdminView(actor, adminOids.observed);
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
      await assert.rejects(f.operations.loadAdminView(actor, oid, panel.snapshot), /stale_snapshot/);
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
        f.syncClient.on('commandStarted', capture);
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
          f.syncClient.off('commandStarted', capture);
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
      const log = f.services.environment.log;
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
      const id = require.resolve('../../../src/services/figshare-v2/owned-inspection');
      const cached = require.cache[id];
      const config = Object.assign(f.services.environment.config, { session: false, redboxSession: { secret: 'synthetic-session-one' } });
      const first = await inspect(oid);
      const second = await inspect(oid);
      assert.notEqual(first.snapshot, second.snapshot);
      assert.notEqual(first.receipts[0].receiptRef, second.receipts[0].receiptRef);
      try {
        delete require.cache[id];
        config.redboxSession = { secret: 'synthetic-session-two' };
        const fresh: typeof import('../../../src/services/figshare-v2/owned-inspection') = require(id);
        const node = { ...fresh, ...fresh.createInspection({ ...f.operations, ...f.deps, refresh: async () => actor }) };
        assert.notEqual(node.loadAdminView, f.operations.loadAdminView);

        const view = await node.loadAdminView(actor, oid, first.snapshot);
        assert.equal(node.resolveAdminReceipt(view, first.receipts[0].receiptRef).key, f.receipt.key);
        assert.throws(() => node.resolveAdminReceipt(view, second.receipts[0].receiptRef), /receipt_mismatch/);
        const spliced = first.snapshot.slice(0, 43) + second.snapshot.slice(43);
        await assert.rejects(node.loadAdminView(actor, oid, spliced), /stale_snapshot/);
      } finally {
        require.cache[id] = cached;
      }
    });

    it('distinguishes a confirmed duplicate from invalid IDs without relaxing correction blocks', async () => {
      const oid = adminOids.observed;
      await f.collection.updateOne({ oid }, { $set: {
        bindingConflict: true, status: 'repair_required', waitingReason: 'duplicate_binding'
      } });
      const duplicate = await inspect(oid);
      assert.equal(duplicate.summary.blockingReason, 'duplicate_binding');
      assert.equal(duplicate.summary.nextAction, 'inspect');
      assert.deepEqual(duplicate.availableActions, ['inspect']);
      assert.equal(duplicate.actionBlocks.relink, 'evidence_unmet');
      await f.collection.updateOne({ oid }, { $set: { waitingReason: 'invalid_article_id', 'binding.articleId': '053' } });
      const invalid = await inspect(oid);
      assert.equal(invalid.summary.blockingReason, 'evidence_unmet');
      assert.deepEqual(invalid.actionBlocks, duplicate.actionBlocks);
    });

    it('keeps a cleared duplicate in worker history without warning about the bound article', async () => {
      const oid = adminOids.observed;
      await f.collection.updateOne({ oid }, { $set: { status: 'repair_required', waitingReason: 'duplicate_binding' } });
      const cleared = await inspect(oid);
      assert.equal(cleared.summary.blockingReason, 'repair_required');
      assert.equal(cleared.history.workerObservation?.waitingReason, 'duplicate_binding');
      assert.deepEqual(cleared.availableActions, ['inspect', 'resume', 'relink']);

      // Migration also records duplicate waits on unbound articles, without a conflict flag.
      await f.collection.updateOne({ oid }, { $unset: { binding: '', articleId: '' } });
      assert.equal((await inspect(oid)).summary.blockingReason, 'duplicate_binding');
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
      await fc.assert(fc.property(sensitive, fc.constantFrom('none', 'unique', 'ambiguous', 'wrong', 'denied', 'offline'),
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
