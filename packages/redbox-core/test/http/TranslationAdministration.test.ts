import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import * as sinon from 'sinon';
import { portalHttpPolicies } from '../../src/application/portal/httpPolicies';
import { PathRules } from '../../src/authorization/PathRules';
import { createHttpCsrf } from '../../src/http/express/csrf';
import { createHttpPolicies } from '../../src/http/express/policies';
import {
  mountTranslationAdmin, translationAdminErrors, translationAdminParser, translationAdminRequest, translationAdminRoutes,
} from '../../src/http/express/translationAdmin';
import { I18nEntries, TranslationImportError, type TranslationEntriesInput } from '../../src/translations/I18nEntries';
import { httpPolicyFixture } from '../helpers/httpPolicyFixture';

const base = '/default/portal/admin/translation';
const target = '/fr/translation';
const preview = target + '/import/preview';
const apply = target + '/import/apply';

async function fixture(root: string) {
  const policy = httpPolicyFixture();
  const role = { id: 'admin', brandId: policy.brand.id, name: 'Admin' };
  const actor = { ...policy.actor, roles: [role] };
  policy.authenticate.resolves(actor);
  const rule = { path: base + '(/*)', branding: policy.brand, role, can_read: true, can_update: true };
  const pathRules = new PathRules(async () => [rule]);
  await pathRules.loadRules();
  const session = { branding: 'default', portal: 'portal', passport: { user: actor.id }, authenticationVersion: 6 };
  const bundle = { id: 'bundle', locale: 'fr', namespace: 'translation', displayName: 'Français',
    data: { title: 'Bonjour', empty: '', custom: 'A', 'custom.child': 'B', html: 'Before', _meta: { html: { contentFormat: 'html' } } } };
  const bundles = {
    findByUid: sinon.stub().callsFake(async (uid: string) => uid === 'brand-1:fr:translation' ? structuredClone(bundle) : null),
    listForBrand: sinon.stub().resolves([bundle]),
    setDisplayName: sinon.stub().callsFake(async (_id, locale, namespace, displayName) => ({ locale, namespace, displayName })),
    reviseBundle: sinon.stub().callsFake(async (_id, changes) => Object.assign(bundle, changes)),
  };
  const translations = { findByUid: sinon.stub().resolves(null), listForLocale: sinon.stub().resolves([]),
    createEntry: sinon.stub().callsFake(async entry => ({ ...entry, id: 'entry' })), reviseEntry: sinon.spy() };
  const reloadResources = sinon.stub().resolves();
  const log = { warn: sinon.spy(), error: sinon.spy(), debug: sinon.spy(), info: sinon.spy() };
  const entries = new I18nEntries({ repository: { bundles, translations }, reloadResources, log,
    supportedLanguages: ['fr'] } as unknown as TranslationEntriesInput);
  const defaults = sinon.stub(entries, 'defaultValues').resolves({ title: 'Bonjour', empty: 'Empty', missing: 'Absent', html: 'Original' });
  sinon.stub(entries, 'loadLanguageNames').resolves({});
  sinon.stub(entries, 'loadCentralizedMeta').resolves({});
  const csrf = createHttpCsrf({ origins: ['https://portal.example'] });
  const router = express.Router();
  const ordinary = sinon.spy();
  router.use(translationAdminParser);
  router.use((req, res, next) => {
    if (!translationAdminRequest(req)) ordinary(req.path);
    Reflect.set(req, 'session', session);
    if (!req.get('guest')) Reflect.set(req, 'user', actor);
    Reflect.set(req, 'isAuthenticated', () => !!req.user);
    if (req.method === 'POST' && !req.get('skip-token')) req.headers['x-csrf-token'] = csrf.generateToken(req);
    next();
  });
  mountTranslationAdmin(router, { entries, importError: TranslationImportError, adminId: () => 'admin', csrf, pathRules,
    policies: createHttpPolicies({ ...policy.input, pathRules }), policyConfiguration: portalHttpPolicies() });
  router.get([base, '/default/portal/locales', '/default/portal/app/i18n/entries'], (_req, res) => { res.json({ existing: true }); });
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
  const noWrites = () => {
    for (const spy of [bundles.setDisplayName, bundles.reviseBundle, translations.createEntry, translations.reviseEntry, reloadResources])
      sinon.assert.notCalled(spy);
  };
  return { request, noWrites, actor, role, rule, session, pathRules, bundles, bundle, translations, reloadResources, defaults, ordinary, log,
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

describe('Mounted translation administration', () => {
  for (const root of ['', '/context']) {
    describe('under ' + (root || '/'), () => {
      let f: Awaited<ReturnType<typeof fixture>>;
      beforeEach(async () => { f = await fixture(root); });
      afterEach(async () => { await f.close(); });

      it('keeps direct token-free reads and the existing page and clients separate', async () => {
        assert.equal(translationAdminRoutes.length, 7);
        assert(translationAdminRoutes.every(route => route.csrf));
        const languages = await f.request('/languages');
        assert.deepEqual(languages.data, [{ code: 'fr', displayName: 'Français', enabled: true, translated: 4, total: 6 }]);
        const editor = await f.request(target + '/editor');
        assert(Array.isArray(editor.data));
        assert.deepEqual(editor.data.map(row => [row.key, row.provenance]), [
          ['custom', 'override'], ['custom.child', 'override'], ['empty', 'missing'], ['html', 'override'],
          ['missing', 'missing'], ['title', 'default'],
        ]);
        const file = await f.request(target + '/export');
        assert.equal(file.headers.get('content-disposition'), 'attachment; filename="translations-fr-translation.json"');
        assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
        assert.deepEqual(file.data, { custom: 'A', 'custom.child': 'B', title: 'Bonjour', empty: '', html: 'Before' });
        assert.deepEqual((await f.request(target + '/export?overridesOnly=true')).data,
          { custom: 'A', 'custom.child': 'B', html: 'Before' });
        assert.equal((await f.request(target + '/export?overridesOnly=1')).status, 400);
        assert.equal((await f.request('/de/translation/editor')).status, 404);
        sinon.assert.notCalled(f.ordinary);
        for (const path of [base, '/default/portal/locales', '/default/portal/app/i18n/entries'])
          assert.deepEqual((await f.request('', undefined, {}, path)).data, { existing: true });
        sinon.assert.calledThrice(f.ordinary);
        f.noWrites();
      });

      it('requires the scoped browser Admin and configured access before any service call', async () => {
        for (const headers of [{ guest: '1' }, { authorization: 'Bearer synthetic' }, { guest: '1', authorization: 'Bearer synthetic' }])
          assert.equal((await f.request('/languages', undefined, headers)).status, 403);
        f.session.passport.user = 'other';
        assert.equal((await f.request('/languages')).status, 403);
        f.session.passport.user = f.actor.id;
        f.session.portal = 'other';
        assert.equal((await f.request('/languages')).status, 403);
        f.session.portal = 'portal';
        f.role.brandId = 'foreign';
        assert.equal((await f.request('/languages')).status, 403);
        f.role.brandId = 'brand-1';
        f.role.id = 'librarian';
        assert.equal((await f.request('/languages')).status, 403);
        f.role.id = 'admin';
        for (const path of [preview, apply, target + '/display-name', target + '/revert']) {
          assert.equal((await f.request(path, {}, { 'skip-token': '1' })).status, 403);
          assert.equal((await f.request(path, {}, { origin: 'https://other.example' })).status, 403);
        }
        f.rule.can_update = false;
        await f.pathRules.loadRules();
        assert.equal((await f.request(preview, { json: '{}' })).status, 403);
        f.rule.path = '/unrelated';
        await f.pathRules.loadRules();
        assert.equal((await f.request('/languages')).status, 403);
        sinon.assert.notCalled(f.bundles.listForBrand);
        sinon.assert.notCalled(f.bundles.findByUid);
        f.noWrites();
      });

      it('trims metadata without synchronization and reverts only known defaults', async () => {
        const rename = await f.request(target + '/display-name', { displayName: '  Français  ' });
        assert.deepEqual(rename.data, { locale: 'fr', namespace: 'translation', displayName: 'Français' });
        sinon.assert.calledOnceWithExactly(f.bundles.setDisplayName, 'brand-1', 'fr', 'translation', 'Français');
        sinon.assert.notCalled(f.bundles.findByUid);
        sinon.assert.notCalled(f.translations.listForLocale);
        sinon.assert.notCalled(f.reloadResources);
        assert.equal((await f.request(target + '/revert', { key: 'custom' })).status, 404);
        assert.equal((await f.request(target + '/revert', { key: 'empty' })).data.value, 'Empty');
        sinon.assert.calledOnce(f.bundles.reviseBundle);
        sinon.assert.calledOnceWithExactly(f.reloadResources, 'brand-1');
      });

      it('rejects raw unknown fields, unsafe segments and malformed or oversized input', async () => {
        for (const body of ['{"json":', { json: 'xx' }, { json: '{}', keepUnknown: 'false' }, { json: '{}', extra: true },
          { json: '{"__proto__":"private-value"}' }, { json: '{"x._meta":"x"}' }, { json: '{"constructor":"x"}' },
          { json: '{"nested":{}}' }, { json: JSON.stringify(Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [i, 'x']))) }])
          assert.equal((await f.request(preview, body)).status, 400);
        assert.equal((await f.request(apply, { json: '{}', previewToken: 'invalid' })).status, 400);
        assert.equal((await f.request('/fr%2Fbad/translation/editor')).status, 400);
        assert.equal((await f.request(target + '/revert', { key: 'bad.prototype' })).status, 400);
        assert.equal((await f.request(target + '/display-name', { displayName: 'OK', branding: 'other' })).status, 400);
        assert.equal((await f.request(target + '/display-name', { displayName: 'x'.repeat(1100000) })).status, 413);
        for (const json of ['é'.repeat(1048577), 'x'.repeat(2097153), 'x'.repeat(5242881)])
          assert.equal((await f.request(preview, { json })).status, 413);
        sinon.assert.notCalled(f.bundles.findByUid);
        f.noWrites();
      });

      it('allows escaped imports beyond the ordinary limit and bounds the sample', async () => {
        const json = JSON.stringify({ ...Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['a' + i, 'x'])),
          z: '"'.repeat(400000) });
        assert(Buffer.byteLength(JSON.stringify({ json })) > 1024 * 1024);
        const plan = await f.request(preview, { json });
        assert.equal(plan.data.sample.length, 20);
        assert.equal(plan.data.counts.ignored, 22);
        f.noWrites();
        const result = await f.request(apply, { json, previewToken: plan.data.previewToken });
        assert.equal(result.data.applied, 0);
        assert.equal(result.data.results.length, 22);
        sinon.assert.notCalled(f.translations.createEntry);
      });

      it('binds reviewed content, defaults and unknown-key choice before sanitized partial writes', async () => {
        const json = JSON.stringify({ html: '<b>Good</b><script>private-value</script>', title: 'Bonjour', custom: 'New', unknown: 'Opt in' });
        const plan = await f.request(preview, { json });
        const { previewToken } = plan.data;
        assert.match(previewToken, /^[a-f0-9]{64}$/);
        assert.equal(plan.data.counts.ignored, 1);
        assert.doesNotMatch(JSON.stringify(plan.data.sample), /private-value|script/);
        assert.equal((await f.request(apply, { json, previewToken, keepUnknown: true })).status, 409);
        f.bundle.data.title = 'Changed';
        assert.equal((await f.request(apply, { json, previewToken })).status, 409);
        f.bundle.data.title = 'Bonjour';
        f.defaults.resolves({ title: 'Changed default' });
        assert.equal((await f.request(apply, { json, previewToken })).status, 409);
        f.noWrites();
        const fresh = await f.request(preview, { json, keepUnknown: true });
        f.bundles.reviseBundle.onFirstCall().rejects(new Error('private-value'));
        const result = await f.request(apply, { json, keepUnknown: true, previewToken: fresh.data.previewToken });
        assert.deepEqual(result.data.results.map((item: { status: string }) => item.status), ['failed', 'applied', 'unchanged', 'applied']);
        assert.equal(result.data.applied, 2);
        assert.equal(result.data.failed, 1);
        assert.doesNotMatch(JSON.stringify(result.data), /private-value/);
        assert.match(f.bundle.data.html, /Good/);
        assert.doesNotMatch(f.bundle.data.html, /script|private-value/);
        sinon.assert.calledOnceWithExactly(f.reloadResources, 'brand-1');
        sinon.assert.notCalled(f.log.warn);
      });

      it('maps typed failures and hides unexpected repository errors', async () => {
        assert.equal((await f.request('/de/translation/import/preview', { json: '{}' })).status, 404);
        f.bundles.findByUid.rejects(Object.assign(new Error('private-value'), { status: 409 }));
        assert.equal((await f.request(preview, { json: '{}' })).status, 500);
        assert.equal((await f.request(target + '/editor')).status, 500);
        sinon.assert.notCalled(f.log.error);
        sinon.assert.notCalled(f.ordinary);
        f.noWrites();
      });
    });
  }
});
