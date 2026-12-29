'use strict';

const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const root = path.resolve('packages/redbox-core');
const original = Module._resolveFilename;
let installed;
let native = false;

function compiledPath(resolved, packageRoot, strict) {
  if (typeof resolved !== 'string') return resolved;
  const prefix = path.join(packageRoot, 'src') + path.sep;
  if (!resolved.startsWith(prefix)) return resolved;
  const target = path.join(packageRoot, 'dist', resolved.slice(prefix.length).replace(/\.ts$/, '.js'));
  if (!fs.existsSync(target)) {
    if (!strict) return resolved;
    throw new Error('Missing compiled core file: ' + target);
  }
  if (strict && (!fs.statSync(target).isFile() || !fs.realpathSync(target).startsWith(
    path.join(fs.realpathSync(packageRoot), 'dist') + path.sep)))
    throw new Error('Invalid compiled core file: ' + target);
  return target;
}

function requireCompiledCore() {
  if (native) return;
  installed = path.dirname(fs.realpathSync(require.resolve('@researchdatabox/redbox-core/package.json')));
  const entry = require.resolve('@researchdatabox/redbox-core/portal');
  if (fs.realpathSync(entry) !== path.join(installed, 'dist/application/portal/index.js'))
    throw new Error('Expected the installed compiled portal entry');
  native = true;
}

Module._resolveFilename = function (request, parent, ...args) {
  if (native && (request === '@researchdatabox/redbox-core' || request === 'sails'))
    throw new Error('Comparison import in Express suite: ' + request);
  const resolved = original.call(this, request, parent, ...args);
  if (!native) return compiledPath(resolved, root, false);
  const built = compiledPath(compiledPath(resolved, root, true), installed, true);
  for (const directory of [root, installed]) {
    const relative = path.relative(directory, built).split(path.sep).join('/');
    if (/^dist\/(?:compat\/|controllers\/|(?:index|CoreBase|CoreController|CoreService)\.js$|services\/(?:CacheService|ContrastService|AttachmentMetadataService)\.js$)/.test(relative))
      throw new Error('Comparison module in Express suite: ' + relative);
  }
  return built;
};

module.exports = { requireCompiledCore, compiledPath };
if (process.argv.some(arg => path.resolve(arg) === path.resolve(__dirname, '../express.bootstrap.test.cjs')))
  requireCompiledCore();
