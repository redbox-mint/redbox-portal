import express from 'express';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';
import { bindHttpPolicies, createHttpPolicies } from '../../src/http/express/policies';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { createHttpCsrf } from '../../src/http/express/csrf';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { of } from 'rxjs';
import { emailAdminErrors, emailAdminParser, emailTemplateRoutes, mountEmailTemplates, emailAdminAccess } from '../../src/http/express/emailTemplates';
import { mapEmailTemplateAdminError } from '../../src/integrations/EmailTemplateAdminError';
import { createEmailPreviewFrames, EMAIL_PREVIEW_CSP } from '../../src/integrations/EmailPreviewFrame';
import { EmailTemplateError, EmailTemplateConflictError } from '../../src/integrations/EmailTemplates';
import { EmailTemplateEditor } from '../../src/integrations/EmailTemplateEditor';
import { emailTemplateAdvice } from '../../src/integrations/EmailTemplateAdvice';
import { emailTemplateContextKind } from '../../src/integrations/EmailTemplateContext';
import { emailContextSchema } from '../../src/integrations/EmailSchema';
import { lintEmailTemplateSchema } from '../../src/integrations/EmailTemplateSchemaLint';
import { Services as Fields } from '../../src/queries/FieldDescriptions';
import { auth } from '../../src/config/auth.config';
import { pageRoutes } from '../../src/http/express/pages';

const actions = [
  'catalogue',
  'schemaTargets',
  'contextSchema',
  'previewFrame',
  'editor',
  'saveDraft',
  'discardDraft',
  'fromDefault',
  'validate',
  'preview',
  'searchRecords',
  'recordContext',
  'publish',
  'reset',
  'history',
  'historyVersion',
  'restore',
  'page',
];

