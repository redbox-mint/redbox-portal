import { createRequire as createModuleRequire } from 'node:module';
import { sourcePath } from '../support/source-paths.js';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, registerHooks } from 'node:module';
import type { Compiler } from 'webpack';
import { webpack as configuration } from '../../../redbox-dev-tools/src/webpack/portal-webpack.config.js';
import { webpack as legacyWebpack } from '../../src/config/legacy-webpack.js';
const require = createModuleRequire(import.meta.url);

const { runWebpack } = require(sourcePath(import.meta.dirname, '../../../redbox-dev-tools/bin/wrapper-webpack.js'));
const webpack: typeof import('webpack') = createRequire(
  require.resolve(sourcePath(import.meta.dirname, '../../../redbox-dev-tools/bin/wrapper-webpack.js'))
)('webpack');

describe('production asset ownership', () => {
  it('reports the missing optional dev-tools installation when reading legacy Webpack config', () => {
    const missing = Object.assign(new Error('Missing dev-tools config'), { code: 'MODULE_NOT_FOUND' });
    const loader = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === '@researchdatabox/redbox-dev-tools/dist/webpack/portal-webpack.config.js') throw missing;
        return nextResolve(specifier, context);
      },
    });
    try {
      assert.throws(() => legacyWebpack.config, {
        message: 'Config.webpack requires a built @researchdatabox/redbox-dev-tools installation',
        cause: missing,
      });
    } finally {
      loader.deregister();
    }
  });

  it('preserves Angular HTML while minifying shared JavaScript and CSS', async function () {
    // This test runs a production Webpack compilation, including the minimizer workers.
    this.timeout(30_000);
    const directory = await mkdtemp(join(tmpdir(), 'redbox-webpack-assets-'));
    const html = '<html><body onload="return false"><script>console.log(1 + 2);</script></body></html>';
    try {
      await writeFile(join(directory, 'entry.js'), 'console.log(1 + 2);');
      const config = {
        ...configuration.config[0],
        context: directory,
        entry: './entry.js',
        output: { path: join(directory, 'output'), filename: 'main.js' },
        plugins: [
          {
            apply(compiler: Compiler) {
              compiler.hooks.thisCompilation.tap('AngularFixture', compilation => {
                compilation.hooks.processAssets.tap(
                  {
                    name: 'AngularFixture',
                    stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
                  },
                  () => {
                    compilation.emitAsset('angular/form/browser/index.html', new webpack.sources.RawSource(html));
                    compilation.emitAsset('shared.css', new webpack.sources.RawSource('body { color: red; }'));
                  }
                );
              });
            },
          },
        ],
      };
      await runWebpack(webpack, { config: [config] }, { WEBPACK_CSS_MINI: 'true' }, { log() {} });
      assert.equal(await readFile(join(directory, 'output/angular/form/browser/index.html'), 'utf8'), html);
      assert.match(await readFile(join(directory, 'output/main.js'), 'utf8'), /console\.log\(3\)/);
      assert.equal(await readFile(join(directory, 'output/shared.css'), 'utf8'), 'body{color:red}');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
