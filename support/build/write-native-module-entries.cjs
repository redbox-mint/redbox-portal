'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeCommonJsEntry } = require('./write-commonjs-type-entries.cjs');

function forwardFrom(file, target) {
  const relative = path.relative(path.dirname(file), target).split(path.sep).join('/');
  return JSON.stringify(relative.startsWith('.') ? relative : './' + relative);
}

function writeForwarder(file, target) {
  const specifier = forwardFrom(file, target);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `import * as api from ${specifier};\nexport * from ${specifier};\nexport default api;\n`);
}

function resolutionStems(root, target) {
  if (!target.require.default.includes('*')) return [''];
  const [prefix, suffix] = target.require.default.split('*');
  const directory = path.resolve(root, prefix);
  const forwarders = path.resolve(root, target.import.default.split('*')[0]);
  return fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(
      entry =>
        entry.isFile() &&
        entry.name.endsWith(suffix) &&
        !entry.parentPath.startsWith(forwarders + path.sep) &&
        entry.parentPath !== forwarders
    )
    .map(entry =>
      path
        .relative(directory, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join('/')
        .slice(0, -suffix.length)
    );
}

// Node uses one implementation. The import entry exposes the default object
// that Node historically provided when importing CommonJS.
function writeNativeModuleEntries(root, manifest = require(path.join(root, 'package.json'))) {
  for (const target of Object.values(manifest.exports)) {
    if (!target?.require?.types?.endsWith('.d.cts') || !target.import?.types) continue;
    if (target.require.default === target.import.default) continue;
    for (const stem of resolutionStems(root, target)) {
      const location = entry => path.resolve(root, entry.replace('*', stem));
      const requiredTypes = location(target.require.types);
      const sourceTypes = requiredTypes.replace(/\.d\.cts$/, '.d.ts');
      if (!fs.existsSync(sourceTypes)) throw new Error('Missing public declarations: ' + sourceTypes);
      writeCommonJsEntry(sourceTypes);
      writeForwarder(location(target.import.types), sourceTypes.replace(/\.d\.ts$/, '.js'));

      const implementation = location(target.require.default);
      if (!fs.existsSync(implementation)) throw new Error('Missing runtime entry: ' + implementation);
      writeForwarder(location(target.import.default), implementation);
    }
  }
}

if (require.main === module) writeNativeModuleEntries(process.cwd());
module.exports = { writeNativeModuleEntries };
