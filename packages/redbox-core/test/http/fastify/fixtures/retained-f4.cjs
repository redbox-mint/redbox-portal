'use strict';
// Offline fixture generator and loader. Paths in the manifest are relative to Core src.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = fs.readFileSync(path.join(__dirname, 'retained-f4.sha256'), 'utf8');
assert.equal(digest(manifest), '4af71661fa5103b3fdcf20115e9b4c00261fd6e39334732287fea7c1aed2ac3e', 'Retained F4 manifest drift');
const pins = new Map(manifest.trimEnd().split('\n').slice(2).map(line => {
  const [hash, file] = line.split('  ');
  return [file, hash];
}));
const directory = path.join(__dirname, 'retained-f4');
const source = path.resolve(__dirname, '../../../../src');

function verify(file, filename) {
  assert(fs.lstatSync(filename).isFile(), 'Missing regular F4 source: ' + file);
  const bytes = fs.readFileSync(filename);
  assert.equal(digest(bytes), pins.get(file), 'Retained F4 source drift: ' + file);
  return bytes;
}

function snapshot() {
  const files = fs.readdirSync(directory, { recursive: true, withFileTypes: true });
  const names = files.filter(entry => !entry.isDirectory()).map(entry =>
    path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')
  );
  assert.deepEqual(names.sort(), [...pins.keys()].map(file => file + '.txt').sort());
  return new Map([...pins.keys()].map(file => [file, verify(file, path.join(directory, file + '.txt'))]));
}

if (require.main === module) {
  const [mode, root, ...extra] = process.argv.slice(2);
  assert(!extra.length && ((mode === '--generate' && root) || (mode === '--check' && !root)),
    'Use --generate <accepted F4 repository root> or --check');
  if (mode === '--generate') {
    const inputs = [...pins.keys()].map(file => [file, verify(file, path.resolve(root, 'packages/redbox-core/src', file))]);
    for (const [file, bytes] of inputs) {
      const destination = path.join(directory, file + '.txt');
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      if (fs.existsSync(destination)) verify(file, destination);
      else fs.writeFileSync(destination, bytes, { flag: 'wx' });
    }
  }
  snapshot();
}

function retainedModules() {
  const ts = require('typescript');
  const sources = snapshot();
  const loaded = new Map();
  const hashes = {};
  function load(file) {
    assert(sources.has(file), 'Unknown or closed F4 reference: ' + file);
    if (loaded.has(file)) return loaded.get(file).exports;
    const filename = path.join(source, file);
    const compiled = ts.transpileModule(sources.get(file).toString('utf8'), {
      fileName: file + '.cts',
      compilerOptions: { module: ts.ModuleKind.Node16, target: ts.ScriptTarget.ES2024, esModuleInterop: true },
    }).outputText;
    // Preserve normal package resolution, but never put a frozen module into require.cache.
    const instance = new Module(filename);
    instance.filename = filename;
    instance.paths = Module._nodeModulePaths(path.dirname(filename));
    const ordinary = instance.require.bind(instance);
    instance.require = specifier => {
      if (specifier.startsWith('.')) {
        const target = path.posix.join(path.posix.dirname(file), specifier).replace(/\.(js|ts)$/, '') + '.ts';
        if (pins.has(target)) return load(target);
      }
      return ordinary(specifier);
    };
    loaded.set(file, instance);
    try {
      instance._compile(compiled, filename);
      hashes[path.basename(file, '.ts')] = pins.get(file);
      return instance.exports;
    } catch (error) {
      loaded.delete(file);
      throw error;
    }
  }
  return {
    hashes,
    owner(name) { return load('http/express/' + name + '.ts'); },
    async close() {
      loaded.clear();
      sources.clear();
    },
  };
}
module.exports = { retainedModules };
