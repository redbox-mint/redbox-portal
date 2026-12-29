const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('persistent freshness ignores derived bundles and detects all authored configuration and toolchain changes', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'redbox-playwright-build-state-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const script = path.join(root, 'support/integration-testing/playwright-build-state.cjs');
  await fs.mkdir(path.dirname(script), { recursive: true });
  await fs.copyFile('support/integration-testing/playwright-build-state.cjs', script);
  const write = async (file, value) => {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, value);
  };
  const run = command => spawnSync(process.execPath, [script, command], { cwd: os.tmpdir(), encoding: 'utf8' });
  await write('angular/projects/form/src/app.ts', 'original source');
  assert.equal(run('write').status, 0);
  await write('assets/angular/form/browser/main.js', 'compiled output');
  // Compose overlays this directory with support/resources/development/bootstrap-data.
  // The underlying host contents must not make the same prepared stack stale.
  await write('bootstrap-data/records/party.json', 'hidden beneath the container bind mount');
  assert.equal(run('check').status, 0);
  for (const file of ['test/resources/config/playwright-mcp.js', 'test/resources/config/named-query-lookups.json', '.npmrc', 'api/form-config/index.js', 'config/recordtype.js', 'app.express.cjs', 'angular/projects/form/src/app.ts', 'packages/hook/src/playwright/catalogue.ts',
    'views/record.ejs', 'api/migrations/owned.js', 'config/env/integrationtest.js', '.nvmrc',
    'support/resources/development/bootstrap-data/records/party.json']) {
    await write(file, 'changed authored input');
    const stale = run('check');
    assert.equal(stale.status, 1, file);
    assert.match(stale.stderr, /Run npm run test:playwright:up/);
    assert.equal(run('write').status, 0);
    assert.equal(run('check').status, 0);
  }
});

test('mounted preparation isolates dependencies, output, manifest and authored inputs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portal-inputs-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const script = 'support/integration-testing/playwright-build-state.cjs';
  const write = async (file, data) => {
    const dest = path.join(root, file);
    await fs.mkdir(path.dirname(dest), {recursive: true});
    await fs.writeFile(dest, data);
  };
  await write(script, await fs.readFile(script));
  const run = (...args) => spawnSync(process.execPath, [path.join(root, script), ...args], { cwd: os.tmpdir(), encoding: 'utf8' });
  await write('angular/angular.json', JSON.stringify({projects: {example: {projectType:'application',
    architect:{build:{options:{outputPath:'../assets/angular/example'}}}}}}));
  await write('typescript/app.ts', 'source');
  await write('test/express/service.test.ts', 'mocha');
  await write('test/resources/config/playwright-mcp.js', 'fixture');
  await write('.npmrc', 'save-exact=true\n');
  for (const file of ['packages/raido/dist/index.js', 'packages/core/node_modules/token', 'angular/.env',
    'node_modules/private', 'assets/angular/example/main.js', 'config/local.js', 'config/key.pem'])
    await write(file, 'must remain private');
  await fs.symlink(path.join(root, 'config/key.pem'), path.join(root, 'packages/link'));
  assert.equal(run('manifest').status, 0);
  const output = path.join(root, '.tmp/playwright');
  for (const profile of ['mocha', 'playwright']) {
    const result = run('stage', profile);
    assert.equal(result.status, 0, result.stderr);
    const dir = result.stdout;
    assert.match(dir, /^\/tmp\/redbox-portal-[a-zA-Z0-9]+$/);
    t.after(() => fs.rm(dir, {recursive:true, force:true}));
    assert.equal(await fs.readFile(path.join(dir, 'typescript/app.ts'), 'utf8'), 'source');
    for (const file of ['packages/raido/dist/index.js', 'packages/core/node_modules/token', 'angular/.env',
      'node_modules/private', 'assets/angular/example/main.js', 'config/local.js', 'config/key.pem', 'packages/link'])
      await assert.rejects(fs.stat(path.join(dir, file)), {code:'ENOENT'});
    const suite = path.join(dir, 'test/express/service.test.ts');
    if (profile === 'mocha') {
      assert.equal(await fs.readFile(suite, 'utf8'), 'mocha');
      continue;
    }
    await assert.rejects(fs.stat(suite), {code:'ENOENT'});
    const manifest = path.join(dir, 'playwright-application-bundles.json');
    await fs.writeFile(manifest, '[]');
    assert.equal(run('publish', dir, output).status, 1);
    await fs.copyFile(path.join(output, 'application-bundles.json'), manifest);
    await fs.writeFile(path.join(dir, 'typescript/app.ts'), 'compiler output');
    assert.equal(run('publish', dir, output).status, 0);
    assert.equal(run('check').status, 0);
    await write('typescript/app.ts', 'changed');
    assert.equal(run('publish', dir, output).status, 1);
    assert.equal(run('check').status, 1);
  }
  assert.equal(await fs.readFile(path.join(root, 'packages/raido/dist/index.js'), 'utf8'), 'must remain private');
  await write('.npmrc', '//registry.npmjs.org/:_authToken=forbidden\n');
  assert.equal(run('stage', 'playwright').status, 1);
});

