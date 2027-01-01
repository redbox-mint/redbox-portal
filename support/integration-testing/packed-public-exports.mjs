import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const names = [
  '@researchdatabox/redbox-dev-tools',
  'redbox-hook-dev',
  '@researchdatabox/sails-hook-redbox-storage-mongo',
  '@researchdatabox/sails-hook-redbox-pdfgen',
];
const rows = [];
const entries = new Map();
const fixture = path.join(import.meta.dirname, 'public-exports-fixture');
const project = path.join(fixture, 'tsconfig.json');
fs.mkdirSync(fixture);
fs.writeFileSync(path.join(fixture, 'index.ts'), 'export {};\n');
fs.writeFileSync(
  project,
  JSON.stringify({
    files: ['index.ts'],
    compilerOptions: { outDir: '../dist-test', types: [], skipLibCheck: true },
  })
);
process.env.REDBOX_HOOK_TEST_ROOT = import.meta.dirname;
process.env.REDBOX_HOOK_TEST_PROJECT = project;

function packageFiles(root) {
  return fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => './' + path.relative(root, path.join(entry.parentPath, entry.name)))
    .filter(file => !file.split('/').includes('node_modules'));
}

function subpaths({ exports }, files) {
  const keys = new Set();
  for (const [key, entry] of Object.entries(exports)) {
    const target = typeof entry === 'string' ? entry : entry?.require?.default;
    if (!target) continue;
    if (!key.includes('*')) {
      keys.add(key);
      continue;
    }
    const [prefix, suffix] = target.split('*');
    for (const file of files) {
      if (file.startsWith(prefix) && file.endsWith(suffix))
        keys.add(key.replace('*', file.slice(prefix.length, file.length - suffix.length)));
    }
  }
  return [...keys].sort();
}

function typeTarget(specifier, module, mode) {
  return ts.resolveModuleName(
    specifier,
    path.join(import.meta.dirname, 'probe.ts'),
    { module, resolveJsonModule: true },
    ts.sys,
    undefined,
    undefined,
    mode
  ).resolvedModule?.resolvedFileName;
}

