import assert from 'node:assert/strict';
import sinon from 'sinon';
import { i18n } from '../../src/config/i18n.config';
import { preparePage } from '../../src/http/express/pages';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { Services } from '../../src/translations/Translation';
import { httpPagesFixture } from '../helpers/httpPagesFixture';
import { bindHttpPolicies } from '../../src/http/express/policies';
import { httpAction } from '../../src/http/express/middleware';
import { pageInputFixture } from '../helpers/pageInputFixture';
import { createSinonStubLogger } from '../logger.test';

class TestTranslation extends Services.Translation {
  public override getI18nextForBranding(brand: BrandingModel) {
    return super.getI18nextForBranding(brand);
  }
}

function fixture() {
  const sandbox = sinon.createSandbox();
  const primary = Object.assign(new BrandingModel(), { id: 'brand-1', name: 'default' });
  const other = Object.assign(new BrandingModel(), { id: 'brand-2', name: 'new' });
  const brands = [primary, other];
  const getBrandById = sandbox.spy((id: string) => brands.find(b => b.id === id) ?? null);
  const bundles = {
    listForBrand: sandbox.stub().resolves([]),
    findForLocale: sandbox.stub().callsFake(async (id: string, locale: string) => ({
      data: { greeting: id + '/' + locale, countLabel: '{{count}} items' },
    })),
    findByUid: sandbox.stub().resolves(null),
    findById: sandbox.stub(), createBundle: sandbox.stub(), reviseBundle: sandbox.stub(),
    setDisplayName: sandbox.stub(), setEnabled: sandbox.stub(),
  };
  const config = { i18n: { next: { init: {
    fallbackLng: ['en'], supportedLngs: ['en', 'de', 'fr'], ns: ['translation'], defaultNS: 'translation',
    detection: structuredClone(i18n.next.init.detection),
  } } } };
  const service = new TestTranslation({
    repository: { bundles }, log: createSinonStubLogger(sandbox), config, getBrandById,
    getBrand: name => {
      const brand = brands.find(b => b.name === name);
      if (!brand) throw new Error('Unknown brand name');
      return brand;
    },
    availableBrands: () => brands.map(b => b.name),
  });

  async function request(query?: string, saved?: string) {
    const page = await pageInputFixture();
    const cookie = sandbox.stub().returnsThis();
    Object.assign(page.res, { cookie });
    if (query) Object.assign(page.req.query, { lng: query });
    if (saved) Reflect.set(page.req.session, 'langCode', saved);
    const { locals } = await preparePage(page.req, page.res, {
      ...page.input, templateConfig: config,
      languages: async () => (await service.getAvailableLanguagesForBranding(primary))
        .map(code => ({ code, displayName: code })),
      translate: (brand, language, key, values) => service.t(key, values, language, brand),
    });
    return { page, locals, cookie };
  }

  return { sandbox, primary, other, service, bundles, getBrandById, request };
}

