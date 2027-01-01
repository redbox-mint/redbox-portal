'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const integration = path.resolve(__dirname, '../../support/integration-testing/mocha-compiled-selectors.cjs');
const mocha = path.resolve(__dirname, '../../packages/redbox-dev-tools/bin/run-compiled-mocha.cjs');

test('integration expands source globs and rejects each zero-match selector', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-integration-selectors-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const directory = 'test/integration/services';
  const compiled = `.tmp/integration-tests/${directory}`;
  fs.mkdirSync(path.join(cwd, directory), { recursive: true });
  fs.mkdirSync(path.join(cwd, compiled), { recursive: true });
  for (const name of ['CachePersistence', 'CacheService']) {
    fs.writeFileSync(path.join(cwd, directory, `${name}.test.ts`), '');
    fs.writeFileSync(path.join(cwd, compiled, `${name}.test.js`), '');
  }
  const selector = `${directory}/Cache*.test.[t]s`;
  const run = (...args) => spawnSync(process.execPath, [integration, ...args], { cwd, encoding: 'utf8' });
  const result = run(selector);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), [
    `${compiled}/CachePersistence.test.js`,
    `${compiled}/CacheService.test.js`,
  ]);
  const missing = run(selector, `${directory}/Absent*.test.ts`);
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /Cannot find any files matching pattern.*Absent/);
});

test('a compiled Mocha config cannot mask a missing explicit selector', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-core-selectors-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, '.mocharc.json'), JSON.stringify({ spec: ['present.test.js'] }));
  fs.writeFileSync(path.join(cwd, 'present.test.js'), "it('present', () => {});\n");
  const result = spawnSync(process.execPath, [mocha, '--no-package', 'absent*.test.js'], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Cannot find any files matching pattern.*absent/);
});

test('compiled Mocha rejects TypeScript selectors and shows the configured emit path', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-source-selectors-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'test'));
  fs.mkdirSync(path.join(cwd, 'dist-test/package/test'), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, 'test/tsconfig.json'),
    JSON.stringify({
      compilerOptions: { rootDir: '..', outDir: '../dist-test/package' },
      include: ['*.test.ts'],
    })
  );
  fs.writeFileSync(path.join(cwd, 'test/example.test.ts'), "throw new Error('source executed');\n");
  const compiled = 'dist-test/package/test/example.test.js';
  fs.writeFileSync(path.join(cwd, compiled), "it('compiled example', () => {});\n");
  fs.writeFileSync(path.join(cwd, '.mocharc.json'), JSON.stringify({ spec: [compiled] }));

  for (const args of [['test/example.test.ts'], ['test/*.test.[t]s'], ['--file', 'test/example.test.ts']]) {
    const result = spawnSync(process.execPath, [mocha, '--no-package', ...args], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /TypeScript test selector.*"dist-test\/package\/test\/example\.test\.js"/);
    assert.doesNotMatch(result.stderr, /source executed/);
    assert.doesNotMatch(result.stdout, /passing/);
  }
});

test('compiled Mocha rejects multipart TypeScript extensions during default discovery', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-default-source-discovery-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'test'));
  for (const extension of ['test.ts', 'test.mts', 'test.cts']) {
    fs.writeFileSync(path.join(cwd, `test/example.${extension}`), "it('source executed', () => {});\n");
    fs.writeFileSync(path.join(cwd, '.mocharc.json'), JSON.stringify({ extension: [extension] }));

    const result = spawnSync(process.execPath, [mocha, '--no-package'], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /compiled JavaScript tests explicitly/);
    assert.doesNotMatch(result.stdout, /source executed/);
  }
});
