'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

const inputs = {
  recordtype: 'support/integration-testing/comparison-recordtype-solr-multi-core-example.js',
  solr: 'support/integration-testing/comparison-solr-multi-core-example.js',
  emailnotification: 'test/resources/config/emailnotification.js',
};

function regular(file) {
  assert.equal(fs.realpathSync(file), file, file);
  assert.ok(fs.lstatSync(file).isFile(), file);
}

// Only the prepared image supplies dependencies. Remap image workspace links
// to the staged local packages so their own relative imports stay together.
function linkGraph(image, work, relative) {
  const source = path.join(image, relative);
  if (!fs.existsSync(source)) return;
  const target = path.join(work, relative);
  fs.mkdirSync(target);
  for (const name of fs.readdirSync(source)) {
    const entry = path.join(source, name);
    const dest = path.join(target, name);
    if (name.startsWith('@') && fs.lstatSync(entry).isDirectory()) {
      linkGraph(image, work, path.join(relative, name));
      continue;
    }
    const actual = fs.realpathSync(entry);
    const local = path.relative(path.join(image, 'packages'), actual);
    const linked = fs.lstatSync(entry).isSymbolicLink() && /^[a-z0-9_-]+$/i.test(local);
    const resolved = linked ? path.join(work, 'packages', local) : entry;
    if (linked) regular(path.join(resolved, 'package.json'));
    fs.symlinkSync(resolved, dest);
  }
}

function copyOutput(source, dest) {
  assert.equal(fs.realpathSync(source), source, source);
  assert.ok(fs.lstatSync(source).isDirectory(), source);
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(source)) {
    if (name.startsWith('.') || name === 'node_modules' || /\.(pem|key|pfx|p12|jks)$/i.test(name)) continue;
    const file = path.join(source, name);
    const output = path.join(dest, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) copyOutput(file, output);
    else {
      regular(file);
      fs.copyFileSync(file, output, fs.constants.COPYFILE_EXCL);
    }
  }
}

function prepare(work, source, image) {
  for (const dir of [work, source, image]) assert.equal(fs.realpathSync(dir), dir);
  assert.match(work, /^\/tmp\/redbox-portal-[a-zA-Z0-9]+$/);
  regular(path.join(work, '.prepared-input'));
  regular(path.join(image, 'node_modules/.redbox-test-image'));
  const bootstrap = path.join(source, 'test/bootstrap.test.ts');
  regular(bootstrap);
  fs.copyFileSync(bootstrap, path.join(work, 'test/bootstrap.test.ts'), fs.constants.COPYFILE_EXCL);
  const packages = ['agenda-sqs-backend', 'raido', 'rva-registry', 'sails-ng-common', 'redbox-core',
    'redbox-mcp', 'redbox-dev-tools', 'sails-hook-redbox-storage-mongo', 'redbox-hook-dev'];
  for (const name of packages) {
    const pkg = path.join('packages', name);
    copyOutput(path.join(source, pkg, 'dist'), path.join(work, pkg, 'dist'));
    linkGraph(image, work, path.join(pkg, 'node_modules'));
  }
  const angular = path.join(source, 'assets/angular');
  if (fs.existsSync(angular)) copyOutput(angular, path.join(work, 'assets/angular'));
  linkGraph(image, work, 'node_modules');
  const resolve = createRequire(path.join(work, 'package.json')).resolve;
  for (const name of ['@researchdatabox/redbox-core', '@researchdatabox/sails-ng-common',
    '@researchdatabox/sails-hook-redbox-storage-mongo', 'redbox-hook-dev']) {
    assert.ok(resolve(name).startsWith(path.join(work, 'packages') + '/'), name);
  }
}

function install(root) {
  const dir = path.join(root, 'config');
  assert.equal(fs.realpathSync(dir), dir);
  for (const relative of Object.values(inputs)) regular(path.join(root, relative));
  // Non-production bootstrap and cold workers regenerate config/*.js again.
  // Sails loads local.js last. Never use a generated target as a fixture mount.
  const target = path.join(dir, 'local.js');
  const text = "module.exports = require('../support/integration-testing/comparison.cjs').load();\n";
  if (fs.existsSync(target)) {
    regular(target);
    assert.equal(fs.readFileSync(target, 'utf8'), text);
  } else fs.writeFileSync(target, text, { flag: 'wx' });
}

let loaded;
function load() {
  const config = {};
  for (const [key, relative] of Object.entries(inputs)) {
    const file = path.resolve(relative);
    regular(file);
    config[key] = require(file)[key];
    assert.ok(config[key] && typeof config[key] === 'object', key);
  }
  loaded = structuredClone({
    records: Object.keys(config.recordtype),
    solr: config.solr.cores.default.options,
    email: config.emailnotification.settings.serverOptions,
  });
  return config;
}

function check(actual) {
  assert.ok(loaded, 'Sails did not load the comparison fixtures');
  for (const name of loaded.records) assert.ok(Object.hasOwn(actual.recordtype, name), name);
  for (const key of ['host', 'port', 'core'])
    assert.equal(actual.solr.cores.default.options[key], loaded.solr[key], key);
  for (const key of ['host', 'port'])
    assert.equal(actual.emailnotification.settings.serverOptions[key], loaded.email[key], key);
}

let checked = false;
module.exports = {
  prepare, install, load, check,
  mochaHooks: {
    beforeEach() {
      if (!checked) {
        check(require('sails').config);
        checked = true;
      }
    },
  },
};
if (require.main === module) {
  if (process.argv[2] === 'prepare') prepare(process.argv[3], '/mnt/source', '/opt/redbox-portal');
  else if (process.argv[2] === 'install') install(process.cwd());
  else throw new Error('Unknown comparison operation');
}
