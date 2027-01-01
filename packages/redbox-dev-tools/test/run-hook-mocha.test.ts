import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('redbox-hook-mocha', () => {
  for (const type of ['commonjs', 'module']) {
    it(`compiles and runs a separate ${type} hook using shared declarations`, function () {
      this.timeout(30_000);
      const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-hook-tests-'));
      const hook = path.join(fixture, 'hook');
      const runner = path.resolve('bin/run-hook-mocha.js');
      const run = (...args: string[]) =>
        spawnSync(
          process.execPath,
          [runner, '--no-package', '--fail-zero', '--node-option=enable-source-maps', ...args],
          {
            cwd: hook,
            env: { ...process.env, NODE_PATH: '', REDBOX_HOOK_TEST_PROJECT: 'test/tsconfig.json' },
            encoding: 'utf8',
            timeout: 20_000,
          }
        );
      try {
        fs.mkdirSync(path.join(hook, 'test'), { recursive: true });
        fs.writeFileSync(path.join(hook, 'package.json'), JSON.stringify({ type }));
        fs.writeFileSync(
          path.join(hook, 'test/tsconfig.json'),
          JSON.stringify({
            compilerOptions: {
              rootDir: '.',
              outDir: '../dist-test',
              incremental: true,
              target: 'ES2022',
              module: 'NodeNext',
              types: ['node', 'mocha'],
              skipLibCheck: true,
              noEmitOnError: true,
            },
            include: ['*.ts'],
          })
        );
        fs.writeFileSync(
          path.join(hook, 'test/shared.test.ts'),
          `
          import assert from 'node:assert/strict';
          ${
            type === 'module'
              ? "import { nothingLogger } from '@researchdatabox/sails-ng-common';"
              : "import shared = require('@researchdatabox/sails-ng-common'); const { nothingLogger } = shared;"
          }
          import { handlebarsTemplate } from '@researchdatabox/sails-ng-common/runtime';
          import { nothingLogger as deepLogger } from '@researchdatabox/sails-ng-common/dist/src/logger.model';
          import axios from 'axios';
          import lodash from 'lodash';
          import { of } from 'rxjs';
          import { map } from 'rxjs/operators';
          it('loads shared packages from the portal without a local install', () => {
            assert.equal(typeof nothingLogger, 'object');
            assert.equal(nothingLogger, deepLogger);
            assert.equal(typeof handlebarsTemplate, 'function');
            assert.equal(typeof axios.create, 'function');
            assert.equal(lodash.get({ ok: true }, 'ok'), true);
            of(1).pipe(map(value => value + 1)).subscribe(value => assert.equal(value, 2));
            ${type === 'module' ? 'assert.match(import.meta.url, /dist-test/);' : ''}
          });
        `
        );

        if (type === 'module') {
          const unrelated = path.join(fixture, 'unrelated');
          fs.mkdirSync(unrelated);
          const app = path.join(unrelated, 'app.mjs');
          fs.writeFileSync(app, "import '@researchdatabox/sails-ng-common';\n");
          const childApp = path.join(hook, 'child.mjs');
          fs.writeFileSync(
            childApp,
            `
            try {
              await import('@researchdatabox/sails-ng-common');
            } catch (error) {
              if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
              process.exitCode = 7;
            }
          `
          );
          fs.appendFileSync(
            path.join(hook, 'test/shared.test.ts'),
            `
            import { fork, spawnSync } from 'node:child_process';
            import { once } from 'node:events';
            import { pathToFileURL } from 'node:url';
            it('keeps package resolution within the original hook', async () => {
              const app = ${JSON.stringify(app)};
              const unrelated = ${JSON.stringify(unrelated)};
              const run = spawnSync(process.execPath, [app], { cwd: unrelated, encoding: 'utf8' });
              assert.equal(run.status, 1, run.stdout + run.stderr);
              assert.match(run.stderr, /ERR_MODULE_NOT_FOUND/);
              const childApp = ${JSON.stringify(childApp)};
              assert.equal(spawnSync(process.execPath, [childApp]).status, 7);
              const [code, signal] = await once(fork(childApp, [], { stdio: 'ignore' }), 'exit');
              assert.equal(signal, null);
              assert.equal(code, 7);
              const cwd = process.cwd();
              try {
                process.chdir(unrelated);
                await assert.rejects(import(pathToFileURL(app).href), { code: 'ERR_MODULE_NOT_FOUND' });
                const { diffRecordValues } = await import('@researchdatabox/sails-ng-common/record-diff');
                assert.equal(typeof diffRecordValues, 'function');
              } finally {
                process.chdir(cwd);
              }
            });
          `
          );
        }

        const deleted = path.join(hook, 'test/deleted.test.ts');
        fs.writeFileSync(deleted, "it('temporary spec', () => {}); export {};\n");

        const selected = 'dist-test/*.test.js';
        const success = run('--no-config', selected);
        assert.equal(success.status, 0, success.stdout + success.stderr);
        assert.match(success.stdout, type === 'module' ? /3 passing/ : /2 passing/);
        assert(!fs.existsSync(path.join(hook, 'node_modules')));

        // The overlay defaults to a build-info file outside the output directory.
        fs.unlinkSync(deleted);
        const rebuilt = run('--no-config', selected);
        assert.equal(rebuilt.status, 0, rebuilt.stdout + rebuilt.stderr);
        assert.match(rebuilt.stdout, type === 'module' ? /2 passing/ : /1 passing/);
        assert(!fs.existsSync(path.join(hook, 'dist-test/deleted.test.js')));

        if (type === 'module') {
          fs.writeFileSync(
            path.join(hook, 'test/mocha-config.js'),
            `
            import { escapeHtmlText } from '@researchdatabox/sails-ng-common/html-helpers';
            export const grep = escapeHtmlText('keeps package resolution');
          `
          );
          fs.writeFileSync(
            path.join(hook, 'test/mocha-config.cjs'),
            `
            const { grep } = require('./mocha-config.js');
            module.exports = { grep };
          `
          );
          for (const extension of ['js', 'cjs']) {
            const configured = run('--config', `test/mocha-config.${extension}`, selected);
            assert.equal(configured.status, 0, configured.stdout + configured.stderr);
            assert.match(configured.stdout, /1 passing/);
          }
        }

        const source = run('--no-config', selected, 'test/shared.test.ts');
        assert.equal(source.status, 1, source.stdout + source.stderr);
        assert.match(source.stderr, /TypeScript test selector.*"dist-test\/shared\.test\.js"/);
        assert.doesNotMatch(source.stdout, /passing/);

        const missing = run('--no-config', selected, '--spec', 'dist-test/absent*.test.js');
        assert.equal(missing.status, 1, missing.stdout + missing.stderr);
        assert.match(missing.stderr, /Cannot find any files matching pattern.*absent/);
      } finally {
        fs.rmSync(fixture, { recursive: true, force: true });
      }
    });
  }
});
