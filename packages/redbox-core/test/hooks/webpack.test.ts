import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { readFileSync } from 'node:fs';

describe('Explicit webpack build command', () => {
  let runWebpack: (factory: sinon.SinonStub, options: unknown, env: Record<string, string | undefined>, log: unknown) => Promise<void>;
  before(() => {
    const file = require.resolve('../../../redbox-dev-tools/bin/wrapper-webpack.js');
    // The retired CLI starts a build on import. Never execute it during discovery.
    assert.doesNotMatch(readFileSync(file, 'utf8'), /^main\(\);/m);
    ({ runWebpack } = require(file));
    assert.equal(typeof runWebpack, 'function');
  });
  let compiler: any, webpack: sinon.SinonStub, options: any, log: any;
  beforeEach(() => {
    compiler = { run: sinon.stub().callsFake((done: Function) => done(null, { toString: () => 'compiled', hasErrors: () => false })), close: sinon.stub().yields() };
    webpack = sinon.stub().returns(compiler);
    options = { config: [{ optimization: { minimize: false, concatenateModules: true } }] };
    log = { log: sinon.stub() };
  });
  afterEach(() => sinon.restore());
  for (const invalid of [undefined, {}, { config: [] }]) {
    it(`fails before acquiring a compiler for invalid configuration ${JSON.stringify(invalid)}`, async () => {
      try { await runWebpack(webpack, invalid, {}, log); assert.fail('Expected failure'); }
      catch (error) { assert.ok(String(error).includes('explicit nonempty config array')); }
      sinon.assert.notCalled(webpack);
    });
  }
  it('builds in development without an implicit runtime environment gate', async () => {
    await runWebpack(webpack, options, { NODE_ENV: 'development' }, log);
    sinon.assert.calledOnce(compiler.run); sinon.assert.calledOnce(compiler.close);
  });
  it('honors the explicit WEBPACK_SKIP command option', async () => {
    await runWebpack(webpack, options, { WEBPACK_SKIP: 'true' }, log);
    sinon.assert.notCalled(webpack);
  });
  for (const value of [undefined, 'false', '0', 'true']) {
    it(`sets CSS minification only for the explicit true option (${value})`, async () => {
      await runWebpack(webpack, options, { WEBPACK_CSS_MINI: value }, log);
      assert.equal(webpack.firstCall.args[0][0].mode, undefined);
      assert.equal(webpack.firstCall.args[0][0].devtool, undefined);
      assert.deepEqual(webpack.firstCall.args[0][0].optimization, { minimize: value === 'true', concatenateModules: true });
      assert.equal(options.config[0].optimization.minimize, false);
    });
  }
  it('passes production asset settings through without enabling source maps', async () => {
    const id = require.resolve('../../src/config/webpack.config');
    const previous = require.cache[id];
    const env = process.env;
    try {
      process.env = { ...env, NODE_ENV: 'production', REDBOX_ASSET_MODE: 'production' };
      delete require.cache[id];
      const { webpack: portal } = require(id);
      await runWebpack(webpack, portal, { REDBOX_ASSET_MODE: 'production' }, log);
      const config = webpack.firstCall.args[0][0];
      assert.equal(config.mode, 'production');
      assert.equal(config.optimization.minimize, true);
      assert.equal(config.devtool ?? false, false);
    } finally {
      process.env = env;
      delete require.cache[id];
      if (previous) require.cache[id] = previous;
    }
  });
  it('awaits compilation and closes the compiler on success', async () => {
    let done: any; compiler.run.callsFake((callback: Function) => { done = callback; });
    let settled = false; const work = runWebpack(webpack, options, {}, log).then(() => { settled = true; });
    await Promise.resolve(); assert.equal(settled, false); sinon.assert.notCalled(compiler.close);
    done(null, { toString: () => 'compiled', hasErrors: () => false }); await work;
    sinon.assert.calledOnce(webpack);
    sinon.assert.calledOnce(compiler.run);
    sinon.assert.calledOnce(compiler.close); sinon.assert.calledOnceWithExactly(log.log, 'compiled');
  });
  it('propagates a compiler error and closes the compiler', async () => {
    const error = new Error('compile failure'); compiler.run.yields(error);
    let caught: unknown; try { await runWebpack(webpack, options, {}, log); } catch (failure) { caught = failure; }
    assert.equal(caught, error); sinon.assert.calledOnce(compiler.close);
  });
  it('fails on compilation statistics errors and closes the compiler', async () => {
    compiler.run.yields(null, { toString: () => 'errors', hasErrors: () => true });
    try { await runWebpack(webpack, options, {}, log); assert.fail('Expected failure'); }
    catch (error) { assert.ok(String(error).includes('Webpack compilation failed')); }
    sinon.assert.calledOnce(compiler.close);
  });
  it('rejects missing statistics and closes the compiler', async () => {
    compiler.run.yields(null, undefined);
    await assert.rejects(runWebpack(webpack, options, {}, log), /no compilation statistics/);
    sinon.assert.calledOnce(compiler.close);
  });
  it('reports compiler cleanup failure', async () => {
    const error = new Error('close failure'); compiler.close.yields(error);
    let caught: unknown; try { await runWebpack(webpack, options, {}, log); } catch (failure) { caught = failure; }
    assert.equal(caught, error);
  });
});