describe('Owned translations and Express request language', () => {
  let f: ReturnType<typeof fixture>;

  beforeEach(() => { f = fixture(); });
  afterEach(async () => {
    try { await f.service.close(); } finally { f.sandbox.restore(); }
  });

  it('initializes an uncached brand and reuses its initialized instance', async () => {
    const instance = await f.service.getI18nextForBranding(f.other);
    assert.equal(instance.isInitialized, true);
    assert.equal(instance.getFixedT('de')('greeting'), 'brand-2/de');
    assert.equal(await f.service.getI18nextForBranding(f.other), instance);
  });

  it('returns the key before the brand is initialized', () => {
    assert.equal(f.service.t('test-key', undefined, 'en', 'default'), 'test-key');
  });

  it('delegates interpolation once with the original context and language', async () => {
    await f.service.bootstrap();
    const translate = f.sandbox.spy(f.service, 't');
    const context = { count: 1 };
    assert.equal(f.service.tInter('countLabel', context, 'en'), '1 items');
    sinon.assert.calledOnceWithExactly(translate, 'countLabel', context, 'en');
  });

  it('clears one brand without replacing the other instance', async () => {
    const first = await f.service.getI18nextForBranding(f.primary);
    const second = await f.service.getI18nextForBranding(f.other);
    await f.service.clearInstances(f.primary.id);
    assert.equal(f.service.t('greeting'), 'greeting');
    assert.equal(await f.service.getI18nextForBranding(f.other), second);
    assert.notEqual(await f.service.getI18nextForBranding(f.primary), first);
  });

  it('clears all cached brands when no ID is supplied', async () => {
    await f.service.bootstrap();
    await f.service.clearInstances();
    for (const brand of [f.primary, f.other]) {
      assert.equal(f.service.t('greeting', undefined, 'en', brand.name), 'greeting');
    }
  });

  it('keeps configured language order without a brand', async () => {
    assert.deepEqual(await f.service.getAvailableLanguagesForBranding(null), ['en', 'de', 'fr']);
    sinon.assert.notCalled(f.bundles.listForBrand);
  });

  it('adds database locales to the configured languages for this brand', async () => {
    f.bundles.listForBrand.resolves([{ locale: 'en' }, { locale: 'de' }, { locale: 'es' }]);
    assert.deepEqual(await f.service.getAvailableLanguagesForBranding(f.primary), ['de', 'en', 'es', 'fr']);
    sinon.assert.calledOnceWithExactly(f.bundles.listForBrand, f.primary.id, true);
  });

  it('sorts and deduplicates the available languages', async () => {
    f.bundles.listForBrand.resolves([{ locale: 'fr' }, { locale: 'de' }, { locale: 'en' }]);
    assert.deepEqual(await f.service.getAvailableLanguagesForBranding(f.primary), ['de', 'en', 'fr']);
  });

  it('retains configured languages on a failed database scan', async () => {
    f.bundles.listForBrand.rejects(new Error('DB error'));
    assert.deepEqual(await f.service.getAvailableLanguagesForBranding(f.primary), ['de', 'en', 'fr']);
  });

  it('passes the selected language through the session, page and client configuration', async () => {
    await f.service.bootstrap();
    const { page, locals, cookie } = await f.request('fr', 'de');
    sinon.assert.calledOnceWithExactly(cookie, 'lng', 'fr');
    sinon.assert.calledOnce(page.next);
    assert.equal(Reflect.get(page.req.session, 'langCode'), 'fr');
    assert.equal(locals.lang, 'fr');
    assert.equal(locals.TranslationService.t('greeting'), 'brand-1/fr');
    const client = locals.pageClientConfiguration;
    assert.equal(client.lang, 'fr');
    assert.equal(i18n.next.init.detection.lookupCookie, 'lng');
    assert.deepEqual(i18n.next.init.detection.caches, ['cookie']);
    assert.deepEqual(Reflect.get(client.i18NextOpts, 'detection'), i18n.next.init.detection);
  });

  it('uses the saved language without changing the owner or another request', async () => {
    await f.service.bootstrap();
    const { t, tInter } = f.service;
    const first = await f.request(undefined, 'de');
    const second = await f.request('fr');
    assert.notEqual(first.locals.TranslationService, f.service);
    assert.notEqual(first.locals.TranslationService, second.locals.TranslationService);
    sinon.assert.calledOnceWithExactly(first.cookie, 'lng', 'de');
    sinon.assert.calledOnceWithExactly(second.cookie, 'lng', 'fr');
    assert.equal(f.service.t, t);
    assert.equal(f.service.tInter, tInter);
    assert.equal(Reflect.get(first.page.req.session, 'langCode'), 'de');
    assert.equal(first.locals.TranslationService.tInter('greeting'), 'brand-1/de');
    assert.equal(second.locals.TranslationService.t('greeting'), 'brand-1/fr');
  });

  it('falls back to English for an unsupported language', async () => {
    await f.service.bootstrap();
    const { page, locals, cookie } = await f.request('xx');
    sinon.assert.calledOnceWithExactly(cookie, 'lng', 'en');
    assert.equal(Reflect.get(page.req.session, 'langCode'), 'en');
    assert.equal(locals.lang, 'en');
    assert.equal(locals.TranslationService.t('greeting'), 'brand-1/en');
  });

  it('appends the resolved language cookie independently on concurrent page responses', async () => {
    const http = await httpPagesFixture((pages, router) => {
      router.get(
        '/:branding/:portal/__language',
        ...bindHttpPolicies(['brandingandportal', 'browseractor', 'checkauth'], pages.policies),
        httpAction(async (req, res) => {
          res.cookie('existing', 'keep', { httpOnly: true });
          const { locals } = await preparePage(req, res, pages);
          res.json({ page: locals.lang, session: Reflect.get(req.session, 'langCode') });
        })
      );
    });
    try {
      const responses = await Promise.all(['de', 'unsupported', 'de&lng=en'].map(query =>
        http.request('/default/portal/__language?lng=' + query)
      ));
      for (const [index, response] of responses.entries()) {
        const expected = index === 0 ? 'de' : 'en';
        assert.equal(response.status, 200);
        assert.deepEqual(response.body, { page: expected, session: expected });
        assert.deepEqual(response.headers.getSetCookie(), [
          'existing=keep; Path=/; HttpOnly',
          'lng=' + expected + '; Path=/',
        ]);
      }
    } finally {
      await http.close();
    }
  });

  it('rebuilds exactly the selected brand by ID, independently of name lookup', async () => {
    await f.service.bootstrap();
    const clear = f.sandbox.spy(f.service, 'clearInstances');
    const rebuild = f.sandbox.spy(f.service, 'getI18nextForBranding');
    await f.service.reloadResources(f.primary.id);
    sinon.assert.calledOnceWithExactly(clear, f.primary.id);
    sinon.assert.calledOnceWithExactly(f.getBrandById, f.primary.id);
    sinon.assert.calledOnceWithExactly(rebuild, f.primary);
    assert.equal(f.service.t('greeting'), 'brand-1/en');
  });

  it('clears and reloads every cached brand when no ID is supplied', async () => {
    await f.service.bootstrap();
    const clear = f.sandbox.spy(f.service, 'clearInstances');
    await f.service.reloadResources();
    sinon.assert.calledTwice(clear);
    assert.deepEqual(clear.args, [[f.primary.id], [f.other.id]]);
    assert.equal(f.service.t('greeting'), 'brand-1/en');
    assert.equal(f.service.t('greeting', undefined, 'en', 'new'), 'brand-2/en');
  });
});
