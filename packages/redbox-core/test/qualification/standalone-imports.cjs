'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');

for (const entry of ['@researchdatabox/redbox-core/portal', '@researchdatabox/redbox-core/http/express',
  '@researchdatabox/sails-hook-redbox-storage-mongo/extension']) {
  test('isolated compiled import of ' + entry, () => {
    const result = spawnSync(process.execPath, ['-e', String.raw`
      const assert = require('node:assert/strict');
      const Module = require('node:module');
      const load = Module._load;
      Module._load = function (name, parent, ...args) {
        assert(!['sails', '@researchdatabox/redbox-core'].includes(name), name);
        const file = Module._resolveFilename(name, parent).replaceAll('\\', '/');
        assert.doesNotMatch(file, /\/redbox-core\/(?:src\/|dist\/(?:compat\/|controllers\/|(?:index|CoreBase|CoreService|CoreController)\.js$))|\/node_modules\/sails\//);
        return load.call(this, name, parent, ...args);
      };
      const signals = () => ['SIGINT', 'SIGTERM'].map(name => process.listenerCount(name));
      const before = signals();
      require(process.argv[1]);
      assert.deepEqual(signals(), before);
      assert.equal(global.sails, undefined);
    `, entry], { cwd: __dirname, encoding: 'utf8', timeout: 30000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  });
}

test('installed storage persistence subpaths resolve to the compiled files', () => {
  const { realpathSync } = require('node:fs');
  const { dirname, join } = require('node:path');
  const storage = '@researchdatabox/sails-hook-redbox-storage-mongo';
  const root = dirname(realpathSync(require.resolve(storage + '/package.json')));
  for (const name of ['preflight', 'PrismaStorage']) {
    const subpath = 'dist/persistence/' + name;
    const resolved = realpathSync(require.resolve(storage + '/' + subpath));
    assert.equal(resolved, realpathSync(require.resolve(storage + '/' + subpath + '.js')));
    assert.equal(resolved, realpathSync(join(root, subpath + '.js')));
  }
});
