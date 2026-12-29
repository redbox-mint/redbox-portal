'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const parent = '0c03dbaa1e7542629dcac6068e3b97c69c7c239f';
const root = path.resolve(__dirname, '../../..');
function invokingUser() {
  const uid = process.getuid();
  const gid = process.getgid();
  assert(uid > 0 && gid > 0 && uid === process.geteuid() && gid === process.getegid(),
    'capture requires matching nonzero real and effective UID/GID');
  return { uid, gid };
}
function runtime() {
  assert.equal(process.version, 'v26.15.1');
  const npm = execFileSync('npm', ['--version'], { encoding: 'utf8', timeout: 10000 }).trim();
  assert.equal(npm, '11.20.0');
  return npm;
}
function imageId(value) {
  assert.match(value, /^sha256:[a-f0-9]{64}$/);
  return value;
}
function separate(a, b) {
  for (const [from, to] of [[a, b], [b, a]]) {
    const relative = path.relative(from, to);
    assert(relative === '..' || relative.startsWith('../'), 'paths must be disjoint');
  }
}
function external(value) {
  assert(value && path.isAbsolute(value), 'supply an absolute external path');
  const directory = path.resolve(value);
  separate(root, directory);
  const existing = fs.existsSync(directory) ? directory : path.dirname(directory);
  assert.equal(fs.realpathSync(existing), existing, 'use a real directory without symlinks');
  assert(!fs.lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink());
  return directory;
}
function validate(artifact, image) {
  assert.equal(artifact.captureFormat, 'F1-express-v1');
  assert.equal(artifact.base, parent);
  assert.deepEqual({ uid: artifact.uid, gid: artifact.gid }, invokingUser(), 'capture UID/GID mismatch');
  assert.equal(artifact.sourceHead, process.env.FM007_CAPTURE_SHA);
  assert.deepEqual(artifact.protocol, require('./protocol.cjs').protocol);
  assert.deepEqual(artifact.cells, require('./protocol.cjs').cells);
  assert.match(artifact.sourceHead, /^[a-f0-9]{40}$/);
  assert.equal(artifact.node, process.version);
  assert.equal(artifact.npm, '11.20.0');
  assert.equal(artifact.image, imageId(image));
  imageId(artifact.baseImage);
  assert.deepEqual(artifact.harness, Object.fromEntries(fs.readdirSync(__dirname)
    .filter(name => fs.statSync(path.join(__dirname, name)).isFile())
    .map(name => [name, require('./protocol.cjs').hash(fs.readFileSync(path.join(__dirname, name)))])));
}
module.exports = { parent, invokingUser, runtime, imageId, separate, external, validate };

function locations() {
  const paths = Object.fromEntries(['OUTPUT', 'ARTIFACTS', 'STATE', 'RAW_ARCHIVE'].map(key =>
    [key, external(process.env['FM007_' + key])]));
  const list = Object.values(paths);
  for (const [i, value] of list.entries()) {
    assert(!value.includes(':'), 'unsafe bind mount path');
    for (const other of list.slice(i + 1)) separate(value, other);
  }
  return paths;
}
function current(paths, clean = false) {
  const artifact = JSON.parse(fs.readFileSync(path.join(paths.OUTPUT, 'artifact.json')));
  assert.deepEqual(artifact.locations, paths);
  assert.equal(artifact.archive, path.join(paths.ARTIFACTS, 'express-image.tar.gz'));
  if (!clean) {
    runtime();
    validate(artifact, process.env.FM007_IMAGE);
    for (const file of ['summary.json', 'raw-manifest.json'])
      assert(!fs.existsSync(path.join(paths.OUTPUT, file)), 'capture already reported');
    assert(!fs.existsSync(paths.RAW_ARCHIVE));
    assert(!process.env.FM007_CHECKOUT);
  }
  return artifact;
}
module.exports.locations = locations;
module.exports.current = current;
