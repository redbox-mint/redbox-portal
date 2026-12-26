const { current } = require('../../helpers/portalFixture.cjs');
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

type MongoDriver = typeof import('mongodb');
function layout() {
  const value = process.env.RBPORTAL_MOCHA_LAYOUT;
  if (value !== 'image' && value !== 'mount') throw new Error('Expected explicit image or mount layout');
  return value;
}

function pinned(entry: string, name: string, version: string) {
  const { dirname, join } = require('node:path');
  const { existsSync, readFileSync } = require('node:fs');
  let dir = dirname(entry);
  while (true) {
    const file = join(dir, 'package.json');
    if (existsSync(file)) {
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      if (manifest.name === name) {
        assert.strictEqual(manifest.version, version, name);
        return;
      }
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Missing package manifest for ' + name);
    dir = parent;
  }
}

function mounted(local: NodeRequire) {
  const path = local.resolve('mongodb');
  const driver = local('mongodb');
  const bson = local('bson');
  pinned(path, 'mongodb', '7.10.1');
  pinned(local.resolve('bson'), 'bson', '7.3.4');
  pinned(createRequire(path).resolve('bson'), 'bson', '7.3.4');
  assert.strictEqual(driver.ObjectId, createRequire(path)('bson').ObjectId);
  return [driver.BSON, bson];
}

describe('MongoDB driver identity', () => {
  it('checks image module identity or mounted MongoDB and BSON compatibility', () => {
    const mode = layout();
    const codecs = mode === 'mount' ? mounted(require) : [];
    const mongoPath = require.resolve('mongodb');
    const bsonPath = createRequire(mongoPath).resolve('bson');

    for (const consumer of [
      'connect-mongo',
      '@researchdatabox/redbox-core/portal',
      '@researchdatabox/redbox-mcp',
      '@researchdatabox/sails-hook-redbox-storage-mongo',
    ]) {
      const requireFromConsumer = createRequire(require.resolve(consumer));
      if (mode === 'mount') {
        codecs.push(...mounted(requireFromConsumer));
        continue;
      }
      assert.strictEqual(
        requireFromConsumer.resolve('mongodb'),
        mongoPath,
        `${consumer} uses a separate MongoDB install`
      );
      assert.strictEqual(requireFromConsumer.resolve('bson'), bsonPath, `${consumer} uses a separate BSON install`);
    }
    if (mode === 'mount') {
      const hex = '0123456789abcdef01234567';
      for (const source of codecs) {
        for (const target of codecs) {
          const id = new source.ObjectId(hex);
          const encoded = target.serialize({ id });
          const decoded = source.deserialize(encoded);
          assert.strictEqual(decoded.id.toHexString(), hex);
          assert.ok(decoded.id instanceof source.ObjectId);
          assert.strictEqual(target.deserialize(source.serialize({ id })).id.toHexString(), hex);
        }
      }
    }
  });

  it('keeps the shared driver after the Record datastore starts', async () => {
    const { mongoDatabase } = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
    const portalDriver = require('mongodb') as MongoDriver;
    const manager = await mongoDatabase(current().owner, 'redboxStorage');
    const driver = createRequire(require.resolve('@researchdatabox/redbox-core/portal'))('mongodb');
    assert.ok(manager instanceof driver.Db);
    if (layout() === 'image') assert.strictEqual(driver, portalDriver);
    else assert.strictEqual(manager.constructor, driver.Db);
  });
});
