'use strict';
// Explicit v6 inputs for the existing integration profiles. These fixtures use
// the providers, databases and bundled development extension.
const fixtures = require('./integration-fixtures.cjs');
const profile = process.env.RBPORTAL_TEST_PROFILE || 'general';
if (!['general', 'oidc', 's3', 'mocha'].includes(profile)) throw new Error('Unknown integration profile: ' + profile);
const s3 = profile === 's3';
const bruno = profile === 'general' && process.env.RBPORTAL_BRUNO_GENERAL === 'true';
const playwrightScenarios =
  profile === 'general' &&
  process.env.NODE_ENV === 'integrationtest' &&
  ['mount', 'image'].includes(process.env.RBPORTAL_PLAYWRIGHT_MODE) &&
  process.env.RBPORTAL_PLAYWRIGHT_SCENARIOS === 'true';
const lookups = bruno || playwrightScenarios ? require('../../test/resources/config/named-query-lookups.json') : {};
module.exports = {
  // The visual query editor loads the record schema through GraphQL.
  ...(bruno || playwrightScenarios ? { recordGraphql: lookups.recordGraphql } : {}),
  // Exercise the AI editors without seeding credentials or using real providers.
  ...(playwrightScenarios && !bruno
    ? {
        generation: {
          enabled: true,
          adapters: ['fake'],
          bootstrap: { enabled: false },
          artifacts: { encryptionKeyRef: 'env:PLAYWRIGHT_GENERATION_KEY', diagnosticRetentionDays: 0 },
        },
      }
    : {}),
  ...(bruno
    ? {
        generation: {
          enabled: true,
          adapters: ['fake'],
          artifacts: { encryptionKeyRef: 'env:BRUNO_GENERATION_KEY', diagnosticRetentionDays: 0 },
        },
      }
    : {}),
  server: { hostname: '0.0.0.0', port: 1500, publicUrl: 'http://redboxportal:1500' },
  datastores: {
    mongodb: { url: 'mongodb://mongodb:27017/redbox-portal' },
    redboxStorage: { url: 'mongodb://mongodb:27017/redbox-storage' },
  },
  agendaQueue: { options: { db: 'mongodb://mongodb:27017/redbox-agenda' } },
  redboxSession: { mongoUrl: 'mongodb://mongodb:27017/redbox-sessions', cookie: { secure: false } },
  storage: {
    disks: {
      staging: { driver: 'fs', config: { root: '/attachments/staging' } },
      primary: s3
        ? {
            driver: 's3',
            config: {
              key: 's3mock',
              secret: 's3mock',
              bucket: 'test-aws-redbox-attachments',
              region: 'us-east-1',
              endpoint: 'http://s3mock:9090',
              forcePathStyle: true,
              visibility: 'private',
            },
          }
        : { driver: 'fs', config: { root: '/attachments/primary' } },
      'figshare-staging': { driver: 'fs', config: { root: '/attachments/figshare' } },
    },
  },
  bootstrap: { bootstrapDataPath: 'bootstrap-data' },
  brandingConfigurationDefaults: {
    ...(process.env.RBPORTAL_PLAYWRIGHT_MODE
      ? require('../../test/resources/config/playwright-mcp.js').brandingConfigurationDefaults
      : {}),
    auth: {
      ...fixtures.auth,
      local: { default: { token: 'd077835a-696b-4728-85cf-3ffd57152b1e' } },
    },
  },
  companion: fixtures.companion,
  vocab: {
    ...lookups.vocab,
    bootstrapRvaImports: false,
    ...(process.env.BRUNO_DATACITE_BASE_URL
      ? { services: { dataciteDois: { options: { baseUrl: process.env.BRUNO_DATACITE_BASE_URL } } } }
      : {}),
    ...(process.env.PLAYWRIGHT_BROWSER_STUB_URL
      ? { rva: { baseUrl: `${process.env.PLAYWRIGHT_BROWSER_STUB_URL}/rva` } }
      : {}),
  },
  i18n: { next: { init: { debug: false } } },
  solr: { clientSleepTimeMillis: 0, cores: { default: { options: { host: 'solr', port: 8983, core: 'redbox' } } } },
  recordSchema: { enabled: ['general', 'mocha'].includes(profile), unknownProperties: 'allow' },
  recordValidation: { mode: 'shadow' },
  recordtype: { dataPublication: { recordValidation: { mode: 'enforce' } } },
  emailnotification: { settings: { serverOptions: { host: 'email', port: 1025 } } },
  csp: { extras: [] },
};
