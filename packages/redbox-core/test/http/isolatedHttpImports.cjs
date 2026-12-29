'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { registerHooks } = require('node:module');
const { fileURLToPath } = require('node:url');

const core = path.resolve(__dirname, '../..');
const cases = new Map([
  ['ConfigurationMongo.test.ts', 'serves the group without loading Sails, controllers, compatibility or the core barrel'],
  ['IdentityAdministrationMongo.test.ts', 'loads no legacy controller, compatibility service, core barrel or Sails'],
]);

function checkInputs(file) {
  assert(cases.has(file), 'Unexpected probe suite');
  const mongo = process.env.HTTP_PILOT_TEST_MONGO_URL;
  const match = mongo && /^mongodb:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):([1-9][0-9]{0,4})\/sr_p4_http$/.exec(mongo);
  assert(match && Number(match[1]) <= 65535, 'Expected a disposable loopback HTTP pilot Mongo fixture');
  return mongo;
}

async function prove(file) {
  const mongo = checkInputs(file);
  const home = fs.mkdtempSync(path.join('/tmp', 'redbox-http-imports-'));
  try {
    const child = spawn(process.execPath, ['--no-experimental-strip-types', __filename, file], {
      cwd: core,
      detached: process.platform !== 'win32',
      env: {
        PATH: '/usr/bin:/bin',
        HOME: home,
        TMPDIR: home,
        TS_NODE_PROJECT: 'test/tsconfig.json',
        HTTP_PILOT_TEST_MONGO_URL: mongo,
        AWS_EC2_METADATA_DISABLED: 'true',
        NO_PROXY: 'localhost,127.0.0.1',
      },
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    let result = '';
    child.stdio[3].on('data', chunk => { result = (result + chunk).slice(0, 64); });
    let expired = false;
    const deadline = setTimeout(() => {
      expired = true;
      if (!child.pid || child.exitCode !== null) return;
      if (process.platform === 'win32') child.kill('SIGKILL');
      else {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') child.kill('SIGKILL'); }
      }
    }, 150000);
    try {
      const code = await new Promise((resolve, reject) => {
        child.once('error', () => reject(new Error('HTTP import probe could not start')));
        child.once('close', resolve);
      });
      assert(!expired, 'HTTP import probe timed out');
      assert(code === 0 && result === 'passed', 'HTTP import probe failed: ' +
        (['imports', 'fixture', 'discovery', 'bootstrap'].includes(result) ? result : 'abnormal exit'));
    } finally {
      clearTimeout(deadline);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function replay(file) {
  checkInputs(file);
  const forbidden = /\/redbox-core\/src\/(?:compat\/|controllers\/|(?:index|CoreBase|CoreService|CoreController)\.ts$)|\/node_modules\/sails\//;
  let violation = false;
  let phase = 'bootstrap';
  // Keep evidence even when a module is evicted or its import error is caught.
  function observe(url) {
    if (url.startsWith('file:') && forbidden.test(fileURLToPath(url))) violation = true;
  }
  registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      observe(result.url);
      return result;
    },
    load(url, context, next) {
      observe(url);
      return next(url, context);
    },
  });
  function inspectState() {
    if (Reflect.get(globalThis, 'sails') !== undefined ||
        Object.keys(require.cache).some(filename => forbidden.test(filename))) violation = true;
  }
  process.on('exit', () => {
    inspectState();
    if (violation) phase = 'imports';
    if (phase !== 'passed') process.exitCode = 1;
    fs.writeSync(3, phase);
  });

  require('ts-node/register/transpile-only');
  require('chai');
  require('../setup.ts');
  const Mocha = require('mocha');
  const mocha = new Mocha({ reporter: class Quiet {}, forbidOnly: true, forbidPending: true });
  phase = 'discovery';
  mocha.addFile(path.join(__dirname, file));
  mocha.loadFiles();
  mocha.files = [];
  // Replay exactly the requests which precede the original assertion, using
  // their original before/after hooks. Never invoke the spawning case here.
  const suite = mocha.suite.suites[0];
  const boundary = suite.tests.findIndex(test => test.title === cases.get(file));
  assert.equal(boundary, 16);
  const titles = suite.tests.slice(0, boundary).map(test => RegExp.escape(test.fullTitle()));
  mocha.grep(new RegExp('^(?:' + titles.join('|') + ')$'));
  suite.afterEach('inspect standalone imports', inspectState);
  phase = 'fixture';
  const runner = mocha.run(failures => {
    inspectState();
    if (!failures && runner.stats.tests === boundary && runner.stats.passes === boundary &&
        runner.stats.pending === 0) phase = 'passed';
  });
}

if (require.main === module) {
  module.exports = () => { throw new Error('Recursive HTTP probe'); };
  replay(process.argv[2]).catch(() => { process.exitCode = 1; });
} else {
  module.exports = prove;
}
