#!/usr/bin/env node
'use strict';

// Only use a prepared, disposable integration container with an existing inspector.
// A fresh child owns Mocha globals, compiled module resolution and the portal session.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const suite = 'test/express/services/SavedGridService.test.ts';
const bootstrap = 'test/express.bootstrap.test.cjs';
const titles = Object.freeze([
  "Saved-grid HTTP and Mongo integration enforces browser Admin sessions and valid CSRF tokens through the actual policy chain",
  "Saved-grid HTTP and Mongo integration uses real scoped schema assistance and validates/persists raw read-only GraphQL queries",
  "Saved-grid HTTP and Mongo integration rejects deep variables before writes so create/update cannot poison catalogue loading",
  "Saved-grid HTTP and Mongo integration serializes CRUD/list responses and persists through the managed Mongo repository",
  "Saved-grid HTTP and Mongo integration isolates portal namespaces and forbids another brand while ignoring query/body scope overrides",
  "Saved-grid HTTP and Mongo integration bounds HTTP catalogue pages and keeps entries above 500 accessible with real Mongo cursors",
  "Saved-grid HTTP and Mongo integration admits one concurrent revision update and one concurrent delete, using real atomic Mongo selectors",
  "Saved-grid HTTP and Mongo integration rejects raw definitions and mismatched sort types through HTTP without changing the stored revision"
]);

function verify(report) {
  assert.equal(report.failureCount, 0);
  assert.deepEqual(report.failures, []);
  assert.deepEqual(report.pending, []);
  assert.equal(report.total, titles.length);
  assert.equal(report.ready, true);
  assert.equal(report.closed, true);
  assert.ok(Array.isArray(report.passes));
  assert.deepEqual([...report.passes].sort(), [...titles].sort());
}

function checkEnvironment(root, env) {
  const config = path.join(root, 'support/integration-testing/express-integration.config.cjs');
  if (env.NODE_ENV !== 'integrationtest' || env.RBPORTAL_EXPRESS_TEST_PROFILE !== 'mocha' ||
      env.REDBOX_APPLICATION_CONFIG !== config || env.REDBOX_LOCAL_CONFIG !== undefined ||
      env.REDBOX_ENVIRONMENT_CONFIG !== undefined)
    throw new Error('Expected an isolated Mocha integration runtime');
}

async function runSuite(root, Mocha) {
  const fixture = require(path.join(root, 'test/helpers/portalFixture.cjs'));
  const report = { passes: [], failures: [], pending: [], closed: false };
  class Reporter extends Mocha.reporters.Base {
    constructor(runner, options) {
      super(runner, options);
      report.total = runner.total;
      runner.on('pass', test => report.passes.push(test.fullTitle()));
      runner.on('pending', test => report.pending.push(test.fullTitle()));
      runner.on('fail', (test, error) => report.failures.push({ test: test.fullTitle(), message: error.message }));
    }
  }
  const mocha = new Mocha({ reporter: Reporter, timeout: 120000 });
  // The native root hooks start the session before the suite and await close,
  // including host shutdown and the persistence pool check, even on failures.
  mocha.addFile(path.join(root, bootstrap));
  mocha.addFile(path.join(root, suite));
  let ready = false;
  mocha.suite.beforeEach('require the active native owner', () => {
    assert.ok(fixture.current().owner);
    ready = true;
  });
  await new Promise(resolve => mocha.run(failures => { report.failureCount = failures; resolve(); }));
  report.ready = ready;
  report.closed = Reflect.ownKeys(fixture.portalFixture).length === 0;
  return report;
}

let running = false;
async function launch() {
  const root = process.cwd();
  checkEnvironment(root, process.env);
  if (running) throw new Error('Saved-grid integration already running');
  const dir = path.join(root, '.tmp');
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(fs.realpathSync(dir), dir);
  const target = path.join(dir, 'saved-grid-integration-result.json');
  const temporary = target + '.' + require('node:crypto').randomUUID();
  running = true;
  try {
    fs.rmSync(target, { force: true });
    const report = await new Promise((resolve, reject) => {
      const child = fork(__filename, ['--worker'], {
        cwd: root, execArgv: ['--no-experimental-strip-types'],
        env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.json', TS_NODE_TRANSPILE_ONLY: 'true',
          TS_NODE_COMPILER_OPTIONS: JSON.stringify({ module: 'commonjs', moduleResolution: 'node', esModuleInterop: true }) },
        timeout: 175000, killSignal: 'SIGKILL',
      });
      let value;
      child.on('message', message => { value = message; });
      child.once('error', reject);
      child.once('close', (code, signal) => {
        if (code !== 0 || signal || !value) reject(new Error('Saved-grid worker failed: ' + (signal || code)));
        else resolve(value);
      });
    });
    fs.writeFileSync(temporary, JSON.stringify(report, null, 2), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, target);
    return report;
  } finally {
    running = false;
    fs.rmSync(temporary, { force: true });
  }
}

async function inspect({ fetch, WebSocket } = globalThis) {
  const endpoint = process.env.RBPORTAL_INSPECTOR_URL ?? 'http://127.0.0.1:9876';
  const response = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(10000), redirect: 'error' });
  if (!response.ok) throw new Error('Inspector discovery failed');
  const targets = await response.json();
  if (!Array.isArray(targets) || targets.length !== 1 || !targets[0]?.webSocketDebuggerUrl)
    throw new Error('Expected exactly one integration inspector target');
  const socket = new WebSocket(targets[0].webSocketDebuggerUrl);
  const expression = "process.getBuiltinModule('module').createRequire(process.cwd() + '/app.express.cjs')" +
    "('./support/integration-testing/run-saved-grid-runtime.cjs').launch()";
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Saved-grid integration timed out')), 180000);
      socket.onerror = () => reject(new Error('Inspector connection failed'));
      socket.onclose = () => reject(new Error('Inspector closed before completion'));
      socket.onopen = () => {
        try {
          socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
            params: { expression, awaitPromise: true, returnByValue: true } }));
        } catch (error) { reject(error); }
      };
      socket.onmessage = event => {
        try {
          const message = JSON.parse(event.data);
          if (message.id !== 1) return;
          if (message.error || message.result?.exceptionDetails)
            throw new Error(message.error?.message ?? message.result.exceptionDetails.exception?.description ??
              'Inspector evaluation failed');
          resolve(message.result.result.value);
        } catch (error) { reject(error); }
      };
    });
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

module.exports = { inspect, launch, runSuite, checkEnvironment, verify, titles };
if (require.main === module) {
  const worker = async () => {
    checkEnvironment(process.cwd(), process.env);
    require('ts-node/register');
    require('../../test/helpers/compiledCore.cjs').requireCompiledCore();
    const report = await runSuite(process.cwd(), require('mocha'));
    process.send(report, error => process.exit(error ? 1 : 0));
  };
  const main = async () => {
    const report = await inspect();
    console.log(JSON.stringify(report, null, 2));
    verify(report);
  };
  (process.send && process.argv[2] === '--worker' ? worker() : main()).catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}
