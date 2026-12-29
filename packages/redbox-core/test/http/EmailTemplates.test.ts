import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import express from 'express';
import * as sinon from 'sinon';
import { PortalHttp } from '../../src/application/portal/http';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { emailAdminAccess, emailAdminErrors, emailAdminParser, emailTemplateRoutes, mountEmailTemplates } from '../../src/http/express/emailTemplates';
import { mountPageRoutes } from '../../src/http/express/pages';
import { createHttpPolicies } from '../../src/http/express/policies';
import { EMAIL_PREVIEW_CSP } from '../../src/integrations/EmailPreviewFrame';
import { EmailTemplateConflictError, EmailTemplateError } from '../../src/integrations/EmailTemplates';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const root = '/context/site';
const base = root + '/default/portal/app/email-templates';
const template = '/templates/welcome';
const payload = JSON.stringify({ expectedDraftRevision: '7', expectedLiveToken: null, source: 'default',
  content: { subject: 'Hi' }, context: '{}', brand: 'fake', user: 'fake', portal: 'fake' });

async function fixture(deny = false) {
  const policy = httpPolicyFixture();
  const role = { id: 'admin', name: 'Renamed', brandId: policy.brand.id };
  const actor = { ...policy.actor, displayName: 'Verified', roles: [role] };
  policy.authenticate.resolves(actor);
  const adminId = sinon.stub().returns('admin');
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  const router = express.Router();
  const host = new PortalHttp({ owner: {}, config: { emailnotification: {} }, data: { reference: {} }, providers: {} } as never,
    { appPath: '.' });
  const services = host['emailServices']();
  const readFrame = sinon.spy(services.frames, 'readEmailPreviewFrame');
  const received: express.Request[] = [];
  const editor = { catalogue: sinon.stub().resolves([]), getEditorState: sinon.stub().resolves({}), validate: sinon.stub(),
    saveDraft: sinon.stub().resolves({}), discardDraft: sinon.stub().resolves({}), publish: sinon.stub().resolves({}),
    resetToDefault: sinon.stub().resolves({}), listHistory: sinon.stub().resolves([]), getHistoryVersion: sinon.stub().resolves({}),
    restoreToDraft: sinon.stub().resolves({}), startDraftFromDefault: sinon.stub().resolves({}) };
  const preview = { preview: sinon.stub().resolves({ diagnostics: [], html: '<b>safe</b>' }),
    searchPreviewRecords: sinon.stub().resolves([]), previewContextFromRecord: sinon.stub().resolves({}) };
  const schema = { schemaTargets: sinon.stub().resolves([]), contextSchema: sinon.stub().resolves({}),
    validate: sinon.stub().resolves({ blocking: false, diagnostics: [] }) };
  const policyConfiguration = portalHttpPolicies();
  if (deny) policyConfiguration.EmailTemplateAdminController = { '*': false, page: true };
  const policies = createHttpPolicies(policy.input);
  router.use((_req, res, next) => {
    res.set({ 'Content-Security-Policy': 'portal', 'Content-Security-Policy-Report-Only': 'portal' });
    next();
  });
  router.use(emailAdminParser({ skipPaths: [base + '/templates/skipped/draft'] }));
  router.use((req, _res, next) => {
    received.push(req);
    Reflect.set(req, 'session', { branding: 'default', passport: { user: actor.id }, authenticationVersion: 6 });
    Reflect.set(req, 'sessionID', req.get('session') ?? 'first');
    Reflect.set(req, 'user', actor);
    Reflect.set(req, 'isAuthenticated', () => true);
    if (!req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    if (req.get('internal-uri')) return next(new URIError('private-internal'));
    next(req.get('fail') ? new Error('private-body') : undefined);
  });
  router.post('/unrelated', express.urlencoded({ extended: false }), (req, res) => res.json(req.body));
  mountEmailTemplates(router, { ...services, editor, preview, schema, adminId, csrf, policies, policyConfiguration, rootContext: root });
  mountPageRoutes(router, { policies, policyConfiguration, emailAdmin: emailAdminAccess(adminId) } as never);
  router.use(emailAdminErrors);
  const server = express().use(root, router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  function send(path: string, method = 'GET', body = '', headers = {}) {
    return new Promise<{ status: number; text: string; headers: import('node:http').IncomingHttpHeaders }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: path.startsWith(root + '/') ? path : base + path, method,
        headers: { 'content-type': 'application/json', ...(body ? { 'content-length': Buffer.byteLength(body) } : {}), 'X-Source': 'api',
          ...headers } }, res => {
        let text = '';
        res.setEncoding('utf8').on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode!, text, headers: res.headers }));
      });
      req.on('error', reject).end(body || undefined);
    });
  }
  async function close() {
    server.close();
    await once(server, 'close');
    await host.close();
  }
  return { send, close, host, received, readFrame, policy, role, actor, adminId, editor, preview, schema };
}

