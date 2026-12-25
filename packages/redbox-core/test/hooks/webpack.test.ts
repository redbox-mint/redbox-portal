import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { defineWebpackHook } from '../../src/hooks/webpack';
const noop = () => { };

describe('Webpack Hook', () => {
    let sailsMock: any;
    let webpackMock: any;
    let webpackCompilerMock: any;
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
        originalEnv = { ...process.env };

        // Default env for tests to allow running
        process.env.NODE_ENV = 'docker';
        process.env.WEBPACK_SKIP = 'false';
        delete process.env.WEBPACK_CSS_MINI;

        sailsMock = {
            config: {
                webpack: {
                    config: [{
                        optimization: {
                            minimize: false
                        }
                    }]
                }
            },
            log: createSinonStubLogger(sinon),
        };

        webpackCompilerMock = {
            run: sinon.stub()
        };

        webpackMock = sinon.stub().returns(webpackCompilerMock);

        // Reset global isSailsScriptEnv if it exists/was modified
        (global as any).isSailsScriptEnv = undefined;
        (global as any).sails = sailsMock;
    });

    afterEach(() => {
        process.env = originalEnv;
        sinon.restore();
        delete (global as any).sails;
    });

    describe('Configuration Validation', () => {
        it('should return empty object and warn if sails.config.webpack is missing', () => {
            delete sailsMock.config.webpack;
            const result = defineWebpackHook(sailsMock, webpackMock);
            expect(result).to.deep.equal({});
            expect(sailsMock.log.warn.calledWithMatch(/No Webpack options have been defined/)).to.be.true;
        });

        it('should return empty object and warn if sails.config.webpack.config is missing', () => {
            delete sailsMock.config.webpack.config;
            const result = defineWebpackHook(sailsMock, webpackMock);
            expect(result).to.deep.equal({});
            expect(sailsMock.log.warn.calledWithMatch(/Configure your config\/webpack.js file/)).to.be.true;
        });
    });

    describe('Environment Checks', () => {
        it('should skip if NODE_ENV is not docker', () => {
            process.env.NODE_ENV = 'development';
            const result = defineWebpackHook(sailsMock, webpackMock);
            expect(result).to.deep.equal({});
            expect(sailsMock.log.warn.calledWithMatch(/Configured to skip webpack/)).to.be.true;
        });

        it('should skip if WEBPACK_SKIP is true', () => {
            process.env.WEBPACK_SKIP = 'true';
            const result = defineWebpackHook(sailsMock, webpackMock);
            expect(result).to.deep.equal({});
            expect(sailsMock.log.warn.calledWithMatch(/Configured to skip webpack/)).to.be.true;
        });
    });

    describe('Initialization', () => {
        it('should skip if isSailsScriptEnv global is true', async () => {
            (global as any).isSailsScriptEnv = true;
            const hook = defineWebpackHook(sailsMock, webpackMock);
            const initialize = (hook as any).initialize as (done: () => void) => Promise<void>;
            const done = sinon.spy();

            await initialize(done);

            expect(done.calledOnce).to.be.true;
            expect(webpackMock.called).to.be.false;
        });

        [
            {
                title: 'should enable CSS minimization if WEBPACK_CSS_MINI is true',
                envVar: 'WEBPACK_CSS_MINI',
                envValue: 'true',
                expectsProductionMode: false
            },
            {
                title: 'should enable production asset output if REDBOX_ASSET_MODE is production',
                envVar: 'REDBOX_ASSET_MODE',
                envValue: 'production',
                expectsProductionMode: true
            }
        ].forEach(({ title, envVar, envValue, expectsProductionMode }) => {
            it(title, async () => {
                process.env[envVar] = envValue;
                const hook = defineWebpackHook(sailsMock, webpackMock);
                const initialize = (hook as any).initialize as (done: () => void) => Promise<void>;

                webpackCompilerMock.run.yields(null, {
                    hasErrors: () => false,
                    toString: () => 'stats'
                });

                await initialize(noop);

                expect(sailsMock.config.webpack.config[0].optimization.minimize).to.be.true;
                if (expectsProductionMode) {
                    expect(sailsMock.config.webpack.config[0].mode).to.equal('production');
                    expect(sailsMock.config.webpack.config[0].devtool).to.equal(false);
                } else {
                    expect(sailsMock.config.webpack.config[0].mode).to.be.undefined;
                    expect(sailsMock.config.webpack.config[0].devtool).to.be.undefined;
                }
                expect(sailsMock.log.info.calledWithMatch(/enabled minimization/)).to.be.true;
                delete process.env[envVar];
            });
        });

        it('should compile successfully', async () => {
            const hook = defineWebpackHook(sailsMock, webpackMock);
            const initialize = (hook as any).initialize as (done: () => void) => Promise<void>;
            const done = sinon.spy();

            const statsMock = {
                hasErrors: () => false,
                toString: () => 'Build success'
            };
            webpackCompilerMock.run.yields(null, statsMock);

            await initialize(done);

            expect(webpackMock.calledOnce).to.be.true;
            expect(webpackCompilerMock.run.calledOnce).to.be.true;
            expect(sailsMock.log.info.calledWithMatch(/Build success/)).to.be.true;
            expect(done.calledOnce).to.be.true;
        });

        it('should handle compilation errors', async () => {
            const hook = defineWebpackHook(sailsMock, webpackMock);
            const initialize = (hook as any).initialize as (done: () => void) => Promise<void>;
            const done = sinon.spy();

            const error = new Error('Build failed');
            const statsMock = {
                hasErrors: () => true,
                toString: () => 'Error details'
            };

            // The hook implementation throws when there is an error
            webpackCompilerMock.run.yields(error, statsMock);

            try {
                await initialize(done);
                expect.fail('Should have thrown error');
            } catch (e: any) {
                expect(e.message).to.equal('sails-hook-webpack failed');
                expect(sailsMock.log.error.calledWith(error)).to.be.true;
                expect(done.called).to.be.false;
            }
        });

        it('should handle compilation stats errors', async () => {
            const hook = defineWebpackHook(sailsMock, webpackMock);
            const initialize = (hook as any).initialize as (done: () => void) => Promise<void>;
            const done = sinon.spy();

            const statsMock = {
                hasErrors: () => true,
                toString: () => 'Compilation errors'
            };

            webpackCompilerMock.run.yields(null, statsMock);

            try {
                await initialize(done);
                expect.fail('Should have thrown error');
            } catch (e: any) {
                expect(e.message).to.equal('sails-hook-webpack failed');
                expect(sailsMock.log.error.calledWithMatch(/Compilation errors/)).to.be.true;
                expect(done.called).to.be.false;
            }
        });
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
