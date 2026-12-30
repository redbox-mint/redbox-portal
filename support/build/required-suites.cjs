'use strict';
// Mocha --fail-zero cannot detect a skipped provider when other suites pass.
// Each entry names the suites that need a live service in that job.
const jobs = {
  core: {
    FIGSHARE_TEST_MONGO_URI: [
      'Figshare managed asset receipts',
      'Figshare durable worker',
      'Figshare queued contracts',
      'FigshareService syncAssetsPhase',
    ],
    REDBOX_REPORTING_MONGO_URL: ['Reporting Mongo aggregation conformance', 'Portal reporting with Mongo storage'],
  },
  storage: { MONGO_TEST_URL: ['Atomic Figshare source intent'] },
  postgresql: { REDBOX_PRISMA_POSTGRESQL_TEST_URL: ['Portal reporting with PostgreSQL storage'] },
  mcp: { REDBOX_REPORTING_MONGO_URL: ['MCP over the real ReportingService and Mongo provider'] },
};
const job = process.env.REDBOX_REQUIRED_SUITES;
if (!Object.hasOwn(jobs, job)) throw new Error('Set REDBOX_REQUIRED_SUITES to core, storage, postgresql or mcp');
const required = Object.entries(jobs[job]).flatMap(([url, prefixes]) => {
  if (!process.env[url]) throw new Error(`Missing disposable ${url}`);
  return prefixes;
});
exports.mochaHooks = {
  afterAll() {
    const seen = new Set();
    this.test.parent.eachTest(test => {
      const prefix = required.find(name => test.fullTitle().startsWith(name));
      if (!prefix) return;
      if (test.state !== 'passed') throw new Error(`Missing successful test: ${test.fullTitle()}`);
      seen.add(prefix);
    });
    for (const prefix of required) {
      if (!seen.has(prefix)) throw new Error(`Missing required suite: ${prefix}`);
    }
  },
};
