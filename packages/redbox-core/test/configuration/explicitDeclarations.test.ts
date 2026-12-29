import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { resolveBrandConfiguration, type BrandConfigurationDependencies } from '../../src/configuration/brand';
import { loadStartupConfiguration } from '../../src/configuration/loading';
import {
  ConfigurationError,
  resolveStartupConfiguration,
  type StartupConfigurationOptions,
} from '../../src/configuration/resolution';
import { resolveExtensions, discoverInstalledExtensions } from '../../src/extensions';

function brandInput(
  brandingAware: BrandConfigurationDependencies['readBrand'] | string = () => undefined,
  defaults: unknown = {},
  legacy?: unknown
): BrandConfigurationDependencies {
  return {
    defaultBrand: 'default',
    readBrand: typeof brandingAware === 'function' ? brandingAware : () => undefined,
    defaults,
    legacy,
  };
}

describe('Explicit configuration and extension resolution', () => {
  describe('getBrand', () => {
    it('should resolve config from brandingAware for specified brand', () => {
      const value = { testKey: 'testValue' };
      const input = brandInput(name => (name === 'testBrand' ? { testBlock: value } : { testBlock: 'default' }));
      assert.deepEqual(resolveBrandConfiguration('testBrand', 'testBlock', input), value);
    });
    it('should fallback to default brand when specified brand has no config', () => {
      const value = { defaultKey: 'defaultValue' };
      const input = brandInput(name => (name === 'default' ? { fallbackBlock: value } : {}));
      assert.deepEqual(resolveBrandConfiguration('nonExistentBrand', 'fallbackBlock', input), value);
    });
    it('should fallback to brandingConfigurationDefaults when brandingAware returns undefined', () => {
      const value = { defaultsKey: 'defaultsValue' };
      const input = brandInput(() => ({}), { configDefaultsBlock: value });
      assert.deepEqual(resolveBrandConfiguration('anyBrand', 'configDefaultsBlock', input), value);
    });
    it('should fallback to legacy config format with brand name', () => {
      const value = { legacyKey: 'legacyValue' };
      const input = brandInput(() => ({}), {}, { legacyBlock: { myBrand: value, default: 'fallback' } });
      assert.deepEqual(resolveBrandConfiguration('myBrand', 'legacyBlock', input), value);
    });
    it('should fallback to legacy config format with default brand', () => {
      const value = { legacyDefaultKey: 'legacyDefaultValue' };
      const input = brandInput(() => ({}), {}, { anotherLegacyBlock: { default: value } });
      assert.deepEqual(resolveBrandConfiguration('unknownBrand', 'anotherLegacyBlock', input), value);
    });
    it('should return undefined when no config exists anywhere', () => {
      assert.equal(
        resolveBrandConfiguration(
          'anyBrand',
          'nonExistentBlock',
          brandInput(() => ({}))
        ),
        undefined
      );
    });
    it('should handle empty brand name by falling back to defaults', () => {
      const value = { emptyBrandKey: 'emptyBrandValue' };
      const input = brandInput(name => (name === 'default' ? { emptyBrandBlock: value } : {}));
      assert.deepEqual(resolveBrandConfiguration('', 'emptyBrandBlock', input), value);
    });
    it('should handle undefined brand name by falling back to defaults', () => {
      const value = { undefinedBrandKey: 'undefinedBrandValue' };
      const input = brandInput(name => (name === 'default' ? { undefinedBrandBlock: value } : {}));
      // @ts-expect-error Legacy JavaScript callers can omit the brand.
      assert.deepEqual(resolveBrandConfiguration(undefined, 'undefinedBrandBlock', input), value);
    });
    it('should handle brandingAware as non-function by falling back', () => {
      const value = { nonFunctionKey: 'nonFunctionValue' };
      const input = brandInput('not a function', { nonFunctionBlock: value });
      assert.deepEqual(resolveBrandConfiguration('anyBrand', 'nonFunctionBlock', input), value);
    });
    it('should resolve deeply nested config blocks', () => {
      const block = 'level1.level2.level3';
      const input = brandInput(
        name => (name === 'nestedBrand' ? { level1: { level2: { level3: 'deepNestedValue' } } } : {}),
        { level1: { level2: { level3: false } } }
      );
      assert.equal(resolveBrandConfiguration('nestedBrand', block, input), 'deepNestedValue');
      assert.equal(resolveBrandConfiguration('other', block, input), false);
    });
    it('should continue fallback chain when brandingAware config value is undefined', () => {
      const value = { fallbackAfterUndefined: 'value' };
      const input = brandInput(() => ({ otherBlock: 'something', requestedBlock: undefined }), {
        requestedBlock: value,
      });
      assert.deepEqual(resolveBrandConfiguration('anyBrand', 'requestedBlock', input), value);
      for (const falsy of [false, 0, '', null]) {
        assert.equal(
          resolveBrandConfiguration(
            'anyBrand',
            'requestedBlock',
            brandInput(() => ({ requestedBlock: falsy }), { requestedBlock: value })
          ),
          falsy
        );
      }
    });
  });
  describe('offline v6 declarations and application files', () => {
    let root: string;
    const schema = z
      .object({
        feature: z.object({ enabled: z.boolean(), nested: z.record(z.string(), z.unknown()).optional() }).strict(),
        fields: z.array(z.string()),
        transform: z.custom<(...args: never[]) => unknown>(v => typeof v === 'function').optional(),
      })
      .strict();
    const makeCore = () => ({ source: 'core', values: { feature: { enabled: false }, fields: ['one', 'two'] } });
    let core: ReturnType<typeof makeCore>;
    const resolve = (
      values: Record<string, unknown>,
      extra: Partial<
        Pick<StartupConfigurationOptions<z.infer<typeof schema>>, 'core' | 'extensions' | 'executablePaths'>
      > = {}
    ) => resolveStartupConfiguration({ schema, core, application: { source: 'application', values }, ...extra });
    const write = async (name: string, source: string) => {
      const file = path.join(root, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, source);
      return file;
    };
    beforeEach(async () => {
      core = makeCore();
      root = await mkdtemp(path.join(tmpdir(), 'redbox-v6-config-'));
    });
    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });
    it('does not discover undeclared hook directories', async () => {
      await write('package.json', JSON.stringify({ name: 'application', dependencies: {} }));
      await write('hooks/undeclared/config/custom.cjs', 'throw Error("must not execute")');
      assert.deepEqual((await discoverInstalledExtensions(root)).extensions, []);
    });
    it('loads the explicitly selected configuration data module', async () => {
      const file = await write('hook/config.cjs', 'module.exports = { feature: { enabled: true } };');
      assert.equal(
        (await loadStartupConfiguration({ schema, core, files: { application: file } })).feature.enabled,
        true
      );
    });
    it('rejects the removed _dontMerge directive with its source path', () => {
      assert.throws(() => resolve({ feature: { enabled: true, _dontMerge: true } }), {
        name: ConfigurationError.name,
        source: 'application',
        path: 'feature._dontMerge',
        message: /unrecognized_keys/,
      });
    });
    it('rejects the removed _delete directive instead of deleting keys implicitly', () => {
      assert.throws(() => resolve({ feature: { _delete: ['enabled'] } }), {
        name: ConfigurationError.name,
        source: 'application',
        path: 'feature._delete',
        message: /unrecognized_keys/,
      });
    });
    it('loads nested configuration only through an explicit module', async () => {
      await write('nested/deep/feature.cjs', 'module.exports = { enabled: true };');
      const file = await write(
        'application.cjs',
        'module.exports = { feature: require("./nested/deep/feature.cjs") };'
      );
      assert.equal(
        (await loadStartupConfiguration({ schema, core, files: { application: file } })).feature.enabled,
        true
      );
    });
    it('keeps declared forms in the extension without a form-config registry', () => {
      const form = { name: 'explicit-form' };
      const selected = resolveExtensions([
        { name: 'hook', root, declaration: { apiVersion: 1, forms: { demo: form } } },
      ]);
      assert.equal(selected.providers[0].declaration.forms?.demo, form);
    });
    it('retains installed asset roots without copying into the application', async () => {
      await write('hook/assets/custom.css', 'body { color: red }');
      const selected = resolveExtensions([
        { name: 'hook', root: path.join(root, 'hook'), declaration: { apiVersion: 1, assets: ['assets'] } },
      ]);
      assert.deepEqual(selected.assets, [path.join(root, 'hook', 'assets')]);
      assert.deepEqual(await readdir(root), ['hook']);
    });
    it('retains installed view roots without copying into the application', async () => {
      await write('hook/views/home.ejs', 'explicit view');
      const selected = resolveExtensions([
        { name: 'hook', root: path.join(root, 'hook'), declaration: { apiVersion: 1, views: ['views'] } },
      ]);
      assert.deepEqual(selected.views, [path.join(root, 'hook', 'views')]);
      assert.deepEqual(await readdir(root), ['hook']);
    });
    it('selects named service factories without constructing them during resolution', () => {
      let calls = 0;
      const create = () => {
        calls++;
        return { initialize: async () => {}, close: async () => {} };
      };
      const selected = resolveExtensions([
        { name: 'hook', root, declaration: { apiVersion: 1, modules: [{ name: 'service', create }] } },
      ]);
      assert.equal(selected.modules.find(item => item.declaration.name === 'service')?.declaration.create, create);
      assert.equal(calls, 0);
    });
    it('selects named request handlers without a controller registry', () => {
      const create = () => (_req: unknown, _res: unknown) => {};
      const selected = resolveExtensions([
        { name: 'hook', root, declaration: { apiVersion: 1, handlers: [{ name: 'show', create }] } },
      ]);
      assert.equal(selected.handlers.find(item => item.declaration.name === 'show')?.declaration.create, create);
    });
    it('rejects legacy response configuration instead of copying response shims', () => {
      assert.throws(() => resolve({ responses: { ok: 'custom' } }), {
        name: ConfigurationError.name,
        source: 'application',
        path: 'responses',
        message: /unrecognized_keys/,
      });
    });
    it('resolves the installed package root independently of the working directory', async () => {
      await write('package.json', JSON.stringify({ name: 'application', dependencies: { 'example-hook': '1.0.0' } }));
      await write(
        'node_modules/example-hook/package.json',
        JSON.stringify({ name: 'example-hook', version: '1.0.0', redbox: { extension: './extension' } })
      );
      assert.equal(
        (await discoverInstalledExtensions(root)).extensions[0].root,
        path.join(root, 'node_modules/example-hook')
      );
    });
    it('replaces fields arrays by default', () => {
      assert.deepEqual(resolve({ fields: ['replacement'] }).fields, ['replacement']);
      assert.deepEqual(core.values.fields, ['one', 'two']);
    });
    it('uses declared array replacement instead of a custom dontMergeFields argument', () => {
      assert.deepEqual(resolve({ fields: [] }).fields, []);
      assert.throws(() => resolve({ dontMergeFields: ['fields'] }), {
        name: ConfigurationError.name,
        source: 'application',
        path: 'dontMergeFields',
        message: /unrecognized_keys/,
      });
    });
    it('resolves multiple explicit file layers in documented order', async () => {
      const application = await write('application.cjs', 'module.exports = { feature: { enabled: true } };');
      assert.equal((await loadStartupConfiguration({ schema, core, files: { application } })).feature.enabled, true);
      const local = await write('local.cjs', 'module.exports = { feature: { enabled: false } };');
      assert.equal(
        (await loadStartupConfiguration({ schema, core, files: { application, local } })).feature.enabled,
        false
      );
    });
    it('reports an inaccessible selected module without scanning a fallback directory', async () => {
      await assert.rejects(
        loadStartupConfiguration({ schema, core, files: { application: path.join(root, 'missing.cjs') } }),
        { name: 'ConfigurationError', source: 'application file', path: 'root', message: /cannot asynchronously load/ }
      );
    });
    it('merges explicit translation data without rewriting locale JSON', async () => {
      const file = await write('locales/en.json', '{"original":"retained"}');
      const localeSchema = z.object({ translations: z.record(z.string(), z.string()) }).strict();
      const result = resolveStartupConfiguration({
        schema: localeSchema,
        core: { source: 'core', values: { translations: { original: 'retained' } } },
        application: { source: 'hook', values: { translations: { added: 'translation' } } },
      });
      assert.deepEqual(result.translations, { original: 'retained', added: 'translation' });
      assert.equal(await readFile(file, 'utf8'), '{"original":"retained"}');
    });
    it('does not require a locales directory for a data-only extension', () => {
      assert.deepEqual(resolve({}).feature, { enabled: false });
    });
    it('preserves locale input files without creating mutable backup files', async () => {
      await write('locales/en.json', '{"title":"original"}');
      resolve({ feature: { enabled: true } });
      assert.deepEqual(await readdir(path.join(root, 'locales')), ['en.json']);
      assert.equal(await readFile(path.join(root, 'locales/en.json'), 'utf8'), '{"title":"original"}');
    });
    it('needs no implicit branded-config directory for brand defaults', () => {
      assert.equal(resolveBrandConfiguration('default', 'nonexistent', brandInput()), undefined);
      assert.equal(resolve({}).feature.enabled, false);
    });
    it('does not execute stray files from a branded-config directory', async () => {
      await write('branded-config/stray.cjs', 'throw Error("must not run")');
      const application = await write('application.cjs', 'module.exports = { feature: { enabled: true } };');
      assert.equal((await loadStartupConfiguration({ schema, core, files: { application } })).feature.enabled, true);
      assert.deepEqual((await readdir(root)).sort(), ['application.cjs', 'branded-config']);
      assert.equal(resolve({ feature: { enabled: true } }).feature.enabled, true);
      assert.equal(await readFile(path.join(root, 'branded-config/stray.cjs'), 'utf8'), 'throw Error("must not run")');
    });
    it('resolves an empty extension list without scanning config_dirs', () => {
      assert.equal(resolve({}, { extensions: resolveExtensions([]) }).feature.enabled, false);
      assert.throws(() => resolve({ config_dirs: [] }), {
        name: ConfigurationError.name,
        source: 'application',
        path: 'config_dirs',
        message: /unrecognized_keys/,
      });
    });
    it('deeply merges nested data without mutating either input', () => {
      const base = {
        source: 'core',
        values: { feature: { enabled: false, nested: { one: { a: 1 }, retained: true } }, fields: ['base'] },
      };
      const overlay = { feature: { nested: { one: { b: 2 } } } };
      const original = structuredClone({ base, overlay });
      const result = resolve(overlay, { core: base });
      assert.deepEqual({ base, overlay }, original);
      assert.deepEqual(result.feature.nested, { one: { a: 1, b: 2 }, retained: true });
      assert.deepEqual(base.values.feature.nested.one, { a: 1 });
      assert.equal(Object.isFrozen(result.feature.nested), true);
    });
    it('retains functions only at explicitly typed executable positions', () => {
      const transform = () => 'retained';
      assert.throws(() => resolve({ transform }), {
        name: ConfigurationError.name,
        source: 'application',
        path: 'transform',
        message: /executable value/,
      });
      assert.equal(resolve({ transform }, { executablePaths: ['transform'] }).transform, transform);
    });
  });
});
