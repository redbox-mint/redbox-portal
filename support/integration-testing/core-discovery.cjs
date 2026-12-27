'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { globSync } = require('node:fs');

// Check before loading test files that can modify data or install server-wide failpoints.
for (const [key, endpoint] of [
  ['HTTP_PILOT_TEST_MONGO_URL', '127.0.0.1:27028/sr_p4_http'],
  ['FM012_TEST_MONGO_URL', '127.0.0.1:27028/fm012_close'],
  ['FM014_TEST_MONGO_URL', '127.0.0.1:27031/fm014_sessions'],
]) assert(process.env[key] === 'mongodb://' + endpoint, 'Unexpected disposable provider for ' + key);
assert.notEqual(process.env.FM014_SESSION_FULL, '1', 'Run the full session matrix separately');

assert(['8983', '18983'].includes(process.env.HTTP_READ_SOLR_PORT), 'Expected the Core HTTP Solr provider');
for (const key of ['FM026_SCENARIOS', 'FM027_SCENARIOS', 'FM027_BODY_SWEEP'])
  assert(!process.env[key], 'Full Core discovery requires all scenarios for ' + key);

// Only absent optional external artifacts and the
// separately enforced isolated Prisma pass may be pending here.
const optional = new Map(Object.entries({
  "test/config/httpStaticAssetCache.test.ts": [
    "serves actual production build output with immutable bundle headers"
  ],
  "test/services/EmailTemplateCompatibility.test.ts": [
    "renders every SCU hook body and configured subject with hook-injected view data for both sources"
  ]
}));
const required = new Map(optional);
if (process.env.REDBOX_ANGULAR_BROWSER_OUTPUT) optional.delete('test/config/httpStaticAssetCache.test.ts');
if (process.env.SCU_EMAIL_REPO) optional.delete('test/services/EmailTemplateCompatibility.test.ts');
exports.mochaHooks = {
  afterAll() {
    const expected = new Set(globSync('test/**/*.test.ts'));
    assert.equal(expected.size, 726, 'Review changes to the Core discovery inventory');
    assert(expected.has('test/http/HttpCompatibility.test.ts'));
    const csrf = 'test/extensions/v2-csrf.test.ts';
    assert(expected.has(csrf), csrf);
    assert(expected.has('test/extensions/v2-metadata.test.ts'));
    assert(expected.has('test/extensions/v2.test.ts'));
    assert(process.env.HTTP_PILOT_TEST_MONGO_URL, 'Missing pilot Mongo provider');
    assert(process.env.HTTP_READ_SOLR_PORT, 'Missing pilot Solr provider');
    // Match passing provider cases, not a suite file containing only setup checks.
    const apiCases = {
      G3BrunoMongo: ['runs reference, identity, mutation, schema and query profiles through the ordinary production modules'],
      G3Mongo: ['installs the complete migrated inventory together and serves every API through the production security boundary'],
      IdentityAdministrationDifferentialMongo: [/^default \w+ \//, /^reduced \w+ \//],
      IntegrationBrunoMongo: ['REST-vocabulary', 'REST-branding', 'REST-search', 'REST-email', 'AJAX-vocabulary'],
      IntegrationDifferentialMongo: [/^default .* upstream-error$/, /^reduced .* missing-actor$/],
      IntegrationLifecycleMongo: ['1.0', '2.0'].map(version =>
        `retains provider work after disconnect and stop deadline, then drains (${version})`),
      MutationDifferentialMongo: [/^default .* body-object$/, /^reduced .* invalid-body$/],
      MutationLifecycleMongo: [
        'combines native raw upload, inherited metadata, reads and mutation actions in one resolved controller',
        'matches strict record writes and real races across every migrated concurrency-capable action',
        'matches workflow transitions, revision history, tracked-harvest retries and legacy duplicate-create behavior',
        'matches dashboard revision saves and copy races through browser and API routes',
        'owns a disconnected configured action and characterizes repeated save-request IDs',
        'keeps hooks, triggers, audit, real Solr and queue side effects owned after disconnect and stop timeout, without duplicate conditional retries',
      ],
      PreparedRequestDifferentialMongo: ['body', 'query', 'params'].flatMap(field =>
        ['1.0', '2.0'].map(version => new RegExp(' ' + field + ' v' + version.replace('.', '\\.') + '$'))),
      ReadDifferentialMongo: [
        /^default .* missing-actor v2\.0$/,
        'preserves persisted read/discovery state across the three independent production hosts',
      ],
      ReadStreamsMongo: ['/api/export/record/download/json', '/export/record/download/json'].map(path =>
        path + ' retains backpressure and an asynchronous source finalizer through disconnect and stop'),
      ReferenceDifferentialMongo: [/Controller\.\w+ \/:branding\/:portal\/api\//, /Controller\.\w+ \/:branding\/:portal\/(?!api\/)/],
    };
    const outstanding = new Map(Object.entries(apiCases).map(([name, cases]) =>
      [`test/http/fastify/${name}.test.ts`, new Set(cases)]));
    assert.equal(outstanding.size, 12);
    const providers = [
      ...Object.keys(apiCases),
      'G2Mongo',
      'MetadataDifferentialMongo',
      'PilotMongo',
      'companionMongo',
      'rawRouteReplacementsMongo',
      'rawSocketMongo',
      'securityMongo',
    ];
    const fastify = [
      ...providers,
      'apiReconciliation',
      'identityAdministrationBindings',
      'integrationBindings',
      'mutationBindings',
      'namedQueryParameters',
      'readBindings',
      'referenceBindings',
      'referenceResponses',
      'requestPreparation',
      'F1LifecycleParity',
      'FastifyClose',
      'FastifyHost',
      'FastifyHostSurvival',
      'authenticationDifferential',
      'composition',
      'generatedAssetReservations',
      'head-audit',
      'hookIdentity',
      'hookNames',
      'hookRegistry',
      'hooks',
      'httpNamespaceInputs',
      'installedPilotTypes',
      'inventory-overlaps',
      'loggingSurvival',
      'pilotPins',
      'pilotResponses',
      'rawPreparation',
      'registration',
      'registration-types',
      'routes',
      'routes-differential',
      'security',
      'securityBodies',
      'securityFailures',
      'securityInventoryDifferential',
      'securityNested',
      'securityOrdering',
      'securityOwnership',
      'session',
      'sessionDifferential',
      'sessionLifecycleDifferential',
    ].map(name => `test/http/fastify/${name}.test.ts`);
    assert.equal(fastify.length, 61);
    assert.deepEqual(
      new Set([...expected].filter(file => file.startsWith('test/http/fastify/'))),
      new Set(fastify),
      'Review changes to the Fastify test inventory'
    );
    // Require actual database cases, not just option checks or pairwise coverage proofs.
    const sessions = new Map([
      ['test/http/fastify/session.test.ts', 'reports a real Mongo '],
      ['test/http/fastify/sessionDifferential.test.ts', 'request target '],
      ['test/http/fastify/sessionLifecycleDifferential.test.ts', 'fault '],
    ]);
    let realMongo = 0;
    assert(expected.delete('test/logger.test.ts')); // shared stub factory
    const prisma = 'test/integration/PrismaPersistence.test.ts';
    let isolated = 0;
    const seen = new Set();
    this.test.parent.eachTest(test => {
      const file = path.relative(process.cwd(), test.file);
      if (file === prisma && test.isPending()) {
        isolated++;
        return;
      }
      if (required.get(file)?.includes(test.title)) required.delete(file);
      if (test.isPending() && optional.get(file)?.includes(test.title)) return;
      assert.equal(test.state, 'passed', file);
      if (file === 'test/http/fastify/FastifyClose.test.ts' &&
          test.parent.title === 'FM-012 real Mongo ownership regressions') realMongo++;
      if (sessions.has(file) && test.title.startsWith(sessions.get(file))) sessions.delete(file);
      const cases = outstanding.get(file);
      if (cases) {
        for (const check of cases)
          if (typeof check === 'string' ? test.title === check : check.test(test.title)) cases.delete(check);
        if (!cases.size) outstanding.delete(file);
      }
      seen.add(file);
    });
    for (const [file, cases] of outstanding)
      assert.fail('Missing passing API provider cases in ' + file + ': ' + [...cases].join(', '));
    assert.deepEqual([...sessions.keys()], [], 'Missing passing real Mongo session suites');
    assert(seen.has(csrf), 'Missing passing API2 CSRF coverage');
    assert.equal(realMongo, 168, 'Review FM-012 real Mongo coverage');
    assert.equal(required.size, 0, 'Missing conditional fixture cases');
    assert(isolated > 0, 'Expected isolated Prisma cases');
    expected.delete(prisma);
    for (const file of expected) assert(seen.has(file), file);
  }
};
