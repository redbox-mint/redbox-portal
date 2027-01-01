const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

function check(tests, url = 'mongodb://127.0.0.1') {
  return spawnSync(
    process.execPath,
    [
      '-e',
      `
    const { mochaHooks } = require('./required-suites.cjs');
    const tests = ${JSON.stringify(tests)};
    mochaHooks.afterAll.call({test:{parent:{eachTest(fn){
      for(const [name,state] of tests) fn({fullTitle:()=>name,state});
    }}}});
  `,
    ],
    {
      cwd: __dirname,
      encoding: 'utf8',
      env: { REDBOX_REQUIRED_SUITES: 'storage', MONGO_TEST_URL: url },
    }
  );
}
const target = 'Atomic Figshare source intent and guarded record writes';
void test('a passing unrelated suite cannot hide missing or skipped storage tests', () => {
  const unrelated = ['A different integration', 'passed'];
  assert.match(check([unrelated]).stderr, /Missing required suite/);
  for (const state of ['pending', 'failed', undefined]) {
    assert.match(
      check([unrelated, [target + ' successful', 'passed'], [target + ' omitted', state]]).stderr,
      /Missing successful test/
    );
  }
  assert.match(check([], '').stderr, /Missing disposable MONGO_TEST_URL/);
  assert.equal(check([[target, 'passed'], unrelated]).status, 0);
});
