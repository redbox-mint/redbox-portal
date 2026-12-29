import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const directory = path.resolve(__dirname, '../../../../../support/specs/fastify-migration/evidence');
const { inventory, profiles, portableTypeName } = require(path.join(directory, 'reconcile-FM-036.cjs'));
const evidence = () => JSON.parse(readFileSync(path.join(directory, 'FM-036.raw-boundaries.json'), 'utf8'));

function runControl(name: string): void {
  const result = spawnSync(
    'timeout',
    ['--signal=TERM', '--kill-after=15', '110', process.execPath, path.join(__dirname, 'rawBoundaryControl.cjs'), name],
    { encoding: 'utf8', timeout: 130000, maxBuffer: 4 * 1024 * 1024 }
  );
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, `${name}: ${result.signal ?? ''}\n${result.stdout}\n${result.stderr}`);
}

describe('FM-036 type-checked raw boundaries', function () {
  // Each uncached scan creates one complete package TypeScript program. The
  // external command deadline also bounds negative reconciliation controls.
  this.timeout(120000);
  it('preserves module identities when the compiler renders types under different checkout roots', () => {
    const local = 'packages/redbox-core/src/http/actions/queryWrites';
    const dependency = 'packages/redbox-core/node_modules/@types/node/stream.d.ts';
    const names = (root: string) =>
      `typeof import("${root}/${local}") | import("${root}/${dependency}").Readable`;
    for (const root of ['/src', '/opt/redbox-portal', 'C:/work tree/redbox']) {
      const external = `typeof import("${root}-other/${local}") | import("node:stream").Readable`;
      assert.equal(portableTypeName(names(root), root), names('<repo>'));
      assert.equal(portableTypeName(external, root), external);
    }
    const result = inventory();
    const types = (sites: { receiverType?: string }[]) => new Set(sites.map(site => site.receiverType));
    const production = types([...result.boundaries, ...result.retainedExpress]);
    const fixtures = types(
      Object.values(result.scannerFixtures).flatMap((fixture: any) =>
        fixture.cases.flatMap((entry: any) => entry.sites)
      )
    );
    assert(production.has(`typeof import("<repo>/${local}")`));
    assert(production.has('typeof import("<repo>/packages/redbox-core/node_modules/@types/express-session/index.d.ts")'));
    assert(fixtures.has(`typeof import("<repo>/${dependency}")`));
    const checkout = path.resolve(directory, '../../../..').replaceAll('\\', '/');
    for (const type of [...production, ...fixtures])
      if (type) assert(!type.includes(`import("${checkout}/`), type);
  });
  it('reconciles every typed site with evidence and resolves the canonical declaration symbols', () => {
    const result = inventory();
    assert.deepEqual(result, evidence());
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
  const fixtureFiles = evidence().scannerFixtures;
  for (const [file, fixture] of Object.entries(fixtureFiles) as [string, { cases: any[] }][]) {
    for (const testCase of fixture.cases) {
      it(`${path.basename(file)} discovers ${testCase.source}`, () => {
        const actual = inventory().scannerFixtures[file].cases.find(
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
  it('rejects unclassified structural HTTP and storage interfaces during generation and --check', () =>
    runControl('interfaces'));
  it('checks every applicable family/form cell against the actual consumption receiver', () => {
    const result = inventory();
    const file = Object.keys(result.scannerFixtures).find((file: string) =>
      file.endsWith('/consumption-matrix.json.fixture')
    );
    assert(file, 'Missing consumption matrix fixture');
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
    const result = inventory();
    for (const [file, line, kind, operation, receiver, proof] of [
      [
        'storage/GridFSDriver.ts',
        154,
        'typed-return',
        'return',
        'this.operation(() => this.openStream(key))',
        'GridFSDriver',
      ],
      ['storage/GridFSDriver.ts', 154, 'typed-return', 'arrow-return', 'this.openStream(key)', 'GridFSDriver'],
      [
        'services/oni-v2/flydriveOcflStore.ts',
        247,
        'typed-return',
        'return',
        'this.ioDisk.getStream(this.keyFor(filePath))',
        'oni-v2/flydriveOcflStore',
      ],
      ['services/oni-v2/flydriveOcflStore.ts', 324, 'typed-handoff', 'fromWeb', 'data', 'oni-v2/flydriveOcflStore'],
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
    const result = inventory();
    const rows = [...result.boundaries, ...result.retainedExpress];
    for (const [file, line, profile] of [
      ['persistence/export-job/PrismaExportJobRepository.ts', 172, 'cursor'],
      ['persistence/figshare/preflight.ts', 149, 'cursor'],
      ['records/PartyImport.ts', 28, 'csv'],
      ['services/figshare-v2/owned-queue-mongo.ts', 169, 'cursor'],
      ['services/figshare-v2/owned-queue-mongo.ts', 241, 'cursor'],
      ['utilities/HarvestHistoryRetention.ts', 66, 'cursor'],
      ['http/express/multipart.ts', 144, 'multipart'],
      ['http/fastify/parsers.ts', 94, 'parser'],
      ['storage/TusStorageManagerDataStore.ts', 382, 'tus'],
      ['storage/TusStorageManagerDataStore.ts', 434, 'tus'],
      ['storage/StandardDatastream.ts', 607, 'service'],
      ['storage/StandardDatastream.ts', 920, 'service'],
      ['storage/writeGridFSStream.ts', 15, 'service'],
      ['integrations/figshare/managed-assets.ts', 90, 'service'],
      ['integrations/figshare/managed-assets.ts', 154, 'service'],
      ['integrations/figshare/managed-assets.ts', 233, 'service'],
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
  it('owns all nine interface-typed review sites with their actual operation and executable proof', () => {
    const result = inventory();
    const rows = [...result.boundaries, ...result.retainedExpress];
    for (const [file, line, operation, profile, proof] of [
      ['http/integrations/companion/uploads.ts', 119, 'on', 'companion', 'test/http/fastify/companionMongo.test.ts'],
      [
        'http/integrations/companion/uploads.ts',
        225,
        'removeListener',
        'companion',
        'test/http/fastify/companionMongo.test.ts',
      ],
      ['http/integrations/companion/uploads.ts', 230, 'on', 'companion', 'test/http/fastify/companionMongo.test.ts'],
      [
        'http/integrations/companion/uploads.ts',
        284,
        'removeListener',
        'companion',
        'test/http/CompanionLifecycleProbe.test.ts',
      ],
      ['storage/GridFSDriver.ts', 556, 'on', 'service', 'test/services/GridFSDriver.test.ts'],
      ['storage/GridFSDriver.ts', 563, 'once', 'service', 'test/services/GridFSDriver.test.ts'],
      ['storage/GridFSDriver.ts', 564, 'once', 'service', 'test/services/GridFSDriver.test.ts'],
      [
        'http/express/datastreamReads.ts',
        73,
        'destroy',
        'retained',
        'test/http/fastify/DatastreamDifferentialMongo.test.ts',
      ],
      [
        'http/express/datastreamReads.ts',
        74,
        'resume',
        'retained',
        'test/http/fastify/DatastreamDifferentialMongo.test.ts',
      ],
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
    const rows = inventory().boundaries;
    for (const [file, line, operation] of [
      ['http/fastify/resumableUploads.ts', 55, 'setHeader'],
      ['http/integrations/companion/fastify.ts', 113, 'setHeader'],
      ['http/integrations/companion/fastify.ts', 134, 'setHeader'],
      ['http/express/progressSockets.ts', 196, 'disconnect'],
      ['http/express/progressSockets.ts', 329, 'disconnectSockets'],
      ['http/express/progressSockets.ts', 330, 'close'],
      ['http/express/progressSockets.ts', 331, 'close'],
      ['http/fastify/routes.ts', 1089, 'cancel'],
      ['http/express/progressSockets.ts', 145, 'call'],
      ['http/express/progressSockets.ts', 164, 'prependListener'],
      ['http/express/progressSockets.ts', 192, 'on'],
      ['http/integrations/companion/uploads.ts', 178, 'set'],
      ['http/integrations/companion/uploads.ts', 217, 'setTimeout'],
      ['http/integrations/companion/uploads.ts', 249, 'setTimeout'],
      ['http/express/multipart.ts', 82, 'unpipe'],
      ['http/express/multipart.ts', 83, 'resume'],
      ['http/express/multipart.ts', 84, 'destroy'],
      ['http/express/multipart.ts', 85, 'destroy'],
      ['http/fastify/parsers.ts', 72, 'destroy'],
      ['http/fastify/parsers.ts', 132, 'destroy'],
      ['http/fastify/readStreams.ts', 57, 'destroy'],
      ['http/fastify/readStreams.ts', 59, 'destroy'],
      ['http/fastify/readStreams.ts', 80, 'pipe'],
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
    const rows = inventory().boundaries.filter((row: any) => row.file.endsWith('/companion/uploads.ts'));
    const http = rows.find((row: any) => row.line === 276 && row.kind === 'typed-call');
    const upgrade = rows.find((row: any) => row.line === 275 && row.kind === 'typed-call');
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
    for (const row of inventory().boundaries.filter((site: any) => site.file.endsWith('/fastify/errorBoundary.ts')))
      assert.equal(row.profile, row.socketTarget ? 'socketError' : 'error');
  });
  it('distinguishes protocol hijack, shared document input, downloads and service cleanup', () => {
    const result = inventory();
    for (const [file, operation, receiver, profile, proof] of [
      ['http/fastify/mcpResourceOwner', 'hijack', 'reply', 'mcp', 'http/fastify/mcpResourceOwner'],
      ['http/express/generationUpload', 'on', 'req', 'document', 'http/GenerationLaunch'],
      ['http/fastify/exportJobs', 'pipe', 'stream', 'download', 'http/ExportJobs'],
      ['http/fastify/editors', 'destroy', 'reply.raw', 'editor', 'http/fastify/EditorDifferentialMongo'],
      ['services/generation/documentExtractor', 'kill', 'parser', 'extract', 'services/GenerationDocumentSandbox'],
      [
        'services/generation/providers/read-bounded-response', 'releaseLock', 'reader', 'provider',
        'services/GenerationProviderResponseLimits',
      ],
    ] as const) {
      const row = result.boundaries.find((site: any) =>
        site.file.endsWith('/src/' + file + '.ts') && site.kind === 'typed-call' &&
        site.operation === operation && site.receiver === receiver
      );
      assert(row, file);
      assert.equal(row.profile, profile);
      assert(row.tests.includes('packages/redbox-core/test/' + proof + '.test.ts'));
      assert.deepEqual(row.bypassed, profile === 'mcp' ? ['preHandler', 'onSend', 'onError'] : []);
    }
  });
  it('assigns every discovered site exactly one owner and executable proofs, including retained Express', () => {
    const result = inventory();
    const all = [...result.boundaries, ...result.retainedExpress];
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
