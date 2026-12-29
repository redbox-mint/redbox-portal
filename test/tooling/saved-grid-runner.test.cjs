'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { inspect, checkEnvironment, runSuite, titles, verify } = require('../../support/integration-testing/run-saved-grid-runtime.cjs');
const root = path.resolve(__dirname, '../..');
const suite = 'test/express/services/SavedGridService.test.ts';

test('saved-grid requires the disposable native configuration without overrides', () => {
  const env = {
    NODE_ENV: 'integrationtest', RBPORTAL_EXPRESS_TEST_PROFILE: 'mocha',
    REDBOX_APPLICATION_CONFIG: path.join(root, 'support/integration-testing/express-integration.config.cjs'),
  };
  checkEnvironment(root, env);
  for (const key of [...Object.keys(env), 'REDBOX_LOCAL_CONFIG', 'REDBOX_ENVIRONMENT_CONFIG'])
    assert.throws(() => checkEnvironment(root, { ...env, [key]: 'other' }), /isolated/);
});

test('saved-grid evidence requires all native cases once, no pending cases and a drained owner', () => {
  const source = fs.readFileSync(path.join(root, suite), 'utf8');
  const group = source.match(/^describe\('([^']+)'/m)[1];
  const expected = [...source.matchAll(/^  it\('([^']+)'/gm)].map(match => group + ' ' + match[1]);
  assert.equal(expected.length, 8);
  assert.deepEqual(titles, expected);
  const valid = { passes: expected, failures: [], pending: [], total: 8, failureCount: 0, ready: true, closed: true };
  verify(valid);
  for (const change of [{ passes: [] }, { passes: expected.slice(1) }, { passes: [...expected.slice(1), expected[1]] },
    { passes: [...expected, 'extra'] }, { total: 7 }, { failureCount: 1 }, { failures: ['hook'] },
    { pending: ['pending'] }, { ready: false }, { closed: false }])
    assert.throws(() => verify({ ...valid, ...change }));
});

test('saved-grid native root hooks own the fixture through success, failure and rollback', async t => {
  const Mocha = require('mocha');
  for (const scenario of ['pass', 'failure', 'pending', 'startup', 'cleanup']) {
    const work = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'grid-runner-'));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    fs.mkdirSync(path.join(work, 'test/helpers'), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(work, suite)), { recursive: true });
    const helper = 'test/helpers/portalFixture.cjs';
    fs.copyFileSync(path.join(root, helper), path.join(work, helper));
    fs.writeFileSync(path.join(work, 'test/express.bootstrap.test.cjs'), `
      const { session } = require('./helpers/portalFixture.cjs');
      const scenario = ${JSON.stringify(scenario)};
      const owner = {};
      const active = session({
        create: async () => ({ owner, host: {
          initialize: async () => {}, activate: async () => {}, status: () => ({}),
          stop: async () => {
            require('node:fs').appendFileSync(__dirname + '/stops', 'x');
            if (scenario === 'cleanup') throw Error('cleanup');
          },
        } }),
        bind: async (_portal, fixture) => {
          if (scenario === 'startup') throw Error('startup');
          fixture.owner = owner;
        },
        persistenceStatus: () => ({ pools: 0 }),
      });
      before(() => active.start());
      after(() => active.close());
    `);
    fs.writeFileSync(path.join(work, suite), `
      describe('probe', () => {
        it('case', function () {
          require('../../helpers/portalFixture.cjs').current();
          if ('${scenario}' === 'failure') throw Error('case failed');
          if ('${scenario}' === 'pending') this.skip();
        });
      });
    `);
    const report = await runSuite(work, Mocha);
    assert.equal(fs.readFileSync(path.join(work, 'test/stops'), 'utf8'), 'x');
    assert.equal(report.ready, scenario !== 'startup');
    assert.equal(report.closed, true);
    assert.equal(report.total, 1);
    assert.equal(report.failureCount, ['failure', 'startup', 'cleanup'].includes(scenario) ? 1 : 0);
    assert.equal(report.failures.length, report.failureCount);
    assert.deepEqual(report.pending, scenario === 'pending' ? ['probe case'] : []);
    assert.deepEqual(report.passes, ['pass', 'cleanup'].includes(scenario) ? ['probe case'] : []);
  }
});

test('saved-grid inspector rejects ambiguous targets and closes on replies, errors and disconnects', async () => {
  const target = { webSocketDebuggerUrl: 'ws://fixture' };
  const discovery = targets => async () => ({ ok: true, json: async () => targets });
  for (const targets of [[], [target, target], [{}]])
    await assert.rejects(inspect({ fetch: discovery(targets) }), /exactly one/);
  for (const scenario of ['success', 'close', 'error', 'protocol', 'exception', 'invalid']) {
    let closed = 0;
    class Socket {
      constructor(url) {
        assert.equal(url, target.webSocketDebuggerUrl);
        queueMicrotask(() => this.onopen());
      }
      send(data) {
        const { method, params } = JSON.parse(data);
        assert.equal(method, 'Runtime.evaluate');
        assert.equal(params.awaitPromise, true);
        assert.equal(params.returnByValue, true);
        assert.match(params.expression, /run-saved-grid-runtime\.cjs'\)\.launch\(\)/);
        this.onmessage({ data: '{"id":2}' });
        if (scenario === 'close') return this.onclose();
        if (scenario === 'error') return this.onerror();
        if (scenario === 'invalid') return this.onmessage({ data: '{' });
        const reply = scenario === 'exception' ? { result: { exceptionDetails: {} } } :
          scenario === 'protocol' ? { error: { message: 'failed' } } : { result: { result: { value: 'ok' } } };
        this.onmessage({ data: JSON.stringify({ id: 1, ...reply }) });
      }
      close() { closed++; }
    }
    const result = inspect({ fetch: discovery([target]), WebSocket: Socket });
    if (scenario === 'success') assert.equal(await result, 'ok');
    else await assert.rejects(result);
    assert.equal(closed, 1);
  }
});
