import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

// Paths in the manifest and in the frozen route index use forward slashes.
const manifest = 'packed-fixtures.json';
type Entry = { file: string; bytes: number; sha256: string; packedSha256: string };
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function entries(root: string): Entry[] {
  const list: Entry[] = JSON.parse(readFileSync(path.join(root, manifest), 'utf8'));
  assert(Array.isArray(list) && list.length, 'Expected a nonempty Fastify fixture manifest');
  for (const [index, entry] of list.entries()) {
    assert.match(entry.file, /^(?:[\w-]+\/)*[\w-]+\.(json|base64)$/);
    assert(!index || list[index - 1].file < entry.file, 'Duplicate or unordered fixture: ' + entry.file);
    assert(Number.isSafeInteger(entry.bytes) && entry.bytes > 0, 'Invalid fixture size: ' + entry.file);
  }
  return list;
}

// Index only the checksums. The golden reader owns all shard and decoded-value caching.
export function fixtureReader(root: string) {
  const list = existsSync(path.join(root, manifest)) ? entries(root) : [];
  const index = new Map(list.map(entry => [entry.file, entry]));
  return (file: string): Buffer => {
    const entry = index.get(file);
    const source = path.join(root, file);
    if (!entry) {
      assert(!existsSync(source + '.br'), 'Unlisted packed fixture: ' + file);
      return readFileSync(source);
    }
    assert(!existsSync(source), 'Duplicate plain and packed fixture: ' + file);
    const packed = readFileSync(source + '.br');
    assert.equal(digest(packed), entry.packedSha256, 'Packed fixture checksum: ' + file);
    const bytes = brotliDecompressSync(packed, { maxOutputLength: entry.bytes });
    assert.equal(bytes.length, entry.bytes, 'Fixture length: ' + file);
    assert.equal(digest(bytes), entry.sha256, 'Fixture checksum: ' + file);
    return bytes;
  };
}

function files(root: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .map(file => file.split(path.sep).join('/'))
    .sort();
}

function inputs(root: string) {
  return files(root).filter(file => {
    // FM-028 and the API document tests import the editable API changes directly.
    if (file === 'api-contract-changes.json' || file === manifest) return false;
    if (file.endsWith('.base64')) return true;
    return (
      file.endsWith('.json') && (file.startsWith('golden/routes/') || statSync(path.join(root, file)).size >= 65536)
    );
  });
}

function write(root: string, file: string, bytes: Buffer | string) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, bytes, { flag: 'wx' });
}

export function packFixtures(root: string, output: string) {
  assert(!existsSync(path.join(root, manifest)), 'Pack from a plain fixture directory');
  mkdirSync(output);
  const list = inputs(root).map(file => {
    const bytes = readFileSync(path.join(root, file));
    const packed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 7 } });
    write(output, file + '.br', packed);
    return { file, bytes: bytes.length, sha256: digest(bytes), packedSha256: digest(packed) };
  });
  write(output, manifest, JSON.stringify(list, null, 2) + '\n');
  verifyFixtures(root, output);
}

function verifyFixtures(root: string, output: string) {
  const names = inputs(root);
  assert.deepEqual(
    entries(output).map(entry => entry.file),
    names
  );
  assert.deepEqual(
    files(output).filter(file => file.endsWith('.br')),
    names.map(file => file + '.br')
  );
  const read = fixtureReader(output);
  for (const file of names) {
    assert(read(file).equals(readFileSync(path.join(root, file))), 'Fixture changed: ' + file);
  }
  return names;
}

export function installFixtures(root: string, output: string) {
  // Recheck the entire selection against the live inputs before removing any originals.
  const names = verifyFixtures(root, output);
  for (const file of [...names.map(name => name + '.br'), manifest]) {
    write(root, file, readFileSync(path.join(output, file)));
  }
  for (const file of names) unlinkSync(path.join(root, file));
}

// Run with Node from source. Use a fresh destination for packing or extracting.
// Extraction restores only the packed inputs, including their original whitespace.
if (import.meta.main) {
  const [, , command, directory, root = path.join(import.meta.dirname, 'fixtures')] = process.argv;
  assert(directory, 'Usage: node packedFixtures.ts --pack|--install|--unpack DIRECTORY [FIXTURE_ROOT]');
  if (command === '--pack') packFixtures(root, directory);
  else if (command === '--install') installFixtures(root, directory);
  else if (command === '--unpack') {
    const read = fixtureReader(root);
    mkdirSync(directory);
    for (const { file } of entries(root)) write(directory, file, read(file));
  } else throw new Error('Unknown fixture command: ' + command);
}
