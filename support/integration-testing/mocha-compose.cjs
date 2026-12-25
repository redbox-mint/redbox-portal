'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { constants } = require('node:os');
const path = require('node:path');

const [suite, action, ...extra] = process.argv.slice(2);
const removeVolumes = action === 'clean' && extra.length === 3 &&
  extra[0] === '-v' && extra[1] === '--timeout' && extra[2] === '180';
if (extra.length && !removeVolumes) {
  console.error('Only clean accepts the optional arguments -v --timeout 180');
  process.exit(2);
}
const prefix = process.env.COMPOSE_PROJECT_NAME || 'redbox';
if (suite !== 'express' || !['ci', 'mount', 'clean'].includes(action) ||
    !/^[a-z0-9][a-z0-9_-]*$/.test(prefix)) {
  console.error('Expected express, ci/mount/clean and a valid Compose project prefix');
  process.exit(2);
}
const root = fs.realpathSync(path.resolve(__dirname, '../..'));
process.chdir(root);
const key = createHash('sha256').update(root).digest('hex').slice(0, 24);
const project = prefix + '-mocha-' + suite + '-' + key;
const file = 'support/integration-testing/docker-compose.mocha.express.yml';
const mounted = action === 'mount';
const service = mounted ? 'redboxportal-mount' : 'redboxportal';
const profiles = action === 'clean' ? ['--profile', 'portal', '--profile', 'mount']
  : ['--profile', mounted ? 'mount' : 'portal'];
const args = ['compose', '-p', project, ...profiles, '-f', file];
const env = { ...process.env, COMPOSE_REMOVE_ORPHANS: 'false', COMPOSE_PROFILES: '',
  COMPOSE_DISABLE_ENV_FILE: '1',
  RBPORTAL_MOCHA_TEST_PATHS: process.env.RBPORTAL_MOCHA_TEST_PATHS || '',
  RBPORTAL_MOCHA_LAYOUT: mounted ? 'mount' : 'image' };
delete env.COMPOSE_ENV_FILES;
if (action === 'ci') env.CI = 'true';

let interrupted = 0;
let running;
let started = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    interrupted ||= 128 + constants.signals[signal];
    // Compose can return zero after a signal. Let teardown finish independently.
    if (running) running.kill(signal);
  });
}

function compose(command, ...options) {
  return new Promise(resolve => {
    const child = spawn('docker', [...args, command, ...options], {
      env, stdio: 'inherit', detached: true,
    });
    child.once('spawn', () => {
      if (command === 'up') {
        started = true;
        running = child;
        if (interrupted) child.kill('SIGTERM');
      }
    });
    child.once('error', error => {
      console.error(error.message);
      if (child.pid) return; // Wait for close after a post-spawn error.
      resolve(error.code === 'ENOENT' ? 127 : 1);
    });
    child.once('close', (status, signal) => {
      running = undefined;
      resolve(status ?? (128 + (constants.signals[signal] || 0)));
    });
  });
}

function directory(relative) {
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if (!fs.lstatSync(current, { throwIfNoEntry: false })) fs.mkdirSync(current);
    if (!fs.lstatSync(current).isDirectory()) throw new Error('Unsafe output directory ' + current);
  }
  return current;
}

function fileUnder(dir, name) {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe output file ' + file);
  return file;
}

let restoreFailed = false;
const permissions = [];
function allowPortal(dir) {
  const uid = mounted ? 1000 : Number(process.env.UID || 1000);
  const gid = mounted ? 1000 : Number(process.env.GID || 1000);
  if (![uid, gid].every(id => Number.isSafeInteger(id) && id >= 0))
    throw new Error('Expected numeric portal UID and GID');
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory()) throw new Error('Unsafe bind root ' + dir);
  // Docker binds start at the leaf. Host parents need no container access.
  const bits = stat.uid === uid ? 0o300 : stat.gid === gid ? 0o030 : 0o003;
  if (uid === 0 || (stat.mode & bits) === bits) return;
  if (stat.uid !== process.geteuid()) throw new Error('Portal cannot write unowned bind root ' + dir);
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  const original = stat.mode & 0o7777;
  try {
    const actual = fs.fstatSync(fd);
    if (actual.dev !== stat.dev || actual.ino !== stat.ino) throw new Error('Bind root changed ' + dir);
    fs.fchmodSync(fd, original | bits | (bits === 0o003 ? 0o1000 : 0));
    permissions.push([fd, original]);
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

async function main() {
  // Both layouts bind the same attachments and email paths. Hold the directory
  // descriptor for the whole lifecycle on hosts with util-linux flock.
  const fd = fs.openSync(root, 'r');
  try {
    if (process.platform === 'linux') {
      const lock = spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'inherit', 'inherit', fd] });
      if (lock.error && lock.error.code !== 'ENOENT') throw lock.error;
      if (!lock.error && lock.status !== 0) throw new Error('Mocha checkout is busy');
    }
    if (action === 'clean') {
      const status = await compose('down', ...(removeVolumes ? ['-v'] : []), '--timeout', '180');
      return interrupted || status;
    }
    const coverage = directory('coverage/mocha-express');
    const junit = directory('.tmp/junit/backend-mocha-express');
    const attachments = directory('.tmp/attachments');
    // Mailpit owns its database. Never grant the portal access on its behalf.
    const email = directory('.tmp/email');
    for (const ending of ['', '-wal', '-shm', '-journal']) fileUnder(email, 'mailpit.db' + ending);
    const evidence = [fileUnder(coverage, 'lcov.info'), fileUnder(junit, 'backend-mocha.xml')];
    const dirs = [coverage, junit, attachments];
    for (const name of ['staging', 'primary', 'figshare']) {
      const child = path.join(attachments, name);
      if (fs.lstatSync(child, { throwIfNoEntry: false })) dirs.push(child);
    }
    for (const dir of dirs) allowPortal(dir);
    if (action === 'ci') {
      for (const file of evidence) fs.rmSync(file, { force: true });
    }
    const up = await compose('up', '--menu=false', '--abort-on-container-exit', '--exit-code-from', service, service);
    const result = interrupted || up;
    if (!started) return result || 1;
    const down = await compose('down', '-v', '--timeout', '180');
    if (down) console.error('Mocha teardown failed for %s (%d)', project, down);
    return result || interrupted || down;
  } finally {
    for (const [handle, mode] of permissions.reverse()) {
      try { fs.fchmodSync(handle, mode); }
      catch (error) { console.error(error.message); restoreFailed = true; }
      finally { fs.closeSync(handle); }
    }
    fs.closeSync(fd);
  }
}

main().then(status => { process.exitCode = status || (restoreFailed ? 1 : 0); }).catch(error => {
  console.error(error.message);
  process.exitCode = interrupted || 1;
});
