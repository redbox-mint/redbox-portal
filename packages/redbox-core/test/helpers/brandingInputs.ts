import { Services as Logos } from '../../src/branding/BrandingLogo';
import { Services as Brands } from '../../src/branding/Branding';
import { getBrandingPositiveInt } from '../../src/config/branding.config';
import { brandingFixtures } from './serviceRepositories';
import { getCacheEntryRepository } from '../../src/persistence/cache/runtime';
import { Services as Themes } from '../../src/branding/BrandingThemeCss';
import { Services as Typefaces } from '../../src/branding/BrandingTypeface';

/** Explicit collaborators for the existing branding repository contract fixtures. */
export function brandingInput(fixture: { config: any; log: any }, disk?: any) {
  const positiveInt = (key: string, fallback: number) =>
    getBrandingPositiveInt(fixture.config.branding ?? {}, fixture.log, key, fallback);
  const shared = { repository: brandingFixtures(), log: fixture.log, positiveInt,
    disk: () => disk, get rootContext() { return fixture.config.http?.rootContext ?? ''; } };
  const logo: Logos.BrandingLogo = new Logos.BrandingLogo({
    ...shared,
    legacyDatabase: async () => null,
    sanitize: () => { throw new Error('Unexpected SVG in branding fixture'); },
    get config() { return fixture.config.branding ?? {}; },
    uploadImage: input => new Brands.Branding(options).uploadImage(input),
  });
  const options = { ...shared, logo, cacheEntries: () => getCacheEntryRepository(fixture),
    theme: new Themes.BrandingThemeCss(), typeface: new Typefaces.BrandingTypeface(shared),
    get previewTtlSeconds() { return fixture.config.branding?.previewTtlSeconds; } };
  return options;
}