test('native mount entrypoints isolate builds and preserve harness handoff', async () => {
  const read = file => fs.readFile(path.join('support/integration-testing', file), 'utf8');
  for (const [file, runner] of [['playwright', 'playwright-redbox'], ['mocha.express', 'mocha-express']]) {
    const compose = await read('docker-compose.' + file + '.yml');
    const body = await read('run-' + runner + '.sh');
    assert.doesNotMatch(compose, /\.\.\/\.\.:\/opt\/redbox-portal/);
    assert.match(compose, /\/mnt\/source\/packages:ro/);
    assert.match(body, /cd "\$work"/);
    assert.doesNotMatch(body, /rm -rf node_modules|npm run compile:server/);
    assert.match(body, /prepare_package sails-hook-redbox-pdfgen compile/);
    assert.match(body, /app.express.cjs --maintenance=indexes:ensure/);
  }
  const portal = await read('run-playwright-redbox.sh');
  assert.match(portal, /verify_bundles\s+node .* publish/);
  assert.match(portal, /exec node_modules\/\.bin\/nyc[\s\S]*node app.express.cjs/);
  const standalone = await read('docker-compose.sails-retirement-browser.yml');
  assert.ok(standalone.includes('../../:/opt/redbox-portal:ro'));
  assert.ok(standalone.includes('.tmp/junit/backend-playwright:/opt/redbox-portal/.tmp/junit/backend-playwright'));
  const harness = await read('playwright.sh');
  assert.match(harness, /down -v --remove-orphans/);
  assert.match(harness, /exec -T "\$service" node --version/);
});

test('clean native mounts install compiler inputs before building Core and its consumers', async () => {
  const read = file => fs.readFile(path.join('support/integration-testing', file), 'utf8');
  const expected = ['agenda-sqs-backend build', 'raido build', 'rva-registry build', 'sails-ng-common compile',
    'redbox-core build', 'redbox-mcp build', 'redbox-dev-tools build', 'sails-hook-redbox-storage-mongo build',
    'redbox-hook-dev build', 'sails-hook-redbox-pdfgen compile'];
  for (const name of ['playwright-redbox', 'mocha-express']) {
    const body = await read('run-' + name + '.sh');
    const packages = body.match(/^\s*workspaces=\(([^)]+)\)/m)[1].split(' ');
    assert.deepEqual(packages.sort(), expected.map(entry => entry.split(' ')[0]).sort());
    const builds = [...body.matchAll(/^ +prepare_package ([\w-]+ \w+)$/gm)];
    assert.deepEqual(builds.map(match => match[1]), expected);
    const install = body.slice(0, builds[0].index);
    assert.match(install, /npm ci --include=dev[\s\S]+for workspace in "\$\{workspaces\[@\]\}"[\s\S]+cd "packages\/\$workspace"[\s\S]+npm ci --include=dev --ignore-scripts --strict-peer-deps[\s\S]+done/);
    assert.ok(body.indexOf('packages/redbox-core/dist/index.d.ts') > builds[4].index);
    assert.ok(body.indexOf('packages/redbox-core/dist/index.d.ts') < builds[6].index);
    assert.ok(body.indexOf('dist/bin/run-hook-tsc.js') > builds[6].index);
    assert.ok(body.indexOf('dist/bin/run-hook-tsc.js') < builds[9].index);
    assert.ok(body.indexOf('node_modules/.bin/tsc -p tsconfig.json') > builds[9].index);
    assert.ok(body.indexOf('npm run webpack') > body.indexOf('node_modules/.bin/tsc -p tsconfig.json'));
    assert.ok(body.includes('assert.equal(local.resolve(driver), require.resolve(driver))'));
  }
  await assert.rejects(fs.lstat(path.join('support/integration-testing', 'docker-compose.mocha.yml')), { code: 'ENOENT' });
  const compose = await read('docker-compose.mocha.express.yml');
  const image = compose.split('x-rbportal-service:')[1].split('\nservices:')[0];
  for (const input of ['test', 'support', 'typescript', 'tsconfig.json'])
    assert.ok(image.includes("../../" + input + ":/opt/redbox-portal/" + input + ":ro'"), input);
  for (const output of ['/tmp/coverage/mocha', '/opt/redbox-portal/.tmp/junit/backend-mocha', '/attachments'])
    assert.ok(image.includes(':' + output + "'"), output);
});
