import { createRequire } from 'node:module';
import { sourceDirectory } from '../../support/source-paths.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const require = createRequire(import.meta.url);

const directory = path.resolve(
  sourceDirectory(import.meta.dirname),
  '../../../../../support/specs/fastify-migration/evidence'
);
const { inventory, profiles, parseInventory, serialize } = require(path.join(directory, 'reconcile-FM-036.cjs'));
const baseline = () => readFileSync(path.join(directory, 'FM-036.raw-boundaries.json'), 'utf8');
const evidence = () => parseInventory(baseline());
// Cache the inventory for the assertions. Build each TypeScript program in a
// child process so its compiler heap is released before the next control.
let suiteInventory: ReturnType<typeof inventory> | undefined;
const currentInventory = () => (suiteInventory ??= JSON.parse(runControl('inventory', 32 * 1024 * 1024)));

function runControl(name: string, maxBuffer = 4 * 1024 * 1024): string {
  const result = spawnSync(
    'timeout',
    [
      '--signal=TERM',
      '--kill-after=15',
      '110',
      process.execPath,
      path.join(sourceDirectory(import.meta.dirname), 'rawBoundaryControl.cjs'),
      name,
    ],
    {
      // This child scans source with TypeScript. Profiling the compiler adds
      // nearly a minute per scan without executing any application code.
      env: { ...process.env, NODE_V8_COVERAGE: undefined },
      encoding: 'utf8',
      timeout: 130000,
      maxBuffer,
    }
  );
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, `${name}: ${result.signal ?? ''}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

describe('FM-036 type-checked raw boundaries', function () {
  // Each uncached scan creates one complete package TypeScript program. The
  // external command deadline also bounds negative reconciliation controls.
  this.timeout(120000);
  it('reconciles every typed site with evidence and resolves the canonical declaration symbols', () => {
    const result = currentInventory();
    assert.deepEqual(result, evidence());
    assert.equal(serialize(result), baseline());
    assert(!baseline().includes(path.resolve(directory, '../../../..').replaceAll('\\', '/') + '/'));
    assert.equal(result.canonicalTypes.length, 24);
    for (const type of result.canonicalTypes) assert(type.declarations.length, type.type);
    assert.deepEqual(result.discoveryContract.structuralScope, [
      'packages/redbox-core/src/http/**',
      'packages/redbox-core/src/storage/**',
    ]);
    assert(
      result.discoveryContract.receiverTypeFamilies.some((type: string) => type.includes('NodeJS.ReadableStream'))
    );
    assert(result.discoveryContract.receiverTypeFamilies.some((type: string) => type.includes('EmitterLike')));
    assert.match(result.discoveryContract.typeResolution, /checker.getAwaitedType/);
    for (const type of [
      'ReadableStream',
      'WritableStream',
      'TransformStream',
      'ReadableStreamDefaultReader',
      'ReadableStreamBYOBReader',
      'WritableStreamDefaultWriter',
    ]) {
      const declarations = result.canonicalTypes
        .filter((row: any) => row.type.split('<')[0] === type)
        .flatMap((row: any) => row.declarations);
      assert(
        declarations.some((file: string) => file.endsWith('/lib.dom.d.ts')),
        type
      );
      assert(
        declarations.some((file: string) => file.endsWith('/stream/web.d.ts')),
        type
      );
    }
  });
  it('rejects missing, duplicated, reordered and modified sites and changed ownership', () => {
    const text = baseline();
    for (const mutate of [
      (group: any) => group.sites.pop(),
      (group: any) => group.sites.push(group.sites[0]),
      (group: any) => (group.sites = group.sites.toReversed()),
      (group: any) => (group.sites[0].operation = 'changed'),
      (group: any) => (group.owner = 'changed'),
    ]) {
      const packed = JSON.parse(text);
      mutate(packed.boundaries.find((group: any) => group.sites.length > 1));
      assert.throws(() => parseInventory(JSON.stringify(packed)), /Invalid FM-036 raw inventory checksum/);
    }
    assert.throws(() => parseInventory(text + '\n'), /Noncanonical FM-036 raw inventory/);
  });
  const fixtureFiles = evidence().scannerFixtures;
  for (const [file, fixture] of Object.entries(fixtureFiles) as [string, { cases: any[] }][]) {
    for (const testCase of fixture.cases) {
      it(`${path.basename(file)} discovers ${testCase.source}`, () => {
        const actual = currentInventory().scannerFixtures[file].cases.find(
          (candidate: { source: string }) => candidate.source === testCase.source
        );
        assert(
          actual.sites.some(
            (site: { kind: string; operation: string; receiver: string }) =>
              site.kind === testCase.expectedKind &&
              site.operation === testCase.operation &&
              (!testCase.expectedReceiver || site.receiver === testCase.expectedReceiver)
          )
        );
      });
    }
  }
  it('makes --check fail when fixture discovery loses header calls', () => runControl('headers-fixture'));
  it('rejects an unowned typed header writer outside the HTTP directory, even during generation', () =>
    runControl('header-unowned'));
  it('detects a newly added header call in an existing owner as evidence drift', () => runControl('header-drift'));
  for (const mode of ['generation', 'check'])
    it(`rejects unclassified structural HTTP and storage interfaces during ${mode}`, () =>
      runControl('interfaces-' + mode));
  it('checks every applicable family/form cell against the actual consumption receiver', () => {
    const result = currentInventory();
    const file = Object.keys(result.scannerFixtures).find((file: string) =>
      file.endsWith('/consumption-matrix.json.fixture')
    );
    assert(file !== undefined, 'The consumption-matrix scanner fixture must be present');
    const cases = result.scannerFixtures[file].cases;
    for (const cell of result.consumptionCoverage) {
      const fixture = cases.find((row: any) => row.family === cell.family && row.form === cell.form);
      if (!cell.discovered) {
        assert(cell.reason && !fixture, `${cell.family}/${cell.form}`);
        continue;
      }
      assert(
        fixture?.sites.some(
          (site: any) =>
            site.kind === fixture.expectedKind &&
            site.operation === fixture.operation &&
            site.receiver === fixture.expectedReceiver
        ),
        `${cell.family}/${cell.form}`
      );
    }
    assert.equal(new Set(result.consumptionCoverage.map((cell: any) => cell.family)).size, 20);
    assert.equal(new Set(result.consumptionCoverage.map((cell: any) => cell.form)).size, 56);
  });
  for (const mode of ['generation', 'check'])
    it(`rejects every unclassified consumption fixture during ${mode}`, () => runControl('consumption-' + mode));
  it('fails generation/check fixture validation when async iteration discovery regresses', () =>
    runControl('iteration-fixture'));
  it('owns direct promised GridFS/OCFL producers and the imported Web stream argument', () => {
    const result = currentInventory();
    for (const [file, line, kind, operation, receiver, proof] of [
      [
        'storage/GridFSDriver.ts',
        152,
        'typed-return',
        'return',
        'this.operation(() => this.openStream(key))',
        'GridFSDriver',
      ],
      ['storage/GridFSDriver.ts', 152, 'typed-return', 'arrow-return', 'this.openStream(key)', 'GridFSDriver'],
      [
        'services/oni-v2/flydriveOcflStore.ts',
        267,
        'typed-return',
        'return',
        'this.ioDisk.getStream(this.keyFor(filePath))',
        'oni-v2/flydriveOcflStore',
      ],
      ['services/oni-v2/flydriveOcflStore.ts', 348, 'typed-handoff', 'fromWeb', 'data', 'oni-v2/flydriveOcflStore'],
    ] as const) {
      const row = result.boundaries.find(
        (site: any) =>
          site.file.endsWith('/src/' + file) &&
          site.line === line &&
          site.kind === kind &&
          site.operation === operation &&
          site.receiver === receiver
      );
      assert(row, `${file}:${line} ${kind}/${operation}/${receiver}`);
      assert.equal(row.profile, 'service');
      assert(row.owner && row.tests.includes(`packages/redbox-core/test/services/${proof}.test.ts`));
      for (const test of row.tests) assert(result.proofs[test]?.cases.length, test);
    }
  });
  it('owns all current implicit stream consumers with their iteration and executable proofs', () => {
    const result = currentInventory();
    const rows = result.boundaries;
    for (const [file, line, profile] of [
      ['http/integrations/multipart.ts', 144, 'multipart'],
      ['http/fastify/parsers.ts', 99, 'parser'],
      ['storage/TusStorageManagerDataStore.ts', 116, 'tus'],
      ['storage/TusStorageManagerDataStore.ts', 134, 'tus'],
      ['storage/TusStorageManagerDataStore.ts', 370, 'tus'],
      ['storage/TusStorageManagerDataStore.ts', 422, 'tus'],
      ['storage/StandardDatastream.ts', 585, 'service'],
      ['storage/StandardDatastream.ts', 882, 'service'],
      ['storage/writeGridFSStream.ts', 15, 'service'],
      ['integrations/figshare/assets.ts', 259, 'service'],
      ['integrations/figshare/managed-assets.ts', 134, 'service'],
      ['integrations/figshare/managed-assets.ts', 236, 'service'],
      ['integrations/figshare/managed-assets.ts', 243, 'service'],
      ['integrations/figshare/managed-assets.ts', 408, 'service'],
      ['persistence/storage/recordCollection.ts', 31, 'service'],
      ['persistence/storage/recordPreview.ts', 53, 'service'],
      ['persistence/storage/reporting.ts', 28, 'service'],
      ['records/PartyImport.ts', 40, 'service'],
    ] as const) {
      const row = rows.find(
        (site: any) =>
          site.file.endsWith('/src/' + file) &&
          site.line === line &&
          site.kind === 'typed-iteration' &&
          site.operation === 'for-await'
      );
      assert(row, `${file}:${line}`);
      assert.equal(row.profile, profile);
      assert(row.owner && row.tests.length && row.tests.every((proof: string) => result.proofs[proof]?.cases.length));
    }
  });
  it('distinguishes native replies from stream and multipart handoffs and outbound provider reads', () => {
    const result = currentInventory();
    for (const [file, operation, kind, profile, proof, call] of [
      ['application/portal/mcp.ts', 'send', 'typed-call', 'native', 'reporting/McpPortal'],
      ['http/controllers/GenerationControllers.ts', 'send', 'typed-call', 'native', 'services/GenerationNative'],
      [
        'http/controllers/GenerationControllers.ts',
        'receiveMultipart',
        'typed-handoff',
        'multipart',
        'services/GenerationNative',
      ],
      ['http/actions/exportJobs.ts', 'safeParse', 'typed-call', 'native', 'http/fastify/exportJobs'],
      ['http/actions/exportJobs.ts', 'destroy', 'typed-call', 'stream', 'http/fastify/exportJobs'],
      [
        'http/fastify/composition.ts',
        'finish',
        'typed-handoff',
        'multipart',
        'http/fastify/UploadDifferentialMongo',
        'multipart.finish(request, reply)',
      ],
      ['http/fastify/resumableUploads.ts', 'hijack', 'typed-call', 'tus', 'http/fastify/UploadDifferentialMongo'],
      [
        'http/fastify/resumableUploads.ts',
        'httpReplySubmitted',
        'typed-handoff',
        'native',
        'http/fastify/UploadDifferentialMongo',
      ],
      ['http/fastify/responseCompression.ts', 'getHeader', 'typed-call', 'native', 'http/fastify/responseCompression'],
      [
        'http/fastify/responseCompression.ts',
        'createGzip',
        'typed-construction',
        'stream',
        'http/fastify/responseCompression',
      ],
      ['http/fastify/assets.ts', 'compose', 'typed-handoff', 'stream', 'http/fastify/responseCompression'],
      [
        'generation/providers/read-bounded-response.ts',
        'cancel',
        'typed-call',
        'service',
        'services/GenerationProviderResponseLimits',
      ],
    ] as const) {
      const rows = result.boundaries.filter(
        (site: any) =>
          site.file.endsWith('/src/' + file) &&
          site.operation === operation &&
          site.kind === kind &&
          (!call || site.call === call)
      );
      assert(rows.length, file + ' ' + operation);
      for (const row of rows) {
        assert.equal(row.profile, profile, row.call);
        assert(row.tests.includes('packages/redbox-core/test/' + proof + '.test.ts'), proof);
      }
    }
  });
  it('owns all nine interface-typed review sites with their actual operation and executable proof', () => {
    const result = currentInventory();
    const rows = result.boundaries;
    for (const [file, line, operation, profile, proof] of [
      ['http/integrations/companion/uploads.ts', 115, 'on', 'companion', 'test/http/fastify/companionMongo.test.ts'],
      [
        'http/integrations/companion/uploads.ts',
        221,
        'removeListener',
        'companion',
        'test/http/fastify/companionMongo.test.ts',
      ],
      ['http/integrations/companion/uploads.ts', 226, 'on', 'companion', 'test/http/fastify/companionMongo.test.ts'],
      [
        'http/integrations/companion/uploads.ts',
        280,
        'removeListener',
        'companion',
        'test/http/CompanionLifecycleProbe.test.ts',
      ],
      ['storage/GridFSDriver.ts', 558, 'on', 'service', 'test/services/GridFSDriver.test.ts'],
      ['storage/GridFSDriver.ts', 565, 'once', 'service', 'test/services/GridFSDriver.test.ts'],
      ['storage/GridFSDriver.ts', 566, 'once', 'service', 'test/services/GridFSDriver.test.ts'],
    ] as const) {
      const row = rows.find(
        (site: any) =>
          site.file.endsWith('/src/' + file) &&
          site.line === line &&
          site.operation === operation &&
          site.kind === 'typed-call'
      );
      assert(row, `${file}:${line} ${operation}`);
      assert.equal(row.profile, profile);
      assert(row.owner && row.tests.includes('packages/redbox-core/' + proof));
      assert(result.proofs['packages/redbox-core/' + proof]?.cases.length);
    }
  });
  it('includes all review-identified operations as actual calls, not nearby references', () => {
    const rows = currentInventory().boundaries;
    for (const [file, line, operation] of [
      ['http/fastify/resumableUploads.ts', 86, 'setHeader'],
      ['http/integrations/companion/fastify.ts', 114, 'setHeader'],
      ['http/integrations/companion/fastify.ts', 135, 'setHeader'],
      ['http/integrations/progressSockets.ts', 199, 'disconnect'],
      ['http/integrations/progressSockets.ts', 332, 'disconnectSockets'],
      ['http/integrations/progressSockets.ts', 333, 'close'],
      ['http/integrations/progressSockets.ts', 334, 'close'],
      ['http/fastify/routes.ts', 998, 'cancel'],
      ['http/integrations/progressSockets.ts', 148, 'call'],
      ['http/integrations/progressSockets.ts', 167, 'prependListener'],
      ['http/integrations/progressSockets.ts', 195, 'on'],
      ['http/integrations/companion/uploads.ts', 174, 'set'],
      ['http/integrations/companion/uploads.ts', 213, 'setTimeout'],
      ['http/integrations/companion/uploads.ts', 245, 'setTimeout'],
      ['http/integrations/multipart.ts', 82, 'unpipe'],
      ['http/integrations/multipart.ts', 83, 'resume'],
      ['http/integrations/multipart.ts', 84, 'destroy'],
      ['http/integrations/multipart.ts', 85, 'destroy'],
      ['http/fastify/parsers.ts', 78, 'destroy'],
      ['http/fastify/parsers.ts', 132, 'destroy'],
      ['http/fastify/readStreams.ts', 53, 'destroy'],
      ['http/fastify/readStreams.ts', 54, 'destroy'],
      ['http/fastify/readStreams.ts', 74, 'pipe'],
      ['utilities/withTimeout.ts', 8, 'setTimeout'],
    ] as const)
      assert(
        rows.some(
          (row: any) =>
            row.file.endsWith('/src/' + file) &&
            row.line === line &&
            row.operation === operation &&
            row.kind !== 'typed-reference'
        ),
        `${file}:${line} ${operation}`
      );
  });
  it('keeps HTTP cancellation/session ownership distinct from upgrades and native response completion', () => {
    const rows = currentInventory().boundaries.filter((row: any) => row.file.endsWith('/companion/uploads.ts'));
    const http = rows.find((row: any) => row.line === 272 && row.kind === 'typed-call');
    const upgrade = rows.find((row: any) => row.line === 271 && row.kind === 'typed-call');
    assert.equal(http.profile, 'companionHttpCancellation');
    assert.deepEqual(http.bypassed, ['onSend', 'onError']);
    assert.match(http.restoration.session, /retainHttpCallback/);
    assert.match(http.restoration.session, /session commits/);
    assert.match(http.restoration.observation, /finish\/error only/);
    assert.match(http.restoration.observation, /premature socket closure does not imply response completion/);
    assert.match(http.restoration.drain, /requests.values/);
    assert.match(http.restoration.upgrade, /Not an upgrade/);
    assert.equal(upgrade.profile, 'companionUpgrade');
    for (const row of rows.filter(
      (site: any) => site.scopes.includes('handle') || site.scopes.includes('retainTransfer')
    ))
      assert.equal(row.profile, 'companion', row.call);
    for (const row of currentInventory().boundaries.filter((site: any) =>
      site.file.endsWith('/fastify/errorBoundary.ts')
    ))
      assert.equal(row.profile, row.socketTarget ? 'socketError' : 'error');
  });
  it('assigns every discovered site exactly one owner and executable proofs, after Express retirement', () => {
    const result = currentInventory();
    const all = result.boundaries;
    assert.deepEqual(new Set(all.map((row: any) => row.profile)), new Set(Object.keys(profiles)));
    for (const row of all) {
      assert(row.owner && row.file && row.line && row.tests.length);
      for (const concern of ['hooks', 'session', 'observation', 'drain', 'security', 'upgrade'])
        assert.equal(typeof row.restoration[concern], 'string');
      for (const proof of row.tests) assert(result.proofs[proof]?.cases.length, proof);
      assert(Array.isArray(row.bypassed));
    }
  });
});