describe('Email template Admin HTTP boundary', () => {
  let service: any;
  let req: any;
  let res: any;
  let config: any;
  let fields: Fields.FieldDescriptions;
  let display: sinon.SinonStub;
  let frames: ReturnType<typeof createEmailPreviewFrames>;
  const load = async () => ({});
  const schema = sinon.stub();
  beforeEach(() => {
    frames = createEmailPreviewFrames();
    schema.reset();
    display = sinon.stub().resolves({ portal: { brandUrl: 'https://portal.example/brand-a/rdmp' } });
    config = { settings: {}, defaults: { subject: 'Notice', format: 'text' }, templates: {} };
    req = {
      sessionID: 'session-a',
      params: { branding: 'brand-a', portal: 'rdmp', templateId: 'notice', oid: 'oid-a', version: '1' },
      query: {},
      body: {
        content: { subject: 'PRIVATE SUBJECT', body: 'PRIVATE BODY', format: 'text' },
        context: '{}',
        expectedDraftRevision: null,
        expectedLiveToken: null,
      },
      isAuthenticated: () => true,
      user: { id: 'editor', username: 'username', name: 'Editor Name', roles: [{ id: 'admin-a' }] },
    };
    res = {
      headersSent: false,
      removeHeader: sinon.stub().returnsThis(),
      type: sinon.stub().returnsThis(),
      send: sinon.stub().callsFake(() => {
        res.headersSent = true;
        return res;
      }),
      set: sinon.stub().returnsThis(),
      status: sinon.stub().returnsThis(),
      json: sinon.stub().callsFake(function (this: any) {
        res.headersSent = true;
        return res;
      }),
    };
    service = {};
    for (const name of [
      'catalogue',
      'getEditorState',
      'saveDraft',
      'discardDraft',
      'startDraftFromDefault',
      'validate',
      'preview',
      'searchPreviewRecords',
      'previewContextFromRecord',
      'publish',
      'resetToDefault',
      'listHistory',
      'getHistoryVersion',
      'restoreToDraft',
    ]) {
      service[name] = sinon.stub().resolves({ ok: true });
    }
    service.validate = sinon.stub().returns([]);
    service.preview.resolves({ subject: 'Rendered', text: 'Body', sanitiserRemovals: [], diagnostics: [] });
    schema.callsFake((request, type, stage, template) => emailContextSchema({
      config, fields: () => fields, integrationConfig: load, email: () => ({ buildPreviewContext: display }),
    }, request.brand, request.portal, request.caller, type, stage, template));
  });
  afterEach(async () => {
    await frames.close();
    sinon.restore();
  });

  function validate(content: any, parsed: any) {
    return new EmailTemplateEditor({
      config, brand: async () => true, repository: () => { throw new Error('Unexpected repository'); }, warn: sinon.spy(),
    }, { integrationConfig: load, cleanupFailed: sinon.spy() }).validate(content, parsed);
  }

  async function invoke(action: string) {
    const policy = httpPolicyFixture();
    const id = req.params.branding === 'brand-a' ? 'a' : 'b';
    policy.getBrand.resolves({ id, name: req.params.branding });
    const actor = { ...req.user, displayName: req.user.name, roles: req.user.roles.map(({ id }: { id: string }) => ({
      id, brandId: id === 'admin-b' ? 'b' : 'a', name: id.startsWith('admin-') ? 'Admin' : id,
    })) };
    policy.authenticate.resolves(req.isAuthenticated() ? actor : false);
    const policies = createHttpPolicies({ ...policy.input, portals: ['rdmp'] });
    const policyConfiguration = portalHttpPolicies();
    const adminId = (brand: string) => 'admin-' + brand;
    const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
    const app = express();
    const writes = sinon.spy();
    app.use((_request, response, next) => {
      const json = response.json.bind(response);
      response.json = value => { writes(value); return json(value); };
      next();
    });
    app.use(emailAdminParser());
    app.use((request, response, next) => {
      response.set('Content-Security-Policy', 'portal');
      Reflect.set(request, 'session', { branding: 'brand-a', passport: { user: actor.id }, authenticationVersion: 6 });
      Reflect.set(request, 'sessionID', req.sessionID);
      Reflect.set(request, 'user', actor);
      Reflect.set(request, 'isAuthenticated', req.isAuthenticated);
      if (!req.withoutToken) request.headers['x-csrf-token'] = csrf.generateToken(request);
      next();
    });
    mountEmailTemplates(app, {
      rootContext: '', adminId, policies, policyConfiguration, csrf, frames, editor: service, preview: service,
      schema: {
        schemaTargets: sinon.stub(), contextSchema: schema,
        validate: (request, template, body) => emailTemplateAdvice(request.brand.id, template, {
          getDefault: sinon.stub().resolves({}), body, validate: service.validate,
          kind: (brand, name) => emailTemplateContextKind(brand, name, load),
          schema: (type, stage, name) => schema(request, type, stage, name),
          lint: (...args) => lintEmailTemplateSchema(config, ...args),
        }),
      },
    });
    if (action === 'page') {
      const page = pageRoutes.find(item => item.controller === 'EmailTemplateAdminController' && item.action === action);
      assert.ok(page);
      const chain = bindHttpPolicies(['brandingandportal', 'browseractor', 'emailtemplateadmin'], {
        ...policies, emailtemplateadmin: emailAdminAccess(adminId),
      });
      app.get(page.path, ...chain, (_request, response) => response.end());
    }
    app.use(emailAdminErrors);
    const route = emailTemplateRoutes.find(item => item.action === action);
    const path = (route?.path ?? '/:branding/:portal/admin/email-templates')
      .replace(/:(\w+)/g, (_match, key) => req.params[key] ?? 'token');
    const call = require('supertest')(app)[route?.method ?? 'get'](path).query(req.query);
    const result = await (route?.method === 'get' || !route ? call : call.send(req.body));
    res.status(result.status);
    if (action === 'previewFrame' && result.status === 200) {
      res.set({ 'Content-Security-Policy': result.headers['content-security-policy'],
        'X-Content-Type-Options': result.headers['x-content-type-options'], 'Referrer-Policy': result.headers['referrer-policy'] });
      res.send(result.text);
    } else {
      assert.equal(writes.callCount, 1, 'Exactly one HTTP JSON response');
      res.json(result.body);
    }
    return result;
  }

  for (const role of ['Researcher', 'Librarians', 'brand-b Admin', 'anonymous']) {
    for (const action of actions) {
      it(`returns 403 for ${role} on ${action}`, async () => {
        req.user.roles = [{ id: role === 'brand-b Admin' ? 'admin-b' : role }];
        if (role === 'anonymous') req.isAuthenticated = () => false;
        await invoke(action);
        assert.equal(res.status.lastCall.args[0], 403);
        assert.equal(res.json.lastCall.args[0].error.code, 'FORBIDDEN');
        for (const method of Object.values(service) as sinon.SinonStub[]) assert.equal(method.callCount, 0);
      });
    }
  }
  for (const action of actions) {
    it(`denies changing the route brand before ${action} reads or writes data`, async () => {
      req.params.branding = 'brand-b';
      await invoke(action);
      assert.equal(res.status.lastCall.args[0], 403);
      for (const method of Object.values(service) as sinon.SinonStub[]) assert.equal(method.callCount, 0);
    });
  }
  it('uses only route brand and authenticated actor, ignoring body/query brand and actor IDs', async () => {
    req.body.brandId = 'b';
    req.body.branding = 'brand-b';
    req.query.brandId = 'b';
    req.body.actor = { id: 'forged', name: 'Forged' };
    await invoke('saveDraft');
    assert.deepEqual(service.saveDraft.firstCall.args, [
      'a',
      'notice',
      req.body.content,
      null,
      { id: 'editor', name: 'Editor Name' },
    ]);
    assert.equal(res.status.lastCall.args[0], 200);
    assert.equal(res.json.callCount, 1);
  });
  it('returns raw JSON errors with safe diagnostics and no stack, cause, subject, body or parser excerpt', async () => {
    service.getEditorState.rejects(new Error('PRIVATE SUBJECT PRIVATE BODY'));
    await invoke('editor');
    assert.equal(res.status.lastCall.args[0], 500);
    assert.deepEqual(res.json.lastCall.args[0], {
      error: { code: 'PERSISTENCE', message: 'Email template storage is unavailable.' },
      diagnostics: [],
    });
    assert.equal(res.json.callCount, 1);
  });
  it('maps validation and render diagnostics to 400 without sending a second response', async () => {
    const diagnostics = [{ code: 'RENDER_FAILED', field: 'body', reason: 'RENDER_FAILED', line: 1, column: 1 }];
    service.preview.resolves({ subject: '', diagnostics });
    await invoke('preview');
    assert.equal(res.status.lastCall.args[0], 400);
    assert.deepEqual(res.json.lastCall.args[0].diagnostics, diagnostics);
    assert.equal(res.json.callCount, 1);
  });
  function integrationSetup() {
    config = { settings: {}, defaults: { subject: '{{title}}', format: 'text' },
      templates: { integrationFailure: { subject: '{{title}}', template: 'integrationFailure' } } } as any;
    req.params.templateId = 'integrationFailure';
    service.validate.callsFake(validate);
    req.body.content = { subject: '{{title}}', body: '{{summary}} {{recordUrl}}', format: 'text' };
  }
  it('serves the integration schema by template ID without record type or stage', async () => {
    integrationSetup();
    req.query.templateId = 'integrationFailure';
    await invoke('contextSchema');
    assert.equal(res.status.lastCall.args[0], 200);
    const response = res.json.lastCall.args[0];
    assert.equal(response.precision, 'integration');
    assert.equal(response.contextKind, 'integration');
    assert.ok(response.schema.required.includes('summary'));
    assert.equal(response.schema.properties.record, undefined);
    sinon.assert.calledWith(display, 'integrationFailure', {}, 'a');
  });
  it('lints integration templates without a record selector and returns schema suggestions for root typos', async () => {
    integrationSetup();
    await invoke('validate');
    assert.equal(res.status.lastCall.args[0], 200);
    assert.deepEqual(res.json.lastCall.args[0].diagnostics.map((item: any) => item.code), ['OPTIONAL_UNGUARDED']);
    req.body.content.body = '{{summray}}';
    res.headersSent = false;
    await invoke('validate');
    assert.equal(res.status.lastCall.args[0], 400);
    const diagnostic = res.json.lastCall.args[0].diagnostics[0];
    assert.equal(diagnostic.code, 'UNKNOWN_FIELD');
    assert.equal(diagnostic.severity, 'error');
    assert.equal(diagnostic.suggestion, 'summary');
  });
  it('returns warnings with HTTP 200 and never treats them as blocking errors', async () => {
    service.validate.returns([
      { code: 'PRINTS_OBJECT', severity: 'warning', field: 'body', reason: 'PRINTS_OBJECT', line: 1, column: 3 },
    ]);
    await invoke('validate');
    assert.equal(res.status.lastCall.args[0], 200);
  });
  for (const denial of ['workflow', 'resolver']) {
    it(`keeps structural validation available after ${denial} access is denied for selected guidance`, async () => {
      config = {
        settings: {},
        defaults: { subject: 'Notice', format: 'text' },
        templates: { notice: { subject: 'Notice', template: 'notice' } },
      } as any;
      const type = { id: 'rdmp-a', name: 'rdmp', branding: 'a' };
      const access = sinon.stub().resolves(true);
      const describe = sinon.stub().resolves({
        kind: 'resolved', completeness: 'complete',
        document: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
      });
      const form = sinon.stub().rejects(new Error('Denied guidance must not read forms'));
      fields = new Fields.FieldDescriptions({
        config: { recordSchema: { enabled: true } }, records: { hasCreateAccess: access },
        types: { get: sinon.stub().returns(of(type)), getAll: sinon.stub().returns(of([type])) },
        workflows: { getAllForRecordTypeIncludingHidden: sinon.stub().returns(
          of([{ name: 'draft', starting: true, config: { form: 'rdmp-draft' } }])) },
        schema: { describeStage: describe }, forms: { getForm: form, buildClientFormConfig: sinon.stub() },
      });
      service.validate.callsFake(validate);
      req.query = { recordType: 'rdmp', stage: 'draft' };
      await invoke('contextSchema');
      assert.equal(res.status.lastCall.args[0], 200);
      assert.equal(res.json.lastCall.args[0].precision, 'record-schema');

      if (denial === 'workflow') access.resolves(false);
      else describe.resolves({ kind: 'unavailable', code: 'forbidden' });
      res.headersSent = false;
      await invoke('contextSchema');
      assert.equal(res.status.lastCall.args[0], 403);
      assert.equal(res.json.lastCall.args[0].error.code, 'FORBIDDEN');

      Object.assign(req.body, req.query);
      req.body.content = { subject: 'Notice', body: '{{#if record.metadata.title}}', format: 'text' };
      res.headersSent = false;
      await invoke('validate');
      assert.equal(res.status.lastCall.args[0], 400);
      assert.ok(res.json.lastCall.args[0].diagnostics.some((item: any) => item.reason === 'UNCLOSED_BLOCK'));

      req.body.content.body = '{{record.metadata.title}}';
      delete req.body.recordType;
      delete req.body.stage;
      res.headersSent = false;
      await invoke('validate');
      assert.equal(res.status.lastCall.args[0], 200);
      assert.deepEqual(res.json.lastCall.args[0], { diagnostics: [] });
      Object.assign(req.body, req.query);
      res.headersSent = false;
      await invoke('validate');
      assert.equal(res.status.lastCall.args[0], 200);
      assert.deepEqual(res.json.lastCall.args[0], { diagnostics: [] });
      sinon.assert.notCalled(form);
    });
  }
  for (const severity of ['error', undefined]) {
    it(`skips schema retrieval and lint after blocking validation (severity ${severity})`, async () => {
      const diagnostics = [
        { code: 'INVALID_TEMPLATE', ...(severity === undefined ? {} : { severity }), field: 'body', reason: 'INVALID_SYNTAX', line: 1, column: 1 },
      ];
      service.validate.returns(diagnostics);
      req.body.recordType = 'rdmp';
      schema.rejects(new Error('Schema must not be read'));
      await invoke('validate');
      assert.equal(res.status.lastCall.args[0], 400);
      assert.deepEqual(res.json.lastCall.args[0].diagnostics, diagnostics);
      sinon.assert.notCalled(schema);
    });
  }
  it('ET-07 serves only the sanitized preview result with a dedicated CSP and security headers', async () => {
    service.preview.resolves({
      subject: 'Rendered',
      html: '<p style="color:red">Safe</p>',
      sanitiserRemovals: [],
      diagnostics: [],
    });
    await invoke('preview');
    const url = res.json.lastCall.args[0].frameUrl;
    assert.match(url, /^\/brand-a\/rdmp\/app\/email-templates\/preview-frame\/[\w-]{43}$/);
    req.params.token = url.split('/').pop();
    req.query.html = '<script>UNTRUSTED QUERY</script>';
    res.headersSent = false;
    await invoke('previewFrame');
    assert.equal(res.status.lastCall.args[0], 200);
    assert.ok(res.send.lastCall.args[0].includes('style="color:red"'));
    assert.ok(!res.send.lastCall.args[0].includes('UNTRUSTED'));
    const headers = res.set
      .getCalls()
      .map((call: any) => call.args[0])
      .find((headers: any) => headers['Content-Security-Policy']);
    assert.equal(headers['Content-Security-Policy'], EMAIL_PREVIEW_CSP);
    assert.equal(headers['Referrer-Policy'], 'no-referrer');
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
    req.sessionID = 'another-session';
    res.headersSent = false;
    await invoke('previewFrame');
    assert.equal(res.status.lastCall.args[0], 404);
  });
  it('does not layer the portal CSP onto the frame route', async () => {
    req.params.token = 'a'.repeat(43);
    const result = await invoke('previewFrame');
    assert.equal(result.headers['content-security-policy'], EMAIL_PREVIEW_CSP);
    assert.equal(result.status, 404);
  });
  it('includes only current counters and actors in a 409 payload', () => {
    const current = {
      live: null,
      draft: { draftRevision: 9, updatedBy: 'editor', updatedByName: 'Editor', updatedAt: '2026-10-01' },
      latestVersion: 3,
      lastChange: null,
    };
    const result = mapEmailTemplateAdminError(new EmailTemplateConflictError('a', 'notice', current));
    assert.equal(result.status, 409);
    assert.deepEqual(result.body.current, current);
  });
  for (const [code, status] of Object.entries({
    UNKNOWN_BRAND: 403,
    FORBIDDEN: 403,
    UNKNOWN_TEMPLATE: 404,
    UNKNOWN_VERSION: 404,
    MISSING_DEFAULT: 404,
    INVALID_TEMPLATE: 400,
    INVALID_CONTEXT: 400,
    RENDER_FAILED: 400,
    INCOMPLETE_TRANSITION: 400,
    LENGTH_LIMIT: 413,
    PERSISTENCE: 500,
    SANITISATION_FAILED: 500,
  })) {
    it(`maps ${code} to ${status}`, () => {
      const mapped = mapEmailTemplateAdminError(new EmailTemplateError(code as any, 'PRIVATE', new Error('PRIVATE')));
      assert.equal(mapped.status, status);
      assert.ok(!JSON.stringify(mapped).includes('PRIVATE'));
    });
  }
  it('declares every endpoint with default CSRF, Admin rules on both prefixes, and no blueprint routes', async () => {
    const pages = pageRoutes.filter(item => item.path.endsWith('/admin/email-templates'));
    assert.equal(emailTemplateRoutes.length + pages.length, 18);
    assert.equal(new Set(emailTemplateRoutes.map(route => route.method + route.path)).size, 17);
    assert.equal(pages.length, 1);
    req.withoutToken = true;
    for (const route of emailTemplateRoutes.filter(item => item.method !== 'get')) {
      const result = await invoke(route.action);
      assert.equal(result.status, 403, route.path);
    }
    for (const method of Object.values(service) as sinon.SinonStub[]) sinon.assert.notCalled(method);
    assert.ok(
      auth.rules.some(rule => rule.path === '/:branding/:portal/app/email-templates(/*)' && rule.role === 'Admin')
    );
    assert.ok(
      auth.rules.some(rule => rule.path === '/:branding/:portal/admin/email-templates' && rule.role === 'Admin')
    );
    assert.ok(emailTemplateRoutes.every(route => route.path.startsWith('/:branding/:portal/app/email-templates/')));
  });
});

describe('Email template Admin request parser limits', () => {
  it('caps streamed JSON request bytes and removes parser excerpts from malformed-body errors', async () => {
    const supertest = require('supertest');
    const app = express();
    app.use(emailAdminParser());
    app.use(emailAdminErrors);
    app.post('/a/rdmp/app/email-templates/templates/notice/preview', (_req: any, res: any) =>
        res.json({ parsed: true })
      );
      const url = '/a/rdmp/app/email-templates/templates/notice/preview';
      const malformed = await supertest(app)
        .post(url)
        .set('Content-Type', 'application/json')
        .send('{"PRIVATE BODY": broken}');
      assert.equal(malformed.status, 400);
      assert.ok(!JSON.stringify(malformed.body).includes('PRIVATE'));
      const oversized = await supertest(app)
        .post(url)
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ context: 'x'.repeat(8 * 1024 * 1024) }));
      assert.equal(oversized.status, 413);
      assert.equal(oversized.body.error.code, 'LENGTH_LIMIT');
  });
});