async function checkRuntime(specifier, relative) {
  if (relative.endsWith('.json')) {
    assert.equal((await import(specifier, { with: { type: 'json' } })).default, require(specifier), specifier);
    return 'json';
  }
  if (!/\.[cm]?js$/.test(relative)) return 'file resolution';
  if (relative === 'bin/run-hook-mocha-entry.cjs') {
    // Mocha's --version intentionally exits the process. Check both ways of launching it.
    for (const expression of ['require(specifier)', 'await import(specifier)']) {
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
        import { createRequire } from 'node:module';
        const require = createRequire(import.meta.url);
        const [specifier, project] = process.argv.slice(1);
        process.argv = [process.execPath, specifier, project, '--version'];
        ${expression};
      `,
          specifier,
          project,
        ],
        { timeout: 30000 }
      );
    }
    return 'CLI exit';
  }
  const argv = process.argv;
  if (relative === 'bin/build-test-project.cjs') process.argv = [process.execPath, specifier, project];
  if (relative.endsWith('/cli.js')) process.argv = [process.execPath, specifier, 'completion', 'bash'];
  if (relative.endsWith('/run-hook-tsc.js')) process.argv = [process.execPath, specifier, '-p', project, '--noEmit'];
  if (relative.endsWith('/run-hook-mocha.js')) process.argv = [process.execPath, specifier, '--version'];
  try {
    const implementation = require(specifier);
    const imported = await import(specifier);
    // This resolver was already ESM and has no default export on the base.
    assert.equal(
      relative === 'bin/register-hook-test-packages.mjs' ? imported : imported.default,
      implementation,
      specifier
    );
    assert.equal(process.exitCode ?? 0, 0, specifier);
    return 'module identity';
  } finally {
    process.argv = argv;
  }
}

const typed = new Set();
for (const name of names) {
  const manifest = require(name + '/package.json');
  const root = path.dirname(require.resolve(name + '/package.json'));
  for (const key of subpaths(manifest, packageFiles(root))) {
    const specifier = name + key.slice(1);
    let required;
    try {
      required = require.resolve(specifier);
    } catch (error) {
      if (
        (key.startsWith('./dist/esm-exports/') || key.endsWith('.d.cts')) &&
        error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED'
      )
        continue;
      throw error;
    }
    const imported = fileURLToPath(import.meta.resolve(specifier));
    assert(fs.statSync(imported).isFile(), specifier);
    const relative = path.relative(root, required);
    const pair = required + '\n' + imported;
    if (!entries.has(pair)) entries.set(pair, await checkRuntime(specifier, relative));
    const types = {};
    for (const [label, mode] of [
      ['node16', ts.ModuleKind.Node16],
      ['nodenext', ts.ModuleKind.NodeNext],
    ]) {
      types[label] = {};
      for (const [condition, kind] of [
        ['require', ts.ModuleKind.CommonJS],
        ['import', ts.ModuleKind.ESNext],
      ]) {
        const target = typeTarget(specifier, mode, kind);
        types[label][condition] = target ? path.relative(root, target) : null;
      }
    }
    if (/\.[cm]?js$/.test(relative) && /\.d\.cts$/.test(types.node16.require ?? '')) {
      assert.match(types.node16.import, /\.d\.ts$/, specifier);
      typed.add(specifier);
    }
    rows.push({ specifier, require: relative, import: path.relative(root, imported), check: entries.get(pair), types });
  }
}

const cjs = [];
const esm = [];
for (const [index, entry] of [...typed].entries()) {
  const specifier = JSON.stringify(entry);
  cjs.push(`import Required${index} = require(${specifier});`);
  esm.push(
    cjs.at(-1),
    `import Imported${index} from ${specifier};`,
    `const compatible${index}: typeof Required${index} = Imported${index};`
  );
}

const http = '@researchdatabox/redbox-core/http';
const requiredHttp = require(http);
const importedHttp = await import(http);
assert.equal(typeof importedHttp.RecordTypeController, 'function');
assert.equal(importedHttp.RecordTypeController, requiredHttp.RecordTypeController);
assert.equal(importedHttp.recordTypeController, requiredHttp.recordTypeController);
const { RecordTypeController, recordTypeController } = importedHttp;
assert.equal(recordTypeController.name, 'webservice/RecordTypeController');
assert.deepEqual(recordTypeController.actions, ['getRecordType', 'listRecordTypes']);
assert(recordTypeController.create({}) instanceof RecordTypeController);

const recordTypeConsumer = `
type RecordTypeControllerInstance = InstanceType<typeof RecordTypeController>;
class RecordTypeReplacement extends RecordTypeController {
  constructor(input: RecordTypeControllerInput) {
    super(input);
  }
  override async getRecordType(...args: Parameters<RecordTypeControllerInstance['getRecordType']>): Promise<unknown> {
    const input: RecordTypeControllerInput = this.input;
    return recordTypeController.create(input).getRecordType(...args);
  }
  override listRecordTypes(...args: Parameters<RecordTypeControllerInstance['listRecordTypes']>): Promise<unknown> {
    return super.listRecordTypes(...args);
  }
}
`;
cjs.push(
  `import RecordTypeHttp = require('${http}');`,
  'const { RecordTypeController, recordTypeController } = RecordTypeHttp;',
  'type RecordTypeControllerInput = RecordTypeHttp.RecordTypeControllerInput;',
  recordTypeConsumer
);
esm.push(
  `import { RecordTypeController, recordTypeController, type RecordTypeControllerInput } from '${http}';`,
  recordTypeConsumer
);
fs.writeFileSync('public-exports.cts', cjs.join('\n') + '\n');
fs.writeFileSync('public-exports.mts', esm.join('\n') + '\n');
fs.writeFileSync('public-exports.json', JSON.stringify({ typed: typed.size, entries: rows }, null, 2));
