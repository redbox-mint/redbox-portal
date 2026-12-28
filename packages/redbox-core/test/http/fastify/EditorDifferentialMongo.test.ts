import { savedGridRepository } from '../../../src/queries/savedGrid';
import { getEmailRepository } from '../../../src/persistence/email/runtime';
import { coreRouteName } from '../../../src/http/fastify/routes';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import sinon from 'sinon';
import type { RequestHandler } from 'express';
import { EMAIL_PREVIEW_CSP, EMAIL_PREVIEW_TTL_MS } from '../../../src/integrations/EmailPreviewFrame';
import { referenceReadDeclarations } from '../../../src/http/referenceRoutes';
import { referenceProductionFixture } from './referenceProductionFixture';
import { retainedPageExpress } from './retainedPageExpress';

type Wire = { status: number; headers: Record<string, unknown>; text: string };
type Fixture = Awaited<ReturnType<typeof referenceProductionFixture>>;
function pageWire(
  url: string,
  method = 'GET',
  headers: Record<string, string> = {},
  body = ''
): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        headers: { ...headers, ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}) },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString() })
        );
      }
    );
    req.setTimeout(15000, () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
    req.end(body);
  });
}
function normalized(value: Wire): Wire {
  const headers = { ...value.headers };
  for (const key of ['date', 'connection', 'keep-alive', 'x-request-id']) delete headers[key];
  if (headers.expires && headers.expires !== '0') headers.expires = '<time>';
  for (const key of ['content-security-policy', 'content-security-policy-report-only'])
    if (typeof headers[key] === 'string') headers[key] = headers[key].replace(/nonce-[^' ;]+/g, 'nonce-<nonce>');
  if (headers['set-cookie'])
    headers['set-cookie'] = (headers['set-cookie'] as string[]).map(c =>
      c.replace(/^([^=]+)=[^;]+/, '$1=<session>').replace(/Expires=[^;]+/i, 'Expires=<time>')
    );
  return {
    ...value,
    headers,
    text: value.text.replace(/nonce="[^"]+"/g, 'nonce="<nonce>"'),
  };
}
async function login(f: Awaited<ReturnType<typeof referenceProductionFixture>>, username = 'pilot-admin') {
  const token = await pageWire(f.url + '/csrfToken', 'GET', { 'X-Forwarded-Proto': 'https' });
  const cookie = String((token.headers['set-cookie'] as string[])[0]).split(';')[0]!;
  const result = await pageWire(
    f.url + '/user/login_local',
    'POST',
    {
      'X-Forwarded-Proto': 'https',
      Cookie: cookie,
      Origin: new URL(f.portal.config.server.publicUrl).origin,
      Accept: 'text/html',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    new URLSearchParams({
      username, branding: 'default', portal: 'rdmp',
      password: 'pilot-password',
      _csrf: JSON.parse(token.text)._csrf,
    }).toString()
  );
  return {
    result,
    cookie: String((result.headers['set-cookie'] as string[] | undefined)?.[0] ?? cookie).split(';')[0]!,
  };
}

async function session(f: Fixture, username = 'pilot-admin') {
  const { result, cookie } = await login(f, username);
  assert.equal(result.status, 302, username);
  const token = await pageWire(f.url + '/csrfToken', 'GET', { Cookie: cookie, 'X-Forwarded-Proto': 'https' });
  assert.equal(token.status, 200);
  const csrf = JSON.parse(token.text)._csrf;
  assert.equal(typeof csrf, 'string');
  return { Cookie: cookie, 'X-CSRF-Token': String(csrf) };
}

const grid = '/default/rdmp/app/data-grids';
const mail = '/default/rdmp/app/email-templates';
const template = mail + '/templates/editorFixture';
const definition = {
  version: 1, mode: 'graphql', name: 'Plans', variables: {},
  document: 'query Plans { records(recordType: "dataRecord", first: 1) { nodes { oid } } }',
  resultPath: ['records', 'nodes'],
};
const content = { subject: 'Fixture subject', body: '<strong>Fixture body</strong>', format: 'html' };

async function exercise(f: Fixture) {
  const admin = await session(f);
  const reader = await session(f, 'reader');
  const second = await session(f);
  assert.notEqual(second.Cookie, admin.Cookie);
  const grids = savedGridRepository(f.owner);
  const scope = { brandId: String(f.brand.id), portal: 'rdmp' };
  const emails = getEmailRepository(f.owner);
  const emailScope = { brandId: scope.brandId, templateId: 'editorFixture' };
  const foreignScope = { ...emailScope, brandId: String(f.otherBrand.id) };
  const responses: Wire[] = [];
  const ids = new Map<string, string>();
  const origin = new URL(f.portal.config.server.publicUrl).origin;
  async function send(
    route: string, method = 'GET', body?: unknown, status = 200,
    credentials: Record<string, string> = admin, extra: Record<string, string> = {}
  ) {
    const wire = await pageWire(f.url + route, method, {
      'X-Forwarded-Proto': 'https', Accept: 'application/json', 'Content-Type': 'application/json',
      'X-Redbox-Api-Version': '2.0', Origin: origin, ...credentials, ...extra,
    }, typeof body === 'string' ? body : JSON.stringify(body));
    assert.equal(wire.status, status, method + ' ' + route + ' ' + wire.text.slice(0, 400));
    if (method === 'HEAD') assert.equal(wire.text, '');
    if (wire.headers['content-length'] !== undefined && method !== 'HEAD')
      assert.equal(Number(wire.headers['content-length']), Buffer.byteLength(wire.text));
    responses.push(normalized(wire));
    return wire;
  }
  async function json(route: string, method = 'GET', body?: unknown, status = 200) {
    const wire = await send(route, method, body, status);
    assert.match(String(wire.headers['content-type']), /application\/json/i);
    assert.match(String(wire.headers['cache-control']), /no-store/);
    return JSON.parse(wire.text);
  }

  for (const route of [grid, mail + '/catalogue']) {
    for (const credentials of [{}, reader, { Authorization: 'Bearer pilot-api-token' }] as Record<string, string>[]) {
      const denied = await send(route, 'GET', undefined, 403, credentials);
      assert.match(String(denied.headers['content-type']), /application\/json/i);
      assert(denied.text.length);
    }
    await send(route, 'HEAD', undefined, 403, {});
    await send(route.replace('/default/', '/other/'), 'GET', undefined, 403);
  }
  for (const method of ['GET', 'HEAD']) {
    for (const type of ['application/json', 'Application/JSON; charset=utf-8']) {
      const denied = await send('/default/rdmp/admin/email-templates', method, undefined, 403, {}, { 'Content-Type': type });
      assert.equal(denied.headers.location, undefined);
      assert.equal(denied.text, '');
    }
  }
  const save = { content, expectedDraftRevision: null };
  for (const [route, method, payload] of [[grid, 'POST', { definition }], [template + '/draft', 'PUT', save]] as const) {
    await send(route, method, payload, 403, {});
    await send(route, method, payload, 403, reader);
    await send(route, method, payload, 403, { Cookie: admin.Cookie });
    await send(route, method, payload, 403, { ...admin, 'X-CSRF-Token': second['X-CSRF-Token'] });
    await send(route, method, payload, 403, admin, { Origin: 'https://other.invalid' });
    await send(route, method, '{', 400);
  }
  assert.deepEqual((await json(grid)).data.grids, []);
  assert.match((await json(grid + '/schema?recordType=dataRecord&workflowStage=draft')).data.sdl, /type Query/);
  assert((await json(grid + '/scopes/dataRecord')).data.stages.includes('draft'));
  await json(grid + '/schema?workflowStage=draft', 'GET', undefined, 400);
  await json(grid, 'POST', { definition, brandId: f.otherBrand.id }, 400);
  const created = (await json(grid, 'POST', { definition })).data;
  assert.match(created.id, /^[a-f0-9]{24}$/);
  ids.set(created.id, '<grid>');
  assert.equal(created.revision, 1);
  assert.equal((await grids.read(scope, created.id))?.revision, 1);
  assert.equal(await grids.read({ ...scope, portal: 'other' }, created.id), null);
  assert.equal(await grids.read({ ...scope, brandId: foreignScope.brandId }, created.id), null);
  const item = grid + '/' + created.id;
  assert.deepEqual((await json(item + '?branding=other&portal=other')).data, created);
  assert.equal((await json(grid)).data.grids[0].id, created.id);
  await send(item, 'HEAD');
  await send(item.replace('/default/', '/other/'), 'GET', undefined, 403);
  const update = { definition: { ...definition, name: 'Revised' }, revision: 1 };
  assert.equal((await json(item, 'PUT', update)).data.revision, 2);
  await json(item, 'PUT', { ...update, definition }, 409);
  await json(item, 'DELETE', { revision: 1 }, 409);
  assert.equal((await json(item)).data.name, 'Revised');
  await json(item, 'DELETE', { revision: 2 });
  await json(item, 'GET', undefined, 404);
  assert.equal(await grids.read(scope, created.id), null);
  assert.deepEqual((await json(grid)).data.grids, []);

  const catalogue = await json(mail + '/catalogue');
  assert(catalogue.templates.some((row: { templateId: string }) => row.templateId === 'editorFixture'));
  const initial = await json(template);
  assert.equal(initial.live, null);
  assert.equal(initial.draft, null);
  assert.equal(initial.suppliedDefault.body, 'Fixture default');
  await json(mail + '/schema-targets');
  await json(mail + '/context-schema?recordType=dataRecord&stage=draft&templateId=editorFixture');
  const records = await json(mail + '/preview-records?q=Reference&page=1');
  assert.deepEqual(records.records.map((row: { oid: string }) => row.oid), ['reference-record']);
  const context = await json(mail + '/preview-records/reference-record/context?templateId=editorFixture');
  assert(context.context.record);
  await json(mail + '/preview-records/foreign-record/context?templateId=editorFixture', 'GET', undefined, 403);
  await json(template + '/validate', 'POST', { content });
  await json(template + '/validate', 'POST', { content: { ...content, body: '{{#if}}' } }, 400);

  const draft = template + '/draft';
  const first = (await json(draft + '/from-default', 'POST', { expectedDraftRevision: null })).draft;
  assert.equal(first.body, initial.suppliedDefault.body);
  await json(draft, 'PUT', save, 409);
  const edited = (await json(draft, 'PUT', {
    ...save, expectedDraftRevision: first.draftRevision, user: 'reader', branding: 'other', portal: 'other',
  })).draft;
  assert.equal(edited.updatedBy, '000000000000000000000015');
  assert.equal((await json(template)).draft.body, content.body);
  const publish = { expectedDraftRevision: edited.draftRevision, expectedLiveToken: null };
  await send(template + '/publish', 'POST', publish, 403, { Cookie: admin.Cookie });
  assert.equal((await json(template)).live, null);
  const published = await json(template + '/publish', 'POST', publish);
  const live = published.state.live;
  assert.equal(live.body, content.body);
  assert.equal(live.token.revision, 1);
  assert.equal(typeof live.token.id, 'string');
  assert(live.token.id.length);
  ids.set(live.token.id, '<live>');
  assert.equal(published.state.draft, null);
  assert.equal((await emails.live(emailScope))?.id, live.token.id);
  assert.equal(await emails.draft(emailScope), null);
  assert.equal(await emails.live(foreignScope), null);
  assert.equal(await emails.draft(foreignScope), null);
  assert.deepEqual((await json(template)).live, live);
  await json(template + '/publish', 'POST', publish, 409);
  const history = template + '/history';
  assert.equal((await json(history)).versions.length, 1);
  assert.equal((await json(history + '/1')).body, content.body);
  await json(template + '/reset', 'POST', { expectedLiveToken: live.token });
  assert.equal((await json(template)).live, null);
  assert.equal((await json(history)).versions.length, 2);
  assert.equal(await emails.live(emailScope), null);
  assert.equal((await emails.history(emailScope)).length, 2);
  assert.deepEqual(await emails.history(foreignScope), []);
  const restored = (await json(history + '/1/restore', 'POST', { expectedDraftRevision: null })).draft;
  assert.equal(restored.restoredFromVersion, 1);
  assert.equal(restored.body, content.body);
  await json(draft, 'DELETE', { expectedDraftRevision: restored.draftRevision });
  assert.equal((await json(template)).draft, null);

  async function preview() {
    const rendered = await json(template + '/preview', 'POST', { content, context: '{}' });
    assert.match(rendered.frameUrl, /^\/portal\/default\/rdmp\/app\/email-templates\/preview-frame\/[\w-]{43}$/);
    const token = rendered.frameUrl.split('/').pop();
    assert(!ids.has(token));
    ids.set(token, '<frame-' + ids.size + '>');
    return String(rendered.frameUrl).slice('/portal'.length);
  }
  const frame = await preview();
  await send(frame, 'GET', undefined, 404, second);
  await send(frame, 'GET', undefined, 403, reader);
  for (const method of ['GET', 'HEAD', 'GET', 'GET']) {
    const result = await send(frame, method);
    assert.equal(result.headers['content-security-policy'], EMAIL_PREVIEW_CSP);
    assert.equal(result.headers['referrer-policy'], 'no-referrer');
    assert.equal(result.headers['x-content-type-options'], 'nosniff');
    if (method === 'GET') assert.match(result.text, /Fixture body/);
  }
  await send(frame, 'GET', undefined, 404);
  const expiring = await preview();
  const now = Date.now();
  const clock = sinon.stub(Date, 'now').returns(now + EMAIL_PREVIEW_TTL_MS + 1);
  try {
    await send(expiring, 'GET', undefined, 404);
  } finally {
    clock.restore();
  }
  return responses.map(response => {
    let text = response.text.replace(/("(?:createdAt|updatedAt|lastSaveDate|dateCreated|dateModified|dateGenerated|createdOn)":")\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '$1<time>"');
    for (const [value, label] of ids) text = text.split(value).join(label);
    return { ...response, text };
  });
}

// API2 hooks can replace live inputs after policy evaluation. A post-policy
// tenant change must fail before either editor writes to the original tenant.
async function changedScope(f: Fixture) {
  const credentials = await session(f);
  const headers = {
    ...credentials, 'X-Forwarded-Proto': 'https', 'Content-Type': 'application/json',
    Origin: new URL(f.portal.config.server.publicUrl).origin,
  };
  for (const field of ['branding', 'portal']) {
    for (const [route, method, body] of [
      [grid, 'POST', { definition }],
      [template + '/draft', 'PUT', { content, expectedDraftRevision: null }],
    ] as const) {
      const denied = await pageWire(f.url + route, method, { ...headers, 'X-Editor-Scope': field }, JSON.stringify(body));
      assert.equal(denied.status, 403, route + ' changed ' + field);
    }
  }
  assert.deepEqual(JSON.parse((await pageWire(f.url + grid, 'GET', {
    ...headers, 'X-Redbox-Api-Version': '2.0',
  })).text).data.grids, []);
  assert.equal(JSON.parse((await pageWire(f.url + template, 'GET', headers)).text).draft, null);
}

describe('Production saved grids and email editors over disposable provider HTTP', function () {
  this.timeout(900000);
  it('preserves editor responses and effects across retained Express, Express and Fastify', async () => {
    const retained = await retainedPageExpress();
    let baseline: Wire[] | undefined;
    try {
      for (const mode of ['retained', 'express', 'fastify'] as const) {
        const settings = { templateDir: '' };
        const f = await referenceProductionFixture(mode === 'fastify', undefined,
          mode === 'retained' ? retained.install : undefined, {
            declarations: [referenceReadDeclarations[0]],
            pages: {},
            rootContext: '/portal',
            bindings: { handler: registration => () => (registration.declaration.create as () => RequestHandler)() },
            configuration: {
              recordGraphql: {
                enabled: true, cacheEntries: 16, maxVariants: 100,
                // Collection reads validate the cursor key even on the first page.
                cursorSecret: 'editor-disposable-collection-cursor-0001',
              },
              auth: {
                roles: [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Guest' }],
                rules: [{ path: '/:branding/:portal(/*)', role: 'Admin', can_update: true }],
              },
              emailnotification: {
                settings,
                templates: { editorFixture: { subject: 'Fixture default', format: 'html' } },
              },
            },
            hooksModule: './editor-hooks.cjs',
            async artifacts(directory, provider) {
              settings.templateDir = path.join(directory, 'views/emailTemplates');
              await writeFile(path.join(settings.templateDir, 'editorFixture.hbs'), 'Fixture default');
              const names = [
                coreRouteName('post', '/:branding/:portal/app/data-grids'),
                coreRouteName('put', '/:branding/:portal/app/email-templates/templates/:templateId/draft'),
              ];
              await writeFile(path.join(provider, 'editor-hooks.cjs'), `
                exports.replacementHooks = [{
                  name: 'editor-scope', stage: 'beforeAction',
                  scope: { kind: 'routes', names: ${JSON.stringify(names)} },
                  run: async request => {
                    const field = request.headers['x-editor-scope'];
                    if (field === 'branding' || field === 'portal')
                      request.params = { ...request.params, [field]: 'other' };
                  }
                }];
              `);
            },
          });
        try {
          const actual = await exercise(f);
          if (!baseline) baseline = actual;
          else {
            assert.equal(actual.length, baseline.length);
            actual.forEach((wire, index) => assert.deepEqual(wire, baseline![index], mode + ' response ' + index));
          }
          if (mode === 'fastify') await changedScope(f);
        } finally {
          if (mode === 'retained') retained.restoreRequests();
          await f.close();
        }
      }
    } finally {
      await retained.close();
    }
  });
});
