'use strict';
// Refreshed F2 9e1fc2e02. Verify bytes before compiling. Use the original source
// location for dependency resolution without replacing entries in require.cache.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const ts = require('typescript');
const pins = Object.freeze({
  "http/express/datastreamWrites": "594544833d48ae760f8423491f5319f65d7606dd42a1f7e67a42a6727e29c97f",
  "http/express/progressSockets": "a468b7582e937ec28e9d36c1748cf435b7b145c12fcb3dec295c7fd0d6466c35",
  "http/express/progressOperations": "c0d8656ce73ba70fe4b961be3f92c5d81b0ec3395217ed46ce70698aeb7f032d",
  "http/express/multipart": "4b203ea5a6890108a9716f096134683dcbaacb9f23d100dcc0129f32a9778a2c",
  "http/express/companion": "7f1818453493bfa377aa168c3c26692e4395557983211800597d692a2b938c7d",
  "http/express/companionLogging": "d6b6308f4c651bb8715a152e08b48357071719b36c51164d1ba10ad2e2388d84",
  "http/express/companionSendToken": "b5c45e3ccae28a18b62fec00cd951543f84c36540c8456252afcd6dfd73bc9bb",
  "config/log.config": "44d4192c58272195a65d0b0512f2477a541be0c9fc75bc38a9b33ca5be56402f",
  "utilities/PinoLoggerUtils": "70b3b9729d8ed0327668df66d97f99e5e0ff9dc7266edab6196a1e4112572aca"
});

function retainedModules() {
  const loaded = new Map();
  const hashes = {};
  function load(name) {
    assert(Object.hasOwn(pins, name), 'Unknown retained module');
    if (loaded.has(name)) return loaded.get(name).exports;
    const bytes = readFileSync(path.join(__dirname, 'retained-f2', name + '.ts.txt'));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(digest, pins[name], 'Retained F2 source drift: ' + name);
    hashes[path.basename(name)] = digest;
    const filename = path.resolve(__dirname, '../../../../src', name + '.ts');
    // Node16 CommonJS output preserves native import() for Companion's ESM loader.
    const compiled = ts.transpileModule(bytes.toString('utf8'), {
      fileName: name + '.cts',
      compilerOptions: { module: ts.ModuleKind.Node16, target: ts.ScriptTarget.ES2024, esModuleInterop: true },
    }).outputText;
    const instance = new Module(filename);
    instance.filename = filename;
    instance.paths = Module._nodeModulePaths(path.dirname(filename));
    const ordinary = instance.require.bind(instance);
    instance.require = specifier => {
      const target = path.posix.join(path.posix.dirname(name), specifier);
      return specifier.startsWith('.') && Object.hasOwn(pins, target) ? load(target) : ordinary(specifier);
    };
    loaded.set(name, instance);
    instance._compile(compiled, filename);
    return instance.exports;
  }
  return { load, hashes, close: () => loaded.clear() };
}
module.exports = { retainedModules };
