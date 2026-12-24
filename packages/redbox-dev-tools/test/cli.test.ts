const { expect } = require('chai');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const packageRoot = path.resolve(__dirname, '..');
const cliPath = path.join(packageRoot, 'src', 'cli.ts');
const tsNodeRegister = require.resolve('ts-node/register');
const tsNodeProject = path.join(packageRoot, 'tsconfig.json');

// Runs the real CLI entry in a subprocess so the commander dependency is
// exercised through the same CommonJS require path the published bin uses.
// dist/ is not built during tests, so the TS source is run via ts-node.
function runCli(args: string[], cwd = packageRoot) {
  return spawnSync(process.execPath, ['--require', tsNodeRegister, cliPath, ...args], {
    cwd,
    encoding: 'utf8' as const,
    env: {
      ...process.env,
      TS_NODE_PROJECT: tsNodeProject,
      TS_NODE_TRANSPILE_ONLY: 'true',
    },
  });
}

describe('cli smoke test', function () {
  this.timeout(60000);
  let tempRoot: string | undefined;

  afterEach(() => {
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = undefined;
    }
  });

  it('checks and migrates the specified dependency target without changing cwd', () => {
    const { checkHookDependencies, migrateHookDependencies } = require('../src/hook-dependencies');
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-target-'));
    const manifest = path.join(tempRoot, 'package.json');
    fs.writeFileSync(manifest, JSON.stringify({ dependencies: { lodash: '1.2.3', owned: '1.2.3' } }));
    expect(checkHookDependencies(tempRoot)).to.deep.equal(['dependencies.lodash']);
    migrateHookDependencies(tempRoot);
    expect(checkHookDependencies(tempRoot)).to.deep.equal([]);
    expect(JSON.parse(fs.readFileSync(manifest, 'utf8')).dependencies).to.deep.equal({ owned: '1.2.3' });
  });

  it('rejects a placeholder before writing and accepts an exact core override', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-version-'));
    const args = ['init', 'sails-hook-example', '--core-version'];
    expect(runCli([...args, '0.0.1-beta.9022'], tempRoot).status).to.equal(1);
    expect(fs.readdirSync(tempRoot)).to.deep.equal([]);
    const result = runCli([...args, '5.1.2'], tempRoot);
    expect(result.status).to.equal(0, result.stderr);
    const pkg = JSON.parse(fs.readFileSync(path.join(tempRoot, 'package.json'), 'utf8'));
    expect(pkg.name).to.equal('sails-hook-example');
    expect(pkg.peerDependencies['@researchdatabox/redbox-core']).to.equal('5.1.2');
  });

  it('pins missing and non-exact hook dependencies while preserving exact versions', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-deps-'));
    const manifest = path.join(tempRoot, 'package.json');
    const core = '@researchdatabox/redbox-core';
    const tools = '@researchdatabox/redbox-dev-tools';
    const exact = ['1.2.3-beta.1', '1.2.3-rc-1+build.01'];
    const invalid = ['1.2.3-beta_1', '1.2.3-beta..1', '1.2.3-01', '01.2.3', '1.2.3+build..1'];
    for (const spec of [undefined, '*', '^1.0.0', ...invalid, ...exact]) {
      fs.writeFileSync(manifest, JSON.stringify({
        peerDependencies: { [core]: spec },
        devDependencies: { [core]: spec, [tools]: spec },
      }));
      const result = runCli(['migrate-hook-dependencies'], tempRoot);
      expect(result.status).to.equal(0, result.stderr);
      const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      const pinned = spec !== undefined && exact.includes(spec);
      expect(pkg.peerDependencies[core]).to.equal(pinned ? spec : require('@researchdatabox/redbox-core/package.json').version);
      expect(pkg.devDependencies[core]).to.equal(pkg.peerDependencies[core]);
      expect(pkg.devDependencies[tools]).to.equal(pinned ? spec : require('../package.json').version);
    }
  });

  it('should print help for the full command tree and exit 0', () => {
    const result = runCli(['--help']);
    expect(result.status).to.equal(0, result.stderr);
    expect(result.stdout).to.contain('Usage: redbox-dev-tools');
    expect(result.stdout).to.contain('migrate-form-config');
    expect(result.stdout).to.contain('generate|g');
  });

  it('should print the package version', () => {
    const result = runCli(['--version']);
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

    expect(result.status).to.equal(0, result.stderr);
    expect(result.stdout.trim()).to.equal(pkg.version);
  });

  it('should dispatch to a subcommand action', () => {
    const result = runCli(['completion', 'bash']);
    expect(result.status).to.equal(0, result.stderr);
    expect(result.stdout).to.contain('complete -F _redbox_dev_tools_completion redbox-dev-tools');
  });

  it('should reject an unknown command with a non-zero exit code', () => {
    const result = runCli(['not-a-real-command']);
    expect(result.status).to.not.equal(0);
    expect(result.stderr).to.contain('unknown command');
  });

  it('should allow the generated hook dependency contract', () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'redbox-dev-tools-cli-'));
    fs.writeFileSync(
      path.join(tempRoot, 'package.json'),
      JSON.stringify(
        {
          name: 'redbox-hook-demo',
          peerDependencies: {
            '@researchdatabox/redbox-core': '4.5.1',
          },
          devDependencies: {
            '@researchdatabox/redbox-core': '4.5.1',
            '@researchdatabox/redbox-dev-tools': '4.5.1',
          },
          dependencies: {},
        },
        null,
        2
      )
    );

    const result = runCli(['check'], tempRoot);
    expect(result.status).to.equal(0, result.stderr);
    expect(result.stdout).to.contain('Hook dependency contract looks good');
  });
});
