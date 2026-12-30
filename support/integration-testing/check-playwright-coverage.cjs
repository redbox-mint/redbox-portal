#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const path = require('node:path');

// Listing tests alone cannot detect a browser revision missing from the runner.
const version = require('@playwright/test/package.json').version;
const dockerfile = readFileSync(path.join(__dirname, 'Dockerfile.playwright'), 'utf8');
const browserImage = dockerfile.match(/^FROM mcr\.microsoft\.com\/playwright:v([\d.]+)-\S+@sha256:[a-f0-9]{64}$/m);
if (browserImage?.[1] !== version) {
  throw new Error(`Update Dockerfile.playwright to pin the browser image for @playwright/test ${version}.`);
}

// Use Playwright's real collection and reporter API. IDs mentioned only in
// comments, dead loops or empty files cannot satisfy this check.
const result = spawnSync(
  process.execPath,
  [require.resolve('@playwright/test/cli'), 'test', '--list', '--reporter=./test/playwright/coverage/reporter.ts'],
  {
    cwd: path.resolve(__dirname, '../..'),
    env: {
      ...process.env,
      PLAYWRIGHT_COVERAGE_COLLECTION: 'true',
      PLAYWRIGHT_COVERAGE_JSON: String(process.argv.includes('--json')),
    },
    stdio: 'inherit',
  }
);
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
