import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { PathRules } from '../../src/authorization/PathRules';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createHttpPolicies } from '../../src/http/express/policies';
import {
  mountTranslationAdmin, translationAdminErrors, translationAdminParser,
} from '../../src/http/express/translationAdmin';
import { TranslationImportError } from '../../src/translations/I18nEntries';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

import { expect } from 'chai';
import { adminTranslationApiRoutes } from '../../src/api-routes/groups/admin-translation';
import { auth } from '../../src/config/auth.config';

const base = '/default/portal/admin/translation';
const target = '/en/translation';
const preview = target + '/import/preview';
const apply = target + '/import/apply';

async function fixture(entries: any, root = '') {
  const policy = httpPolicyFixture();
  const role = { id: 'admin', brandId: policy.brand.id, name: 'Admin' };
  const actor = { ...policy.actor, roles: [role] };
  policy.authenticate.resolves(actor);
  const rule = { path: base + '(/*)', branding: policy.brand, role, can_read: true, can_update: true };
  const pathRules = new PathRules(async () => [rule]);
  await pathRules.loadRules();
  const session = { branding: 'default', portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 };
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  const router = express.Router();
  router.use(translationAdminParser);
  router.use((req, res, next) => {
    Reflect.set(req, 'session', session);
    if (!req.get('guest')) Reflect.set(req, 'user', actor);
    Reflect.set(req, 'isAuthenticated', () => !!req.user);
    if (req.method === 'POST' && !req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  mountTranslationAdmin(router, { entries, importError: TranslationImportError, adminId: () => 'admin', csrf, pathRules,
    policies: createHttpPolicies({ ...policy.input, pathRules }), policyConfiguration: portalHttpPolicies() });
  router.use(translationAdminErrors);
  const server = express().use(root || '/', router).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const request = async (suffix: string, body?: unknown, headers = {}, prefix = base) => {
    const response = await fetch('http://127.0.0.1:' + address.port + root + prefix + suffix, {
      method: body === undefined ? 'GET' : 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-redbox-api-version': '2.0', ...headers },
    });
    const text = await response.text();
    if (!response.ok) assert.doesNotMatch(text, /private-value|previewToken|[a-f0-9]{64}|stack/);
    if (prefix === base && suffix) assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    return { status: response.status, data: JSON.parse(text), headers: response.headers };
  };
  return { request, actor, brand: policy.brand,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Translation admin endpoints', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  let service: Record<string, sinon.SinonStub>;
  const rename = target + '/display-name';
  beforeEach(async () => {
    service = Object.fromEntries(['updateDisplayName', 'editorEntries', 'languageSummaries', 'revertEntry',
      'previewImport', 'applyImport', 'exportBundle'].map(name => [name, sinon.stub().resolves({})]));
    f = await fixture(service);
  });
  afterEach(async () => { try { await f?.close(); } finally { sinon.restore(); } });
  function called(name: string, ...args: unknown[]) {
    const [brand, ...rest] = service[name].firstCall.args;
    assert.equal(brand.id, f.brand.id);
    assert.equal(brand.name, f.brand.name);
    assert.deepEqual(rest, args);
  }
  it('renames metadata for the route brand without accepting bundle data', async () => {
    const body = { displayName: ' English ' };
    assert.equal((await f.request(rename, body)).status, 200);
    called('updateDisplayName', 'en', 'translation', 'English');
    assert.equal((await f.request(rename, { ...body, data: { label: 'unexpected' } })).status, 400);
    sinon.assert.calledOnce(service.updateDisplayName);
  });
  for (const name of ['', 'x'.repeat(101), '<script>', 'hello\nworld', 1, null]) {
    it(`rejects invalid display name ${JSON.stringify(name)}`, async () => {
      assert.equal((await f.request(rename, { displayName: name })).status, 400);
      sinon.assert.notCalled(service.updateDisplayName);
    });
  }
  it('rejects unsafe locale paths', async () => {
    assert.equal((await f.request('/..%2Fen/translation/display-name', { displayName: 'English' })).status, 400);
    sinon.assert.notCalled(service.updateDisplayName);
  });
  it('returns 404 for a missing brand-scoped bundle', async () => {
    service.updateDisplayName.resolves(null);
    assert.equal((await f.request(rename, { displayName: 'English' })).status, 404);
  });
  it('denies anonymous users and users without this brand Admin role', async () => {
    const body = { displayName: 'English' };
    assert.equal((await f.request(rename, body, { guest: '1' })).status, 403);
    f.actor.roles.length = 0;
    assert.equal((await f.request(rename, body)).status, 403);
    sinon.assert.notCalled(service.updateDisplayName);
  });
  it('loads provenance/counts and reverts only for the route brand', async () => {
    service.editorEntries.resolves([{ key: 'label', value: 'Custom', provenance: 'override' }]);
    service.languageSummaries.resolves([{ code: 'en', translated: 1, total: 2 }]);
    service.revertEntry.resolves({ key: 'label', value: 'Default' });
    assert.equal((await f.request(target + '/editor')).status, 200);
    called('editorEntries', 'en', 'translation');
    assert.equal((await f.request('/languages')).status, 200);
    called('languageSummaries');
    assert.equal((await f.request(target + '/revert', { key: 'label' })).status, 200);
    called('revertEntry', 'en', 'translation', 'label');
    service.revertEntry.resolves(null);
    assert.equal((await f.request(target + '/revert', { key: 'label' })).status, 404);
  });
  it('denies non-Admins on every provenance route', async () => {
    f.actor.roles.length = 0;
    for (const path of [target + '/editor', '/languages', target + '/revert'])
      assert.equal((await f.request(path, path.endsWith('/revert') ? { key: 'label' } : undefined)).status, 403);
  });
  it('keeps preview read-only and requires its token for apply', async () => {
    const json = '{"key":"value"}', previewToken = 'a'.repeat(64);
    service.previewImport.resolves({ previewToken, counts: { added: 1 } });
    assert.equal((await f.request(preview, { json })).data.previewToken, previewToken);
    called('previewImport', 'en', 'translation', json, false);
    sinon.assert.notCalled(service.applyImport);
    assert.equal((await f.request(apply, { json })).status, 400);
    assert.equal((await f.request(apply, { json, previewToken })).status, 200);
    called('applyImport', 'en', 'translation', json, false, previewToken);
  });
  it('returns size/stale errors safely and rejects non-boolean unknown options', async () => {
    assert.equal((await f.request(preview, { json: 'x'.repeat(2 * 1024 * 1024 + 1) })).status, 413);
    assert.equal((await f.request(preview, { json: '{}', keepUnknown: 'true' })).status, 400);
    service.applyImport.rejects(new TranslationImportError('private-value', 409));
    assert.equal((await f.request(apply, { json: '{}', keepUnknown: false, previewToken: 'a'.repeat(64) })).status, 409);
  });
  it('exports JSON with a safe download filename', async () => {
    const data = { label: 'Parent', 'label.help': 'Help' };
    service.exportBundle.resolves(data);
    const response = await f.request(target + '/export');
    called('exportBundle', 'en', 'translation', false);
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="translations-en-translation.json"');
    assert.deepEqual(response.data, data);
  });
  it('denies every import/export action to users without the route brand Admin role', async () => {
    f.actor.roles.length = 0;
    for (const path of [preview, apply, target + '/export'])
      assert.equal((await f.request(path, path.endsWith('/export') ? undefined : {})).status, 403);
  });
  it('registers contract routes with CSRF and brand Admin protection', () => {
    for (const route of adminTranslationApiRoutes) {
      expect(route.csrf).to.equal(true);
      expect(route.extensions?.['x-redbox-roles']).to.deep.equal(['Admin']);
    }
    expect(auth.rules.some(r => r.path === '/:branding/:portal/admin/translation(/*)' && r.role === 'Admin')).to.equal(true);
  });
});
