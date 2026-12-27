'use strict';
// Offline fixture generator and loader. Paths in the manifest are relative to Core src.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = fs.readFileSync(path.join(__dirname, 'retained-f3.sha256'), 'utf8');
assert.equal(digest(manifest), '1331addc733bd4a6321d9aa770d8aa8e4cabb49ae14f6cfd46e3466bc325fefb', 'Retained F3 manifest drift');
const pins = new Map(manifest.trimEnd().split('\n').slice(2).map(line => {
  const [hash, file] = line.split('  ');
  return [file, hash];
}));
const directory = path.join(__dirname, 'retained-f3');
const source = path.resolve(__dirname, '../../../../src');

function verify(file, filename) {
  assert(fs.lstatSync(filename).isFile(), 'Missing regular F3 source: ' + file);
  const bytes = fs.readFileSync(filename);
  assert.equal(digest(bytes), pins.get(file), 'Retained F3 source drift: ' + file);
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
    'Use --generate <accepted F3 repository root> or --check');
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
    assert(sources.has(file), 'Unknown or closed F3 reference: ' + file);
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
    get schema() { return load('http/express/recordSchemaReads.ts'); },
    owner(name) { return load('http/express/' + name + '.ts'); },
    mount(name, method) {
      const fn = load('http/express/' + name + '.ts')[method];
      assert.equal(typeof fn, 'function', 'Missing retained mount: ' + method);
      return fn;
    },
    parameterSubstitution(...args) {
      // Use F3's conversion, template and dotted-path helpers on the same service inputs.
      const { NamedQueryService } = load('queries/NamedQueries.ts').Services;
      return new NamedQueryService(this.input).setParamsInQuery(...args);
    },
    async close() {
      loaded.clear();
      sources.clear();
    },
  };
}
module.exports = { retainedModules };
