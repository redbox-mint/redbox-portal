#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const stamp = path.join(root, '.tmp/playwright/build-stamp');
const excluded = new Set(['node_modules', 'dist', 'coverage', '.angular', '.tmp', '.git', 'out-tsc']);
// Compose overlays bootstrap-data with the development fixtures below. Hash
// their source path so host commands and the prepared container see the same inputs.
const roots = ['typescript', 'language-defaults', 'test/resources/config', '.npmrc', 'packages', 'angular', 'config', 'api', 'tasks', 'scripts', 'views', 'assets',
  'support/integration-testing', 'support/build', 'support/resources/development/bootstrap-data',
  'package.json', 'package-lock.json', '.nvmrc', 'Dockerfile', '.dockerignore',
  'app.ts', 'app.js', 'app.integrationtest.js', 'app.express.cjs', 'tsconfig.json', 'webpack.config.js'];

function files(relative) {
  const normalized = relative.split(path.sep).join('/');
  // Angular output is derived; all authored application/configuration inputs are hashed.
  if (normalized.startsWith('config/env/local.') || normalized.startsWith('config/env/production.local.') ||
      /(?:^|\/)(?:id_rsa|id_ed25519|auth\.json|\.yarnrc(?:\.yml)?|\.pypirc|\.docker|\.kube)(?:\/|$)/.test(normalized) ||
      normalized === 'assets/angular' || normalized === 'config/local.js' ||
      /(?:^|\/)(?:\.env(?:\..*)?|\.ssh|\.aws|\.npm|\.cache|\.git-credentials|\.netrc|secrets?|credentials?)(?:\/|$)/i.test(normalized) ||
      /(?:\.(?:pem|key|p12|pfx|jks|log|tgz|tsbuildinfo)|\.(?:secret|credentials?|local)\.json)$/i.test(normalized)) return [];
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) return [];
  const stat = fs.lstatSync(absolute);
  if (stat.isSymbolicLink()) return [];
  if (!stat.isDirectory() && !stat.isFile()) throw new Error("Unsupported build input " + relative);
  if (!stat.isDirectory()) return [relative];
  return fs.readdirSync(absolute).filter(name => !excluded.has(name)).flatMap(name => files(path.join(relative, name)));
}

function fingerprint() {
  const hash = crypto.createHash('sha256');
  for (const relative of roots.flatMap(files).sort()) {
    hash.update(relative).update('\0').update(fs.readFileSync(path.join(root, relative))).update('\0');
  }
  return hash.digest('hex');
}

function bundleManifest() {
  const workspace = JSON.parse(fs.readFileSync(path.join(root, 'angular/angular.json'), 'utf8'));
  return Object.entries(workspace.projects).filter(([, project]) => project.projectType === 'application').map(([name, project]) => {
    const output = project.architect?.build?.options?.outputPath;
    const base = typeof output === 'string' ? output : output?.base;
    if (!base) throw new Error(`No build output for ${name}`);
    const browser = typeof output === 'object' ? (output.browser ?? 'browser') : 'browser';
    const directory = path.relative(root, path.resolve(root, 'angular', base, browser));
    if (directory.startsWith('..')) throw new Error(`Bundle output escapes checkout: ${name}`);
    return { name, directory };
  });
}

// Only stage authored inputs. Browser dependencies, home directories, caches,
// generated bundles and local credentials never seed the portal build.
function stage(profile) {
  if (!['mocha', 'playwright'].includes(profile)) throw new Error('Expected a mount profile');
  const before = fingerprint();
  const target = fs.mkdtempSync('/tmp/redbox-portal-');
  try {
    const inputs = profile === 'mocha'
      ? [...roots, 'test/resources', 'test/integration', 'test/express', 'test/helpers', 'test/fixtures', 'test/express.bootstrap.test.cjs']
      : roots;
    for (const relative of new Set(inputs.flatMap(files))) {
      if (relative.startsWith('support/resources/development/bootstrap-data/')) continue;
      const source = path.join(root, relative);
      const dest = path.join(target, relative);
      const stat = fs.lstatSync(source);
      if (!stat.isFile() || fs.realpathSync(source) !== source) throw new Error('Unsafe source ' + relative);
      if (path.basename(source) === '.npmrc') {
        const settings = fs.readFileSync(source, 'utf8');
        const safe = /^(?:save-exact=true|save-prefix=|ignore-scripts=true|provenance=false|registry=https:\/\/registry\.npmjs\.org\/|audit-level=moderate|strict-peer-deps=true|legacy-peer-deps=false)$/;
        if (settings.split(/\r?\n/).some(line => line && !safe.test(line))) throw new Error('Unexpected npm configuration');
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, settings, { flag: 'wx' });
      } else {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
      }
    }
    if (before !== fingerprint()) throw new Error('Inputs changed while staging');
    fs.writeFileSync(path.join(target, '.prepared-input'), before, { flag: 'wx' });
  } catch (error) {
    fs.rmSync(target, { recursive: true, force: true });
    throw error;
  }
  process.stdout.write(target);
}

function publish(directory, output) {
  const prepared = fs.readFileSync(path.join(directory, '.prepared-input'), 'utf8');
  if (prepared !== fingerprint()) throw new Error('Inputs changed while building');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'playwright-application-bundles.json'), 'utf8'));
  if (JSON.stringify(manifest) !== JSON.stringify(bundleManifest())) throw new Error('Incorrect workspace application list');
  const next = path.join(output, 'build-stamp.' + crypto.randomUUID());
  fs.writeFileSync(next, JSON.stringify({ fingerprint: prepared, revision: 'unavailable', preparedAt: new Date().toISOString() }), { flag: 'wx' });
  fs.renameSync(next, path.join(output, 'build-stamp'));
}

try {
  const command = process.argv[2];
  if (command === 'stage') {
    stage(process.argv[3]);
  } else if (command === 'publish') {
    publish(process.argv[3], process.argv[4]);
  } else if (command === 'manifest') {
    const target = path.join(root, '.tmp/playwright/application-bundles.json');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(bundleManifest(), null, 2));
  } else if (command === 'write') {
    let revision = 'unavailable';
    try { revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* Git metadata may be outside a mounted worktree. */ }
    fs.mkdirSync(path.dirname(stamp), { recursive: true });
    fs.writeFileSync(stamp, JSON.stringify({ fingerprint: fingerprint(), revision, preparedAt: new Date().toISOString() }, null, 2));
  } else if (command === 'check') {
    if (!fs.existsSync(stamp) || JSON.parse(fs.readFileSync(stamp, 'utf8')).fingerprint !== fingerprint())
      throw new Error('Mounted application sources or build configuration changed. Run npm run test:playwright:up to prepare them.');
  } else throw new Error('Usage: playwright-build-state.cjs {manifest|write|check|stage|publish}');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
