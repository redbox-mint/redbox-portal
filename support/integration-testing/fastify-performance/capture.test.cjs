'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { imageId, separate, external, validate } = require('./capture.cjs');

test('only complete immutable local image IDs qualify', () => {
  const id = 'sha256:' + 'a'.repeat(64);
  assert.equal(imageId(id), id);
  for (const value of [undefined, '', 'node:26', id.slice(0, -1), id + '1', 'node@' + id])
    assert.throws(() => imageId(value));
});

test('evidence cannot overlap checkout, state or artifacts', () => {
  for (const value of [undefined, '', '.', '/', __dirname, __filename])
    assert.throws(() => external(value));
  for (const pair of [['/a', '/a'], ['/a', '/a/b'], ['/a/b', '/a']])
    assert.throws(() => separate(...pair));
  separate('/a', '/a-b');
});

test('historical and unrelated captures fail before services start', () => {
  assert.throws(() => validate({}, undefined), /F1-express-v1/);
  assert.throws(() => validate({ captureFormat: 'F1-express-v1', base: 'wrong' }), /0c03dbaa/);
});

const { ownership, verify, verifyPorts, vacant } = require('./ownership.cjs');
const { protocol, hash } = require('./protocol.cjs');
const { assertDisposableState } = require('./state.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('even stopped names prevent acquisition without any mutation', () => {
  const calls = [];
  assert.throws(() => vacant(args => {
    calls.push(args);
    return 'fm007-portal';
  }, ['portal']), /collision/);
  assert.deepEqual(calls, [['ps', '-a', '--format', '{{.Names}}']]);
});

test('refuse foreign containers before reset, stop or removal', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fm007-owner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = { STATE: path.join(root, 'fm007-state'), OUTPUT: path.join(root, 'output') };
  assertDisposableState(paths.STATE, { create: true });
  fs.mkdirSync(paths.OUTPUT);
  fs.writeFileSync(path.join(paths.OUTPUT, 'artifact.json'), '{}');
  const id = 'a'.repeat(64);
  const record = { token: require('node:crypto').randomUUID(), ids: { mongo: id },
    binding: hash(JSON.stringify(paths) + hash('{}')) };
  const sentinel = path.join(paths.STATE, 'app');
  fs.writeFileSync(sentinel, 'preserve');
  fs.writeFileSync(path.join(paths.STATE, '.fm007-ownership.json'), JSON.stringify(record));
  const info = { Id: id, Name: '/fm007-mongo', State: { Running: true },
    HostConfig: { NetworkMode: 'host', PidMode: '' },
    Config: { Labels: { 'org.redbox.fm007.run': record.token, 'org.redbox.fm007.run.binding': record.binding } } };
  assert.equal(verify('mongo', record, info, true), id);
  assert.throws(() => verify('mongo', record, { ...info, Id: 'b'.repeat(64) }, true));
  assert.throws(() => verify('mongo', record, { ...info, State: { Running: false } }, true));
  info.Config.Labels['org.redbox.fm007.run'] = 'foreign';
  const calls = [];
  const own = ownership(paths, args => {
    calls.push(args);
    return JSON.stringify([info]);
  });
  for (const operation of [own.beforeSample, own.clean, () => own.remove('mongo')])
    assert.throws(operation, /foreign/);
  assert.deepEqual(calls, Array.from({ length: 3 }, () => ['container', 'inspect', id]));
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve');
});

test('require a unique loopback listener held by the attributed service', () => {
  const row = { port: protocol.mongoPort, address: '0100007F', inode: '123' };
  const owned = ['socket:[123]'];
  verifyPorts('mongo', [row], owned);
  assert.throws(() => verifyPorts('mongo', [row], []), /foreign/);
  assert.throws(() => verifyPorts('mongo', [row, row], owned), /one listener/);
  assert.throws(() => verifyPorts('mongo', [{ ...row, address: '00000000' }], owned), /loopback/);
});
