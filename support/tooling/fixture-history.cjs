'use strict';
// Offline pack/restore for the reviewed migration snapshot. No Git history or network required.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');

const checkout = path.resolve(__dirname, '../..');
const history = 'support/specs/fixture-history';
const archive = history + '/evidence.gz';
const manifest = history + '/manifest.json';
const fixtures = 'test/fixtures/sails-retirement';
const configurations = ['configuration-acceptance.json', 'configuration-inventory.json'].map(
  name => fixtures + '/' + name
);
const outputs = [manifest, archive, ...configurations.map(file => file + '.gz')];
const revision = '8d884527f0615b30ffa7459b35f5aef67e4adc0b';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = bytes => ({ bytes: bytes.length, sha256: sha256(bytes) });

function read(root, file) {
  const full = path.join(root, file);
  assert.equal(fs.realpathSync(full), full, 'Expected a regular path: ' + full);
  return fs.readFileSync(full);
}

function write(root, file, bytes) {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  assert.equal(fs.realpathSync(path.dirname(full)), path.dirname(full));
  fs.writeFileSync(full, bytes, { flag: 'wx' });
}

function sources(root) {
  const fastify = 'support/specs/fastify-migration/evidence/';
  return [
    ...fs.globSync(fastify + 'FM-007-data/*/result.json', { cwd: root }),
    ...fs.globSync(fastify + 'FM-{013,031,032,040,050}-browser/**/*.{png,json}', { cwd: root }),
    ...['summary', 'summary-initial', 'installed-packages', 'resource-summaries'].map(
      name => fastify + 'FM-007-data/' + name + '.json'
    ),
    fastify + 'FM-047-data/comparison.json',
    fastify + 'FM-047-data/r5-comparison.json',
    fastify + 'FM-043-test-accounting.json',
    ...['', '-r8', '-r9'].map(suffix => fastify + 'FM-043-authorization-mutations' + suffix + '.json'),
    'support/specs/waterline-retirement/evidence/inventory.json',
    'support/specs/waterline-retirement/evidence/waterline-mongo8.ejson',
    'support/specs/prisma-cache-persistence/evidence/p5/operational.json',
    fixtures + '/http-acceptance.json',
    fixtures + '/released-v5-p4-results.json',
  ]
    .map(file => file.replaceAll(path.sep, '/'))
    .sort();
}

// Bind all original names, order, lengths and hashes independently of the compressed representation.
// A changed manifest must never authorize a switch or restore to arbitrary paths.
function checkSnapshot(files) {
  assert.equal(
    sha256(JSON.stringify(files)),
    'af6c21836a747b53014a0e15fff00926b8cccc09032d89bc4c324e830a72fab9',
    'Unexpected migration snapshot'
  );
}

function pack(root, destination) {
  const files = [...sources(root), ...configurations].map(file => ({ path: file, ...identity(read(root, file)) }));
  checkSnapshot(files);
  const historyFiles = files.slice(0, -configurations.length);
  const packed = {};
  function compress(name, data) {
    const bytes = gzipSync(data, { level: 9 });
    packed[name] = identity(bytes);
    write(destination, name, bytes);
  }
  compress(archive, Buffer.concat(historyFiles.map(file => read(root, file.path))));
  for (const file of configurations) compress(file + '.gz', read(root, file));
  write(destination, manifest, JSON.stringify({ revision, packed, files }, null, 2) + '\n');
}

function unpack(root) {
  const record = JSON.parse(read(root, manifest));
  assert.equal(record.revision, revision);
  checkSnapshot(record.files);
  const result = new Map();
  function expand(name, files) {
    const compressed = read(root, name);
    assert.deepEqual(identity(compressed), record.packed[name], name);
    const size = files.reduce((sum, file) => sum + file.bytes, 0);
    const data = gunzipSync(compressed, { maxOutputLength: size });
    assert.equal(data.length, size, name);
    let offset = 0;
    for (const file of files) {
      const bytes = data.subarray(offset, offset + file.bytes);
      assert.equal(sha256(bytes), file.sha256, file.path);
      result.set(file.path, bytes);
      offset += file.bytes;
    }
  }
  expand(archive, record.files.slice(0, -configurations.length));
  for (const file of record.files.slice(-configurations.length)) expand(file.path + '.gz', [file]);
  return result;
}

function compare(files, root) {
  for (const [file, bytes] of files) assert(read(root, file).equals(bytes), 'Original differs: ' + file);
}

function install(root, destination) {
  const files = unpack(root);
  compare(files, destination);
  for (const file of outputs) write(destination, file, read(root, file));
  // Verify the new copies in place before retiring a single uncompressed input.
  compare(unpack(destination), destination);
  for (const file of files.keys()) fs.unlinkSync(path.join(destination, file));
}

if (require.main === module) {
  const [action, argument, source] = process.argv.slice(2);
  if (action === 'pack' && argument) {
    const root = source ? fs.realpathSync(source) : checkout;
    const destination = path.resolve(argument);
    pack(root, destination);
    compare(unpack(destination), root);
  } else if (action === 'switch' && argument) {
    install(fs.realpathSync(argument), checkout);
  } else if (action === 'verify') {
    const files = unpack(argument ? fs.realpathSync(argument) : checkout);
    if (source) compare(files, fs.realpathSync(source));
    console.log('Verified ' + files.size + ' files');
  } else if (action === 'restore' && argument) {
    const files = unpack(source ? fs.realpathSync(source) : checkout);
    const destination = path.resolve(argument);
    fs.mkdirSync(destination);
    for (const [file, bytes] of files) write(destination, file, bytes);
    compare(files, destination);
  } else if (action === 'show' && argument) {
    const bytes = unpack(source ? fs.realpathSync(source) : checkout).get(argument);
    assert(bytes, 'Unknown fixture: ' + argument);
    process.stdout.write(bytes);
  } else {
    throw new Error(
      'Use pack OUT [ORIGINALS], verify [PACKED [ORIGINALS]], restore NEW_DIR [PACKED], show PATH [PACKED] or switch PACKED'
    );
  }
}
