'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const scope = require('./generated-databases.cjs');
const input = 'mongodb://localhost:27017/sr_p8_generated_institution?retryWrites=false';
function fake(fault = {}) {
  const seen = { checked: [], dropped: [], closed: 0 };
  seen.Client = class {
    constructor(url) { seen.url = url; }
    async connect() { if (fault.connect) throw Error('connect'); }
    db(databaseName) {
      return {
        databaseName,
        listCollections: () => ({ async toArray() {
          const i = seen.checked.push(databaseName) - 1;
          if (fault.reject === i) throw Error('inspect');
          return fault.busy === i ? [{}] : [];
        } }),
        async dropDatabase() {
          seen.dropped.push(databaseName);
          if (fault.drop && seen.dropped.length === 1) throw Error('drop');
        },
      };
    }
    async close() { seen.closed++; }
  };
  return seen;
}

test('reject before connect or exercise, never drop a partially checked set', async () => {
  const untouched = fake();
  await assert.rejects(scope(input.replace('institution', 'other'), untouched.Client, assert.fail));
  await assert.rejects(scope(input + '&dbName=other', untouched.Client, assert.fail));
  assert.equal(untouched.url, undefined);
  for (const fault of [{ connect: true }, { reject: 3 }, ...[0, 1, 2, 3].map(busy => ({ busy }))]) {
    const f = fake(fault);
    let ran = false;
    await assert.rejects(scope(input, f.Client, () => { ran = true; }), /connect|inspect|empty generated/);
    assert.equal(ran, false);
    assert.deepEqual(f.dropped, []);
    assert.equal(f.closed, 1);
  }
});

test('all four configured URLs match preflight and cleanup, independently per run', async () => {
  const used = new Set();
  for (let iteration = 0; iteration < 2; iteration++) {
    const f = fake();
    await scope(input, f.Client, async (primary, ...urls) => {
      assert.equal(urls.length, 4);
      assert.equal(f.url, urls[0]);
      assert.equal(primary.databaseName, f.checked[0]);
      assert.deepEqual(urls.map(url => new URL(url).pathname.slice(1)), f.checked);
      for (const [i, role] of ['portal', 'storage', 'agenda', 'sessions'].entries()) {
        assert.match(f.checked[i], new RegExp('^sr_p8_[a-f0-9]{32}_' + role + '$'));
        assert.equal(new URL(urls[i]).search, '?retryWrites=false');
        assert(!used.has(f.checked[i]));
        used.add(f.checked[i]);
      }
    });
    assert.deepEqual(f.dropped, f.checked);
    assert.equal(f.closed, 1);
  }
  assert.equal(used.size, 8);
});

test('a failed body and first drop preserve both errors and still release every handle', async () => {
  const f = fake({ drop: true });
  await assert.rejects(scope(input, f.Client, async () => { throw Error('body'); }), error => {
    assert.deepEqual(error.errors.map(e => e.message), ['body', 'drop']);
    return true;
  });
  assert.equal(f.checked.length, 4);
  assert.deepEqual(f.dropped, f.checked);
  assert.equal(f.closed, 1);
});
