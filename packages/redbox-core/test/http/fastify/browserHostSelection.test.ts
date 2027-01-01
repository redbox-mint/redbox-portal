import { createRequire } from 'node:module';
import { sourceDirectory } from '../../support/source-paths.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);

const root = path.resolve(sourceDirectory(import.meta.dirname), '../../../../..');
const { assertStartedHost } = require(path.join(root, 'support/integration-testing/playwright-host.cjs'));
describe('tested-image Fastify executable', () => {
  it('launches the production CLI through the public package entry point', () => {
    const executable = pathToFileURL(path.join(root, 'app.mjs')).href;
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
      import { registerHooks } from 'node:module';
      registerHooks({
        resolve(specifier, context, next) {
          if (specifier === '@researchdatabox/redbox-core/portal') {
            return {
              shortCircuit: true,
              url: 'data:text/javascript,export function runPortalCli({ appPath }) { console.log(JSON.stringify(appPath)); }'
            };
          }
          return next(specifier, context);
        }
      });
      await import(${JSON.stringify(executable)});
    `,
      ],
      { encoding: 'utf8', timeout: 3000 }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout), root);
  });
  const ready = JSON.stringify({ msg: 'Fastify host ready.', pid: 17, time: 123 });
  it('proves activation from the current portal log', () => {
    assert.deepEqual(assertStartedHost('non-JSON build output\n' + ready), { host: 'fastify', pid: 17, time: 123 });
  });
  for (const log of ['', JSON.stringify({ msg: 'Another host ready.' }), ready + '\n' + ready])
    it(`refuses missing or ambiguous startup evidence ${log}`, () =>
      assert.throws(() => assertStartedHost(log), /Playwright host mismatch/));
});