function frameHeaders(response: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['send']>>) {
  assert.equal(response.headers['content-security-policy'], EMAIL_PREVIEW_CSP);
  assert.equal(response.headers['content-security-policy-report-only'], undefined);
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.match(response.headers['cache-control']!, /no-store/);
}

describe('Portal email administration HTTP', () => {
  it('dispatches all comparison operations with authoritative scope and uncoerced revisions', async () => {
    const f = await fixture();
    try {
      for (const route of emailTemplateRoutes) {
        if (route.action === 'previewFrame') continue;
        const path = route.path.split('/email-templates')[1].replace(':templateId', 'welcome').replace(':version', '8').replace(':oid', 'record');
        const result = await f.send(path + '?q=text&page=2&templateId=welcome&branding=fake', route.method.toUpperCase(), payload);
        assert.equal(result.status, 200, route.action);
        assert.match(result.headers['cache-control']!, /no-store/);
        if (route.action === 'catalogue') assert.deepEqual(JSON.parse(result.text), { templates: [] });
        if (route.action === 'history') assert.deepEqual(JSON.parse(result.text), { versions: [] });
      }
      const author = { id: 'user-1', name: 'Verified' };
      assert.deepEqual(f.editor.saveDraft.firstCall.args, ['brand-1', 'welcome', { subject: 'Hi' }, '7', author]);
      assert.deepEqual(f.editor.discardDraft.firstCall.args, ['brand-1', 'welcome', '7']);
      assert.deepEqual(f.editor.publish.firstCall.args, ['brand-1', 'welcome', '7', null, author]);
      assert.deepEqual(f.editor.restoreToDraft.firstCall.args, ['brand-1', 'welcome', 8, '7', author]);
      assert.deepEqual(f.preview.preview.firstCall.args.slice(3), ['{}', 'default']);
      assert.equal(f.schema.contextSchema.firstCall.args[0].caller.user.id, 'user-1');
      assert.equal(f.schema.schemaTargets.firstCall.args[0].portal, 'portal');
      assert.equal(f.preview.previewContextFromRecord.firstCall.args[1], 'record');
      assert.deepEqual(f.preview.searchPreviewRecords.firstCall.args.slice(2), ['text', 2]);
      assert.equal(f.policy.canRead.called, false);
    } finally { await f.close(); }
  });

  it('requires the current brand Admin and browser session for both page and API', async () => {
    const f = await fixture();
    try {
      for (const headers of [{ authorization: 'Bearer private' }, { session: '' }])
        assert.equal((await f.send('/catalogue', 'GET', '', headers)).status, 403);
      f.role.name = 'Admin';
      f.role.id = 'stale';
      assert.equal((await f.send('/catalogue')).status, 403);
      const page = root + '/default/portal/admin/email-templates';
      assert.equal((await f.send(page)).status, 403);
      f.role.id = 'admin';
      f.role.brandId = 'foreign';
      assert.equal((await f.send('/catalogue')).status, 403);
      f.role.brandId = 'brand-1';
      f.adminId.returns(undefined);
      assert.equal((await f.send('/catalogue')).status, 403);
      f.adminId.returns('admin');
      f.policy.getRulesFromPath.returns([{ role: 'other' }]);
      f.policy.canRead.returns(false);
      assert.equal((await f.send('/catalogue')).status, 403);
      f.policy.authenticate.resolves(undefined);
      for (const method of ['GET', 'HEAD']) {
        for (const type of ['application/json', 'Application/JSON; charset=utf-8']) {
          const denied = await f.send(page, method, '', { 'content-type': type });
          const incoming = f.received.at(-1)!;
          assert.equal(incoming.method, method);
          assert.equal(incoming.headers['content-type'], type);
          assert.equal(incoming.headers['content-length'], undefined);
          assert.equal(incoming.headers['transfer-encoding'], undefined);
          assert.equal(incoming.session.redirUrl, undefined);
          assert.equal(denied.status, 403);
          assert.equal(denied.headers.location, undefined);
        }
      }
      assert.equal((await f.send(page, 'GET', '', { 'content-type': 'text/html' })).status, 302);
      assert.equal(f.editor.catalogue.called, false);
    } finally { await f.close(); }
  });

  it('honours configured false, missing CSRF and cross-origin denials', async () => {
    for (const deny of [true, false]) {
      const f = await fixture(deny);
      try {
        if (deny) assert.equal((await f.send('/catalogue')).status, 403);
        else for (const headers of [{ 'skip-token': 'yes' }, { origin: 'https://foreign.example' }]) {
          const result = await f.send(template + '/draft', 'DELETE', payload, headers);
          assert.equal(result.status, 403);
          assert.equal(JSON.parse(result.text).error.code, 'FORBIDDEN');
        }
        assert.equal(f.editor.discardDraft.called, false);
      } finally { await f.close(); }
    }
  });

  it('keeps strict JSON limits and skip precedence private across methods', async () => {
    const f = await fixture();
    try {
      for (const method of ['GET', 'DELETE']) {
        const result = await f.send('/catalogue', method, 'private-body');
        assert.equal(result.status, 400);
        assert.doesNotMatch(result.text, /private-body/);
      }
      assert.equal((await f.send('/catalogue', 'GET', JSON.stringify({ x: 'é'.repeat(4194304) }))).status, 413);
      const skipped = await f.send('/templates/skipped/draft', 'PUT', 'private-body');
      assert.equal(JSON.parse(skipped.text).error.code, 'INVALID_TEMPLATE');
      assert.equal(skipped.status, 400);
      const handlerMessage = 'Invalid template content or request parameters. Reset history cannot be restored; use the supplied default.';
      assert.equal(JSON.parse(skipped.text).error.message, handlerMessage);
      const parsed = await f.send(template + '/draft', 'PUT', 'private-body');
      assert.equal(parsed.status, 400);
      assert.equal(JSON.parse(parsed.text).error.message, 'A valid JSON request body is required.');
      const ignored = await f.send('/templates/skipped/draft', 'PUT', payload);
      assert.equal(ignored.status, 400);
      assert.deepEqual(JSON.parse(ignored.text), { error: { code: 'INVALID_TEMPLATE', message: handlerMessage }, diagnostics: [] });
      assert.equal(f.editor.saveDraft.called, false);
      assert.equal((await f.send(template + '/draft', 'PUT', payload)).status, 200);
      assert.equal(f.editor.saveDraft.callCount, 1);
      assert.deepEqual(f.editor.saveDraft.firstCall.args[2], { subject: 'Hi' });
      assert.deepEqual(JSON.parse((await f.send(root + '/unrelated', 'POST', 'a=b',
        { 'content-type': 'application/x-www-form-urlencoded' })).text), { a: 'b' });
    } finally { await f.close(); }
  });

  it('maps conflicts, validation lookup failure and provider errors without private values', async () => {
    const f = await fixture();
    try {
      const current = { live: null, draft: null, latestVersion: 3, lastChange: null };
      f.editor.publish.rejects(new EmailTemplateConflictError('private-brand', 'private-template', current));
      const conflict = await f.send(template + '/publish', 'POST', payload);
      assert.equal(conflict.status, 409);
      assert.deepEqual(JSON.parse(conflict.text).current, current);
      assert.doesNotMatch(conflict.text, /private/);
      f.schema.validate.rejects(new EmailTemplateError('MISSING_DEFAULT', 'private'));
      assert.equal((await f.send(template + '/validate', 'POST', '[]')).status, 404);
      assert.equal(typeof f.schema.validate.firstCall.args[2], 'function');
      f.preview.previewContextFromRecord.rejects(new Error('private-body'));
      const result = await f.send('/preview-records/private-oid/context?q=private-query');
      assert.equal(result.status, 500);
      assert.doesNotMatch(result.text, /private/);
    } finally { await f.close(); }
  });

  it('isolates frames by session, user and host, including HEAD, errors and shutdown', async () => {
    const f = await fixture();
    const other = await fixture();
    try {
      const render = () => f.send(template + '/preview', 'POST', payload);
      const url = JSON.parse((await render()).text).frameUrl;
      assert.ok(url.startsWith(base + '/preview-frame/'));
      f.adminId.returns('replacement');
      const revoked = await f.send(url);
      frameHeaders(revoked);
      assert.equal(revoked.status, 403);
      assert.equal(JSON.parse(revoked.text).error.code, 'FORBIDDEN');
      assert.equal(f.readFrame.callCount, 0);
      f.adminId.returns('admin');
      const read = await f.send(url);
      frameHeaders(read);
      assert.ok(read.text.endsWith('<body><b>safe</b></body></html>'));
      const head = await f.send(url, 'HEAD');
      frameHeaders(head);
      assert.equal(head.status, 200);
      assert.equal(head.text, '');
      f.actor.id = 'other';
      assert.equal((await f.send(url)).status, 404);
      f.actor.id = 'user-1';
      for (const [result, status] of [
        [await other.send(url), 404], [await f.send(url, 'GET', '', { session: 'other' }), 404],
        [await f.send(url, 'GET', '', { authorization: 'Bearer private' }), 403],
        [await f.send('/preview-frame/%zz'), 404], [await f.send(url, 'GET', '{'), 400],
        [await f.send(url, 'GET', '', { fail: '1' }), 500],
      ] as const) {
        frameHeaders(result);
        assert.equal(result.status, status);
        assert.doesNotMatch(result.text, /private|<b>/);
      }
      for (const path of [url, '/catalogue']) {
        const internal = await f.send(path, 'GET', '', { 'internal-uri': '1' });
        if (path === url) frameHeaders(internal);
        assert.equal(internal.status, 500);
        assert.deepEqual(JSON.parse(internal.text), {
          error: { code: 'PERSISTENCE', message: 'Email template storage is unavailable.' }, diagnostics: [],
        });
      }
      const malformedFrame = await f.send('/preview-frame/%zz');
      frameHeaders(malformedFrame);
      assert.equal(malformedFrame.status, 404);
      assert.equal(JSON.parse(malformedFrame.text).error.code, 'PREVIEW_FRAME_UNAVAILABLE');
      const malformed = await f.send('/templates/%zz');
      assert.equal(malformed.status, 400);
      assert.match(malformed.headers['cache-control']!, /no-store/);
      assert.equal(JSON.parse(malformed.text).error.code, 'INVALID_TEMPLATE');
      assert.doesNotMatch(malformed.text + malformedFrame.text, /%zz|email-templates|URIError/);
      f.preview.preview.resolves({ text: 'safe', diagnostics: [] });
      assert.equal(JSON.parse((await render()).text).frameUrl, undefined);
      f.preview.preview.resolves({ html: 'invalid', diagnostics: [{ code: 'INVALID_TEMPLATE' }] });
      const invalid = await render();
      assert.equal(invalid.status, 400);
      assert.equal(JSON.parse(invalid.text).frameUrl, undefined);
      await f.host.close();
      assert.equal((await f.send(url)).status, 404);
    } finally { await other.close(); await f.close(); }
  });
});
