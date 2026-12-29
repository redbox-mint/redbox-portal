'use strict';
// Freeze the already-built current Express tree; this is not a release-image qualifier.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { hash, protocol, cells } = require('./protocol.cjs');
const root = path.resolve(__dirname, '../../..');
const { parent, invokingUser, runtime, imageId } = require('./capture.cjs');
const { uid, gid } = invokingUser();
const user = uid + ':' + gid;
const locations = require('./capture.cjs').locations();
const { ARTIFACTS: destination, OUTPUT: evidence, STATE: state } = locations;
require('./state.cjs').assertDisposableState(state);
for (const target of [destination, evidence, locations.RAW_ARCHIVE]) assert(!fs.existsSync(target));
function source() {
  const git = (...args) => command(['git', '--no-optional-locks', ...args], 60);
  const sourceHead = git('rev-parse', 'HEAD');
  assert.equal(sourceHead, process.env.FM007_CAPTURE_SHA, 'supply exact committed capture SHA');
  git('merge-base', '--is-ancestor', parent, sourceHead);
  const trackedDiff = git('status', '--porcelain', '--untracked-files=normal');
  assert.equal(trackedDiff, '', 'use a clean isolated capture checkout');
  return { sourceHead, sourceTree: git('rev-parse', 'HEAD^{tree}'), base: parent, trackedDiff,
    changesFromParent: git('diff', '--name-status', parent, sourceHead) };
}
const probeLimits = ['--cpus=1', '--memory=2g', '--memory-swap=2g'];
function layers(image) {
  const ids = JSON.parse(command(['docker', 'image', 'inspect', '-f', '{{json .RootFS.Layers}}', image], 10));
  assert(Array.isArray(ids) && ids.length > 0, 'expected filesystem layers');
  return ids.map(imageId);
}
function verifyRuntime(image) {
  const check = executable => command(['docker', 'run', '--rm', '--pull=never', '--network=none', ...probeLimits,
    '--no-healthcheck', '--user', user, '--entrypoint', executable, image, '--version'], 30);
  assert.equal(check('node'), process.version);
  assert.equal(check('npm'), '11.20.0');
}
// Serialized into a disposable Node process. Never import owner.cjs or activate the host.
function checkSnapshot() {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  assert.equal(process.getuid() + ':' + process.getgid(), process.argv[1]);
  assert.equal(process.cwd(), '/opt/redbox-portal');
  const owner = path.resolve('support/integration-testing/fastify-performance/owner.cjs');
  const load = require('node:module').createRequire(owner);
  const readable = file => fs.closeSync(fs.openSync(file, 'r'));
  for (const name of ['./owner.cjs', './capture.cjs', './protocol.cjs', './application.cjs', './fixture-package.json'])
    readable(load.resolve(name));
  for (const name of [
    'mongodb', 'rxjs', '@researchdatabox/sails-ng-common',
    '@researchdatabox/redbox-core', '@researchdatabox/redbox-core/portal',
    '@researchdatabox/redbox-core/dist/services', '@researchdatabox/redbox-core/extensions/storage',
    '../../../packages/redbox-core/dist/persistence/runtime',
    '../../../packages/redbox-core/dist/middleware/requestLifetime',
    '../../../packages/redbox-core/dist/model/SolrDocument',
    '@researchdatabox/sails-hook-redbox-storage-mongo/extension', 'redbox-hook-dev/extension',
  ]) {
    readable(load.resolve(name));
    load(name);
  }
  for (const directory of ['assets', '.tmp/public', 'views', 'language-defaults', 'config', 'bootstrap-data']) {
    let files = 0;
    for (const item of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
      const file = path.join(item.parentPath, item.name);
      if (fs.statSync(file).isDirectory()) fs.accessSync(file, fs.constants.R_OK | fs.constants.X_OK);
      else {
        assert(fs.statSync(file).isFile());
        readable(file);
        files++;
      }
    }
    assert(files > 0, 'empty snapshot directory: ' + directory);
  }
  console.log('snapshot-access-ok');
}
function command(args, seconds, includeStderr = false) {
  const result = spawnSync('timeout', [String(seconds), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: seconds * 1000 + 2000,
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  return (result.stdout + (includeStderr ? result.stderr : '')).trim();
}
async function main() {
  const npm = runtime();
  const provenance = source();
  assert.equal(command(['docker', 'ps', '-q', '--filter', 'name=^fm007-portal$'], 10), '', 'freeze between owners');
  const baseImage = imageId(process.env.FM007_BASE_IMAGE);
  const inspect = ref => imageId(command(['docker', 'image', 'inspect', '-f', '{{.Id}}', ref], 10));
  assert.equal(inspect(baseImage), baseImage);
  const baseRef = process.env.FM007_BASE_REF;
  assert.equal(baseRef, 'localhost/redbox-fm007-base:' + baseImage.slice(7), 'require the exact local base tag');
  assert.equal(inspect(baseRef), baseImage);
  const baseLayers = layers(baseImage);
  verifyRuntime(baseImage);
  fs.mkdirSync(destination, { mode: 0o700 });
  fs.mkdirSync(evidence, { mode: 0o700 });
  const context = fs.mkdtempSync(path.join(destination, 'build-'));
  const snapshot = path.join(context, 'snapshot');
  fs.mkdirSync(snapshot);
  try {
    for (const name of [
      'node_modules',
      'packages',
      'assets',
      'views',
      'config',
      'bootstrap-data',
      'language-defaults',
      'api',
      '.tmp/public',
      'app.express.cjs',
      'app.js',
      'package.json',
      'package-lock.json',
      '.nvmrc',
      '.npmrc',
      'support/integration-testing/fastify-performance',
    ]) {
      const target = path.join(snapshot, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      console.log(`copy ${name}`);
      command(['cp', '-a', '--no-preserve=ownership', '--reflink=auto', path.join(root, name), target], 300);
    }
    const locks = {},
      harness = {},
      installed = [];
    for (const name of command(['git', 'ls-files', '*package-lock.json'], 10).split('\n'))
      locks[name] = hash(fs.readFileSync(path.join(root, name)));
    for (const name of fs.readdirSync(__dirname))
      if (fs.statSync(path.join(__dirname, name)).isFile())
        harness[name] = hash(fs.readFileSync(path.join(__dirname, name)));
    function scan(directory) {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) scan(full);
        else if (entry.name === 'package.json') {
          try {
            const body = JSON.parse(fs.readFileSync(full));
            if (body.name && body.version)
              installed.push({
                path: path.relative(snapshot, full),
                name: body.name,
                version: body.version,
                sha256: hash(fs.readFileSync(full)),
              });
          } catch {}
        }
      }
    }
    scan(path.join(snapshot, 'node_modules'));
    scan(path.join(snapshot, 'packages'));
    fs.writeFileSync(path.join(evidence, 'installed-packages.json'), JSON.stringify(installed, null, 2) + '\n');
    fs.copyFileSync(path.join(__dirname, 'Dockerfile'), path.join(context, 'Dockerfile'));
    console.log('build immutable overlay');
    assert.equal(inspect(baseRef), baseImage);
    const build = command(
      ['docker', 'build', '--pull=false', '--network=none', '--build-arg', `BASE_IMAGE=${baseRef}`,
        '--build-arg', `CAPTURE_UID=${uid}`, '--build-arg', `CAPTURE_GID=${gid}`,
        '--iidfile', path.join(destination, 'image.id'), context],
      1800,
      true
    );
    assert.equal(inspect(baseImage), baseImage);
    assert.equal(inspect(baseRef), baseImage);
    const image = imageId(fs.readFileSync(path.join(destination, 'image.id'), 'utf8').trim());
    assert.equal(inspect(image), image);
    const imageLayers = layers(image);
    // BuildKit may emit a canonical empty tar for WORKDIR after COPY.
    const emptyTar = 'sha256:5f70bf18a086007016e948b04aed3b82103a36bea41755b6cddfaf10ace3c6ef';
    assert.deepEqual(imageLayers.slice(0, baseLayers.length), baseLayers, 'unexpected base filesystem');
    const added = imageLayers.slice(baseLayers.length);
    assert(added.length === 1 || added.length === 2, 'expected COPY and at most one WORKDIR layer');
    const snapshotLayer = added[0];
    assert.notEqual(snapshotLayer, emptyTar, 'empty snapshot layer');
    assert(!baseLayers.includes(snapshotLayer), 'expected a new snapshot layer');
    if (added.length === 2) assert.equal(added[1], emptyTar, 'unexpected WORKDIR layer');
    const workdirLayer = added[1] ?? null;
    verifyRuntime(image);
    const probe = ['docker', 'run', '--rm', '--pull=never', '--network=none', ...probeLimits, '--no-healthcheck',
      '--user', user, '--entrypoint', 'node', image];
    command([...probe, '--check', 'support/integration-testing/fastify-performance/owner.cjs'], 30);
    const result = command([...probe, '-e', '(' + checkSnapshot.toString() + ')()', user], 120);
    assert.equal(result.split('\n').at(-1), 'snapshot-access-ok', 'snapshot probe did not finish');
    fs.writeFileSync(path.join(evidence, 'image-build.log'), build + '\n');
    assert.deepEqual(source(), provenance);
    fs.writeFileSync(
      path.join(evidence, 'express-image.json'),
      command(['docker', 'image', 'inspect', image], 10) + '\n'
    );
    const archive = path.join(destination, 'express-image.tar.gz');
    assert(!fs.existsSync(archive), 'do not overwrite a retained artifact');
    console.log('save image archive');
    const save = spawnSync(
      'timeout',
      ['600', 'bash', '-o', 'pipefail', '-c', 'set -C; docker image save "$1" | gzip -1 > "$2"', 'fm007-save', image, archive],
      { encoding: 'utf8', timeout: 602000 }
    );
    assert.equal(save.status, 0, save.stderr);
    const digest = createHash('sha256');
    for await (const chunk of fs.createReadStream(archive)) digest.update(chunk);
    const identity = {
      captureFormat: 'F1-express-v1',
      capturedUtc: new Date().toISOString(),
      ...provenance,
      locations,
      locks,
      harness,
      protocol,
      cells,
      uid,
      gid,
      node: process.version,
      npm,
      image,
      baseImage,
      baseRef,
      baseLayers,
      imageLayers,
      snapshotLayer,
      workdirLayer,
      archive,
      archiveBytes: fs.statSync(archive).size,
      archiveSha256: digest.digest('hex'),
      installedManifestSha256: hash(fs.readFileSync(path.join(evidence, 'installed-packages.json'))),
      host: command(['uname', '-a'], 10),
      cpu: command(['lscpu'], 10),
      disk: command(['df', '-B1', destination], 10),
      memory: fs.readFileSync('/proc/meminfo', 'utf8'),
      processes: command(['ps', '-eo', 'pid,ppid,comm,pcpu,pmem'], 10),
      clockTicksPerSecond: Number(command(['getconf', 'CLK_TCK'], 10)),
    };
    fs.writeFileSync(path.join(evidence, 'artifact.json'), JSON.stringify(identity, null, 2) + '\n');
    console.log(JSON.stringify({ image, archive, sha256: identity.archiveSha256, bytes: identity.archiveBytes }));
  } finally {
    fs.rmSync(context, { recursive: true, force: true });
  }
}
main().catch(error => {
  console.error(error.stack);
  process.exitCode = 1;
});
