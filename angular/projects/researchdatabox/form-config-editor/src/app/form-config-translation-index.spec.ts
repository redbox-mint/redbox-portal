import { searchTranslations, translationIndex, translationInResource } from './form-config-translation-index';

describe('Form configuration translation search', () => {
  it('ranks original keys and visible text, bounds results, and retains empty and fallback translations', async () => {
    const current = {
      '@dmpt:funding-body': '<strong>Fúnding body</strong>',
      '@empty': '',
      'field.caption': 'Flat spelling',
      field: { caption: 'Nested spelling', ignored: 123 },
      ...Object.fromEntries(
        Array.from({ length: 10_000 }, (_, index) => [`@record-${index}`, `Funding source ${index}`])
      ),
    };
    const i18n = {
      translationResources: () => ({
        scope: 'brand/portal',
        languages: ['fr', 'en'],
        resource: (locale: string) => (locale === 'fr' ? current : { 'fallback-key': 'Funding example' }),
      }),
      loadTranslationResource: async () => {
        throw new Error('Resource already loaded');
      },
    };
    const index = await translationIndex(i18n);
    expect(searchTranslations(index, 'funding body').entries[0].token).toBe('@dmpt:funding-body');
    expect(searchTranslations(index, 'dmpt:funding-body').entries[0].text).toBe('Fúnding body');
    const funding = searchTranslations(index, 'funding');
    expect(funding.count).toBe(10_002);
    expect(funding.entries.length).toBe(20);
    expect(index.byToken.get('@empty')?.text).toBe('');
    expect(index.byToken.get('@fallback-key')?.language).toBe('en');
    expect(index.byToken.get('@field.caption')?.text).toBe('Flat spelling');
    expect(translationInResource(current, '@field.ignored')).toBeUndefined();
    expect(await translationIndex(i18n)).toBe(index);
  });
});
