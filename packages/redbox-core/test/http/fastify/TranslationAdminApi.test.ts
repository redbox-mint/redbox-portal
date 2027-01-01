import assert from 'node:assert/strict';
import { adminTranslationApiRoutes } from '../../../src/api-routes/groups/admin-translation.js';
import { BrandingModel } from '../../../src/model/storage/BrandingModel.js';
import { configurationWriteRoutes } from '../../../src/http/mutationRoutes.js';
import { metadataReadRoutes } from '../../../src/http/referenceRoutes.js';
import { session, wire } from './mutationDifferentialSupport.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';

describe('Translation admin API on the production host', function () {
  this.timeout(120000);
  it('scopes edits and imports to the session administrator’s brand and refreshes runtime translations', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, {
      declarations: [
        ...adminTranslationApiRoutes,
        ...configurationWriteRoutes.filter(route => route.action === 'updateBundleEnabled'),
        ...metadataReadRoutes.filter(route => route.action === 'getLanguages'),
      ],
    });
    try {
      const admin = await session(f);
      const reader = await session(f, 'reader');
      const brand = Object.assign(new BrandingModel(), f.brand);
      const other = Object.assign(new BrandingModel(), f.otherBrand);
      const entries = f.data.reference.entries.get();
      const translation = f.data.reference.translation.get();
      const locale = 'fr';
      const ns = 'translation';
      const root = f.url + '/default/rdmp';
      const base = root + '/admin/translation/fr/translation';
      const get = async (suffix: string, status = 200) => {
        const response = await wire(base + suffix, 'GET', admin);
        assert.equal(response.status, status, suffix + ' ' + response.text.slice(0, 200));
        return JSON.parse(response.text);
      };
      const post = async (suffix: string, body: unknown, status = 200, auth: Record<string, string> = admin) => {
        const response = await wire(
          base + suffix,
          'POST',
          { ...auth, Origin: referenceOrigin, 'Content-Type': 'application/json' },
          typeof body === 'string' ? body : JSON.stringify(body)
        );
        assert.equal(response.status, status, suffix + ' ' + response.text.slice(0, 200));
        return status === 200 ? JSON.parse(response.text) : response.text;
      };
      await entries.setBundle(
        brand,
        locale,
        ns,
        { label: 'Parent', 'label.help': 'Help', empty: '', _meta: { label: { category: 'Fixture' } } },
        'French'
      );
      await entries.setBundle(other, locale, ns, { label: 'Other' }, 'Unchanged');
      const before = await entries.getBundle(brand, locale, ns);
      const previous = await entries.listEntries(brand, locale, ns);
      const rename = { displayName: ' Français ' };
      await post('/display-name', rename, 403, {});
      await post('/display-name', rename, 403, reader);
      await post('/display-name', rename, 403, { Cookie: admin.Cookie });
      await post('/display-name', rename, 403, { ...admin, 'X-CSRF-Token': 'invalid' });
      await post('/display-name', rename, 403, { ...admin, Authorization: 'Bearer pilot-api-token' });
      await post('/display-name', { ...rename, branding: 'other', data: {} }, 400);
      for (const displayName of ['', 'x'.repeat(101), '<script>', 'hello\nworld', 1, null])
        await post('/display-name', { displayName }, 400);
      assert.equal((await wire(root + '/admin/translation/de/translation/editor', 'GET', admin)).status, 404);
      assert.deepEqual(await post('/display-name', rename), { locale, namespace: ns, displayName: 'Français' });
      assert.deepEqual((await entries.getBundle(brand, locale, ns))?.data, before?.data);
      assert.deepEqual(await entries.listEntries(brand, locale, ns), previous);
      for (const url of [base + '/editor', base + '/export', root + '/admin/translation/languages']) {
        assert.equal((await wire(url, 'GET', reader)).status, 403);
      }
      for (const path of ['/revert', '/import/preview', '/import/apply']) {
        await post(path, {}, 403, reader);
        await post(path, {}, 403, { Cookie: admin.Cookie });
      }
      const editor = await get('/editor');
      const row = (key: string) => editor.find((item: { key: string }) => item.key === key);
      assert.equal(row('label').provenance, 'override');
      assert.equal(row('label').category, 'Fixture');
      assert.equal(row('greeting').provenance, 'missing');
      const summary = async () => {
        const response = await wire(root + '/admin/translation/languages', 'GET', admin);
        assert.equal(response.status, 200, response.text);
        return JSON.parse(response.text).find((item: { code: string }) => item.code === locale);
      };
      assert.deepEqual(await summary(), {
        code: locale,
        displayName: 'Français',
        enabled: true,
        translated: 2,
        total: 5,
      });
      const toggle = await wire(
        root + '/app/i18n/bundles/fr/translation/enabled',
        'POST',
        { ...admin, Origin: referenceOrigin, 'Content-Type': 'application/json' },
        JSON.stringify({ enabled: false })
      );
      assert.equal(toggle.status, 200, toggle.text);
      assert.equal((await summary()).enabled, false);
      const languages = await wire(root + '/locales', 'GET', admin);
      assert.equal(languages.status, 200, languages.text);
      assert.deepEqual(
        JSON.parse(languages.text).find((item: { code: string }) => item.code === locale),
        { code: locale, displayName: 'Français', enabled: false }
      );
      await post('/revert', { key: 'unknown' }, 404);
      await post('/revert', { key: 'greeting' });
      assert.equal((await entries.getBundle(brand, locale, ns))?.data.greeting, 'Hello');
      const exported = await wire(base + '/export', 'GET', admin);
      assert.equal(exported.status, 200);
      assert.match(
        String(exported.headers['content-disposition']),
        /attachment; filename="translations-fr-translation.json"/
      );
      assert.equal(exported.headers['x-content-type-options'], 'nosniff');
      assert.deepEqual(JSON.parse(exported.text), {
        label: 'Parent',
        'label.help': 'Help',
        greeting: 'Hello',
        empty: '',
      });
      assert.deepEqual(await get('/export?overridesOnly=true'), { label: 'Parent', 'label.help': 'Help', empty: '' });
      await get('/export?overridesOnly=bad', 400);
      const json = JSON.stringify({ label: 'Changed', 'label.help': 'Help', greeting: 'Bonjour', custom: 'Extra' });
      await post('/import/apply', { json }, 400);
      await post('/import/preview', { json, keepUnknown: 'true' }, 400);
      const preview = await post('/import/preview', { json });
      assert.deepEqual(preview.counts, { unknown: 1, ignored: 1, changed: 2, unchanged: 1, added: 0 });
      assert.equal((await get('/export')).label, 'Parent');
      await post('/import/apply', { json, previewToken: preview.previewToken, keepUnknown: true }, 409);
      const applied = await post('/import/apply', { json, previewToken: preview.previewToken });
      assert.equal(applied.applied, 2);
      assert.equal(applied.failed, 0);
      assert.equal(translation.t('greeting', undefined, locale, brand.name), 'Bonjour');
      assert.deepEqual(await get('/export'), {
        label: 'Changed',
        'label.help': 'Help',
        greeting: 'Bonjour',
        empty: '',
      });
      await post('/import/apply', { json, previewToken: preview.previewToken }, 409);
      const opted = await post('/import/preview', { json, keepUnknown: true });
      await post('/import/apply', { json, keepUnknown: true, previewToken: opted.previewToken });
      assert.equal((await get('/export')).custom, 'Extra');
      await post('/revert', { key: 'greeting' });
      assert.equal(translation.t('greeting', undefined, locale, brand.name), 'Hello');
      assert.equal((await entries.getBundle(other, locale, ns))?.displayName, 'Unchanged');
      assert.deepEqual((await entries.getBundle(other, locale, ns))?.data, { label: 'Other' });
      assert.doesNotMatch(await post('/import/preview', '{invalid-secret', 400), /invalid-secret/);
      for (const json of ['{', '[]', '{"label":1}', '{"label":{}}', '{"__proto__":"bad"}'])
        await post('/import/preview', { json }, 400);
      const large = JSON.stringify({ label: 'a'.repeat(1024 * 1024 + 100) });
      await post('/import/preview', { json: large });
      await post('/import/apply', { json: large, previewToken: '0'.repeat(64) }, 409);
      await post('/display-name', { displayName: large }, 413);
      await post('/import/preview', { json: JSON.stringify({ label: 'é'.repeat(1100000) }) }, 413);
    } finally {
      await f.close();
    }
  });
});