describe('Extracted portal stylesheets', () => {
  it('resolves emitted fonts and icons beneath the deployment root', async function () {
    this.timeout(30000);
    const assert: typeof import('node:assert/strict') = require('node:assert/strict');
    const fs = require('node:fs/promises') as typeof import('node:fs/promises');
    const path = require('node:path') as typeof import('node:path');
    const { webpack } = require('webpack') as typeof import('webpack');
    const { webpack: portal } = require('../../src/config/webpack.config') as typeof import('../../src/config/webpack.config');
    const config = portal.config[0];
    const [style, ...assets] = config.module!.rules! as import('webpack').RuleSetRule[];
    const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'portal-css-'));
    try {
      const input = path.join(root, 'input');
      const output = path.join(root, 'output');
      await fs.mkdir(path.join(input, 'fonts/google'), { recursive: true });
      await fs.writeFile(path.join(input, 'generic.woff2'), 'generic');
      await fs.writeFile(path.join(input, 'fonts/google/sample.woff2'), 'google');
      const entry = path.join(input, 'fixture.css');
      await fs.writeFile(entry, [
        '@font-face { font-family: Generic; src: url("./generic.woff2?v=1#face"); }',
        '@font-face { font-family: Google; src: url("./fonts/google/sample.woff2"); }',
        '.icon { background: url("data:image/svg+xml,%3Csvg%2F%3E"); }'
      ].join('\n'));

      const compiler = webpack({
        mode: 'none', context: input, cache: false, optimization: { minimize: false },
        entry: { main: entry, 'admin-initial': entry },
        output: { ...config.output, path: output },
        resolveLoader: { modules: require.resolve.paths('css-loader')! },
        plugins: [config.plugins![0]],
        module: { rules: [{ ...style, include: input }, ...assets] }
      });
      assert.ok(compiler);
      try {
        await new Promise<void>((resolve, reject) => compiler.run((error, stats) => {
          if (error) return reject(error);
          if (!stats || stats.hasErrors()) return reject(new Error(stats?.toString({ all: false, errors: true })));
          resolve();
        }));
      } finally {
        await new Promise<void>((resolve, reject) => compiler.close(error => error ? reject(error) : resolve()));
      }

      const styles = 'default/default/styles/';
      const names = await fs.readdir(path.join(output, styles));
      const admin = names.filter(name => /^admin-initial\.[a-f0-9]{12}\.min\.css$/.test(name));
      assert.equal(admin.length, 1);
      for (const name of ['style.min.css', admin[0]]) {
        const css = await fs.readFile(path.join(output, styles, name), 'utf8');
        const sheet = name === 'style.min.css' ? 'default/rdmp/styles/' + name : styles + name;
        const urls = Array.from(css.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/g), match => match[1]);
        for (const prefix of ['', '/repository']) {
          const base = new URL(prefix + '/' + sheet, 'https://portal.invalid');
          const found: string[] = [];
          for (const value of urls) {
            const url = new URL(value, base);
            assert.equal(url.origin, base.origin);
            assert.ok(url.pathname.startsWith(prefix + '/'));
            const file = url.pathname.slice(prefix.length + 1);
            const bytes = await fs.readFile(path.join(output, file), 'utf8');
            if (file === 'fonts/google/sample.woff2') {
              assert.equal(bytes, 'google');
              found.push('google');
            } else if (/^icons\/[^/]+\.svg$/.test(file)) {
              assert.equal(bytes, '<svg/>');
              found.push('icon');
            } else {
              assert.match(file, /^[^/]+\.woff2$/);
              assert.equal(bytes, 'generic');
              assert.equal(url.search + url.hash, '?v=1#face');
              found.push('generic');
            }
          }
          assert.deepEqual(found.sort(), ['generic', 'google', 'icon']);
        }
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
