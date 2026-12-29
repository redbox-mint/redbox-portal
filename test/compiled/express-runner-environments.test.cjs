'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const root = resolve(__dirname, '../..');
const read = name => readFileSync(resolve(root, name), 'utf8');
const integration = 'support/integration-testing/';
const development = 'support/development/';
const demo = development + 'mcp-reporting/';
const fixture = integration + 'express-integration.config.cjs';

async function check(kind) {
  const { loadPortalConfiguration, ConfigurationError } = require('@researchdatabox/redbox-core/configuration');
  const { REDBOX_APPLICATION_CONFIG: selected, ...env } = process.env;
  const file = selected === '/deployment/application.cjs' ? development + 'application.cjs'
    : selected.replace(/^\/opt\/redbox-portal\//, '');
  assert.equal(file, kind === 'dev' ? development + 'application.cjs'
    : kind === 'demo' ? demo + 'application.cjs' : fixture);
  assert(!Object.keys(env).some(name => /^sails_/i.test(name)));
  const options = { environment: env.NODE_ENV, files: { application: resolve(root, file) }, env, argv: [] };
  const config = await loadPortalConfiguration(options);
  const { generation, brandingConfigurationDefaults: brand } = config;
  if (kind === 'bruno' || kind === 'dev' || kind === 'browser') {
    assert.equal(generation.enabled, true);
    const key = { bruno: 'RBPORTAL_GENERATION_BRUNO_KEY', dev: 'RBPORTAL_GENERATION_DEVELOPMENT_KEY',
      browser: 'PLAYWRIGHT_GENERATION_KEY' }[kind];
    assert.equal(generation.artifacts.encryptionKeyRef, 'env:' + key);
    assert.ok(env[key]);
  }
  if (kind === 'bruno' || kind === 'dev') assert.deepEqual([...generation.adapters], ['fake']);
  if (kind === 'dev') {
    for (const [name, value] of Object.entries({ perUserConcurrentRuns: 2, perBrandConcurrentRuns: 5,
      perUserDailyRuns: 11, perBrandDailyRuns: 23 })) assert.equal(generation.limits[name], value);
    for (const name of ['REDBOX_MCP_ENABLED', 'REDBOX_GENERATION_ADAPTERS', 'REDBOX_GENERATION_BRUNO_KEY',
      'REDBOX_GENERATION_DEVELOPMENT_KEY', 'REDBOX_GENERATION_PER_USER_DAILY_RUNS', 'sails__generation_bootstrap_enabled']) {
      await assert.rejects(loadPortalConfiguration({ ...options, env: { ...env, [name]: 'invalid' } }),
        error => error instanceof ConfigurationError && error.message.includes(name));
    }
  }
  if (['dev', 'browser', 'demo'].includes(kind)) assert.equal(brand.mcp.enabled, true);
  if (file === fixture) {
    assert.equal(config.recordtype.dataPublication.packageType, 'dataPublication');
    assert.equal(config.recordtype.dataPublication.recordValidation.mode, 'enforce');
    assert.equal(config.recordValidation.mode, 'shadow');
  }
  if (kind === 'browser') {
    assert.equal(generation.bootstrap.enabled, false);
    assert.equal(brand.mcp.brand, 'default');
    assert.equal(config.vocab.rva.baseUrl, 'http://playwright-stubs:8787/rva');
  }
  if (kind === 'bruno') assert.equal(config.recordGraphql.enabled, true);
  if (kind === 'demo') {
    assert.equal(config.recordtype.rdmp.packageType, 'rdmp');
    assert.equal(config.recordtype.rdmp.reporting.enabled, true);
    assert.deepEqual([...config.recordtype.rdmp.reporting.forms], ['rdmp-reporting-demo']);
    for (const stage of ['draft', 'review', 'approved', 'archived'])
      assert.equal(config.workflow.rdmp[stage].config.form, 'rdmp-reporting-demo');
    assert.equal(config.reporting.enabled, true);
    assert.equal(generation.bootstrap.enabled, false);
    assert.ok(brand.auth.oidc.opts.client.client_secret);
  }
  if (kind === 's3') assert.equal(config.storage.disks.primary.driver, 's3');
  if (kind === 'oidc') assert(brand.auth.active.includes('oidc'));
}

if (process.argv[2] === '--check-profile') {
  check(process.argv[3]).catch(error => {
    // Never echo the environment, application data or assertion payloads.
    console.error('Profile check failed', error.name, error.stack?.match(/at check .*:\d+:\d+/)?.[0]);
    process.exitCode = 1;
  });
} else {
  const { test } = require('node:test');
  const { spawnSync } = require('node:child_process');
  const { parse } = createRequire(require.resolve('@researchdatabox/redbox-core/configuration'))('yaml');
  const yaml = file => parse(read(file), { merge: true });
  const host = {
    REDBOX_SESSION_SECRET: 'synthetic-session-only-for-offline-configuration',
    REDBOX_MCP_ENABLED: 'true', REDBOX_GENERATION_ENABLED: 'true', REDBOX_GENERATION_ADAPTERS: 'fake',
    REDBOX_GENERATION_PER_USER_CONCURRENT_RUNS: '2', REDBOX_GENERATION_PER_BRAND_CONCURRENT_RUNS: '5',
    REDBOX_GENERATION_PER_USER_DAILY_RUNS: '11', REDBOX_GENERATION_PER_BRAND_DAILY_RUNS: '23',
    REDBOX_DEMO_URL: 'https://demo.invalid', REDBOX_DEMO_ADMIN_PASSWORD: 'synthetic-admin',
    REDBOX_DEMO_OIDC_SECRET: 'synthetic-oidc', RBPORTAL_DEMO_SESSION_SECRET: 'synthetic-demo-session-for-offline-configuration',
  };
  // Only the interpolation forms in these service environments. Resolve nested defaults inside out.
  function expand(input, inputs) {
    let value = String(input);
    for (let i = 0; i < 3; i++) value = value.replace(/\$\{(\w+)(?::([-?])([^{}]*))?\}/g,
      (_, key, op, fallback) => {
        if (inputs[key]) return inputs[key];
        assert.equal(op, '-', 'Missing synthetic input ' + key);
        return fallback;
      });
    assert(!value.includes('$' + '{'));
    return value;
  }
  function environment(service, inputs = host) {
    assert(service && !('env_file' in service));
    const raw = service.environment;
    const pairs = Array.isArray(raw) ? raw.map(item => {
      const index = item.indexOf('=');
      assert(index > 0);
      return [item.slice(0, index), item.slice(index + 1)];
    }) : Object.entries(raw);
    return Object.fromEntries(pairs.map(([name, value]) => [name, expand(value, inputs)]));
  }
  test('image and generated demo environment keep reserved inputs explicit', () => {
    for (const line of read('Dockerfile').replace(/\\\r?\n/g, ' ').split('\n')) {
      if (/^\s*ENV\s/i.test(line)) assert(!/\s(?:REDBOX_|sails_)/i.test(line));
    }
    assert(!/sails_/i.test(read(demo + 'prepare.js')));
    assert.equal(yaml('support/acceptance-testing/docker-compose.yml').include[0].path,
      '../integration-testing/docker-compose.playwright.yml');
  });
  const cases = [
    ['dev', development + 'docker-compose.yml', ['rbportal-build', 'rbportal-mount']],
    ['demo', demo + 'docker-compose.yml', ['portal']],
    ['general', integration + 'docker-compose.yml', ['redboxportal']],
    ['bruno', integration + 'docker-compose.bruno.yml', ['redboxportal']],
    ...[['bruno', 'bruno.general'], ['oidc', 'bruno.oidc'], ['s3', 'bruno.s3'],
      ['mocha', 'mocha.express'], ['browser', 'playwright']].map(([kind, suffix]) =>
      [kind, integration + 'docker-compose.' + suffix + '.yml', ['redboxportal', 'redboxportal-mount']]),
  ];
  function checkService(kind, env) {
    // Each file reads process.env on first import. Use a clean process for each service.
    const result = spawnSync(process.execPath, [__filename, '--check-profile', kind],
      { cwd: root, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr?.match(/Profile check failed [^\n]*/)?.[0] || 'Loader failed');
  }
  for (const [kind, file, services] of cases) for (const service of services) {
    test(file + ' ' + service, () => {
      const env = environment(yaml(file).services[service]);
      if (kind === 'general') {
        const launcher = read(integration + 'run-express-integration.sh');
        for (const [, key, value] of launcher.matchAll(/^export ((?:REDBOX_|sails_)\w+)=(\S+)$/gmi)) env[key] = value;
      }
      checkService(kind, env);
    });
    if (service !== 'redboxportal-mount' || !['bruno', 'oidc', 's3'].includes(kind)) continue;
    const profile = kind === 'bruno' ? 'general' : kind;
    for (const other of [undefined, profile === 'general' ? 'oidc' : 'general']) {
      test(file + ' Express mount with host profile ' + (other ?? 'unset'), () => {
        const inputs = other === undefined ? { ...host } : { ...host, RBPORTAL_EXPRESS_TEST_PROFILE: other };
        const base = environment(yaml(file).services[service], inputs);
        const overlay = yaml(integration + 'docker-compose.express.yml').services[service];
        assert.deepEqual(overlay.entrypoint, ['bash', '/opt/redbox-portal/support/integration-testing/run-express-integration.sh']);
        assert(!('env_file' in overlay));
        const overrides = 'environment' in overlay ? environment(overlay, inputs) : {};
        assert.equal(base.RBPORTAL_EXPRESS_TEST_PROFILE, profile);
        assert(!Object.hasOwn(overrides, 'RBPORTAL_EXPRESS_TEST_PROFILE'));
        const env = { ...base, ...overrides };
        assert.equal(env.RBPORTAL_EXPRESS_TEST_PROFILE, profile);
        checkService(kind, env);
      });
    }
  }
}
