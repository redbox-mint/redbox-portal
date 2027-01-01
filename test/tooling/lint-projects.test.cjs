const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const fixtures = [
  'test/lint-clean.test.ts',
  'test/integration/services/lint-clean.test.ts',
  'test/playwright/forms/lint-clean.spec.ts',
  'test/playwright-harness/lint-clean.test.ts',
  'test/tooling/lint-clean.test.cjs',
  'test/bruno/lint-clean.js',
  'packages/agenda-sqs-backend/test/lint-clean.test.ts',
  'packages/raido/test/lint-clean.test.ts',
  'packages/redbox-core/test/unit/lint-clean.test.ts',
  'packages/redbox-dev-tools/test/lint-clean.test.ts',
  'packages/rva-registry/test/lint-clean.test.ts',
  'packages/sails-hook-redbox-pdfgen/test/lint-clean.test.ts',
  'packages/sails-hook-redbox-storage-mongo/test/unit/lint-clean.test.ts',
  'packages/sails-ng-common/test/unit/lint-clean.test.ts',
  'angular/projects/researchdatabox/app-config/src/app/lint-clean.spec.ts',
  'support/documentation/test/lint-clean.test.ts',
  'support/tools/figshare-metadata-inspector/test/lint-clean.test.ts',
];

void test('type-aware lint accepts a new file in each test tree', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-lint-projects-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(cwd, 'node_modules'), 'dir');

  // Use the checkout's compiler settings in an isolated tree.
  const configs = new Set([
    '.oxlintrc.json',
    'packages/agenda-sqs-backend/tsconfig.test.json',
    'packages/redbox-core/src/lucene-escape-query.d.ts',
    'packages/redbox-core/src/untyped-dependencies.d.ts',
    'packages/redbox-dev-tools/config/tsconfig.base.json',
  ]);
  for (const file of fixtures) {
    for (let directory = path.dirname(file); ; directory = path.dirname(directory)) {
      for (const name of ['package.json', 'tsconfig.json']) {
        const config = path.join(directory, name);
        if (fs.existsSync(path.join(root, config))) configs.add(config);
      }
      if (directory === '.') break;
    }
    const destination = path.join(cwd, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const source = /\.c?js$/.test(file)
      ? 'module.exports = { reviewControl: 1 };\n'
      : 'export const reviewControl = 1;\n';
    fs.writeFileSync(destination, source);
  }
  for (const config of configs) {
    const destination = path.join(cwd, config);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(root, config), destination);
  }

  const result = spawnSync(
    path.join(root, 'node_modules/.bin/oxlint'),
    ['--type-aware', '--format', 'json', ...fixtures],
    {
      cwd,
      encoding: 'utf8',
      timeout: 60_000,
    }
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.number_of_files, fixtures.length);
  assert.deepEqual(report.diagnostics, []);
});
