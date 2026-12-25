const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('Express Mocha selection preserves explicit args, environment paths, defaults and coverage', t => {
  const root = path.resolve(__dirname, '../..');
  mkdirSync(path.join(root, '.tmp'), { recursive: true });
  const fixture = mkdtempSync(path.join(root, '.tmp/mocha-runner-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  mkdirSync(path.join(fixture, 'support/integration-testing'), { recursive: true });
  mkdirSync(path.join(fixture, 'bin'), { recursive: true });
  mkdirSync(path.join(fixture, 'node_modules/.bin'), { recursive: true });
  copyFileSync(
    path.join(root, 'support/integration-testing/run-mocha-express.sh'),
    path.join(fixture, 'support/integration-testing/run-mocha-express.sh')
  );
  writeFileSync(path.join(fixture, 'bin/node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(
    path.join(fixture, 'node_modules/.bin/nyc'),
    `#!/bin/sh
    exec '${process.execPath}' -e 'process.stdout.write(JSON.stringify(process.argv.slice(1)))' -- "$@"
  `,
    { mode: 0o755 }
  );
  writeFileSync(path.join(fixture, 'bin/npm'), '#!/bin/sh\n[ "$*" = "run test:named-query:types" ] || exit 12\nexit "${TYPE_STATUS:-0}"\n', { mode: 0o755 });
  const fs = require('node:fs');
  const shell = fs.readFileSync(path.join(fixture, 'support/integration-testing/run-mocha-express.sh'), 'utf8');
  const inventory = shell.split("<<'FROZEN_SUITES'\n")[1].split('FROZEN_SUITES\n')[0];
  assert.equal(require('node:crypto').createHash('sha256').update(inventory).digest('hex'),
    '0030179f243753cffa74657ca2f3297cd5fdd392eb274bd86ed3da8b1be9d612');
  const pinned = inventory.trimEnd().split('\n');
  assert.equal(new Set(pinned).size, 107);
  const base = path.join(fixture, 'test/express');
  for (const name of pinned) {
    mkdirSync(path.dirname(path.join(base, name)), { recursive: true });
    writeFileSync(path.join(base, name), '');
  }
  mkdirSync(path.join(base, 'deep/nested'), { recursive: true });
  const lookup = path.join(fixture, 'test/express/services/PortalLookupScope.test.ts');
  mkdirSync(path.dirname(lookup), { recursive: true });
  writeFileSync(lookup, '');
  for (const scenario of [
    { env: '', args: [], expected: ['test/express/**/*.test.ts'] },
    { env: 'test/express/one.test.ts\n test/express/two.test.ts', args: [], expected: ['test/express/one.test.ts', 'test/express/two.test.ts'] },
    { env: 'test/ignored.test.ts', args: ['test/explicit.test.ts'], expected: ['test/explicit.test.ts'] },
  ]) {
    const coverage = path.join(fixture, 'coverage/mocha');
    const output = execFileSync('bash', ['support/integration-testing/run-mocha-express.sh', ...scenario.args], {
      cwd: fixture,
      env: {
        ...process.env,
        CI: 'false',
        TYPE_STATUS: '0',
        RBPORTAL_MOCHA_LAYOUT: 'image',
        PATH: path.join(fixture, 'bin') + ':' + process.env.PATH,
        RBPORTAL_MOCHA_TEST_PATHS: scenario.env,
        RBPORTAL_COVERAGE_DIR: coverage,
        NYC_OUTPUT: path.join(fixture, 'nyc'),
      },
      encoding: 'utf8',
    });
    const args = JSON.parse(output);
    assert.deepEqual(args.slice(args.indexOf('test/express.bootstrap.test.cjs') + 1), scenario.expected);
    assert.equal(args[args.indexOf('--report-dir') + 1], coverage);
    assert.ok(args.includes('--reporter=lcov'));
    assert.ok(args.includes('--fail-zero'));
  }
  const { spawnSync } = require('node:child_process');
  const { readFileSync, existsSync } = require('node:fs');
  const runner = 'support/integration-testing/run-mocha-express.sh';
  const config = 'test/integration/.mocharc.js';
  const proof = 'support/integration-testing/verify-mocha-reports.cjs';
  const coverage = path.join(fixture, 'coverage/mocha');
  const report = path.join(fixture, '.tmp/junit/backend-mocha/backend-mocha.xml');
  const info = path.join(coverage, 'lcov.info');
  mkdirSync(path.dirname(report), { recursive: true });
  mkdirSync(path.join(fixture, 'test/integration'), { recursive: true });
  copyFileSync(path.join(root, config), path.join(fixture, config));
  copyFileSync(path.join(root, proof), path.join(fixture, proof));
  // Run the actual verifier with the actual reporter config. Only the app and NYC are simulated.
  writeFileSync(path.join(fixture, 'bin/node'), `#!/bin/sh
if [ "$1" = "${proof}" ]; then exec "${process.execPath}" "$@"; fi
exit "${'$'}{APP_STATUS:-0}"
`, { mode: 0o755 });
  writeFileSync(path.join(fixture, 'node_modules/.bin/nyc'), `#!/bin/sh
printf '%s\\n' "$@" > invocation
if [ "$OMIT_XML" != yes ]; then printf '%s' "$XML" > .tmp/junit/backend-mocha/backend-mocha.xml; fi
if [ "$OMIT_INFO" != yes ]; then printf '%s' "$INFO" > "$RBPORTAL_COVERAGE_DIR/lcov.info"; fi
exit "$NYC_STATUS"
`, { mode: 0o755 });
  const xml = '<testsuite name="Mocha Tests" tests="2" failures="0" errors="0" skipped="1">' +
    '<testcase classname="suite" name="works" time="0.001"/><testcase classname="suite" name="pending" time="0"><skipped/></testcase></testsuite>';
  const infoText = 'TN:\nSF:src/app.js\nFN:1,start\nFNF:1\nFNH:1\nFNDA:1,start\nDA:1,1\nLF:1\nLH:1\nBRF:0\nBRH:0\nend_of_record\n';
  const run = (changes, expected, script = runner, params = []) => {
    writeFileSync(report, xml);
    writeFileSync(info, infoText);
    const result = spawnSync('bash', [script, ...params], {
      cwd: fixture, encoding: 'utf8',
      env: {
        PATH: path.join(fixture, 'bin') + ':' + process.env.PATH,
        CI: 'true', TYPE_STATUS: '0', NYC_STATUS: '0', XML: xml, INFO: infoText,
        RBPORTAL_COVERAGE_DIR: coverage, NYC_OUTPUT: path.join(fixture, 'nyc'), ...changes,
      },
    });
    assert.equal(result.status, expected, result.stderr);
  };
  run({}, 0);
  const args = readFileSync(path.join(fixture, 'invocation'), 'utf8').trim().split('\n');
  assert.equal(args[args.indexOf('--config') + 1], config);
  assert.deepEqual(args.slice(-2), ['test/express.bootstrap.test.cjs', 'test/express/**/*.test.ts']);
  for (const XML of ['', 'garbage', '<!-- <testcase name="bogus"/> -->', xml.slice(0,-1),
    xml.replace('tests="2"', 'tests="4"'), xml.replace('time="0.001"/>','time="0.001"><failure/></testcase>'),
    xml.replace('skipped="1"', 'skipped="2"').replace('time="0.001"/>','time="0.001"><skipped/></testcase>')])
    run({ XML }, 1);
  for (const INFO of ['', 'TN:fixture', infoText.replace('end_of_record', ''), infoText.replace('LF:1', 'LF:2'),
    infoText.replace('DA:1,1\nLF', 'DA:1,0\nLF').replace('LH:1','LH:0'), infoText + 'SF:incomplete.js\n'])
    run({ INFO }, 1);
  run({ OMIT_XML: 'yes' }, 1);
  assert(!existsSync(report));
  run({ OMIT_INFO: 'yes' }, 1);
  assert(!existsSync(info));
  run({ TYPE_STATUS: '17' }, 17);
  assert(!existsSync(report) && !existsSync(info));
  run({ APP_STATUS: '18' }, 18);
  run({ NYC_STATUS: '19', XML: '', INFO: '' }, 19);
  assert(args.includes('--no-experimental-strip-types') && args.includes('ts-node/register'));
  assert(args.includes('./test/helpers/compiledCore.cjs'));
  run({ NYC_STATUS: '23' }, 23);
  run({ TYPE_STATUS: '24' }, 24);
  const suite = path.join(base, pinned[0]);
  rmSync(suite);
  run({}, 1);
  writeFileSync(suite, '');
  writeFileSync(path.join(base, 'deep/nested/unexpected.test.ts'), '');
  run({}, 1);
  rmSync(path.join(base, 'deep/nested/unexpected.test.ts'));
  run({}, 0);
  const peer = path.join(base, pinned[1]);
  const third = path.join(base, pinned[2]);
  const outside = path.join(fixture, 'outside');
  writeFileSync(outside, '');
  const reject = () => {
    rmSync(path.join(fixture, 'invocation'), { force: true });
    run({}, 1);
    assert(!existsSync(path.join(fixture, 'invocation')));
    assert(!existsSync(report) && !existsSync(info));
  };
  for (const filter of ['test/integration/root.test.ts', 'test/express/../integration/root.test.ts',
    '--require', 'test/express/root.test.ts --config', '  ']) {
    rmSync(path.join(fixture, 'invocation'), { force: true });
    run({ RBPORTAL_MOCHA_TEST_PATHS: filter }, 1);
    assert(!existsSync(path.join(fixture, 'invocation')));
  }
  const rootExtra = path.join(base, 'root.test.ts');
  writeFileSync(rootExtra, '');
  reject();
  rmSync(rootExtra);
  rmSync(lookup);
  reject();
  for (const [env, params, expected] of [
    ['test/express/root.test.ts', [], 'test/express/root.test.ts'],
    ['ignored.test.ts', ['test/express/deep/one.test.ts'], 'test/express/deep/one.test.ts'],
  ]) {
    run({ RBPORTAL_MOCHA_TEST_PATHS: env }, 0, runner, params);
    assert.deepEqual(readFileSync(path.join(fixture, 'invocation'), 'utf8').trim().split('\n').slice(-2),
      ['test/express.bootstrap.test.cjs', expected]);
  }
  for (const wrong of ['PortalLookupScope.test.ts', 'deep/nested/replacement.test.ts']) {
    const substitute = path.join(fixture, 'test/express', wrong);
    writeFileSync(substitute, '');
    reject();
    rmSync(substitute);
  }
  writeFileSync(lookup, '');
  for (const [victim, alias] of [[lookup, peer], [lookup, outside], [peer, third],
    [suite, peer], [suite, third], [third, outside]]) {
    rmSync(victim);
    reject();
    for (const link of [fs.symlinkSync, fs.linkSync]) {
      link(alias, victim);
      reject();
      rmSync(victim);
    }
    writeFileSync(victim, '');
  }
  const services = path.dirname(lookup);
  fs.renameSync(services, services + '-saved');
  fs.symlinkSync(services + '-saved', services);
  reject();
  rmSync(services);
  fs.renameSync(services + '-saved', services);
  const unknown = path.join(fixture, 'test/express/unexpected.test.ts');
  writeFileSync(unknown, '');
  reject();
  rmSync(peer);
  reject();
  rmSync(unknown);
  writeFileSync(peer, '');
  run({}, 0);
  const scripts = require('../../package.json').scripts;
  const launcher = 'support/integration-testing/mocha-compose.cjs';
  copyFileSync(path.join(root, launcher), path.join(fixture, launcher));
  writeFileSync(path.join(fixture, 'bin/node'), `#!/bin/sh
if [ "$1" = "${launcher}" ] || [ "$1" = "${proof}" ]; then exec "${process.execPath}" "$@"; fi
exit 0
`, {mode: 0o755});
  writeFileSync(path.join(fixture, 'bin/docker'), `#!/bin/sh
[ "$COMPOSE_REMOVE_ORPHANS" = false ] || exit 15
[ "$COMPOSE_DISABLE_ENV_FILE" = 1 ] && [ -z "$COMPOSE_PROFILES$COMPOSE_ENV_FILES" ] || exit 16
echo "$*" >> compose.log
case " $* " in
  *" up "*) if [ -n "$INTERRUPT" ]; then kill -TERM "$PPID"; exit 0; fi ;;
esac
case " $* " in
  *" up "*) exit "$UP_STATUS" ;;
  *" down "*) exit "$DOWN_STATUS" ;;
  *) exit 13 ;;
esac
`, { mode: 0o755 });
  for (const lane of ['ci', 'mount', 'express:ci', 'express:mount']) {
    for (const [up, down, expected] of [[0,0,0], [0,21,21], [22,0,22], [22,21,22]]) {
      writeFileSync(path.join(fixture, 'compose.log'), '');
      const result = spawnSync('bash', ['-c', scripts['test:mocha:' + lane]], {
        cwd: fixture, env: { PATH: path.join(fixture, 'bin') + ':' + process.env.PATH,
          UP_STATUS: String(up), DOWN_STATUS: String(down) },
      });
      assert.equal(result.status, expected);
      assert.match(readFileSync(path.join(fixture, 'compose.log'), 'utf8'), / up .*\n.* down .*\n$/);
    }
  }
  const invoke = (cwd, lane, prefix, status = 0, extra = {}) => {
    writeFileSync(path.join(cwd, 'compose.log'), '');
    const result = spawnSync('bash', ['-c', scripts['test:mocha:' + lane]], {
      cwd, timeout: 10000, encoding: 'utf8',
      env: { PATH: path.join(fixture, 'bin') + ':' + process.env.PATH,
        COMPOSE_PROJECT_NAME: prefix, COMPOSE_REMOVE_ORPHANS: 'true', COMPOSE_PROFILES: 'foreign', COMPOSE_ENV_FILES: 'other.env',
        UP_STATUS: '0', DOWN_STATUS: '0', ...extra },
    });
    assert.equal(result.status, status, result.stderr);
    const calls = readFileSync(path.join(cwd, 'compose.log'), 'utf8').trim().split('\n').filter(Boolean);
    assert.equal(calls.length, status === 2 ? 0 : lane.endsWith('clean') ? 1 : 2);
    const projects = calls.map(line => {
      assert(!line.includes('--remove-orphans'));
      assert(line.includes('docker-compose.mocha.express.yml'));
      return line.match(/^compose -p ([a-z0-9_-]+) /)[1];
    });
    if (calls.length) {
      assert.match(calls.at(-1), / down /);
      assert.equal(new Set(projects).size, 1);
    }
    return projects[0];
  };
  const other = path.join(fixture, 'another checkout');
  mkdirSync(path.join(other, 'support/integration-testing'), {recursive:true});
  copyFileSync(path.join(root, launcher), path.join(other, launcher));
  const assets = path.join(fixture, 'coverage/mocha/private.txt');
  writeFileSync(assets, 'keep', {mode:0o600});
  const nativeCompose = readFileSync(path.join(root, 'support/integration-testing/docker-compose.mocha.express.yml'), 'utf8');
  assert.equal(nativeCompose.split('run-mocha-express.sh').length - 1, 2);
  assert.doesNotMatch(nativeCompose, /run-mocha-redbox|container_name:|env_file:/);
  for (const bind of ['coverage/mocha-express:/tmp/coverage/mocha', 'backend-mocha-express:/mnt/junit',
    'test:/mnt/source/test:ro', 'packages:/mnt/source/packages:ro']) assert(nativeCompose.includes(bind), bind);
  const project = invoke(fixture, 'ci', 'team');
  assert.equal(project, invoke(fixture, 'mount', 'team'));
  assert.equal(project, invoke(fixture, 'clean', 'team'));
  assert.notEqual(project, invoke(other, 'ci', 'team'));
  assert.notEqual(project, invoke(fixture, 'ci', 'other'));
  const express = invoke(fixture, 'express:mount', 'team');
  assert.equal(project, express);
  assert.match(project, /^team-mocha-express-[a-f0-9]{24}$/);
  assert.equal(scripts['test:mocha'], scripts['test:mocha:mount']);
  assert.equal(scripts['test:mocha:express'], scripts['test:mocha:express:mount']);
  assert.match(scripts['test:record-schema-rollout:runtime'], /test\/express\/services\/RecordsService\.test\.ts/);
  assert.equal(express, invoke(fixture, 'express:ci', 'team'));
  assert.equal(express, invoke(fixture, 'express:clean', 'team'));
  invoke(fixture, 'ci', 'team', 143, {INTERRUPT:'yes', DOWN_STATUS:'21'});
  invoke(fixture, 'clean', 'team', 21, {DOWN_STATUS:'21'});
  invoke(fixture, 'clean', 'bad prefix', 2);
  assert.equal(readFileSync(assets, 'utf8'), 'keep');
  assert.equal(require('node:fs').statSync(assets).mode & 0o777, 0o600);
  writeFileSync(path.join(fixture, config), 'module.exports={reporter:"xunit","reporter-option":"output=elsewhere.xml"};');
  run({}, 1);
});

test('native Mocha uses isolated settings and read-only source mounts', t => {
  const fs = require('node:fs');
  const root = path.resolve(__dirname, '../..');
  const source = mkdtempSync(path.join(require('node:os').tmpdir(), 'mocha-settings-'));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const config = 'support/integration-testing/express-integration.config.cjs';
  mkdirSync(path.join(source, path.dirname(config)), { recursive: true });
  mkdirSync(path.join(source, 'config/env'), { recursive: true });
  copyFileSync(path.join(root, config), path.join(source, config));
  writeFileSync(path.join(source, 'config/env/integrationtest.js'),
    'module.exports = {brandingConfigurationDefaults:{auth:{fixture:true}}};');
  for (const profile of ['mocha', 'unknown']) {
    const result = require('node:child_process').spawnSync(process.execPath, ['-e', `
      const assert = require('node:assert/strict');
      const config = require('./${config}');
      assert.equal(config.brandingConfigurationDefaults.auth.fixture, true);
      assert.equal(config.solr.cores.default.options.host, 'solr');
      assert.equal(config.emailnotification.settings.serverOptions.host, 'email');
      assert.equal(config.recordtype.dataPublication.packageType, 'dataPublication');
      assert.equal(config.recordSchema.enabled, true);
      assert.equal(config.datastores.mongodb.url, 'mongodb://mongodb:27017/redbox-portal');
    `], { cwd: source, encoding: 'utf8', env: { RBPORTAL_EXPRESS_TEST_PROFILE: profile } });
    if (profile === 'mocha') assert.equal(result.status, 0, result.stderr);
    else {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Unknown integration profile/);
    }
  }
  const compose = fs.readFileSync(path.join(root, 'support/integration-testing/docker-compose.mocha.express.yml'), 'utf8');
  assert.doesNotMatch(compose, /\.\.\/\.\.:\/opt\/redbox-portal|:\/opt\/redbox-portal\/config\//);
  assert.match(compose, /RBPORTAL_EXPRESS_TEST_PROFILE=mocha/);
  for (const line of compose.split('\n').filter(line => line.includes(':/mnt/source/'))) assert.ok(line.endsWith(":ro'"));
  assert.ok(compose.includes('attachments:/attachments'));
});

test('native mount verifies source before staging and isolates the build from host dependencies', t => {
  const fs = require('node:fs');
  const tools = path.resolve(__dirname, '../../support/integration-testing');
  const shell = fs.readFileSync(path.join(tools, 'run-mocha-express.sh'), 'utf8');
  const steps = ['verify_suites /mnt/source', 'stage mocha', 'cd "$work"', 'verify_suites "$PWD"',
    'npm ci --include=dev --ignore-scripts --strict-peer-deps', 'npm run webpack', 'npm run test:named-query:types',
    'node app.express.cjs --maintenance=indexes:ensure'];
  let previous = -1;
  for (const step of steps) {
    const index = shell.indexOf(step);
    assert(index > previous, step);
    previous = index;
  }
  const source = mkdtempSync(path.join(require('node:os').tmpdir(), 'mocha-stage-'));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const helper = 'support/integration-testing/playwright-build-state.cjs';
  mkdirSync(path.dirname(path.join(source, helper)), { recursive: true });
  copyFileSync(path.join(tools, path.basename(helper)), path.join(source, helper));
  const put = name => {
    mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
    writeFileSync(path.join(source, name), 'original');
  };
  const inputs = ['test/express.bootstrap.test.cjs', 'test/express/services/example.test.ts',
    'test/integration/helpers/named-query-lifecycle.fixtures.ts', 'test/integration/tsconfig.named-query.json',
    'packages/redbox-core/src/index.ts'];
  const excluded = ['packages/redbox-core/node_modules/host/index.js', 'packages/redbox-core/dist/index.js',
    'config/local.js', 'test/express/link.ts'];
  inputs.forEach(put);
  excluded.slice(0, -1).forEach(put);
  fs.symlinkSync(path.join(source, 'config/local.js'), path.join(source, excluded.at(-1)));
  const stage = () => execFileSync(process.execPath, [helper, 'stage', 'mocha'],
    { cwd: source, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const work = stage();
  assert.match(work, /^\/tmp\/redbox-portal-[a-zA-Z0-9]+$/);
  t.after(() => rmSync(work, {recursive:true, force:true}));
  for (const name of inputs) assert.equal(fs.readFileSync(path.join(work, name), 'utf8'), 'original');
  for (const name of excluded) assert(!fs.existsSync(path.join(work, name)), name);
  writeFileSync(path.join(work, inputs[0]), 'changed');
  assert.equal(fs.readFileSync(path.join(source, inputs[0]), 'utf8'), 'original');
  put('.npmrc');
  assert.throws(stage, /Unexpected npm configuration/);
});

test('Mocha honors host ownership and the effective writer class before Compose starts', t => {
  const fs = require('node:fs');
  const {spawnSync} = require('node:child_process');
  const work = mkdtempSync(path.join(require('node:os').tmpdir(), 'mocha-owner-'));
  t.after(() => rmSync(work, {recursive:true, force:true}));
  const launcher = 'support/integration-testing/mocha-compose.cjs';
  const file = p => path.join(work, p);
  for (const dir of ['bin', 'support/integration-testing', '.tmp/email', '.tmp/attachments/staging',
    '.tmp/junit/backend-mocha', '.tmp/junit/backend-mocha-express', 'coverage/mocha', 'coverage/mocha-express'])
    mkdirSync(file(dir), {recursive:true});
  copyFileSync(path.resolve(__dirname, '../..', launcher), file(launcher));
  const data = ['.tmp/email/mailpit.db', '.tmp/attachments/staging/keep', 'coverage/mocha/keep'];
  for (const p of data) writeFileSync(file(p), 'preserved', {mode:0o600});
  const parents = ['.tmp', '.tmp/junit', 'coverage', '.tmp/email'];
  for (const p of parents) fs.chmodSync(file(p), 0o750);
  const preload = file('modes.cjs');
  // Model the root-owned CI directories even under a privileged test runner.
  writeFileSync(preload, [
    "const fs = require('node:fs'), cp = require('node:child_process');",
    "const original = fs.lstatSync, kind = process.env.SCENARIO;",
    "process.geteuid = () => 2001;",
    "fs.lstatSync = (p, ...rest) => {",
    "  const stat = original(p, ...rest);",
    "  if (!stat || !stat.isDirectory()) return stat;",
    "  stat.uid = kind === 'group' ? 2001 : 0;",
    "  stat.gid = kind === 'group' ? 1000 : 0;",
    "  stat.mode = kind === 'group' ? 0o40755 : kind === 'blocked' ? 0o40700 : 0o40777;",
    "  return stat;",
    "};",
    "fs.chmodSync = () => { throw Error('unexpected pathname chmod'); };",
    "fs.fchmodSync = (fd, mode) => {",
    "  if (kind !== 'group') throw Error('chmod on nonowned directory');",
    "  fs.appendFileSync('modes', mode.toString(8) + '\\n');",
    "};",
    "if (kind === 'spawn-error') cp.spawn = (cmd, args) => {",
    "  fs.appendFileSync('attempt', args.join(' ') + '\\n');",
    "  const child = new (require('node:events').EventEmitter)();",
    "  process.nextTick(() => child.emit('error', Object.assign(Error('missing'), {code:'ENOENT'})));",
    "  return child;",
    "};",
  ].join('\n'));
  writeFileSync(file('bin/docker'), [
    '#!/bin/sh',
    'echo "$*" >> calls',
    'case " $* " in',
    ' *" up "*)',
    '  if [ "$SCENARIO" = race ]; then',
    '    "$NODE" support/integration-testing/mocha-compose.cjs express clean 2>busy',
    '    echo "$?" > nested-status',
    '  fi ;;',
    'esac',
    'exit 0',
  ].join('\n'), {mode:0o755});
  function run(scenario, status, suite = 'express', action = 'ci') {
    writeFileSync(file('calls'), '');
    writeFileSync(file('modes'), '');
    const result = spawnSync(process.execPath, ['-r', preload, launcher, suite, action], {
      cwd:work, encoding:'utf8', timeout:10000,
      env:{PATH:file('bin') + ':' + process.env.PATH, SCENARIO:scenario, NODE:process.execPath,
        UID:'1000', GID:'1000'},
    });
    assert.equal(result.status, status, result.stderr);
    const calls = fs.readFileSync(file('calls'), 'utf8');
    if (status) assert.equal(calls, '');
    else assert.match(calls, /^[^\n]* up .*\n[^\n]* down .*\n$/);
  }
  run('ci-root', 0);
  run('ci-root', 0, 'express', 'mount');
  run('blocked', 1);
  run('group', 0);
  assert.deepEqual(fs.readFileSync(file('modes'), 'utf8').trim().split('\n'),
    ['775','775','775','775','755','755','755','755']);
  run('spawn-error', 127);
  assert.match(fs.readFileSync(file('attempt'), 'utf8'), /^[^\n]* up [^\n]*\n$/);
  if (process.platform === 'linux' && spawnSync('flock', ['--version']).status === 0) {
    run('race', 0);
    assert.equal(fs.readFileSync(file('nested-status'), 'utf8').trim(), '1');
    assert.match(fs.readFileSync(file('busy'), 'utf8'), /checkout is busy/);
  }
  for (const p of ['.tmp/email/mailpit.db-wal', '.tmp/attachments/primary', 'coverage/mocha-express/lcov.info',
    '.tmp/junit/backend-mocha-express/backend-mocha.xml']) {
    fs.symlinkSync(file('coverage/mocha/keep'), file(p));
    run('ci-root', 1, 'express');
    assert.ok(fs.lstatSync(file(p)).isSymbolicLink());
    fs.unlinkSync(file(p));
  }
  fs.renameSync(file('.tmp/email'), file('.tmp/original-mail'));
  fs.symlinkSync(file('.tmp/original-mail'), file('.tmp/email'));
  run('ci-root', 1);
  run('ci-root', 1, 'express', 'mount');
  fs.unlinkSync(file('.tmp/email'));
  fs.renameSync(file('.tmp/original-mail'), file('.tmp/email'));
  for (const p of parents) assert.equal(fs.statSync(file(p)).mode & 0o777, 0o750);
  for (const p of data) {
    assert.equal(fs.readFileSync(file(p), 'utf8'), 'preserved');
    assert.equal(fs.statSync(file(p)).mode & 0o777, 0o600);
  }
});

test('Mocha clean accepts only ordinary cleanup or the exact CI volume cleanup', t => {
  const fs = require('node:fs');
  const {spawnSync} = require('node:child_process');
  const root = mkdtempSync(path.join(require('node:os').tmpdir(), 'mocha clean-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const launcher = 'support/integration-testing/mocha-compose.cjs';
  const scripts = require('../../package.json').scripts;
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'docker-args');
  mkdirSync(bin);
  mkdirSync(path.dirname(path.join(root, launcher)), {recursive:true});
  copyFileSync(path.resolve(__dirname, '../..', launcher), path.join(root, launcher));
  writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$@" >> docker-args\nexit "$DOWN_STATUS"\n',
    {mode:0o755});
  const key = require('node:crypto').createHash('sha256').update(fs.realpathSync(root)).digest('hex').slice(0,24);
  for (const action of ['ci', 'mount', 'clean']) {
    const result = spawnSync(process.execPath, [launcher, 'sails', action], {
      cwd: root, env: { PATH: bin + ':' + process.env.PATH },
    });
    assert.equal(result.status, 2);
    assert.equal(fs.existsSync(log), false);
  }
  for (const name of ['test:mocha:', 'test:mocha:express:']) {
    const suite = 'express';
    const file = 'support/integration-testing/docker-compose.mocha.express.yml';
    const expected = ['compose', '-p', 'team-mocha-' + suite + '-' + key,
      '--profile', 'portal', '--profile', 'mount', '-f', file, 'down'];
    const invoke = (action, extra, accepted, down = 0) => {
      rmSync(log, {force:true});
      assert.equal(scripts[name + action], 'exec node ' + launcher + ' ' + suite + ' ' + action);
      // npm consumes its separator. Pass the remaining argv without shell expansion.
      const result = spawnSync(process.execPath, [launcher, suite, action, ...extra], {
        cwd:root, timeout:10000, encoding:'utf8',
        env:{PATH:bin + ':' + process.env.PATH, COMPOSE_PROJECT_NAME:'team', DOWN_STATUS:String(down)},
      });
      assert.equal(result.status, accepted ? down : 2, result.stderr);
      if (!accepted) return assert.equal(fs.existsSync(log), false);
      const actual = fs.readFileSync(log, 'utf8').trimEnd().split('\n');
      assert.deepEqual(actual, [...expected, ...(extra.length ? ['-v'] : []), '--timeout', '180']);
    };
    const ci = ['-v','--timeout','180'];
    invoke('clean', [], true);
    invoke('clean', ci, true);
    invoke('clean', ci, true, 23);
    for (const extra of [['-v'], ['--timeout','180'], ['-v','--timeout'], ['-v','--timeout','179'],
      ['-v','--timeout','0180'], ['--volumes','--timeout','180'], ['-v','--timeout=180'],
      ['--timeout','180','-v'], ['-v --timeout 180'], ['--',...ci], [...ci,'-v'],
      ['-p','foreign'], ['--project-name','foreign'], ['--remove-orphans'], [...ci,'--remove-orphans'],
      [...ci,'-p','foreign'], ['-f','other.yml'], ['']]) invoke('clean', extra, false);
    for (const action of ['ci','mount']) {
      invoke(action, ci, false);
      invoke(action, ['--project-name','foreign'], false);
    }
  }
});
