import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { createHookTsConfig } from '../utils/hook-tsconfig.js';

const require = createRequire(import.meta.url);

const core = path.dirname(require.resolve('@researchdatabox/redbox-core/package.json'));
const existingNodePath = process.env.NODE_PATH?.split(path.delimiter) ?? [];
const nodePaths = [path.resolve(core, '../../node_modules'), path.join(core, 'node_modules'), ...existingNodePath];
const env = {
  ...process.env,
  NODE_PATH: [...new Set(nodePaths.filter(Boolean))].join(path.delimiter),
};
function main(): number {
  const project = createHookTsConfig(process.env.REDBOX_HOOK_TEST_PROJECT ?? 'test/tsconfig.json', true);
  const build = spawnSync(
    process.execPath,
    [path.resolve(import.meta.dirname, '../../bin/build-test-project.cjs'), project],
    {
      stdio: 'inherit',
      env,
    }
  );
  if (build.error) throw build.error;
  if (build.status !== 0) return build.status ?? 1;

  const entry = path.resolve(import.meta.dirname, '../../bin/run-hook-mocha-entry.cjs');
  const resolver = path.resolve(import.meta.dirname, '../../bin/register-hook-test-packages.mjs');
  // Mocha forwards its require list when it respawns for Node options or
  // starts parallel workers.
  const mocha = spawnSync(process.execPath, [entry, project, '--require', resolver, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...env, REDBOX_HOOK_TEST_ROOT: realpathSync(process.cwd()) },
  });
  if (mocha.error) throw mocha.error;
  return mocha.status ?? 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
