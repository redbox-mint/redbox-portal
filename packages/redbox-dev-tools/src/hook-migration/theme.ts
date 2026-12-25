import { brandingThemeEditableTokenMap } from '@researchdatabox/redbox-core/dist/services/BrandingThemeTokens';
import { hash } from './files';
import { Blocked } from './bootstrap';

export const themeFile = 'src/migrations/branding.ts';

// Only a dedicated variables file, with no selectors, expressions or imports.
// The timestamp identifies this converter revision. A changed palette is a
// separate migration, while an unchanged re-plan keeps exactly the same name.
export function themeMigration(source: string, pkg: string) {
  const palette: Record<string, string> = {};
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^\s*\$([\w-]+)\s*:\s*(#[\da-f]{6})\s*;\s*$/i.exec(line);
    if (!match || !brandingThemeEditableTokenMap.has(match[1]) || Object.hasOwn(palette, match[1]))
      throw new Blocked('BRANDING_THEME_REVIEW');
    palette[match[1]] = match[2].toLowerCase();
  }
  if (!Object.keys(palette).length) throw new Blocked('BRANDING_THEME_REVIEW');
  const data = JSON.stringify(palette);
  const name = pkg + ':20261225T000000-branding-' + hash(data).slice(0, 12);
  return {
    name,
    palette,
    source: `import { isDeepStrictEqual } from 'node:util';
import type { RedboxMigration } from '@researchdatabox/redbox-core';

export const MigrationExports: RedboxMigration[] = [{
  name: ${JSON.stringify(name)},
  async up(params) {
    if (!params) throw Error('Missing portal context');
    const { models, services } = params.context as any;
    const brands = models.brandingconfig;
    const history = models.brandingconfighistory;
    const brand = await brands.findOne({ name: 'default' }) ??
      await brands.create({ name: 'default' }).fetch();
    const palette = ${data};
    const variables = { ...palette, ...brand.variables };
    if (Object.keys(palette).every(key => Object.hasOwn(brand.variables ?? {}, key))) return;
    const version = brand.version ?? 0;
    const active = await history.findOne({ branding: brand.id, version });
    // Never publish an administrator's uncommitted draft or replace custom CSS.
    if (brand.draftImages || (brand.draftTypeface && !isDeepStrictEqual(brand.draftTypeface, brand.typeface)) ||
        (!active && (brand.css || version)) || (active && active.css !== brand.css) ||
        !isDeepStrictEqual(active?.variables ?? {}, brand.variables ?? {}))
      throw Error('Resolve existing branding changes before seeding theme variables');
    const { css, hash } = services.brandingthemecssservice.generate(variables,
      { typeface: brand.typeface, brandName: brand.name });
    const next = { variables, css, hash, version: version + 1 };
    const key = { branding: brand.id, version: next.version };
    const pending = await history.findOne(key);
    if (!pending) await history.create({ ...next, ...key, typeface: brand.typeface, images: active?.images ?? { logo: brand.logo ?? null, favicon: brand.favicon ?? null } });
    else if (pending.hash !== hash || !isDeepStrictEqual(pending.variables, variables))
      throw Error('Conflicting branding history');
    const updated = await brands.updateOne({ id: brand.id, version: brand.version ?? null, draftRevision: brand.draftRevision ?? null })
      .set({ ...next, draftRevision: (brand.draftRevision ?? 0) + 1 });
    if (!updated) throw Error('Concurrent branding edit');
  }
}];

export function registerRedboxMigrations() { return MigrationExports; }
`,
  };
}

// Exercise the compiled registration against the same Waterline calls on
// fresh and existing brands. No production connection is passed to the hook.
export async function checkTheme(
  hook: any,
  enabled: boolean,
  theme: ReturnType<typeof themeMigration> | undefined,
  core: typeof import('@researchdatabox/redbox-core'),
  upgradeName?: string
) {
  const migrations = hook.registerRedboxMigrations?.();
  const names = [theme?.name, upgradeName].filter(Boolean);
  if (
    !!enabled !== !!names.length ||
    (names.length
      ? !Array.isArray(migrations) ||
        migrations.length !== names.length ||
        names.some((name, i) => migrations[i]?.name !== name || typeof migrations[i]?.up !== 'function')
      : migrations !== undefined)
  )
    throw new Blocked('THEME_REGISTRATION');
  if (!theme) return;
  for (const fresh of [true, false]) {
    let brand: Record<string, any> | undefined = fresh
      ? undefined
      : { id: 'existing', name: 'default', version: 1, draftRevision: 2, variables: {}, logo: { id: 'admin' } };
    const rows: Record<string, any>[] = fresh ? [] : [{ branding: 'existing', version: 1, variables: {} }];
    let updates = 0;
    const models = {
      brandingconfig: {
        findOne: async () => brand,
        create: (entry: object) => ({
          fetch: async () => (brand = { ...entry, id: 'fresh', version: 0, draftRevision: 0 }),
        }),
        updateOne: () => ({
          set: async (entry: object) => {
            updates++;
            return (brand = { ...brand, ...entry });
          },
        }),
      },
      brandingconfighistory: {
        findOne: async ({ version }: { version: number }) => rows.find(row => row.version === version),
        create: async (entry: object) => rows.push(entry),
      },
    };
    const services = { brandingthemecssservice: new core.BrandingThemeCssService.Services.BrandingThemeCss() };
    for (let i = 0; i < 2; i++) await migrations[0].up({ context: { models, services } });
    if (
      updates !== 1 ||
      rows.length !== (fresh ? 1 : 2) ||
      !brand?.css ||
      brand.version !== rows.length ||
      brand.hash !== rows.at(-1)?.hash ||
      (!fresh && brand.logo.id !== 'admin') ||
      !Object.entries(theme.palette).every(([key, value]) => brand?.variables[key] === value)
    )
      throw new Blocked('THEME_BOOTSTRAP');
  }
}
