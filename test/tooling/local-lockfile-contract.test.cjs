'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const sassPin = 'npm:sass@2.2.0';
const sassOwners = new Map([
  [root, 'devDependencies'],
  [path.join(root, 'packages/redbox-core'), 'dependencies'],
]);

test('portal and Core lock the same exact Sass alias and registry artifact', () => {
  for (const [directory, section] of sassOwners) {
    const manifest = require(path.join(directory, 'package.json'));
    const { packages } = require(path.join(directory, 'package-lock.json'));
    assert.equal(manifest[section]['redbox-sass'], sassPin);
    assert.equal(packages[''][section]['redbox-sass'], sassPin);
    if (directory === root) {
      assert.equal(packages['packages/redbox-core'].dependencies['redbox-sass'], sassPin);
      assert.equal(packages['packages/redbox-core/node_modules/redbox-sass'], undefined);
    }
    const compiler = packages['node_modules/redbox-sass'];
    assert.equal(compiler.name, 'sass');
    assert.equal(compiler.version, '2.2.0');
    assert.equal(compiler.resolved, 'https://registry.npmjs.org/sass/-/sass-2.2.0.tgz');
    assert.equal(compiler.integrity, 'sha512-+siJGE7GCLFbsU2n1E0QsqE0qwCqDRFTkCV12yfjTvHGT5i/n5GRYQia+IdbSQgKmAi6kxiZbd9ePPKqPA2RkA==');
    assert(!compiler.link);
    assert.equal(packages['node_modules/sass'], undefined);
  }
});

test('root lock resolves the exact Express version required by core', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'packages/redbox-core/package.json'), 'utf8'));
  const resolved = lock.packages['packages/redbox-core/node_modules/express'] ?? lock.packages['node_modules/express'];
  assert.equal(resolved?.version, manifest.dependencies.express);
  const fromCore = require('node:module').createRequire(path.join(root, 'packages/redbox-core/package.json'));
  assert.equal(fromCore('express/package.json').version, manifest.dependencies.express);
  assert.equal(typeof fromCore('express'), 'function');
});

for (const filename of [
  'package-lock.json',
  'angular/package-lock.json',
  'angular/projects/researchdatabox/portal-ng-common/package-lock.json',
  'packages/redbox-mcp/package-lock.json',
  'packages/redbox-core/package-lock.json',
  'packages/redbox-dev-tools/package-lock.json',
  'packages/redbox-hook-dev/package-lock.json',
  'packages/sails-hook-redbox-storage-mongo/package-lock.json',
  'packages/sails-hook-redbox-pdfgen/package-lock.json',
]) {
  test(`${filename} retains current local package dependency contracts`, () => {
    const lock = JSON.parse(fs.readFileSync(path.join(root, filename), 'utf8'));
    const targets = new Set(
      Object.values(lock.packages)
        .filter(entry => entry.link)
        .map(entry => entry.resolved)
    );
    assert(targets.size > 0, 'selected lockfile must contain local packages');
    targets.add('');
    for (const target of targets) {
      const manifest = JSON.parse(
        fs.readFileSync(path.resolve(root, path.dirname(filename), target, 'package.json'), 'utf8')
      );
      for (const section of ['dependencies', 'devDependencies']) {
        for (const [name, version] of Object.entries(manifest[section] ?? {})) {
          if (name === 'redbox-sass') {
            assert.equal(sassOwners.get(path.resolve(root, path.dirname(filename), target)), section);
            assert.equal(version, sassPin);
            continue;
          }
          assert.match(version, /^(?:\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$|file:|\.\.?\/)/, name);
        }
      }
      const snapshot = lock.packages[target];
      assert(snapshot, `missing local package snapshot: ${target}`);
      for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
        assert.deepEqual(snapshot[section] ?? {}, manifest[section] ?? {}, `${target}: stale ${section}`);
      }
    }
  });
}

test('backend tools use pinned Node 26 images and the current browser runner', () => {
  const read = file => fs.readFileSync(path.join(root, file), 'utf8').trim();
  const node = read('.nvmrc');
  assert.match(node, /^26\.\d+\.\d+$/);
  assert.equal(read('packages/sails-hook-redbox-pdfgen/.nvmrc'), node);
  assert.equal(read('packages/redbox-dev-tools/templates/hook-archetype/standard/.nvmrc.hbs'), node);
  const manifest = require('../../package.json');
  assert.equal(manifest.packageManager, 'npm@11.20.0');
  const images = read('.circleci/config.yml').match(/cimg\/node:[^'\s]+/g);
  assert(images?.length);
  for (const image of images) {
    assert.equal(image.split('@')[0], 'cimg/node:' + node);
    assert.match(image, /@sha256:[a-f0-9]{64}$/);
  }
  const runner = read('support/integration-testing/Dockerfile.playwright').match(/^FROM (\S+)$/m)[1];
  assert.equal(runner.split('@')[0], 'mcr.microsoft.com/playwright:v' + manifest.devDependencies['@playwright/test'] + '-noble');
  assert.match(runner, /@sha256:[a-f0-9]{64}$/);
  assert(read('support/integration-testing/docker-compose.playwright.yml').includes('image: ' + runner));
});

test('core retains the Prisma build lifecycle and patched runtime dependencies', () => {
  const core = require('../../packages/redbox-core/package.json');
  assert.equal(
    core.scripts.build,
    'rm -rf dist && npm run generate:prisma && npm run check:portal-config && tsc && node scripts/prisma-contract.cjs copy'
  );
  assert.equal(core.scripts.prepack, 'npm run check:prisma && npm run build');
  assert.equal(core.dependencies['@fastify/busboy'], '3.2.6');
  assert.equal(core.devDependencies.ws, require('../../package.json').overrides.ws);
  for (const lock of [require('../../package-lock.json'), require('../../packages/redbox-core/package-lock.json')]) {
    assert.equal(lock.packages['node_modules/@fastify/busboy'].version, core.dependencies['@fastify/busboy']);
    assert.equal(lock.packages['node_modules/ws'].version, core.devDependencies.ws);
  }
});
