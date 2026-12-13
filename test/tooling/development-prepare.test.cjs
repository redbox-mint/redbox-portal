'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
test('development preparation runs declared build scripts and builds the host', t => {
  fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
  const fixture = fs.mkdtempSync(path.join(root, '.tmp', 'development-prepare-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const bin = path.join(fixture, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(root, 'package.json'), path.join(fixture, 'package.json'));
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(
    path.join(bin, 'npm'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts;
const name = process.argv[3];
if (process.argv[2] !== 'run' || !Object.hasOwn(scripts, name)) process.exit(1);
fs.appendFileSync('builds.log', name + '\\n');
`,
    { mode: 0o755 }
  );
  const result = spawnSync('bash', [path.join(root, 'support/development/prepareLocalDev.sh')], {
    cwd: fixture,
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const builds = fs.readFileSync(path.join(fixture, 'builds.log'), 'utf8').trim().split('\n');
  assert.deepEqual(builds, ['compile:server', 'compile:ng-apps', 'webpack']);
  const { scripts, main } = require('../../package.json');
  assert.equal(main, 'app.js');
  assert.equal(scripts.start, 'node app.js');
  assert.equal(scripts.debug, 'node --inspect app.js');
  assert(fs.existsSync(path.join(root, main)));
  assert.equal(scripts['compile:sails'], 'npm run compile:host');
  assert.equal(scripts['compile:host'], './node_modules/.bin/tsc');
  for (const target of ['compile:server', 'compile:all']) {
    // A root install after the package builds prunes their local dev dependencies.
    assert.match(scripts[target], /^npm install .*--strict-peer-deps && npm run compile:raido/);
    const steps = [...scripts[target].matchAll(/npm run ([^ &]+)/g)].map(match => match[1]);
    for (const step of steps) assert(Object.hasOwn(scripts, step), step);
    const core = steps.indexOf('compile:core');
    for (const dep of ['compile:raido', 'compile:rva', 'compile:sails-ng-common', 'compile:agenda-sqs']) {
      assert(steps.includes(dep) && steps.indexOf(dep) < core, dep);
    }
    for (const dep of ['compile:mcp', 'compile:dev-tools', 'compile:storage-mongo', 'compile:dev-hook', 'compile:pdfgen-hook']) {
      assert(steps.indexOf(dep) > core && steps.indexOf(dep) < steps.indexOf('compile:host'), dep);
    }
  }
});

test('first-use development builds the server, Angular and webpack before starting the mount', () => {
  const { scripts } = require('../../package.json');
  assert.equal(scripts['dev:all'], 'npm run compile:all && npm run dev:run');
  assert.equal(scripts['compile:all'], scripts['compile:server'] + ' && npm run compile:ng && npm run webpack');
  assert.match(scripts['dev:run'], /docker compose --profile mount .* up .*rbportal-mount$/);
});
