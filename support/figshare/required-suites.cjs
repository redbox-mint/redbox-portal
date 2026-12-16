'use strict';
// Mocha root hook for the package jobs. --fail-zero alone misses a filtered
// or skipped suite when other tests in the same package still run.
const core = process.env.FIGSHARE_SUITE === 'core';
const uri = core ? 'FIGSHARE_TEST_MONGO_URI' : 'MONGO_TEST_URL';
if (!process.env[uri]) throw new Error(`Missing disposable ${uri}`);
const required = core
  ? ['Figshare managed asset receipts', 'Figshare durable worker', 'Figshare queued contracts', 'FigshareService syncAssetsPhase']
  : ['Atomic Figshare source intent'];

exports.mochaHooks = {
  afterAll() {
    const seen = new Set();
    this.test.parent.eachTest(test => {
      const prefix = required.find(name => test.fullTitle().startsWith(name));
      if (!prefix) return;
      if (test.state !== 'passed') throw new Error(`Missing successful Figshare test: ${test.fullTitle()}`);
      seen.add(prefix);
    });
    for (const name of required) {
      if (!seen.has(name)) throw new Error(`Missing required suite: ${name}`);
    }
  }
};
