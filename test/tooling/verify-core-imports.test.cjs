const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const verifier = path.resolve(__dirname, '../../scripts/verify-core-imports.cjs');

test('rejects private core imports from root entries, tools and other workspaces', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-core-imports-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (file, source) => {
    const target = path.join(cwd, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source + '\n');
  };

  write('app.mjs', "import '@researchdatabox/redbox-core/portal';");
  write('packages/consumer/src/index.ts', "export * from '@researchdatabox/redbox-core/http';");
  write('packages/redbox-core/src/internal.ts', "import '../dist/internal.js';");
  write('support/specs/migration/evidence/probe.cjs', "require('@researchdatabox/redbox-core/dist/internal');");
  write('support/tools/dist/check.cjs', "require('@researchdatabox/redbox-core/dist/internal');");
  write('scripts/example.cjs', "// require('@researchdatabox/redbox-core/dist/internal');");
  write('scripts/public-url.mjs', "await import(new URL('./example.cjs', import.meta.url));");
  write('scripts/public-resolve.mjs', "await import(import.meta.resolve('@researchdatabox/redbox-core/portal'));");
  write(
    'scripts/public-require.mjs',
    "import { createRequire } from 'node:module'; createRequire(import.meta.url)('@researchdatabox/redbox-core/http');"
  );
  write(
    'scripts/resource-url.mjs',
    "export const asset = new URL('../packages/redbox-core/dist/index.js', import.meta.url);"
  );

  const verify = () => spawnSync(process.execPath, [verifier], { cwd, encoding: 'utf8', timeout: 30_000 });
  const good = verify();
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /PASS cross-package core imports/);

  const invalid = {
    'app.mjs': "import './packages/redbox-core/dist/portal.js';",
    'scripts/check.cjs': "require.resolve('@researchdatabox/redbox-core/dist/config');",
    'support/tools/check.mjs': "await import('../../packages/redbox-core/dist/index.js');",
    'support/tools/read.cts': "import read = require('@researchdatabox/redbox-core/dist/read');",
    'support/tools/types.ts': "type Read = import('@researchdatabox/redbox-core/dist/read').Read;",
    'support/tools/resolve.cjs': "require(path.join(root, 'packages', 'redbox-core', 'dist', 'internal'));",
    'support/tools/url.mjs':
      "await import(new URL('../../packages/redbox-core/dist/index.js?fixture', import.meta.url));",
    'scripts/resolved.mjs': "await import(import.meta.resolve('@researchdatabox/redbox-core/dist/config'));",
    'scripts/factory.mjs':
      "import { createRequire } from 'node:module'; createRequire(import.meta.url)('@researchdatabox/redbox-core/dist/config');",
    'scripts/factory-resolve.mjs':
      "import { createRequire } from 'node:module'; createRequire(import.meta.url).resolve('../packages/redbox-core/dist/index.js');",
    'scripts/factory-cjs.cjs':
      "require('node:module').createRequire(__filename)('@researchdatabox/redbox-core/dist/config');",
    'scripts/encoded-url.mjs': "await import(new URL('../%70ackages/redbox-core/dist/index.js', import.meta.url));",
    'packages/consumer/src/internal.ts': "export * from '../../redbox-core/dist/internal.js';",
  };
  for (const [file, source] of Object.entries(invalid)) write(file, source);
  const bad = verify();
  assert.equal(bad.status, 1, bad.stderr);
  const findings = bad.stderr
    .trim()
    .split('\n')
    .map(line => line.split(':1:')[0]);
  assert.deepEqual(findings.sort(), Object.keys(invalid).sort());
});
