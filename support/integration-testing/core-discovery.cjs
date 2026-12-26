'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { globSync } = require('node:fs');

// Check before loading test files that can modify data or install server-wide failpoints.
for (const [key, endpoint] of [
  ['FM012_TEST_MONGO_URL', '127.0.0.1:27028/fm012_close'],
  ['FM014_TEST_MONGO_URL', '127.0.0.1:27031/fm014_sessions'],
]) assert(process.env[key] === 'mongodb://' + endpoint, 'Unexpected disposable provider for ' + key);
assert.notEqual(process.env.FM014_SESSION_FULL, '1', 'Run the full session matrix separately');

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
    assert.equal(expected.size, 705, 'Review changes to the Core discovery inventory');
    assert(expected.has('test/http/HttpCompatibility.test.ts'));
    const csrf = 'test/extensions/v2-csrf.test.ts';
    assert(expected.has(csrf), csrf);
    assert(expected.has('test/extensions/v2-metadata.test.ts'));
    assert(expected.has('test/extensions/v2.test.ts'));
    assert(process.env.HTTP_PILOT_TEST_MONGO_URL, 'Missing pilot Mongo provider');
    assert(process.env.HTTP_READ_SOLR_PORT, 'Missing pilot Solr provider');
    const providers = [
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
      seen.add(file);
    });
    assert.deepEqual([...sessions.keys()], [], 'Missing passing real Mongo session suites');
    assert(seen.has(csrf), 'Missing passing API2 CSRF coverage');
    assert.equal(realMongo, 168, 'Review FM-012 real Mongo coverage');
    assert.equal(required.size, 0, 'Missing conditional fixture cases');
    assert(isolated > 0, 'Expected isolated Prisma cases');
    expected.delete(prisma);
    for (const file of expected) assert(seen.has(file), file);
  }
};
