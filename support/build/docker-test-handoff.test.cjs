const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const script = join(__dirname, 'docker-test-handoff.sh');
const content = 'tested-image-archive';
const id = `sha256:${createHash('sha256').update(content).digest('hex')}`;

function run(action, overrides = {}, metadata, tag = 'test') {
  const dir = mkdtempSync(join(tmpdir(), 'test-handoff-'));
  const log = join(dir, 'calls');
  const archivePath = join(dir, 'redbox-portal-' + tag + '.tar');
  const file = archivePath + '.sha256';
  if (metadata !== undefined) writeFileSync(file, metadata);
  if (action === 'receive' && !overrides.MISSING_ARCHIVE)
    writeFileSync(archivePath, overrides.ARCHIVE_CONTENT ?? content);
  writeFileSync(
    join(dir, 'docker'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$TEST_CALLS"
case "$1 $2" in
  'image inspect') echo "\${PULLED_ID:-${id}}" ;;
  'save -o')
    [[ "\${FAIL_SAVE:-}" != true ]] || exit 1
    printf '%s' '${content}' > "$3" ;;
  'load -i') [[ "\${FAIL_LOAD:-}" != true ]] ;;
esac
`,
    { mode: 0o755 }
  );
  try {
    const result = spawnSync('bash', [script, action, tag, dir], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        TEST_CALLS: log,
        REPO: 'example/portal',
        CIRCLE_BRANCH: 'chore/ci-build-speed',
        CIRCLE_TAG: '',
        DOCKER_USER: 'test-user',
        DOCKER_PASS: 'test-password',
        ...overrides,
      },
    });
    return {
      ...result,
      calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
      metadata: existsSync(file) ? readFileSync(file, 'utf8') : undefined,
      archive: existsSync(archivePath),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void test('the test archive is verified before loading without registry access', () => {
  for (const overrides of [{}, { DOCKER_USER: '' }, { DOCKER_PASS: '' }, { CIRCLE_BRANCH: 'develop' }]) {
    const result = run('publish', overrides);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.metadata, `${id}\n`);
    assert.equal(result.archive, true);
    assert.match(
      result.calls.find(c => c.startsWith('save ')),
      /redbox-portal-test.tar redbox-portal:test$/
    );
    assert.ok(result.calls.every(c => !/^(login|push|pull|manifest|buildx) /.test(c)));
    const received = run('receive', overrides, result.metadata);
    assert.equal(received.status, 0, received.stderr);
    assert.ok(received.calls.some(c => c.startsWith('load -i ')));
  }
});

void test('corrupt, substituted or missing archives fail before Docker loads them', () => {
  for (const overrides of [
    { ARCHIVE_CONTENT: `${content}corrupt` },
    { ARCHIVE_CONTENT: 'different-image' },
    { MISSING_ARCHIVE: true },
  ]) {
    const result = run('receive', overrides, `${id}\n`);
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.calls, []);
  }
});

void test('malformed/missing metadata fails before Docker, and failed producers remove stale metadata', () => {
  for (const metadata of [undefined, '', 'invalid\n', `${id}\nextra\n`, `$(touch /tmp/unsafe)\n`]) {
    const result = run('receive', {}, metadata);
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.calls, []);
  }
  const failed = run('publish', { FAIL_SAVE: 'true' }, 'stale metadata');
  assert.notEqual(failed.status, 0);
  assert.equal(failed.metadata, undefined);
});

void test('verified archives still require a successful Docker load', () => {
  assert.notEqual(run('receive', { FAIL_LOAD: 'true' }, `${id}\n`).status, 0);
});

void test('handoff is independent of Docker manifest IDs and config annotations', () => {
  for (const PULLED_ID of ['<no value>', `sha256:${'b'.repeat(64)}`]) {
    const result = run('receive', { PULLED_ID }, `${id}\n`);
    assert.equal(result.status, 0, result.stderr);
  }
});

void test('runtime images travel separately from the test archive and each other', () => {
  for (const tag of ['runtime', 'runtime-pdfgen-test']) {
    const saved = run('publish', {}, undefined, tag);
    assert.equal(saved.status, 0, saved.stderr);
    assert.equal(saved.metadata, id + '\n');
    assert.ok(saved.calls[0].endsWith('/redbox-portal-' + tag + '.tar redbox-portal:' + tag));
    const received = run('receive', {}, saved.metadata, tag);
    assert.equal(received.status, 0, received.stderr);
    assert.ok(received.calls[0].endsWith('/redbox-portal-' + tag + '.tar'));
    const corrupt = run('receive', { ARCHIVE_CONTENT: 'wrong' }, saved.metadata, tag);
    assert.notEqual(corrupt.status, 0);
    assert.deepEqual(corrupt.calls, []);
  }
  assert.notEqual(run('publish', {}, undefined, 'unknown').status, 0);
});
void test('each workspace consumer verifies the archive and each producer persists the checksum', () => {
  const config = readFileSync(join(__dirname, '../../.circleci/config.yml'), 'utf8');
  assert.doesNotMatch(config, /docker (save|load) .*docker-images/);
  for (const [tag, consumers] of [
    ['test', 5],
    ['runtime', 1],
    ['runtime-pdfgen-test', 1],
  ]) {
    assert.equal(config.split('docker-test-handoff.sh receive ' + tag + '\n').length - 1, consumers, tag);
    assert.ok(config.includes('docker-test-handoff.sh publish ' + tag + '\n'));
    assert.ok(config.includes(' - docker-images/redbox-portal-' + tag + '.tar.sha256\n'));
  }
});

const root = join(__dirname, '../..');
function imageStage(name) {
  const stages = readFileSync(join(root, 'Dockerfile'), 'utf8').split(/^FROM /m);
  const stage = stages.find(text => text.split('\n', 1)[0].endsWith(' AS ' + name));
  assert.ok(stage, 'Missing Docker stage ' + name);
  return stage;
}

void test('the lockfile links local workspaces without shadowing them with registry copies', () => {
  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const workspaces = new Map();
  for (const folder of readdirSync(join(root, 'packages'))) {
    const directory = 'packages/' + folder;
    const manifest = join(root, directory, 'package.json');
    if (!existsSync(manifest)) continue;
    const { name } = JSON.parse(readFileSync(manifest, 'utf8'));
    workspaces.set(name, directory);
    const link = packages['node_modules/' + name];
    assert.equal(link?.link, true, name);
    assert.equal(link.resolved, directory, name);
  }
  // A mismatched pin can also install a second copy below the consuming workspace.
  for (const directory of workspaces.values()) {
    const { dependencies, devDependencies } = packages[directory];
    for (const name of Object.keys({ ...dependencies, ...devDependencies })) {
      if (workspaces.has(name))
        assert.equal(packages[directory + '/node_modules/' + name], undefined, directory + ' → ' + name);
    }
  }
});

void test('the runtime receives compiled entry points for all production workspaces, including lazy adapters', () => {
  const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const copies = Array.from(
    imageStage('production_dependencies').matchAll(/\/opt\/redbox-portal\/\.\/(packages\/\S+)/g),
    match => match[1]
  );
  // Follow only production edges. npm also links development workspaces at the root.
  const pending = new Set(['']);
  for (const from of pending) {
    for (const name of Object.keys(packages[from].dependencies ?? {})) {
      const link = packages['node_modules/' + name];
      if (!link?.link || pending.has(link.resolved)) continue;
      const directory = link.resolved;
      pending.add(directory);
      const manifest = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8'));
      const entry = directory + '/' + (manifest.main ?? manifest.exports['.'].default).replace(/^\.\//, '');
      assert.ok(
        copies.some(source => entry === source || entry.startsWith(source + '/')),
        'Missing runtime entry: ' + entry
      );
    }
  }
});

void test('only the test image replaces the production form with the inspectable Playwright bundle', () => {
  const development = imageStage('angular_test_builder');
  assert.match(development, /ng build @researchdatabox\/form --configuration development/);
  const builder = imageStage('builder');
  assert.match(builder, /COPY --from=angular_builder .*\/assets\/angular \.\/assets\/angular/);
  assert.doesNotMatch(builder, /--from=angular_test_builder/);
  assert.doesNotMatch(imageStage('runtime'), /--from=angular_test_builder/);
  const image = imageStage('test');
  for (const target of ['./assets/angular/form', './.tmp/public/angular/form']) {
    assert.ok(
      image.includes('COPY --from=angular_test_builder /opt/redbox-portal/assets/angular/form ' + target + '\n'),
      target
    );
  }
  const runner = readFileSync(join(root, 'support/integration-testing/run-playwright-redbox.sh'), 'utf8');
  assert.ok(runner.includes('cat angular/.nvmrc'), 'Mounted Playwright must select the Angular toolchain');
});
