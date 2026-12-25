'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { portalSeed, runnerSeed } = require('../../support/integration-testing/playwright-checkbox-pdf.cjs');

const portal = { PLAYWRIGHT_GENERATION_KEY: 'enabled', REDBOX_PUBLIC_URL: 'http://localhost:1500' };
const runner = { CI: 'true', PLAYWRIGHT_BROWSER_STUB_URL: 'configured', PLAYWRIGHT_BASE_URL: portal.REDBOX_PUBLIC_URL };

test('both Playwright processes agree on default and custom loopback ports', () => {
  for (const port of ['1500', '31500']) {
    const url = 'http://localhost:' + port;
    const seed = portalSeed({ ...portal, REDBOX_PORT: port, REDBOX_PUBLIC_URL: url });
    assert.ok(Boolean(seed) && seed === runnerSeed(url, { ...runner, PLAYWRIGHT_BASE_URL: url }));
  }
});

test('rejects non-browser profiles and missing runner context', () => {
  for (const profile of ['mocha', 'oidc', 's3']) {
    assert.throws(() => portalSeed({ ...portal, RBPORTAL_EXPRESS_TEST_PROFILE: profile }));
  }
  assert.throws(() => portalSeed({ ...portal, PLAYWRIGHT_GENERATION_KEY: undefined }));
  assert.throws(() => portalSeed({ ...portal, RBPORTAL_GENERATION_BRUNO_KEY: 'enabled' }));
  assert.throws(() => runnerSeed(runner.PLAYWRIGHT_BASE_URL, { ...runner, CI: undefined }));
  assert.throws(() => runnerSeed(runner.PLAYWRIGHT_BASE_URL, { ...runner, PLAYWRIGHT_BROWSER_STUB_URL: undefined }));
});

test('rejects changed ports, external targets and noncanonical origins before rendering', () => {
  assert.throws(() => runnerSeed('http://localhost:3000', runner));
  assert.throws(() => portalSeed({ ...portal, REDBOX_PORT: '3000' }));
  for (const url of ['http://localhost.example:1500', 'http://localhost:1500@invalid.test',
    'https://localhost:1500', 'http://localhost:0', 'http://localhost:65536',
    'http://localhost:1500/path', 'http://localhost:1500?query', 'http://localhost:1500#part']) {
    assert.throws(() => runnerSeed(url, { ...runner, PLAYWRIGHT_BASE_URL: url }));
    assert.throws(() => portalSeed({ ...portal, REDBOX_PUBLIC_URL: url }));
  }
});

test('CI and mounted portals publish only the configurable IPv4 loopback port', () => {
  const { readFileSync } = require('node:fs');
  const compose = readFileSync(require.resolve('../../support/integration-testing/docker-compose.playwright.yml'), 'utf8');
  const port = '$' + '{RBPORTAL_PLAYWRIGHT_PORT:-1500}';
  for (const service of ['redboxportal', 'redboxportal-mount']) {
    const block = compose.split('\n  ' + service + ':\n')[1]?.split(/\n  \S/)[0];
    assert.ok(block, service);
    const publications = block.split('\n    ports:\n');
    assert.equal(publications.length, 2, service);
    const entries = publications[1].split(/\n    \S/)[0].trim();
    assert.equal(entries, "- '127.0.0.1:" + port + ':' + port + "'", service);
  }
});
