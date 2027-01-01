import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixtureReader, installFixtures, packFixtures } from './packedFixtures.js';

describe('Fastify packed fixtures', () => {
  let directory: string;
  let root: string;
  let packed: string;
  const shard = 'golden/routes/shared-v00.json';
  const body = 'golden/bodies/example.base64';
  const original = Buffer.from('{ "v00": ["é", null, {"$undefined":true}] }\r\n');
  const wire = Buffer.from('AAEC/w==\n');

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'fastify-fixtures-'));
    root = path.join(directory, 'fixtures');
    packed = path.join(directory, 'packed');
    mkdirSync(path.join(root, 'golden/routes'), { recursive: true });
    mkdirSync(path.join(root, 'golden/bodies'));
    writeFileSync(path.join(root, shard), original);
    writeFileSync(path.join(root, body), wire);
    writeFileSync(path.join(root, 'small.json'), '{}');
    packFixtures(root, packed);
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('reproduces the manifest and every compressed byte, retaining small plain files', () => {
    const second = path.join(directory, 'second');
    packFixtures(root, second);
    for (const file of [shard + '.br', body + '.br', 'packed-fixtures.json']) {
      assert.deepEqual(readFileSync(path.join(second, file)), readFileSync(path.join(packed, file)));
    }
    assert.deepEqual(fixtureReader(root)(shard), original);
    installFixtures(root, packed);
    const read = fixtureReader(root);
    assert.deepEqual(read(shard), original);
    assert.deepEqual(read(body), wire);
    assert.equal(read('small.json').toString(), '{}');
  });

  it('rejects changed inputs before installing anything', () => {
    writeFileSync(path.join(root, shard), '{}');
    assert.throws(() => installFixtures(root, packed), /Fixture changed/);
    assert.deepEqual(fixtureReader(root)(body), wire);
    assert.equal(fixtureReader(root)(shard).toString(), '{}');
  });

  it('loads only the requested file and fails closed on damage, duplicates and missing shards', () => {
    const read = fixtureReader(packed);
    writeFileSync(path.join(packed, shard + '.br'), 'corrupt');
    assert.deepEqual(read(body), wire);
    assert.throws(() => read(shard), /Packed fixture checksum/);
    writeFileSync(path.join(packed, shard), original);
    assert.throws(() => read(shard), /Duplicate plain and packed/);
    unlinkSync(path.join(packed, shard));
    unlinkSync(path.join(packed, shard + '.br'));
    assert.throws(() => read(shard), /ENOENT/);
  });

  it('checks the original checksum independently and rejects ambiguous or unindexed entries', () => {
    const manifest = path.join(packed, 'packed-fixtures.json');
    const [first, second] = JSON.parse(readFileSync(manifest, 'utf8'));
    writeFileSync(manifest, JSON.stringify([{ ...first, sha256: second.sha256 }, second]));
    assert.throws(() => fixtureReader(packed)(body), /Fixture checksum/);
    writeFileSync(manifest, JSON.stringify([first, first]));
    assert.throws(() => fixtureReader(packed), /Duplicate/);
    writeFileSync(manifest, JSON.stringify([first]));
    assert.throws(() => fixtureReader(packed)(shard), /Unlisted/);
  });
});
