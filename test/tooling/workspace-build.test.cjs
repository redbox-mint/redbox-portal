'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { findPackageJSON } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const workspace = 'packages/agenda-sqs-backend';

test('the installed workspace tooling resolves its pinned transitive overrides', () => {
  const from = pathToFileURL(path.join(root, 'packages/redbox-dev-tools/package.json'));
  const manifest = (name, parent) => pathToFileURL(findPackageJSON(name, parent));
  // Mocha 12 uses diff 9. Sinon and the schema tooling still use the pinned override.
  for (const [parent, version] of [
    ['mocha', '9.0.0'],
    ['sinon', '8.0.4'],
  ]) {
    const diff = manifest('diff', manifest(parent, from));
    assert.equal(JSON.parse(fs.readFileSync(diff, 'utf8')).version, version, parent + ' resolves diff');
  }
  const core = pathToFileURL(path.join(root, 'packages/redbox-core/package.json'));
  const schemaTool = manifest('typescript-json-schema', core);
  const schemaDiff = manifest('diff', manifest('ts-node', schemaTool));
  assert.equal(JSON.parse(fs.readFileSync(schemaDiff, 'utf8')).version, '8.0.4');
  const mocha = manifest('mocha', from);
  assert.equal(JSON.parse(fs.readFileSync(manifest('minimatch', mocha), 'utf8')).version, '10.2.5');
  const mochaGlob = manifest('glob', mocha);
  assert.equal(JSON.parse(fs.readFileSync(mochaGlob, 'utf8')).version, '14.0.9');
  assert.equal(JSON.parse(fs.readFileSync(manifest('minimatch', mochaGlob), 'utf8')).version, '11.0.13');
});

test('rebuilding a workspace removes deleted source outputs from its npm package', t => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-workspace-build-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  for (const file of [
    'tsconfig.build.json',
    'support/build/clean-backend-build.cjs',
    workspace + '/package.json',
    workspace + '/tsconfig.json',
  ]) {
    const target = path.join(fixture, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  }
  fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ private: true, workspaces: ['packages/*'] }));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(fixture, 'node_modules'), 'dir');
  const source = path.join(fixture, workspace, 'src');
  fs.mkdirSync(source);
  const deleted = path.join(source, 'deleted.ts');
  fs.writeFileSync(deleted, 'export const deleted = true;\n');
  fs.writeFileSync(path.join(source, 'index.ts'), 'export const retained = true;\n');

  const npm = args =>
    execFileSync('npm', [...args, '--workspace', workspace], {
      cwd: fixture,
      encoding: 'utf8',
      timeout: 60_000,
    });
  const packedFiles = () =>
    new Set(JSON.parse(npm(['pack', '--dry-run', '--json', '--ignore-scripts']))[0].files.map(file => file.path));
  const outputs = ['dist/deleted.js', 'dist/deleted.d.ts', 'dist/deleted.d.ts.map'];

  npm(['run', 'build']);
  const before = packedFiles();
  for (const output of outputs) assert(before.has(output), `initial build did not pack ${output}`);

  fs.unlinkSync(deleted);
  npm(['run', 'build']);
  const after = packedFiles();
  for (const output of outputs) assert(!after.has(output), `rebuild still packs ${output}`);
  assert(after.has('dist/index.js'), 'rebuild must still pack retained files');
});

test('no generated workspace build output is tracked, so build cleanup never deletes tracked files', t => {
  if (!fs.existsSync(path.join(root, '.git'))) return t.skip('not a git checkout');
  const patterns = ['dist', 'dist-test', 'dist-scripts'].map(folder => `:(glob)packages/*/${folder}/**`);
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ...patterns], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  assert.deepEqual(tracked, []);
});

test('build cleanup refuses a workspace redirected outside the checkout by a symlink', t => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-clean-link-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-clean-outside-'));
  t.after(() => {
    fs.rmSync(fixture, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(fixture, 'support/build'), { recursive: true });
  fs.mkdirSync(path.join(fixture, 'packages'));
  fs.copyFileSync(
    path.join(root, 'support/build/clean-backend-build.cjs'),
    path.join(fixture, 'support/build/clean-backend-build.cjs')
  );
  fs.writeFileSync(
    path.join(fixture, 'tsconfig.build.json'),
    JSON.stringify({ references: [{ path: 'packages/normal' }, { path: 'packages/linked' }] })
  );
  // A normal workspace listed first proves every workspace is validated before anything is deleted.
  fs.mkdirSync(path.join(fixture, 'packages/normal/dist'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'packages/normal/dist', 'built.js'), 'built\n');
  fs.mkdirSync(path.join(outside, 'dist'));
  fs.writeFileSync(path.join(outside, 'dist', 'keep.js'), 'outside\n');
  fs.symlinkSync(outside, path.join(fixture, 'packages/linked'), 'dir');

  assert.throws(() =>
    execFileSync(process.execPath, ['support/build/clean-backend-build.cjs'], { cwd: fixture, stdio: 'pipe' })
  );
  assert.equal(fs.readFileSync(path.join(outside, 'dist', 'keep.js'), 'utf8'), 'outside\n');
  assert(
    fs.existsSync(path.join(fixture, 'packages/normal/dist', 'built.js')),
    'nothing may be deleted before validation'
  );
});

test('rebuilding tests removes deleted cases from Mocha discovery', t => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-test-build-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const project = 'tsconfig.test.json';
  fs.writeFileSync(
    path.join(fixture, project),
    JSON.stringify({
      compilerOptions: {
        outDir: 'dist-test',
        incremental: true,
        tsBuildInfoFile: 'dist-test/tsconfig.tsbuildinfo',
        types: [],
      },
      include: ['test/**/*.ts'],
    })
  );
  const sources = path.join(fixture, 'test');
  fs.mkdirSync(sources);
  for (const name of ['deleted', 'retained']) {
    fs.writeFileSync(
      path.join(sources, name + '.test.ts'),
      `declare function it(name: string, run: () => void): void;\nit('${name}', () => {});\nexport {};\n`
    );
  }
  const run = args => execFileSync(process.execPath, args, { cwd: fixture, encoding: 'utf8', timeout: 60_000 });
  const build = () => run([path.join(root, 'packages/redbox-dev-tools/bin/build-test-project.cjs'), project]);
  const discover = () =>
    JSON.parse(
      run([
        require.resolve('mocha/bin/mocha.js'),
        '--no-config',
        '--fail-zero',
        '--reporter',
        'json',
        'dist-test/**/*.test.js',
      ])
    )
      .passes.map(result => result.title)
      .sort();

  build();
  assert.deepEqual(discover(), ['deleted', 'retained']);
  fs.unlinkSync(path.join(sources, 'deleted.test.ts'));
  build();
  assert.deepEqual(discover(), ['retained']);
  assert(!fs.existsSync(path.join(fixture, 'dist-test/deleted.test.js')));
});
