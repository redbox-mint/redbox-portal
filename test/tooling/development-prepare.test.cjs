'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
test('development preparation installs the workspaces and builds the host before Angular', t => {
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
const args = process.argv.slice(2);
const [command, name] = args;
if (command !== 'ci' && (command !== 'run' || !Object.hasOwn(scripts, name))) process.exit(1);
fs.appendFileSync('npm.log', JSON.stringify(args) + '\\n');
`,
    { mode: 0o755 }
  );
  const result = spawnSync('bash', [path.join(root, 'support/development/prepareLocalDev.sh')], {
    cwd: fixture,
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const calls = fs
    .readFileSync(path.join(fixture, 'npm.log'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(calls, [
    ['ci', '--ignore-scripts', '--strict-peer-deps'],
    ['run', 'compile:server'],
    ['run', 'compile:ng-apps'],
    ['run', 'webpack'],
  ]);
  const { scripts } = JSON.parse(fs.readFileSync(path.join(fixture, 'package.json'), 'utf8'));
  assert.match(scripts['compile:server'], /(?:^|&&)\s*npm run compile:host\s*(?:&&|$)/);
});
