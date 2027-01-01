import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const { expect } = require('chai');
const fs = require('fs');
const path = require('path');

const packageRoot = fs.existsSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'))
  ? path.resolve(import.meta.dirname, '..', '..')
  : path.resolve(import.meta.dirname, '..', '..', '..');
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
    modulePath = path.join(tempRoot, 'dist', 'templates', 'hook-archetype.js');
    siblingCoreRoot = path.join(path.dirname(tempRoot), 'redbox-core');

    fs.mkdirSync(path.dirname(modulePath), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'templates', 'hook-archetype', 'v6'), { recursive: true });
    fs.copyFileSync(path.join(packageRoot, 'dist', 'templates', 'hook-archetype.js'), modulePath);
    fs.writeFileSync(
      path.join(tempRoot, 'templates', 'hook-archetype', 'v6', 'package.json.hbs'),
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
    return require(modulePath);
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

describe('generateHookArchetype v6-only template', () => {
  let tempRoot: string;
  let generator: any;
  beforeEach(() => {
    const parent = path.join(testRoot, '.tmp');
    fs.mkdirSync(parent, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(parent, 'v6-default-'));
    generator = require(path.join(packageRoot, 'dist/templates/hook-archetype.js'));
  });
  afterEach(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  it('defaults to the v6 registration and exact dependencies', () => {
    generator.generateHookArchetype({ cwd: tempRoot, packageName: 'demo-client' });
    const pkg = JSON.parse(fs.readFileSync(path.join(tempRoot, 'package.json'), 'utf8'));
    expect(pkg.redbox.extension).to.equal('.');
    expect(pkg.sails).to.equal(undefined);
    expect(fs.readFileSync(path.join(tempRoot, 'src/index.ts'), 'utf8')).to.contain('registerRedboxExtension');
    expect(fs.existsSync(path.join(tempRoot, 'api'))).to.equal(false);
    for (const version of Object.values({ ...pkg.devDependencies, ...pkg.peerDependencies }))
      expect(version).to.match(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
  });
  it('rejects the retired scaffold before writing output', () => {
    expect(() =>
      generator.generateHookArchetype({ cwd: tempRoot, packageName: 'demo', templateName: 'standard' })
    ).to.throw('only supported hook template is v6');
    expect(fs.readdirSync(tempRoot)).to.deep.equal([]);
  });
  it('preserves existing customizations unless force is explicit', () => {
    generator.generateHookArchetype({ cwd: tempRoot, packageName: 'demo' });
    const file = path.join(tempRoot, 'src/index.ts');
    fs.writeFileSync(file, '// customized\n');
    const preserved = generator.generateHookArchetype({ cwd: tempRoot, packageName: 'demo' });
    expect(preserved.skipped).to.include('src/index.ts');
    expect(fs.readFileSync(file, 'utf8')).to.equal('// customized\n');
    generator.generateHookArchetype({ cwd: tempRoot, packageName: 'demo', force: true });
    expect(fs.readFileSync(file, 'utf8')).to.contain('registerRedboxExtension');
  });
});
