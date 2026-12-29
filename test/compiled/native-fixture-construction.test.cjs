'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

function probe() {
  const assert = require('node:assert/strict');
  const path = require('node:path');
  const root = '@researchdatabox/redbox-core';
  const guard = require('./test/helpers/compiledCore.cjs');
  if (process.argv[1] === 'explicit') guard.requireCompiledCore();
  assert.throws(() => require.resolve(root), /Comparison import/);
  assert.throws(() => require.resolve('sails'), /Comparison import/);
  for (const name of ['CoreService', 'services/CacheService', 'services/ContrastService', 'services/AttachmentMetadataService'])
    assert.throws(() => require.resolve(root + '/dist/' + name + '.js'), /Comparison module/);

  const installed = path.dirname(require.resolve(root + '/package.json'));
  const { createCache, Contrast, attachments } = require('./test/helpers/expressPorts.cjs');
  const { Cache } = require(root + '/dist/Cache.js');
  assert.equal(Contrast, require(root + '/dist/branding/Contrast.js').Contrast);
  assert.equal(require.resolve(root + '/dist/Cache.js'), path.join(installed, 'dist/Cache.js'));
  const log = { verbose() {}, error: assert.fail };
  const cache = createCache({
    entries: assert.fail, config: { appPath: process.cwd(), custom_cache: { cacheExpiry: 30, checkPeriod: 60 } }, log,
  });
  assert.equal(Object.getPrototypeOf(cache), Cache.prototype);
  const repository = { async findByOid(oid) { assert.equal(this, repository); return [oid]; } };
  const { findByOid } = attachments(repository);
  return (async () => {
    try {
      await cache.bootstrap();
      assert.equal(new Contrast().calculateRatio('#ffffff', '#000000'), 21);
      assert.deepEqual(await findByOid('smoke'), ['smoke']);
      assert.equal(global.sails, undefined);
      assert.equal(Object.keys(require.cache).some(file =>
        /[/\\](?:CoreService|CoreBase|CacheService|ContrastService|AttachmentMetadataService)\.js$/.test(file) ||
        file.startsWith(path.join(installed, 'src') + path.sep)), false);
    } finally { await cache.close(); }
  })();
}

for (const mode of ['preload', 'explicit']) {
  test('native compiled fixture in a fresh process with ' + mode, () => {
    const result = spawnSync(process.execPath, [
      '--require', require.resolve('../helpers/compiledCore.cjs'),
      '-e', '(' + probe.toString() + ')().then(() => console.log("fixture verified"));',
      mode === 'preload' ? require.resolve('../express.bootstrap.test.cjs') : mode,
    ], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, NODE_OPTIONS: '' } });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /fixture verified/);
  });
}
