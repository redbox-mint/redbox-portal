'use strict';
// Explicit v6 inputs for the existing integration profiles. These fixtures use
// the providers, databases and bundled development extension.
const fixtures = require('../../config/env/integrationtest.js');
const profile = process.env.RBPORTAL_EXPRESS_TEST_PROFILE || 'general';
if (!['general', 'oidc', 's3', 'mocha'].includes(profile)) throw new Error('Unknown integration profile: ' + profile);
const s3 = profile === 's3';
// Only the disposable Bruno and Playwright services opt in to these fixtures.
const bruno = profile === 'general' && Boolean(process.env.RBPORTAL_GENERATION_BRUNO_KEY);
const browser = profile === 'general' && Boolean(process.env.PLAYWRIGHT_GENERATION_KEY);
if (bruno && browser) throw new Error('Conflicting integration fixtures');
const doiFixture = 'http://bruno-stubs:8787';
const doiEndpoint = process.env.BRUNO_DATACITE_BASE_URL;
if (doiEndpoint !== undefined && (!bruno || doiEndpoint !== doiFixture)) {
  throw new Error('Invalid Bruno DataCite fixture configuration');
}
const lookup = bruno ? require('../../test/resources/config/named-query-lookups.json') : {};
const playwright = browser ? require('../../test/resources/config/playwright-mcp.js') : {};
module.exports = {
  ...playwright,
  ...(bruno ? {
    recordGraphql: lookup.recordGraphql,
    generation: {
      enabled: true,
      adapters: ['fake'],
      artifacts: { encryptionKeyRef: 'env:RBPORTAL_GENERATION_BRUNO_KEY', diagnosticRetentionDays: 0 },
    },
  } : {}),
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
    ...playwright.brandingConfigurationDefaults,
    auth: {
      ...fixtures.brandingConfigurationDefaults.auth,
      local: { default: { token: browser
        ? require('./playwright-checkbox-pdf.cjs').portalSeed(process.env)
        : 'd077835a-696b-4728-85cf-3ffd57152b1e' } },
    },
  },
  companion: fixtures.companion,
  vocab: {
    ...lookup.vocab,
    // Both Bruno runners share this profile. Never fall back to public DOI lookup.
    ...(bruno ? {
      services: {
        ...lookup.vocab?.services,
        dataciteDois: {
          ...lookup.vocab?.services?.dataciteDois,
          options: {
            ...lookup.vocab?.services?.dataciteDois?.options,
            baseUrl: doiEndpoint ?? doiFixture,
          },
        },
      },
    } : {}),
    bootstrapRvaImports: false,
    ...(process.env.PLAYWRIGHT_BROWSER_STUB_URL
      ? { rva: { baseUrl: `${process.env.PLAYWRIGHT_BROWSER_STUB_URL}/rva` } }
      : {}),
  },
  i18n: { next: { init: { debug: false } } },
  solr: { clientSleepTimeMillis: 0, cores: { default: { options: { host: 'solr', port: 8983, core: 'redbox' } } } },
  recordSchema: { enabled: ['general', 'mocha'].includes(profile), unknownProperties: 'allow' },
  recordValidation: { mode: 'shadow' },
  recordtype: { dataPublication: { packageType: 'dataPublication', recordValidation: { mode: 'enforce' } } },
  emailnotification: { settings: { serverOptions: { host: 'email', port: 1025 } } },
  csp: { extras: [] },
};
