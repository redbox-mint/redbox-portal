import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { bindExtensionFactory, composeExtensionApplication, loadExtensions } from '../../src/extensions';

describe('installed CommonJS and ESM extension consumers', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-extension-consumer-'));
    const dependencies: Record<string, string> = {};
    for (const fixture of ['commonjs-hook', 'esm-hook', 'esm-only']) {
      const name = 'sr-' + fixture;
      dependencies[name] = '1.0.0';
      await fs.cp(path.join(__dirname, 'fixtures', fixture), path.join(root, 'node_modules', name), {
        recursive: true,
      });
    }
    const hookLoadPriority = ['sr-commonjs-hook', 'sr-esm-hook'];
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ dependencies, hookLoadPriority }));
  });

  afterEach(async () => fs.rm(root, { recursive: true, force: true }));

  it('awaits the import-only hook and its ESM-only dependency through package exports', async () => {
    const localRequire = createRequire(path.join(root, 'package.json'));
    assert.throws(() => localRequire.resolve('sr-esm-hook/package.json'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
    assert.throws(() => localRequire('sr-esm-only'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });

    const { providers } = await loadExtensions(root);
    assert.deepEqual(
      providers.map(provider => provider.name),
      ['sr-esm-hook', 'sr-commonjs-hook']
    );
    for (const provider of providers) {
      assert.equal(await fs.realpath(provider.root), await fs.realpath(path.join(root, 'node_modules', provider.name)));
    }
    assert.equal(providers[0].declaration.config?.packedESM, 'ESM-only dependency awaited');
  });

  it('creates only the priority CommonJS counter and clears each application independently', async () => {
    const resolved = await loadExtensions(root);
    const created: string[] = [];
    const counters: { values: string[] }[] = [];
    const apps = ['first', 'second'].map(
      label =>
        composeExtensionApplication({ config: {}, log: console }, resolved, {
          module: item => () => {
            const instance = bindExtensionFactory(item.declaration, {
              label,
              created: (provider: string) => created.push(provider),
            })();
            assert('values' in instance && Array.isArray(instance.values));
            counters.push(instance as typeof instance & { values: string[] });
            return instance;
          },
        }).application
    );
    try {
      assert.equal(created.length, 0);
      await apps[0].initialize();
      await apps[1].initialize();
      assert.deepEqual(created, ['commonjs', 'commonjs']);
      assert.notEqual(counters[0], counters[1]);
      assert.deepEqual(
        counters.map(counter => counter.values),
        [['first'], ['second']]
      );
      await apps[0].stop();
      assert.deepEqual(
        counters.map(counter => counter.values),
        [[], ['second']]
      );
    } finally {
      await Promise.all(apps.map(app => app.stop()));
    }
    assert.deepEqual(
      counters.map(counter => counter.values),
      [[], []]
    );
  });
});
