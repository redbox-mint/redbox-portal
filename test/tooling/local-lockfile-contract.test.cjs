'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const readJson = relative => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
const manifest = readJson('package.json');
const { packages } = readJson('package-lock.json');
const workspaces = fs
  .readdirSync(path.join(root, 'packages'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => 'packages/' + entry.name)
  .filter(directory => fs.existsSync(path.join(root, directory, 'package.json')))
  .map(directory => ({ directory, pkg: readJson(directory + '/package.json') }));

test('root lock resolves the exact Express version required by core', () => {
  const core = readJson('packages/redbox-core/package.json');
  const resolved = packages['packages/redbox-core/node_modules/express'] ?? packages['node_modules/express'];
  assert.equal(resolved?.version, core.dependencies.express);
});

test('root lock links the complete backend workspace set', () => {
  assert.deepEqual(manifest.workspaces, ['packages/*']);
  assert.deepEqual(packages[''].workspaces, manifest.workspaces);
  const links = Object.fromEntries(
    Object.entries(packages)
      .filter(([, entry]) => entry.link)
      .map(([key, entry]) => [key, entry.resolved])
  );
  assert.deepEqual(
    links,
    Object.fromEntries(workspaces.map(({ directory, pkg }) => ['node_modules/' + pkg.name, directory]))
  );
});

for (const { directory, pkg } of workspaces) {
  test(`root lock snapshots ${pkg.name} from ${directory}`, () => {
    const snapshot = packages[directory];
    assert(snapshot, `missing workspace snapshot: ${directory}`);
    assert.equal(snapshot.name ?? path.basename(directory), pkg.name);
    assert.equal(snapshot.version, pkg.version);
    for (const section of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
      'peerDependenciesMeta',
    ]) {
      assert.deepEqual(snapshot[section] ?? {}, pkg[section] ?? {}, `${directory}: stale ${section}`);
    }
    assert(!fs.existsSync(path.join(root, directory, 'package-lock.json')), `${directory}: local lockfile exists`);
  });
}
