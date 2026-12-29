'use strict';
const assert = require('node:assert/strict');
module.exports = (base, prefix) => {
  assert(prefix === '' || prefix === '/portal');
  const parsed = new URL(base);
  assert.equal(parsed.hostname, '127.0.0.1');
  assert(Number(parsed.port) >= 1024);
  assert.equal(base, 'http://127.0.0.1:' + parsed.port + prefix);
  const env = { REDBOX_NATIVE_BRUNO_BASE: base, NO_PROXY: '127.0.0.1,localhost' };
  return { base, env };
};

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const reviewed = require('./nativeBruno.inputs.json');

// Developer mode is limited to the reviewed requests and their local scripts.
// Never let a collection .env override the independently supplied base URL.
module.exports.run = async (node, argv, options) => {
  const shared = path.resolve(__dirname, '../../../../test/bruno');
  const cli = path.join(shared, 'node_modules/@usebruno/cli/bin/bru.js');
  assert(node === process.execPath && argv[0] === cli && argv[1] === 'run');
  assert(fs.realpathSync(cli) === cli);
  assert(require(path.join(shared, 'node_modules/@usebruno/cli/package.json')).version === '4.4.0');
  const key = options.cwd === shared ? 'shared' : path.basename(options.cwd);
  assert(Object.hasOwn(reviewed, key));
  const source = key === 'shared' ? shared : path.join(__dirname, 'fixtures', key);
  assert(options.cwd === source && fs.realpathSync(source) === source);
  const args = argv.slice(2);
  const requests = [];
  const values = new Map();
  while (args.length) {
    const arg = args.shift();
    if (arg === '--reporter-skip-all-headers') continue;
    if (arg === '--env') {
      assert(args.shift() === 'int-test');
    } else if (arg === '--env-var') {
      const match = /^(host|token|apiUserId|dmpOid|existingLocationsOid)=([a-zA-Z0-9.:/_=-]+)$/.exec(args.shift());
      assert(match && !values.has(match[1]));
      values.set(match[1], match[2]);
    } else {
      assert(key === 'shared' && arg.endsWith('.bru') && Object.hasOwn(reviewed.shared, arg));
      requests.push(arg);
    }
  }
  const env = { NO_PROXY: 'localhost,127.0.0.1,keycloak' };
  const base = values.get('host');
  const oidc = requests.some(file => file.startsWith('6 - '));
  if (oidc) {
    assert(requests.every(file => file.startsWith('6 - ')) && base === 'http://localhost:1500');
    assert(options.env.OIDC_TEST_ISSUER === 'http://keycloak:8080/realms/redbox');
    const addresses = await require('node:dns').promises.lookup('keycloak', { all: true });
    assert(addresses.length && addresses.every(item => item.address === '127.0.0.1'));
  } else {
    assert(base === options.env.REDBOX_NATIVE_BRUNO_BASE);
    env.REDBOX_NATIVE_BRUNO_BASE = module.exports(base, base.endsWith('/portal') ? '/portal' : '').base;
  }
  if (key === 'shared') assert(requests.length > 0);
  const work = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'core-bruno-'));
  try {
    const cwd = path.join(work, 'collection');
    fs.mkdirSync(cwd);
    for (const [file, digest] of Object.entries(reviewed[key])) {
      if (key === 'shared' && file.endsWith('.bru') && !requests.includes(file)) continue;
      const original = path.resolve(source, file);
      assert(original.startsWith(source + path.sep) && fs.realpathSync(original) === original);
      const bytes = fs.readFileSync(original);
      assert(createHash('sha256').update(bytes).digest('hex') === digest, 'Review changed Bruno fixture');
      const copy = path.join(cwd, file);
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fs.writeFileSync(copy, bytes, { flag: 'wx', mode: 0o600 });
    }
    fs.mkdirSync(path.join(cwd, 'environments'));
    const vars = Array.from(values, ([name, value]) => '  ' + name + ': ' + value);
    fs.writeFileSync(path.join(cwd, 'environments/native.bru'), ['vars {', ...vars, '}', ''].join('\n'), { mode: 0o600 });
    const flags = ['--env', 'native', '--sandbox', 'developer', '--disable-cookies', '--reporter-skip-all-headers', '--reporter-skip-body'];
    try {
      return await exec(node, [cli, 'run', ...requests, ...flags], {
        cwd, timeout: 30000, maxBuffer: 1024 * 1024,
        env: { ...env, HOME: work, TMPDIR: work, PATH: '/usr/bin:/bin' },
      });
    } catch {
      throw new Error('Native Bruno execution failed for ' + key);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
};
