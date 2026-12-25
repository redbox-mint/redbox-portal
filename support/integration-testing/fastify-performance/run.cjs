'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { protocol: p, cells, aggregate, hash } = require('./protocol.cjs');
const { assertDisposableState } = require('./state.cjs');
const { locations, current, external } = require('./capture.cjs');
const state = external(process.env.FM007_STATE);
assertDisposableState(state);
const action = process.argv[2] || 'run';
assert(['start', 'run', 'clean', 'all'].includes(action));
if (action === 'all' || action === 'run') {
  assert(!process.env.FM007_TLS);
  if (process.env.FM007_BATCH) assert.match(process.env.FM007_BATCH, /^[a-zA-Z0-9_-]+$/);
  if (process.env.FM007_CELLS)
    for (const id of process.env.FM007_CELLS.split(',')) assert(cells.some(cell => cell.id === id));
}
const paths = locations();
const output = paths.OUTPUT;
current(paths, action === 'clean');
const own = require('./ownership.cjs').ownership(paths, args => command(['docker', ...args]));
const mongo = 'mongo@sha256:dc28ed5a9d0fc616903c3f463bb1e53b92b49f441721b91926e87d90bf957ce8';
const solr = 'solr@sha256:b866a82ef3a0a16ed25005731dd0c5d87541b70783a14a2392ecfa12810541cb';
const proxy = 'nginx@sha256:b3c656d55d7ad751196f21b7fd2e8d4da9cb430e32f646adcf92441b72f82b14';
function command(args, seconds = 30) {
  const result = spawnSync('timeout', [String(seconds), ...args], { encoding: 'utf8', timeout: seconds * 1000 + 2000 });
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}
async function start() {
  const tls = path.join(state, 'tls');
  fs.mkdirSync(tls, { recursive: true });
  if (!fs.existsSync(path.join(tls, 'cert.pem')))
    command([
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path.join(tls, 'key.pem'),
      '-out',
      path.join(tls, 'cert.pem'),
      '-days',
      '3650',
      '-subj',
      '/CN=FM007-disposable-loopback',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ]);
  own.launch('mongo', [
    '-d',
    '--pull=never',
    '--network',
    'host',
    '--cpus',
    '0.5',
    '--memory',
    '1536m',
    '--ulimit',
    'nofile=64000:64000',
    mongo,
    'mongod',
    '--bind_ip',
    '127.0.0.1',
    '--port',
    String(p.mongoPort),
    '--wiredTigerCacheSizeGB',
    '0.25',
    '--setParameter',
    'diagnosticDataCollectionEnabled=false',
  ]);
  own.launch('solr', [
    '-d',
    '--pull=never',
    '--network',
    'host',
    '--cpus',
    '0.5',
    '--memory',
    '1536m',
    '-e',
    'SOLR_JETTY_HOST=127.0.0.1',
    '-e',
    'SOLR_OPTS=-Dsolr.jetty.host=127.0.0.1 -Djava.net.preferIPv4Stack=true',
    '-e',
    'SOLR_JAVA_MEM=-Xms512m -Xmx512m',
    solr,
    'bash',
    '-c',
    `precreate-core redbox && exec solr-fg --user-managed -p ${p.solrPort}`,
  ]);
  own.launch('proxy', [
    '-d',
    '--pull=never',
    '--network',
    'host',
    '--memory',
    '256m',
    '-v',
    `${path.join(__dirname, 'nginx.conf')}:/etc/nginx/nginx.conf:ro`,
    '-v',
    `${path.join(state, 'tls')}:/fm007-tls:ro`,
    proxy,
  ]);
  const deadline = Date.now() + 90000;
  while (true) {
    try {
      own.services();
      const response = await fetch(`http://127.0.0.1:${p.solrPort}/solr/redbox/admin/ping`, {
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    assert(Date.now() < deadline, 'Solr readiness timeout');
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  fs.writeFileSync(
    path.join(output, fs.existsSync(path.join(output, 'services.json')) ? `services-${Date.now()}.json` : 'services.json'),
    command(['docker', 'inspect', ...['mongo', 'solr', 'proxy'].map(role => own.inspect(role, true))]) + '\n', { flag: 'wx' }
  );
}
async function run() {
  assertDisposableState(state);

  assert(!process.env.FM007_CHECKOUT, 'baseline cannot use live source');
  assert(!process.env.FM007_TLS, 'the frozen timing comparison uses HTTP; TLS is a separate control');
  const artifact = JSON.parse(fs.readFileSync(path.join(output, 'artifact.json')));
  assert.equal(process.env.FM007_IMAGE, artifact.image, 'selected image must match the captured artifact');
  const reviewPath = path.join(output, 'harness-review.json');
  const review = fs.existsSync(reviewPath) ? JSON.parse(fs.readFileSync(reviewPath)) : null;
  let expectedHarness = artifact.harness;
  if (review?.measuredImage === artifact.image) {
    assert.deepEqual(review.measuredHarness, artifact.harness, 'review must identify the original measured harness');
    expectedHarness = review.reviewedHarness;
  }
  for (const [name, digest] of Object.entries(expectedHarness))
    assert.equal(hash(fs.readFileSync(path.join(__dirname, name))), digest, `frozen harness changed: ${name}`);
  const selected = cells.filter(
    cell => !process.env.FM007_CELLS || process.env.FM007_CELLS.split(',').includes(cell.id)
  );
  assert(selected.length);
  fs.mkdirSync(output, { recursive: true });
  const batch = process.env.FM007_BATCH || new Date().toISOString().replace(/[:.]/g, '-');
  assert.match(batch, /^[a-zA-Z0-9_-]+$/);
  const manifest = path.join(output, 'attempts.jsonl');
  for (const cell of selected) {
    const results = [];
    for (let repetition = 1; repetition <= p.repetitions; repetition++) {
      const directory = path.join(output, `${batch}-${cell.id}-${repetition}`);
      assert(!fs.existsSync(directory), 'never overwrite an attempt');
      const entry = {
        batch,
        cell: cell.id,
        repetition,
        directory: path.basename(directory),
        startedUtc: new Date().toISOString(),
      };
      fs.appendFileSync(manifest, JSON.stringify({ ...entry, state: 'started' }) + '\n');
      console.log(JSON.stringify({ event: 'start', ...entry }));
      const status = await new Promise(resolve => {
        const child = spawn(
          'timeout',
          [String(p.outerSeconds), process.execPath, path.join(__dirname, 'sample.cjs'), cell.id, directory],
          { stdio: 'inherit', env: { ...process.env, FM007_STATE: state } }
        );
        child.on('exit', (code, signal) => resolve({ code, signal }));
      });
      const resultPath = path.join(directory, 'result.json');
      const result = fs.existsSync(resultPath)
        ? JSON.parse(fs.readFileSync(resultPath))
        : { valid: false, error: 'outer timeout or abnormal termination; no result written' };
      fs.appendFileSync(
        manifest,
        JSON.stringify({
          ...entry,
          state: 'finished',
          ...status,
          valid: result.valid,
          error: result.error,
          finishedUtc: new Date().toISOString(),
          resultSha256: fs.existsSync(resultPath) ? hash(fs.readFileSync(resultPath)) : null,
        }) + '\n'
      );
      results.push({ ...result.metrics, valid: result.valid });
      assert.equal(status.code, 0, 'attempt failed; retain evidence and investigate before restarting');
      assert(result.valid, 'invalid sample retained; cannot close G0');
    }
    const stats = aggregate(results);
    fs.writeFileSync(path.join(output, `${batch}-${cell.id}-aggregate.json`), JSON.stringify(stats, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ event: 'cell-complete', cell: cell.id, stats }));
  }
}
if (action === 'clean') own.clean();
else
  (async () => {
    if (action === 'all' || action === 'start') own.begin();
    else own.beforeSample();
    try {
      if (action === 'all' || action === 'start') await start();
      if (action === 'all' || action === 'run') await run();
    } finally {
      if (action === 'all') own.clean();
    }
  })().catch(error => {
    console.error(error.stack);
    process.exitCode = 1;
  });
