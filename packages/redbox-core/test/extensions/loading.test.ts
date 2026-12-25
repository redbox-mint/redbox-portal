import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  discoverInstalledExtensions,
  ExtensionError,
  extensionRegistration,
  loadExtensionModule,
} from '../../src/extensions/loading';
import { loadExtensions, orderExtensionProviders } from '../../src/extensions/resolution';

describe('installed async extensions', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'redbox-extensions-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  async function fixture(name: string, manifest: object, source: string) {
    const directory = path.join(root, 'node_modules', name);
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, 'package.json'),
      JSON.stringify({ name, version: '1.0.0', main: './index.js', redbox: { extension: '.' }, ...manifest })
    );
    await writeFile(path.join(directory, 'index.js'), source);
  }
  it('uses import conditions, hidden manifests and awaited ESM top-level initialization', async () => {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { 'esm-hook': '1.0.0' } }));
    await fixture(
      'esm-hook',
      { type: 'module', exports: { import: './index.js', require: './missing.cjs' } },
      'await new Promise(r => setTimeout(r, 10)); export function registerRedboxExtension() { return { apiVersion: 1, awaited: true }; }'
    );
    const { extensions } = await discoverInstalledExtensions(root);
    assert.equal(extensions.length, 1);
    const registration = extensionRegistration(await loadExtensionModule(extensions[0]), extensions[0].name);
    assert.deepEqual(registration(), { apiVersion: 1, awaited: true });
  });
  it('normalizes CommonJS, ESM default objects and default registration functions', async () => {
    for (const [name, manifest, source] of [
      ['cjs-hook', {}, 'module.exports = { registerRedboxExtension: () => 1 }'],
      ['esm-default', { type: 'module' }, 'export default { registerRedboxExtension: () => 1 }'],
      ['esm-function', { type: 'module' }, 'export default () => 1'],
    ] as const) {
      await fixture(name, manifest, source);
    }
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ dependencies: { 'cjs-hook': '1.0.0', 'esm-default': '1.0.0', 'esm-function': '1.0.0' } })
    );
    const { extensions } = await discoverInstalledExtensions(root);
    const expected = ['cjs-hook', 'esm-default', 'esm-function'];
    assert.equal(extensions.length, expected.length, 'discovered fixture count');
    assert.deepEqual(Array.from(extensions, extension => extension.name).sort(), expected, 'discovered fixture names');
    for (const extension of extensions)
      assert.equal(extensionRegistration(await loadExtensionModule(extension), extension.name)(), 1);
  });
  it('loads Node conditional fallthrough and pattern exports through the actual host', async () => {
    const cases: Array<[string, unknown, string, boolean]> = [
      ['nested', { node: { require: './missing.cjs' }, default: './index.js' }, '.', true],
      ['unknown', { node: [{ custom: null }], default: './index.js' }, '.', true],
      ['sync', { 'module-sync': './index.js' }, '.', true],
      ['addons', { 'node-addons': './index.js' }, '.', true],
      ['masked', { node: { import: null }, default: './index.js' }, '.', false],
      ['capture', { './*': ['./index.js', './index.js'] }, './node_modules/extension', false],
      ['trailing', { './*': './index.js' }, './extension/', true],
      ['query', './index.js?separator=%2f', '.', true],
      ['dotted', { './extension.js': './index.js' }, './extension.js', true],
      ['versioned', { './v6.1/extension': './index.js' }, './v6.1/extension', true],
      ['unicode', { './éxtension@v6': './index.js' }, './éxtension@v6', true],
    ];
    for (const [name, exports, entry, accepted] of cases) {
      await fixture(
        name,
        { exports, redbox: { extension: entry } },
        'exports.registerRedboxExtension = () => require("./package.json").name;'
      );
    }
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        dependencies: Object.fromEntries(cases.map(([name]) => [name, '1.0.0'])),
      })
    );
    const { extensions } = await discoverInstalledExtensions(root);
    const expected = cases.map(([name]) => name).sort();
    assert.equal(extensions.length, expected.length, 'discovered fixture count');
    assert.deepEqual(Array.from(extensions, extension => extension.name).sort(), expected, 'discovered fixture names');
    for (const extension of extensions) {
      if (cases.find(([name]) => name === extension.name)![3])
        assert.equal(extensionRegistration(await loadExtensionModule(extension), extension.name)(), extension.name);
      else await assert.rejects(loadExtensionModule(extension), /public entrypoint/);
    }
  });
  it('matches native import for public dotted exports and rejects traversal metadata', async () => {
    await fixture(
      'native',
      { exports: { './extension.js': './index.js' }, redbox: { extension: './extension.js' } },
      'exports.registerRedboxExtension = () => 27'
    );
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { native: '1.0.0' } }));
    await writeFile(path.join(root, 'native.mjs'), 'export { registerRedboxExtension } from "native/extension.js";');
    const direct = await import(pathToFileURL(path.join(root, 'native.mjs')).href);
    const [extension] = (await discoverInstalledExtensions(root)).extensions;
    assert.equal(
      extensionRegistration(await loadExtensionModule(extension), 'native')(),
      direct.registerRedboxExtension()
    );
    for (const entry of [
      '../extension.js',
      './a/../extension.js',
      './a/./extension.js',
      './bad\\path',
      './bad\0path',
    ]) {
      await fixture('native', { redbox: { extension: entry } }, '');
      await assert.rejects(discoverInstalledExtensions(root), /redbox.extension/);
    }
  });

  it('reports missing/invalid public entries and contracts without exposing module errors', async () => {
    await fixture('broken', { exports: './missing.js' }, '');
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { broken: '1.0.0' } }));
    const { extensions } = await discoverInstalledExtensions(root);
    await assert.rejects(loadExtensionModule(extensions[0]), /Extension broken: public entrypoint/);
    await fixture('broken', {}, 'throw new Error("secret-token-value")');
    await assert.rejects(
      loadExtensionModule(extensions[0]),
      error => error instanceof Error && !error.message.includes('secret-token-value')
    );
    assert.throws(() => extensionRegistration({}, 'broken'), /export registerRedboxExtension/);
    assert.throws(
      () => extensionRegistration({ registerRedboxExtension: () => 1, default: () => 2 }, 'broken'),
      /ambiguous/
    );
  });
  it('includes development packages only when explicitly requested and requires installed dependencies', async () => {
    await fixture('dev-hook', {}, 'module.exports = {}');
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { 'dev-hook': '1.0.0' } }));
    assert.equal((await discoverInstalledExtensions(root)).extensions.length, 0);
    assert.equal((await discoverInstalledExtensions(root, { includeDevDependencies: true })).extensions.length, 1);
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { absent: '1.0.0' } }));
    await assert.rejects(discoverInstalledExtensions(root), /Extension absent: declared dependency is not installed/);
  });

  it('awaits direct registrations without importing transitive packages or activating factories', async () => {
    await fixture('indirect', {}, 'throw new Error("unexpected import")');
    await fixture(
      'direct',
      { dependencies: { indirect: '1' } },
      'exports.registerRedboxExtension = async () => ({ apiVersion: 1, modules: [{ name: "offline", create() { throw new Error("activated") } }] })'
    );
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { direct: '1' } }));
    const result = await loadExtensions(root);
    assert.deepEqual(
      result.providers.map(item => item.name),
      ['direct']
    );
    assert.equal(result.modules[0].declaration.name, 'offline');
  });

  it('rejects malformed installation and package metadata without echoing values', async () => {
    const file = path.join(root, 'package.json');
    const sanitized = (error: unknown) =>
      error instanceof Error && error.name === 'ExtensionError' && !error.message.includes('privateValue');
    for (const data of [
      'privateValue',
      'null',
      '{"dependencies":["privateValue"]}',
      '{"dependencies":{"..":"privateValue"}}',
      '{"hookLoadPriority":[{"privateValue":1}]}',
    ]) {
      await writeFile(file, data);
      await assert.rejects(discoverInstalledExtensions(root), sanitized);
    }
    await writeFile(file, JSON.stringify({ dependencies: { broken: '1' } }));
    for (const redbox of ['privateValue', { extension: ['privateValue'] }]) {
      await fixture('broken', { redbox }, '');
      await assert.rejects(discoverInstalledExtensions(root), sanitized);
    }
    await fixture('broken', {}, 'exports.registerRedboxExtension = async () => { throw Error("privateValue") }');
    await assert.rejects(loadExtensions(root), sanitized);
  });

  it('redacts installed CommonJS and ESM registration getter failures', async () => {
    for (const [name, type, source] of [
      ['cjs-getter', 'commonjs', 'module.exports = { get registerRedboxExtension() { throw Error("privateValue") } }'],
      ['esm-getter', 'module', 'export default { get registerRedboxExtension() { throw Error("privateValue") } }'],
    ] as const) {
      await fixture(name, { type }, source);
      await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies: { [name]: '1' } }));
      await assert.rejects(
        loadExtensions(root),
        error =>
          error instanceof ExtensionError &&
          error.provider === name &&
          !error.message.includes('privateValue') &&
          !error.cause
      );
    }
  });

  it('guards named and default export getters without trusting package-thrown ExtensionErrors', () => {
    const get = () => {
      throw new ExtensionError('spoofed', 'privateValue');
    };
    const named = Object.defineProperty({}, 'registerRedboxExtension', { get });
    for (const entrypoint of [named, Object.defineProperty({}, 'default', { get }), { default: named }]) {
      assert.throws(
        () => extensionRegistration(entrypoint, 'installed'),
        error =>
          error instanceof ExtensionError &&
          error.provider === 'installed' &&
          !error.message.includes('privateValue') &&
          !error.cause
      );
    }
    const register = () => 42;
    const entrypoint = {
      get registerRedboxExtension() {
        return register;
      },
    };
    assert.equal(extensionRegistration(entrypoint, 'installed')(), 42);
    assert.equal(
      extensionRegistration(
        {
          get default() {
            return entrypoint;
          },
        },
        'installed'
      )(),
      42
    );
  });

  it('agrees on first priority after trimming installed and offline entries without mutating input', async () => {
    const priority = Object.freeze([' first ', 'second', 'first']);
    const dependencies = { first: '1', second: '1' };
    for (const name of Object.keys(dependencies))
      await fixture(name, {}, 'exports.registerRedboxExtension = () => ({ apiVersion: 1 })');
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies, hookLoadPriority: priority }));
    assert.deepEqual((await discoverInstalledExtensions(root)).hookLoadPriority, ['first', 'second']);
    const installed = (await loadExtensions(root)).providers;
    assert.deepEqual(
      installed.map(provider => provider.name),
      ['second', 'first']
    );
    const providers = Object.freeze([...installed].reverse());
    assert.deepEqual(orderExtensionProviders(providers, priority), installed);
    assert.deepEqual(orderExtensionProviders(providers, ['first', 'second', 'first']), installed);
    assert.throws(() => orderExtensionProviders(providers, [' unknown ']), /undiscovered extension/);
    assert.throws(
      () => orderExtensionProviders(providers, new Array(1)),
      error =>
        error instanceof ExtensionError &&
        error.provider === 'installation' &&
        error.message.includes('hookLoadPriority')
    );
  });
});
