'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const runner = path.resolve(__dirname, '../../packages/redbox-core/scripts/test-http-controllers.cjs');
const source = 'test/http/fastify';
const emitted = `dist-test/redbox-core/${source}`;
const names = Array.from({ length: 10 }, (_, index) => `spec-${String(index + 1).padStart(2, '0')}`);

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-controller-runner-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, source), { recursive: true });
  fs.mkdirSync(path.join(cwd, emitted), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'dist-test/redbox-core/test/setup.js'), '');
  fs.symlinkSync(path.resolve(__dirname, '../../node_modules'), path.join(cwd, 'node_modules'), 'dir');
  for (const name of names) {
    fs.writeFileSync(path.join(cwd, source, `${name}.test.ts`), '');
    fs.writeFileSync(
      path.join(cwd, emitted, `${name}.test.js`),
      `it('${name}', () => console.log('executed ${name}'));\n`
    );
  }
  const run = (env, args) =>
    spawnSync(process.execPath, [runner, ...args], { cwd, env, encoding: 'utf8', timeout: 20_000 });
  const local = { ...process.env };
  delete local.CIRCLE_NODE_INDEX;
  delete local.CIRCLE_NODE_TOTAL;
  delete local.HTTP_CONTROLLER_JUNIT_DIR;
  return {
    cwd,
    run: (...args) => run(local, args),
    report: dir => run({ ...local, HTTP_CONTROLLER_JUNIT_DIR: dir }, []),
    worker: (index, total, ...args) =>
      run({ ...local, CIRCLE_NODE_INDEX: String(index), CIRCLE_NODE_TOTAL: String(total) }, args),
  };
}

function assertRunsOnce(result) {
  assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr);
  const executed = Array.from(result.stdout.matchAll(/^executed (spec-\d+)$/gm), match => match[1]);
  assert.deepEqual(executed, ['spec-10', ...names.slice(0, -1)]);
  assert.match(result.stdout, /HTTP controllers: 10 specs in 2 groups, 0 groups failed/);
}

void test('controller runner fails before executing tests when a source spec has no emitted file', t => {
  const { cwd, run } = fixture(t);
  fs.unlinkSync(path.join(cwd, emitted, 'spec-04.test.js'));
  const result = run();
  assert.equal(result.status, 1, result.error?.message ?? result.stdout + result.stderr);
  assert.match(result.stderr, /Missing compiled HTTP controller specs/);
  assert.match(result.stderr, /dist-test\/redbox-core\/test\/http\/fastify\/spec-04\.test\.js/);
  assert.doesNotMatch(result.stdout, /^executed /m);
});

void test('controller runner deduplicates real paths and excludes stale output from discovery', t => {
  const { cwd, run } = fixture(t);
  const priority = `${emitted}/spec-10.test.js`;
  fs.symlinkSync(priority, path.join(cwd, 'alias.test.js'));
  fs.writeFileSync(path.join(cwd, emitted, 'stale.test.js'), "throw new Error('stale spec executed');\n");
  assertRunsOnce(run('--file', 'alias.test.js', '--file', priority, priority));
});

void test('controller runner executes an extensionless priority spec once and first', t => {
  const { run } = fixture(t);
  assertRunsOnce(run('--file', `${emitted}/spec-10.test`));
});

void test('CircleCI workers divide complete batches after resolving priority files', t => {
  const { worker } = fixture(t);
  const results = [0, 1].map(index => worker(index, 2, '--file', `${emitted}/spec-10.test.js`));
  for (const result of results) assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(results[0].stdout, /8 specs in 1 group/);
  assert.match(results[1].stdout, /2 specs in 1 group/);
  const executed = results.flatMap(result =>
    Array.from(result.stdout.matchAll(/^executed (spec-\d+)$/gm), match => match[1])
  );
  assert.deepEqual(executed, ['spec-10', ...names.slice(0, -1)]);
});

void test('invalid or empty CircleCI workers fail before running any tests', t => {
  const { worker } = fixture(t);
  for (const [index, total] of [
    [2, 2],
    [0, 0],
    [2, 3],
    ['invalid', 2],
  ]) {
    const result = worker(index, total);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid HTTP controller worker/);
    assert.doesNotMatch(result.stdout, /^executed /m);
  }
});

void test('controller reports preserve a failed batch and the following successful batch', t => {
  const { cwd, report } = fixture(t);
  fs.writeFileSync(
    path.join(cwd, emitted, 'spec-01.test.js'),
    "it('first batch', () => { throw new Error('fixture failure'); });"
  );
  const dir = path.join(cwd, 'junit');
  const result = report(dir);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'controllers-1.xml'), 'utf8'), /fixture failure/);
  assert.match(fs.readFileSync(path.join(dir, 'controllers-2.xml'), 'utf8'), /spec-10/);
});
