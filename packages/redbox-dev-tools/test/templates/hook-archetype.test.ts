const { expect } = require('chai');
const fs = require('fs');
const path = require('path');
const loadTs = require('../support/load-ts.cjs');

const packageRoot = fs.existsSync(path.resolve(__dirname, '..', '..', 'package.json'))
  ? path.resolve(__dirname, '..', '..')
  : path.resolve(__dirname, '..', '..', '..');
const testRoot = path.join(packageRoot, 'test');

describe('generateHookArchetype version resolution', () => {
  let tempRoot: string;
  let outputRoot: string;
  let modulePath: string;
  let siblingCoreRoot: string;

  beforeEach(() => {
    const tempParent = path.join(testRoot, '.tmp');
    fs.mkdirSync(tempParent, { recursive: true });

    tempRoot = fs.mkdtempSync(path.join(tempParent, 'hook-archetype-'));
    outputRoot = path.join(tempRoot, 'output');
    modulePath = path.join(tempRoot, 'src', 'templates', 'hook-archetype.ts');
    siblingCoreRoot = path.join(path.dirname(tempRoot), 'redbox-core');

    for (const file of ['templates/hook-archetype.ts', 'hook-migration/files.ts', 'package-json.ts']) {
      const target = path.join(tempRoot, 'src', file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(packageRoot, 'src', file), target);
    }
    fs.mkdirSync(path.join(tempRoot, 'templates', 'hook-archetype', 'standard'), { recursive: true });
    fs.writeFileSync(
      path.join(tempRoot, 'templates', 'hook-archetype', 'standard', 'package.json.hbs'),
      '{\n  "redboxCoreVersion": {{json redboxCoreVersion}},\n  "redboxDevToolsVersion": {{json redboxDevToolsVersion}}\n}\n'
    );
  });

  afterEach(() => {
    try {
      delete require.cache[require.resolve(modulePath)];
    } catch {
      // Ignore cache misses for cases where module loading failed.
    }

    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(siblingCoreRoot, { recursive: true, force: true });
  });

  function writePackageJson(packageJson: unknown) {
    fs.writeFileSync(path.join(tempRoot, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
  }

  function loadHookArchetypeModule() {
    return loadTs(module, modulePath);
  }

  function readGeneratedPackageJson() {
    return JSON.parse(fs.readFileSync(path.join(outputRoot, 'package.json'), 'utf8')) as {
      redboxCoreVersion: string;
      redboxDevToolsVersion: string;
    };
  }

  it('uses published package metadata when sibling packages are not present', () => {
    writePackageJson({
      name: '@researchdatabox/redbox-dev-tools',
      version: '1.2.3',
      dependencies: {
        '@researchdatabox/redbox-core': '4.5.6',
      },
    });

    const hookArchetypeModule = loadHookArchetypeModule();
    hookArchetypeModule.generateHookArchetype({ cwd: outputRoot, packageName: 'pdfgen' });

    expect(readGeneratedPackageJson()).to.deep.equal({
      redboxCoreVersion: '4.5.6',
      redboxDevToolsVersion: '1.2.3',
    });
  });

  it('prefers sibling package versions over local file dependency specifiers', () => {
    writePackageJson({
      name: '@researchdatabox/redbox-dev-tools',
      version: '1.2.3',
      dependencies: {
        '@researchdatabox/redbox-core': 'file:../redbox-core',
      },
    });

    fs.mkdirSync(siblingCoreRoot, { recursive: true });
    fs.writeFileSync(
      path.join(siblingCoreRoot, 'package.json'),
      JSON.stringify({ name: '@researchdatabox/redbox-core', version: '9.8.7' }, null, 2)
    );

    const hookArchetypeModule = loadHookArchetypeModule();
    hookArchetypeModule.generateHookArchetype({ cwd: outputRoot, packageName: 'pdfgen' });

    expect(readGeneratedPackageJson()).to.deep.equal({
      redboxCoreVersion: '9.8.7',
      redboxDevToolsVersion: '1.2.3',
    });
  });
});

describe('generateHookArchetype standard template', () => {
  let tempRoot: string;
  let hookArchetypeModule: any;

  beforeEach(() => {
    const tempParent = path.join(testRoot, '.tmp');
    fs.mkdirSync(tempParent, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(tempParent, 'rich-hook-archetype-'));
    hookArchetypeModule = loadTs(module, '../../src/templates/hook-archetype');
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function readGenerated(relativePath: string): string {
    return fs.readFileSync(path.join(tempRoot, relativePath), 'utf8');
  }

  it('uses a letter-leading Docker stage for numeric scopes in both Compose targets', () => {
    hookArchetypeModule.generateHookArchetype({ cwd: tempRoot, packageName: '@123/client', coreVersion: '5.1.2' });
    const stage = hookArchetypeModule.deploymentIdentifiers('@123/client').dockerStage;
    expect(stage).to.match(/^[a-z][a-z0-9-]*$/);
    expect(readGenerated('Dockerfile')).to.include('AS ' + stage);
    for (const file of ['support/development/docker-compose.yml', 'support/integration-testing/docker-compose.mocha.yml']) {
      expect(readGenerated(file)).to.include("target: '" + stage + "'");
    }
    expect(JSON.parse(readGenerated('package.json')).name).to.equal('@123/client');
  });

  it('keeps routes distinct across repeated hook prefixes', () => {
    const names = ['sails-hook-x', 'redbox-hook-sails-hook-x', 'redbox-hook-redbox-hook-sails-hook-x'];
    const routes = names.map(name => hookArchetypeModule.deploymentIdentifiers(name).routeSegment);
    expect(new Set(routes).size).to.equal(names.length);
    expect(hookArchetypeModule.deploymentIdentifiers('redbox-hook-' + routes[0]).routeSegment).not.to.equal(routes[0]);
  });

  it('preserves scoped names with leading underscores and rejects unsafe subpaths', () => {
    hookArchetypeModule.generateHookArchetype({ cwd: tempRoot, packageName: '@org/_client', coreVersion: '5.1.2' });
    expect(JSON.parse(readGenerated('package.json')).name).to.equal('@org/_client');
    for (const name of ['@org/.client', '@org/../client', '@org/', '@org/bad name']) {
      expect(() => hookArchetypeModule.normalizePackageName(name)).to.throw('Invalid hook package name');
    }
  });

  it('separates scoped package, hook and deployment names and preserves production data', function () {
    this.timeout(15000);
    const { execFileSync } = require('node:child_process');
    const name = '@org/' + 'long-name.'.repeat(8) + 'client';
    const ids = hookArchetypeModule.deploymentIdentifiers(name);
    expect(ids.bucketName).to.have.lengthOf.at.most(63);
    expect(ids.bucketName).to.match(/^[a-z0-9-]+$/);
    expect(ids.dockerStage).not.to.equal(hookArchetypeModule.deploymentIdentifiers(name.replace('@org/', '@other/')).dockerStage);
    expect(hookArchetypeModule.deploymentIdentifiers('@a/b.c')).not.to.deep.equal(hookArchetypeModule.deploymentIdentifiers('@a/b-c'));
    hookArchetypeModule.generateHookArchetype({ cwd: tempRoot, packageName: name, hookName: 'client', coreVersion: '5.1.2' });
    const pkg = JSON.parse(readGenerated('package.json'));
    expect(pkg.name).to.equal(name);
    expect(pkg.sails.hookName).to.equal('client');
    expect(readGenerated('src/index.ts')).to.include('/hooks/' + ids.routeSegment + '/status');
    const docker = readGenerated('Dockerfile');
    expect(docker).to.match(/mkdir -p [^\n]*\/opt\/redbox-portal\/support\b[\s\S]*cp .*merge-language-defaults\.cjs \.\/support\//);
    expect(docker).to.include('AS ' + ids.dockerStage);
    expect(docker).to.include('/opt/' + name + '/bootstrap-data/.');
    expect(docker).not.to.include('support/bootstrap-data');
    for (const file of ['support/development/docker-compose.yml', 'support/integration-testing/docker-compose.mocha.yml']) {
      const compose = readGenerated(file);
      expect(compose).to.include("target: '" + ids.dockerStage + "'");
      expect(compose).to.include('HOOK_S3_BUCKET=' + ids.bucketName);
      expect(compose).to.include('LOAD_DEFAULT_FORMS=false');
      expect(compose).to.include('support/bootstrap-data:/opt/hook-fixtures:ro');
      expect(compose).to.include('language-defaults:/opt/hook-language:ro');
      expect(compose).to.include('mongo:9.0.4@sha256:452bda');
      expect(compose).to.include('solr:latest@sha256:8a731e');
    }
    function write(file: string, value: string) {
      const target = path.join(tempRoot, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, value);
    }
    write('language-defaults/en/translation.json', '{"nested":{"core":1,"shared":1}}');
    write('fixture/en/translation.json', '{"nested":{"hook":2,"shared":2}}');
    execFileSync(process.execPath, ['support/merge-language-defaults.cjs', 'fixture'], { cwd: tempRoot });
    expect(JSON.parse(readGenerated('language-defaults/en/translation.json')).nested).to.deep.equal({ core: 1, shared: 2, hook: 2 });
    for (const dir of ['review', 'support/bootstrap-data', 'legacy-form-config', 'test', 'bootstrap-data']) write(dir + '/data.json', '{}');
    write('dist/index.js', '');
    const [pack] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: tempRoot, encoding: 'utf8' }));
    expect(pack.files.filter((file: { path: string }) => file.path.endsWith('/data.json')).map((file: { path: string }) => file.path))
      .to.deep.equal(['bootstrap-data/data.json']);
  });

  it('generates the richer client hook scaffold by default', () => {
    hookArchetypeModule.generateHookArchetype({
      cwd: tempRoot,
      packageName: 'redbox-hook-demo-client',
      coreVersion: '5.1.2',
    });

    const pkg = JSON.parse(readGenerated('package.json'));
    expect(pkg.sails).to.include({
      isHook: true,
      hookName: 'redbox-hook-demo-client',
      hasConfig: true,
      hasFormConfigs: true,
      hasMigrations: true,
    });
    expect(pkg.scripts).to.have.property('dev:run:core');
    expect(pkg.devDependencies).to.have.property('@researchdatabox/redbox-core');
    expect(pkg.devDependencies).to.have.property('@researchdatabox/redbox-dev-tools');

    expect(readGenerated('src/index.ts')).to.contain('registerRedboxMigrations');
    expect(readGenerated('src/migrations/index.ts')).to.contain('export function registerRedboxMigrations()');
    expect(readGenerated('Dockerfile')).to.contain('npm pack --pack-destination /tmp --silent');
    expect(readGenerated('support/development/docker-compose.yml')).to.contain('minio:');
    const compose = readGenerated('support/development/docker-compose.core-mount.yml');
    expect(compose).to.contain('@researchdatabox/redbox-core');
    expect(compose).to.contain('/views:/opt/core-views:ro');
    expect(compose).not.to.contain(':/opt/redbox-portal/views:');
    expect(readGenerated('support/development/docker-compose.yml')).to.match(
      /cp -R \/opt\/core-views\/\. views\/[\s\S]*cp -R node_modules\/redbox-hook-demo-client\/views\/\. views\//
    );
    for (const target of [
      'packages/redbox-hook-dev',
      'node_modules/redbox-hook-dev',
      'node_modules/redbox-hook-demo-client/node_modules/redbox-hook-dev',
    ]) {
      expect(compose).to.contain(`/packages/redbox-hook-dev:/opt/redbox-portal/${target}:delegated`);
    }
    expect(readGenerated('support/development/prepare-core-mount.sh')).to.contain('packages/redbox-hook-dev/package.json');
    expect(readGenerated('support/integration-testing/run-mocha-hook.sh')).to.contain('RBPORTAL_MOCHA_TEST_PATHS');
    const coreMochaRunner = readGenerated('support/integration-testing/run-mocha-redbox.sh');
    expect(coreMochaRunner).to.contain('generateAllShims');
    expect(coreMochaRunner).to.contain(
      '--reporter xunit --reporter-option output=./.tmp/junit/backend-mocha/backend-mocha.xml',
    );
    expect(readGenerated('language-defaults/en/translation.json')).to.contain('DemoClient hook ready');
    expect(fs.existsSync(path.join(tempRoot, 'support', 'bootstrap-data', 'namedqueries'))).to.equal(true);
    expect(fs.existsSync(path.join(tempRoot, 'assets', 'images'))).to.equal(true);

    const prepareMinioMode = fs.statSync(path.join(tempRoot, 'support', 'prepare-minio.sh')).mode;
    const prepareCoreMode = fs.statSync(path.join(tempRoot, 'support', 'development', 'prepare-core-mount.sh')).mode;
    expect((prepareMinioMode & 0o111) > 0).to.equal(true);
    expect((prepareCoreMode & 0o111) > 0).to.equal(true);
  });
});
