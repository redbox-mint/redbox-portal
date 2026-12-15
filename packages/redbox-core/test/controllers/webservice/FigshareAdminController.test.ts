import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Ajv from 'ajv';
import { MongoClient, type Db } from 'mongodb';
import { of } from 'rxjs';
import sinon from 'sinon';
import {
  buildOpenApiDocument, figshareAdminApiRoutes, registerCoreApiRoutes, validateApiRouteRequest,
} from '../../../src/api-routes';
import { WebserviceControllerExports, WebserviceControllerNames } from '../../../src/controllers';
import { figshareAdminSession, getFigshareAdminPrincipal } from '../../../src/policies/figshareAdminSession';
import { validateApiContractRequest } from '../../../src/policies/validateApiContractRequest';
import { adminOids, installFigshareAdminFixture } from '../../fixtures/figshare-admin.fixtures';
import { fc, budget } from '../../services/figshare-v2/properties';

const resume = { snapshot: 'view-1', action: 'resume', reason: 'Case 123', arguments: {}, acknowledgements: {} };
const inputs = {
  inspect: {}, reconcile: { snapshot: 'view-1' }, preview: resume,
  apply: { previewId: 'preview-1' }, outcome: { previewId: 'preview-1' },
};
type Action = keyof typeof inputs;
const actions = Object.keys(inputs) as Action[];
const params = { branding: 'north', portal: 'rdmp', oid: adminOids.draft };
function routeFor(action: Action) {
  return figshareAdminApiRoutes.find(route => route.action === action)!;
}
function accepts(action: Action, body: unknown, query = {}) {
  return validateApiRouteRequest({ params, query, body } as unknown as Sails.Req, routeFor(action)).valid;
}

describe('Figshare administration web contracts', () => {
  it('registers only the five record routes, exported session actions and Admin metadata', () => {
    const routes = registerCoreApiRoutes().filter(r => r.path.includes('/api/figshare-admin/'));
    assert.deepEqual(routes, figshareAdminApiRoutes);
    assert.deepEqual(routes.map(r => r.action), actions);
    assert.ok(WebserviceControllerNames.includes('FigshareAdminController'));
    for (const route of routes) {
      assert.equal(typeof Reflect.get(WebserviceControllerExports.FigshareAdminController as object, route.action), 'function');
      assert.deepEqual(route.extensions?.['x-redbox-roles'], ['Admin']);
      assert.deepEqual(route.security, [{ sessionAuth: [] }]);
      assert.ok(accepts(route.action as Action, inputs[route.action as Action]));
    }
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
      assert.ok(ajv.validate(parameters.get('oid')!, 'fa-absent'));
      assert.ok(!ajv.validate(parameters.get('oid')!, 'bad/oid'));
      if (route.method === 'post') {
        const mediaType = parameters.get('content-type')!;
        assert.ok(ajv.validate(mediaType, 'application/json'));
        assert.ok(ajv.validate(mediaType, 'Application/JSON; charset=utf-8'));
        assert.ok(!ajv.validate(mediaType, 'text/plain'));
        const schema = operation.requestBody!.content['application/json'].schema;
        assert.ok(ajv.validate(schema, inputs[route.action as Action]), ajv.errorsText());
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
  before(async () => {
    client = await MongoClient.connect(process.env.FIGSHARE_TEST_MONGO_URI!);
    db = client.db('fa03_' + randomUUID());
  });
  beforeEach(async () => {
    f = await installFigshareAdminFixture(db);
    f.config.administrationEnabled = true;
    translation = Reflect.get(globalThis, 'TranslationService');
    Reflect.set(globalThis, 'TranslationService', { t: (value: string) => value });
    accounts = sinon.spy((id: string) => of(Object.values(f.users).find(u => u.id === id) ?? null));
    Object.assign(f.services.UsersService, { getUserWithId: accounts });
    records = sinon.spy(f.services.RecordsService, 'getMeta');
    sync = sinon.spy(f.services.FigshareSync, 'getDatastore');
  });
  afterEach(async () => {
    sinon.restore();
    Reflect.set(globalThis, 'TranslationService', translation);
    await f.close();
    await db.dropDatabase();
    assert.deepEqual(f.requests, [], 'guarded HTTP requests must not reach the loopback Figshare provider');
    assert.equal(sync.callCount, 0);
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
      params: { ...params, branding: brand, oid }, query: options.query ?? {}, body: options.body ?? inputs[action],
      session: options.noSession ? {} : { passport: { user: id } },
      // A stale session Admin role must never grant authority.
      user: { id, username: 'stale', roles: f.users.admin.roles }, isAuthenticated: () => account !== 'anonymous',
      headers: { 'x-redbox-api-version': '2.0', 'x-csrf-token': options.csrf ?? '' },
    } as unknown as Sails.Req;
    let status = 0;
    let body: { errors: { code: string }[]; meta: { correlationId: string } } | undefined;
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
      assert.ok(body.meta.correlationId);
      assert.equal(body.meta.correlationId, headers['X-Correlation-ID']);
      assert.ok(!JSON.stringify(body).includes(oid));
    }
    return { status, code: body?.errors[0]?.code, req };
  }

  it('hides disabled routes before authentication, validation and store access', async () => {
    f.config.administrationEnabled = false;
    for (const action of actions) {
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
    for (const action of actions) {
      const result = await call(action);
      assert.equal(result.status, 503);
      assert.equal(result.code, 'service_unavailable');
      assert.deepEqual(getFigshareAdminPrincipal(result.req), { user: f.users.admin, brandId: f.home.id });
    }
    assert.equal(view.callCount, actions.length);
    assert.equal(edit.callCount, actions.length);
  });
});
