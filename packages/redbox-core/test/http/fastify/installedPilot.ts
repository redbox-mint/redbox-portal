import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, lstat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import { assertResolvedPilotPins, pilotPins } from './pilotPins';

/** Reject consumer-side type erasure independently of tsc, including suppression comments. */
export function checkConsumerSource(source: string) {
  assert(!/@ts-(?:ignore|nocheck|expect-error)/.test(source), 'Consumer cannot suppress type checking');
  const file = ts.createSourceFile('consumer.ts', source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      assert(
        node.type.kind !== ts.SyntaxKind.AnyKeyword && node.type.kind !== ts.SyntaxKind.UnknownKeyword,
        'Consumer cannot erase factory types'
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
}
interface LockedPackage {
  version: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  dev?: boolean;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  engines?: Record<string, string>;
}
type Packages = Record<string, LockedPackage>;

async function readLockedPackages(cwd: string): Promise<Packages> {
  const lock = JSON.parse(await readFile(path.join(cwd, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3, cwd);
  const manifest = JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf8'));
  assert.equal(lock.packages[''].name, manifest.name);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies, manifest.name);
  return lock.packages;
}

// Core's standalone lock records sibling links but does not traverse them.
// Preserve npm's nested paths, optional packages, peers and platform metadata.
function copyRuntime(target: Packages, source: Packages, prefix = '') {
  for (const [key, entry] of Object.entries(source)) {
    if (!key.startsWith('node_modules/') || entry.dev || entry.link) continue;
    assert(entry.integrity || /^git\+.+#[a-f0-9]{40}$/.test(entry.resolved ?? ''), 'Unpinned ' + key);
    assert(!target[prefix + key], 'Duplicate lock location ' + prefix + key);
    target[prefix + key] = entry;
  }
}

// Fail before npm can attempt to fill a missing branch from registry metadata.
// npm ci still validates versions, overrides, peer placement and archive integrity.
function checkClosure(packages: Packages) {
  const parent = (key: string) => key.slice(0, key.lastIndexOf('node_modules/'));
  for (const [key, entry] of Object.entries(packages)) {
    for (const group of ['dependencies', 'peerDependencies'] as const) {
      for (const name of Object.keys(entry[group] ?? {})) {
        if (group === 'dependencies' && entry.optionalDependencies?.[name]) continue;
        if (group === 'peerDependencies' && entry.peerDependenciesMeta?.[name]?.optional) continue;
        let prefix = group === 'peerDependencies' ? parent(key) : key + '/';
        while (!packages[prefix + 'node_modules/' + name]) {
          assert(prefix, 'Missing locked dependency ' + name + ' for ' + key);
          prefix = parent(prefix);
        }
      }
    }
  }
}

export async function installedPilot(options: { integrated?: boolean } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'fm019-consumer-'));
  const root = path.resolve(__dirname, '../../../../..');
  const run = (cmd: string, args: string[], cwd = directory) =>
    execFileSync('timeout', ['300', cmd, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const archives = path.join(directory, 'archives');
    await mkdir(archives);
    const packages = [
      'sails-ng-common',
      'agenda-sqs-backend',
      'raido',
      'rva-registry',
      'redbox-core',
      'sails-hook-redbox-storage-mongo',
    ];
    const coreDirectory = path.join(root, 'packages/redbox-core');
    const coreManifest = JSON.parse(await readFile(path.join(coreDirectory, 'package.json'), 'utf8'));
    const overrides = coreManifest.overrides;
    assert.equal(overrides['engine.io'], pilotPins['engine.io']);
    const locked: Packages = {};
    const coreLock = await readLockedPackages(coreDirectory);
    copyRuntime(locked, coreLock);
    const dependencies: Record<string, string> = {};
    const versions = new Map<string, string>();
    const local = new Set<string>();
    const pack = async (cwd: string) => {
      const manifest = JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf8'));
      const { name, version, dependencies: runtime, optionalDependencies, peerDependencies, peerDependenciesMeta, engines } =
        manifest;
      assert(!versions.has(name), name);
      for (const group of [runtime, optionalDependencies, peerDependencies]) {
        for (const [dependency, spec] of Object.entries(group ?? {})) {
          if (dependency.startsWith('@researchdatabox/') || String(spec).startsWith('file:')) local.add(dependency);
        }
      }
      const [packed] = JSON.parse(
        run('npm', ['pack', '--offline', '--json', '--ignore-scripts', '--pack-destination', archives], cwd)
      );
      assert.equal(packed.name, name);
      assert.equal(packed.version, version);
      const filename = path.join(archives, packed.filename);
      const integrity = 'sha512-' + createHash('sha512').update(await readFile(filename)).digest('base64');
      assert.equal(integrity, packed.integrity, name);
      const resolved = 'file:' + filename;
      dependencies[name] = resolved;
      versions.set(name, version);
      locked['node_modules/' + name] = {
        version, resolved, integrity, dependencies: runtime, optionalDependencies, peerDependencies, peerDependenciesMeta,
        engines,
      };
      return packed;
    };
    for (const folder of packages) {
      const cwd = path.join(root, 'packages', folder);
      const { name } = await pack(cwd);
      if (folder === 'sails-ng-common' || folder === 'agenda-sqs-backend') {
        copyRuntime(locked, await readLockedPackages(cwd), 'node_modules/' + name + '/');
      } else if (folder === 'sails-hook-redbox-storage-mongo') {
        // Share Core's Mongo driver, RxJS and overridden uuid. Only the CSV branch is absent.
        const storage = await readLockedPackages(cwd);
        const csv = Object.fromEntries(Object.entries(storage).filter(([key]) =>
          /^node_modules\/(json2csv|jsonparse)(\/|$)/.test(key)
        ));
        copyRuntime(locked, csv, 'node_modules/' + name + '/');
      }
    }
    for (const [key, entry] of Object.entries(coreLock)) {
      if (entry.link) assert(locked[key]?.integrity, 'Unpacked Core link ' + key);
    }
    const fixtureDependencies: Record<string, string> = {};
    for (const name of ['@types/node', 'fastify', 'mongodb', 'rxjs', 'zod']) {
      assert.equal(locked['node_modules/' + name].version, coreManifest.dependencies[name], name);
      fixtureDependencies[name] = coreManifest.dependencies[name];
    }
    const install = async () => {
      for (const name of local) assert(versions.has(name), 'Missing local archive for ' + name);
      const siblingOverrides: Record<string, string> = {};
      for (const name of versions.keys()) {
        const entry = locked['node_modules/' + name];
        for (const [dependency, spec] of Object.entries(entry.dependencies ?? {})) {
          if (spec.startsWith('file:')) siblingOverrides[dependency] = dependencies[dependency];
        }
        // The local packages and pilot hooks declare exact peers. Overrides must not mask drift.
        for (const [peer, version] of Object.entries(entry.peerDependencies ?? {}))
          assert.equal(locked['node_modules/' + peer]?.version, version, name + ' peer ' + peer);
      }
      checkClosure(locked);
      const consumer = {
        name: 'fm019-consumer',
        private: true,
        version: '1.0.0',
        dependencies: { ...dependencies, ...fixtureDependencies },
      };
      // Preserve actual archive manifests. Override their sibling file: edges at the consumer root.
      await writeFile(path.join(directory, 'package.json'), JSON.stringify({
        ...consumer, overrides: { ...overrides, ...siblingOverrides },
      }));
      await writeFile(path.join(directory, 'package-lock.json'), JSON.stringify({
        name: consumer.name, version: consumer.version, lockfileVersion: 3, requires: true,
        packages: { '': consumer, ...locked },
      }));
      run('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--strict-peer-deps']);
    };
    await install();
    assertResolvedPilotPins(path.join(directory, 'node_modules/@researchdatabox/redbox-core/package.json'));
    const source = await readFile(path.join(__dirname, 'fixtures/api2-pilot/index.ts'), 'utf8');
    checkConsumerSource(source);
    const author = path.join(directory, 'author');
    await mkdir(author);
    await writeFile(path.join(author, 'index.ts'), source);
    await writeFile(
      path.join(author, 'package.json'),
      await readFile(path.join(__dirname, 'fixtures/api2-pilot/package.json'))
    );
    if (options.integrated) {
      const manifest = JSON.parse(await readFile(path.join(author, 'package.json'), 'utf8'));
      manifest.redbox.extension = './integrated.cjs';
      manifest.files.push('integrated.cjs');
      await writeFile(path.join(author, 'package.json'), JSON.stringify(manifest));
      await writeFile(
        path.join(author, 'integrated.cjs'),
        "const pilot = require('./index.js');\nexports.registerRedboxExtension = pilot.registerIntegrated;\nexports.inspectPrismaStagedStorage = pilot.inspectPrismaStagedStorage;\nexports.ensurePrismaStagedStorageIndexes = pilot.ensurePrismaStagedStorageIndexes;\n"
      );
    }
    const compiler = path.join(coreDirectory, 'node_modules/.bin/tsc');
    run(
      compiler,
      [
        '--strict',
        '--skipLibCheck',
        '--target',
        'ES2024',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        '--declaration',
        '--types',
        'node',
        'index.ts',
      ],
      author
    );
    const packed = await pack(author);
    for (const [name, registration] of [
      ['z-base', 'registerBase'],
      ['a-replacement', 'registerReplacement'],
    ]) {
      const author = path.join(directory, name);
      await mkdir(author);
      await writeFile(
        path.join(author, 'package.json'),
        JSON.stringify({
          name,
          version: '1.0.0',
          main: 'index.cjs',
          files: ['index.cjs'],
          redbox: { extension: '.' },
          peerDependencies: { 'fm019-api2-pilot': '1.0.0' },
        })
      );
      await writeFile(
        path.join(author, 'index.cjs'),
        "exports.registerRedboxExtension = require('fm019-api2-pilot')." + registration + ';\n'
      );
      await pack(author);
      await rm(author, { recursive: true });
    }
    // One clean install for all three extension archives after author compilation.
    await install();
    const consumerRequire = createRequire(path.join(directory, 'package.json'));
    for (const [name, version] of versions) {
      const location = path.join(directory, 'node_modules', name);
      assert(!(await lstat(location)).isSymbolicLink(), name);
      const manifest = JSON.parse(await readFile(path.join(location, 'package.json'), 'utf8'));
      assert.equal(manifest.name, name);
      assert.equal(manifest.version, version, name);
      const importer = createRequire(path.join(location, 'package.json'));
      for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
        if (!versions.has(dependency)) continue;
        assert.equal(importer.resolve(dependency), consumerRequire.resolve(dependency), name + ' -> ' + dependency);
      }
    }
    for (const subpath of ['extension', 'dist/persistence/PrismaStorage', 'dist/persistence/preflight'])
      consumerRequire.resolve('@researchdatabox/sails-hook-redbox-storage-mongo/' + subpath);
    const installed = path.join(directory, 'node_modules/fm019-api2-pilot');
    const core = path.join(directory, 'node_modules/@researchdatabox/redbox-core');
    assert(!(await lstat(installed)).isSymbolicLink());
    assert(!(await lstat(core)).isSymbolicLink());
    await assert.rejects(lstat(path.join(core, 'dist/application/portal/fastifyPilot.js')), { code: 'ENOENT' });
    // Type-check a separate installed consumer, after removing the author source.
    await rm(author, { recursive: true });
    const consumer = `import { bindPilot, replacement, catalogue } from 'fm019-api2-pilot';\nimport type { ReplacementInput, NewInput } from 'fm019-api2-pilot';\nimport { bindControllerFactory } from '@researchdatabox/redbox-core/http';\ndeclare const record: ReplacementInput;\ndeclare const input: NewInput;\nbindPilot(record, input);\nbindControllerFactory(replacement, record);\nbindControllerFactory(catalogue, input);\nimport { createPortalFastifyApplication, createPortalFastifyHost } from '@researchdatabox/redbox-core/portal';\ndeclare const portal: Awaited<ReturnType<typeof createPortalFastifyApplication>>;\ndeclare const options: Parameters<typeof createPortalFastifyHost>[1];\ncreatePortalFastifyHost(portal, options);\ndeclare const bootstrap: Parameters<typeof createPortalFastifyApplication>[0];\ncreatePortalFastifyApplication(bootstrap).then(portal => createPortalFastifyHost(portal, options));\n`;
    checkConsumerSource(consumer);
    await writeFile(path.join(directory, 'consumer.ts'), consumer);
    run(compiler, [
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--target',
      'ES2024',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--types',
      'node',
      'consumer.ts',
    ]);
    const contracts = await readFile(path.join(__dirname, 'fixtures/pilot-contracts.types.ts'), 'utf8');
    checkConsumerSource(contracts);
    await writeFile(path.join(directory, 'pilot-contracts.ts'), contracts);
    run(compiler, [
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--target',
      'ES2024',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--types',
      'node',
      'pilot-contracts.ts',
    ]);
    // These are the exact stricter types used at the production call sites.
    // Missing security/order/namespace selections must be compiler errors for an
    // installed consumer, independently of runtime regression assertions.
    const productionTypes = `import type { ProductionExtensionResolutionOptions, ProductionControllerHostOptions } from '@researchdatabox/redbox-core/portal';
declare const resolution: ProductionExtensionResolutionOptions;
declare const host: ProductionControllerHostOptions;
`;
    const omissions = [
      ['resolution', 'apiConfiguration', 'ProductionExtensionResolutionOptions'],
      ['resolution', 'hookLoadPriority', 'ProductionExtensionResolutionOptions'],
      ['host', 'moduleNames', 'ProductionControllerHostOptions'],
      ['host', 'trustProxy', 'ProductionControllerHostOptions'],
    ];
    const invalidProduction =
      productionTypes +
      omissions
        .map(
          ([source, key, type]) =>
            `const { ${key}, ...without_${key} } = ${source};\nconst missing_${key}: ${type} = without_${key};\n`
        )
        .join('');
    checkConsumerSource(invalidProduction);
    await writeFile(path.join(directory, 'invalid-production.ts'), invalidProduction);
    let diagnostics = '';
    try {
      run(compiler, [
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        '--target',
        'ES2024',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        '--types',
        'node',
        'invalid-production.ts',
      ]);
      assert.fail('Omitted production selections must fail tsc');
    } catch (error) {
      assert(error && typeof error === 'object' && 'stdout' in error, 'tsc must produce omission diagnostics');
      diagnostics = String(error.stdout);
    }
    for (const [, key] of omissions) assert(diagnostics.includes(`Property '${key}' is missing`), diagnostics);
    await writeFile(
      path.join(directory, 'invalid.ts'),
      "import { replacement } from 'fm019-api2-pilot';\nimport { bindControllerFactory } from '@researchdatabox/redbox-core/http';\nbindControllerFactory(replacement, { institution: { name: () => 'missing domain inputs' } });\n"
    );
    assert.throws(
      () =>
        run(compiler, [
          '--noEmit',
          '--strict',
          '--skipLibCheck',
          '--target',
          'ES2024',
          '--module',
          'NodeNext',
          '--moduleResolution',
          'NodeNext',
          '--types',
          'node',
          'invalid.ts',
        ]),
      /Command failed/,
      'Missing concrete dependency inputs must fail tsc'
    );
    // Compile the retained domain fixtures against the SAME installed core as
    // the host/extension. Trusted save contexts intentionally use package-local
    // identity; source and installed domains must never be mixed to fake parity.
    const harness = path.join(directory, 'harness');
    await mkdir(harness);
    for (const filename of [
      'mongoFixture',
      'pilotFixture',
      'prepareRecordReads',
      'recordWriteFixture',
      'fastify/productionPilotFixture',
    ]) {
      const input = await readFile(path.join(root, 'packages/redbox-core/test/http', filename + '.ts'), 'utf8');
      const relocated = input.replace(
        /(['"])((?:\.\.\/){2,3}src\/[^'"]+)\1/g,
        (_match, quote, specifier) =>
          quote +
          path.join(directory, 'node_modules/@researchdatabox/redbox-core/dist', specifier.split('/src/')[1]) +
          quote
      );
      const output = ts.transpileModule(relocated, {
        compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
      }).outputText;
      await mkdir(path.dirname(path.join(harness, filename + '.js')), { recursive: true });
      await writeFile(path.join(harness, filename + '.js'), output);
    }
    const application = path.join(directory, 'application');
    await mkdir(application);
    await writeFile(
      path.join(application, 'package.json'),
      JSON.stringify({
        name: 'fm019-application',
        private: true,
        dependencies: {
          'fm019-api2-pilot': '1.0.0',
          'z-base': '1.0.0',
          'a-replacement': '1.0.0',
        },
        hookLoadPriority: ['a-replacement'],
      })
    );
    const resolvedPins = assertResolvedPilotPins(
      path.join(directory, 'node_modules/@researchdatabox/redbox-core/package.json')
    );
    const hashes: Record<string, string> = {};
    for (const [name, filename] of Object.entries({
      core: dependencies['@researchdatabox/redbox-core'].slice(5),
      extension: path.join(archives, packed.filename),
    }))
      hashes[name] = createHash('sha256')
        .update(await readFile(filename))
        .digest('hex');
    return {
      directory,
      application,
      installed,
      hashes,
      resolvedPins,
      nativeProductionFixture: require(path.join(harness, 'fastify/productionPilotFixture.js'))
        .productionPilotFixture as typeof import('./productionPilotFixture').productionPilotFixture,
      module: require(installed) as import('./productionPilotFixture').PilotExtension,
      close: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
