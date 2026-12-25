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

    fs.mkdirSync(path.dirname(modulePath), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'templates', 'hook-archetype', 'standard'), { recursive: true });
    fs.copyFileSync(path.join(packageRoot, 'src', 'templates', 'hook-archetype.ts'), modulePath);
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

  for (const [relativePath, service] of [
    ['support/development/docker-compose.yml', 'rbportal'],
    ['support/integration-testing/docker-compose.mocha.yml', 'redboxportal'],
  ]) {
    it(`generates ${relativePath} with an environment accepted by the persistence guard`, () => {
      hookArchetypeModule.generateHookArchetype({ cwd: tempRoot, packageName: 'redbox-hook-demo-client' });
      const corePackage = require.resolve('@researchdatabox/redbox-core/package.json');
      const coreRequire = require('module').createRequire(corePackage);
      const compose = coreRequire('yaml').parse(readGenerated(relativePath));
      const { assertPersistenceConfiguration } = loadTs(
        module,
        path.join(path.dirname(corePackage), 'src/persistence/selection.ts')
      );
      const previous = process.env;
      try {
        // Start with only the rendered service environment, as in a fresh hook.
        process.env = Object.fromEntries(
          compose.services[service].environment.map((entry: string) => {
            const separator = entry.indexOf('=');
            return separator < 0 ? [entry, ''] : [entry.slice(0, separator), entry.slice(separator + 1)];
          })
        );
        expect(() => assertPersistenceConfiguration({})).not.to.throw();
      } finally {
        process.env = previous;
      }
    });
  }

  it('generates the richer client hook scaffold by default', () => {
    hookArchetypeModule.generateHookArchetype({
      cwd: tempRoot,
      packageName: 'redbox-hook-demo-client',
    });

    const pkg = JSON.parse(readGenerated('package.json'));
    expect(pkg.redbox.extension).to.equal('.');
    expect(pkg.exports['.'].default).to.equal('./dist/index.js');
    for (const version of Object.values(pkg.devDependencies))
      expect(version).to.match(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    expect(pkg.scripts['test:unit']).to.contain('&& TS_NODE_PROJECT=./test/tsconfig.json node');
    expect(pkg.scripts).to.have.property('dev:run:core');
    expect(pkg.devDependencies).to.have.property('@researchdatabox/redbox-core');
    expect(pkg.devDependencies).to.have.property('@researchdatabox/redbox-dev-tools');

    const index = readGenerated('src/index.ts');
    for (const key of ['registerRedboxExtension', 'forms:', 'migrations:', 'bootstrap:', 'handlers:', 'modules:'])
      expect(index).to.contain(key);
    const work = readGenerated('src/migrations/index.ts');
    expect(work).to.contain('demo-client-records');
    expect(work).to.contain('demo-client-dashboard');
    const host = readGenerated('support/integration-testing/host.cjs');
    for (const key of ['createPortalHost', 'prepareSelectedPersistenceIndexes', 'reviseDefinition', 'createDefinition',
      'host.initialize()', 'host.activate()', 'host.stop()', 'mochaGlobalTeardown', 'installSignalHandlers'])
      expect(host).to.contain(key);
    expect(readGenerated('support/development/docker-compose.yml')).to.contain('support/integration-testing/host.cjs');
    expect(readGenerated('test/integration/hook-registration.test.ts')).to.contain('/hooks/demo-client/status');
    expect(readGenerated('Dockerfile')).to.contain('npm pack --pack-destination /tmp --silent');
    expect(readGenerated('support/development/docker-compose.yml')).to.contain('minio:');
    expect(readGenerated('support/prepare-minio.sh')).to.contain('HeadBucketCommand');
    expect(readGenerated('support/integration-testing/application.cjs')).to.contain('forcePathStyle: true');
    expect(readGenerated('support/development/docker-compose.core-mount.yml')).to.contain(
      '@researchdatabox/redbox-core'
    );
    expect(readGenerated('support/integration-testing/run-mocha-hook.sh')).to.contain('RBPORTAL_MOCHA_TEST_PATHS');
    const coreMochaRunner = readGenerated('support/integration-testing/run-mocha-redbox.sh');
    expect(coreMochaRunner).to.contain('--require ./support/integration-testing/host.cjs');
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
