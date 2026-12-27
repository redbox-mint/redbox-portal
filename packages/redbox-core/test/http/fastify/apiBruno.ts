import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pilotSolrPort } from '../mongoFixture';

export const collection = path.resolve(__dirname, '../../../../../test/bruno');
const execute = promisify(execFile);
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
// SHA-256 of sorted sha256sum lines relative to test/bruno, including the collection and helper.
const profiles = {
  'P3-API': [161, 287, 2, '1996ff98b0f01132cb7ec564ad27dc90d1bc749d65e64b60dde72d7016f1895f'],
  'REST-vocabulary': [7, 10, 0, 'a7cef160f8682f12d7e92f03ef681a2a55bd7c880f89f0b39a09ed58048fafaa'],
  'REST-branding': [20, 29, 0, '8ed016802393084bf68770db911776bbb4efa82ebdc9f2365c6d8540c65920c0'],
  'REST-search': [20, 39, 0, '978b63f89a8e8640e3e997a7e3c884d76f6e6aad4ed3e6ce39269cb0377208aa'],
  'REST-email': [4, 8, 0, '42427d187407bb605f2cb98c23b9fc13d74abd6f4e29839595a4b803301cb735'],
  'AJAX-vocabulary': [1, 1, 0, '1d942f4fa7e597f3ae73a96201a2f42dd9db6a049a777374374e91e2196884c5'],
} as const;

export function brunoProviders() {
  const mongo = 'mongodb://127.0.0.1:27028/sr_p4_http';
  assert(process.env.HTTP_PILOT_TEST_MONGO_URL === mongo, 'Require the disposable HTTP Mongo provider');
  const solrPort = pilotSolrPort();
  assert(
    (solrPort === 18983 || solrPort === 8983) && process.env.HTTP_READ_SOLR_PORT === String(solrPort),
    'Require disposable HTTP Solr'
  );
  return { mongo, solrPort };
}

interface Result {
  test: { filename: string };
  response?: { status: number; data?: { errors?: { code: string }[] } };
  testResults: { status: string }[];
  assertionResults: { status: string }[];
}

export async function runApiBruno(profile: keyof typeof profiles, base: string, selected: string[]) {
  const broad = profile === 'P3-API';
  const prefix = broad ? '' : '/portal';
  const port = Number(new URL(base).port);
  assert(port >= 1024 && base === 'http://127.0.0.1:' + port + prefix);
  const [count, tests, assertions, expected] = profiles[profile];
  assert.equal(selected.length, count);
  assert.equal(new Set(selected).size, count);
  const cli = path.join(collection, 'node_modules/@usebruno/cli/bin/bru.js');
  assert.equal(await realpath(cli), cli);
  assert.equal(require(path.join(collection, 'package.json')).dependencies['@usebruno/cli'], '4.4.0');
  assert.equal(require(path.join(collection, 'node_modules/@usebruno/cli/package.json')).version, '4.4.0');
  const work = await mkdtemp(path.join(tmpdir(), 'api-bruno-'));
  try {
    const cwd = path.join(work, 'collection');
    const lines: string[] = [];
    const sequence = new Map<string, number>();
    for (const file of ['bruno.json', 'bruno-helpers.js', ...selected]) {
      const source = path.resolve(collection, file);
      assert(source.startsWith(collection + path.sep) && await realpath(source) === source);
      const bytes = await readFile(source);
      lines.push(sha(bytes) + '  ' + file + '\n');
      if (file.endsWith('.bru')) {
        const seq = Number(/^\s*seq:\s*(\d+(?:\.\d+)?)\s*$/m.exec(bytes.toString('utf8'))?.[1]);
        assert(Number.isFinite(seq), 'Missing Bruno sequence: ' + file);
        sequence.set(file, seq);
      }
      const destination = path.join(cwd, file);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
    }
    assert.equal(sha(lines.sort().join('')), expected, 'Review changed Bruno inputs: ' + profile);
    // Preserve the caller's dependency order across folders and fractional sequences within each.
    const folders = [...new Set(selected.map(file => path.dirname(file)))];
    const requests = folders.flatMap(folder => selected.filter(file => path.dirname(file) === folder)
      .sort((a, b) => sequence.get(a)! - sequence.get(b)! || a.localeCompare(b)));
    await mkdir(path.join(cwd, 'environments'));
    const vars = broad ? '  token: fm028-api-token' : '  token: pilot-api-token\n  dmpOid: reference-record';
    await writeFile(path.join(cwd, 'environments/native.bru'), 'vars {\n  host: ' + base + '\n' + vars + '\n}\n',
      { mode: 0o600 });
    const report = path.join(work, 'results.json');
    const result = await execute(process.execPath, [
      cli, 'run', ...requests, '--env', 'native', '--sandbox', 'developer', '--disable-cookies',
      '--reporter-json', report, '--reporter-skip-all-headers',
    ], {
      cwd, timeout: broad ? 600000 : 180000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
      env: {
        HOME: work, TMPDIR: work, PATH: '/usr/bin:/bin', NO_PROXY: 'localhost,127.0.0.1',
        REDBOX_NATIVE_BRUNO_BASE: base,
        // The pinned DataCite request otherwise skips every non-Compose host.
        ...(profile === 'REST-search' ? { RUN_LIVE_INTEGRATION_TESTS: 'true' } : {}),
      },
    }).catch(() => { throw new Error('Local Bruno CLI failed: ' + profile); });
    const output = result.stdout + '\n' + result.stderr;
    assert(!/did not succeed/i.test(output), 'Provider success assertions must execute');
    const warnings = output.split('\n').filter(line => line.includes('[WARN]'));
    let runs: { results: Result[] }[];
    try {
      runs = JSON.parse(await readFile(report, 'utf8'));
    } catch {
      throw new Error('Missing or invalid Bruno report: ' + profile);
    }
    const rows = runs.flatMap(run => run.results);
    assert.equal(rows.length, count);
    for (const file of requests) {
      const matches = rows.filter(row => path.resolve(cwd, row.test.filename) === path.join(cwd, file));
      assert.equal(matches.length, 1, 'Missing or repeated Bruno result: ' + file);
      assert(matches[0].response?.status, 'No HTTP response: ' + file);
    }
    for (const [field, minimum] of [['testResults', tests], ['assertionResults', assertions]] as const) {
      const checks = rows.flatMap(row => row[field] ?? []);
      assert(checks.length >= minimum && checks.every(check => check.status === 'pass'), profile + ' ' + field);
    }
    if (profile === 'REST-search') {
      const invalid = rows.find(row => row.test.filename.endsWith('/Get Form Vocabulary Children Invalid Parent.bru'));
      assert.equal(invalid?.response?.status, 400);
      assert.equal(invalid?.response?.data?.errors?.[0]?.code, 'invalid-parent-id');
    }
    assert.equal(warnings.length, 0, 'Unexpected Bruno warning: ' + profile);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
