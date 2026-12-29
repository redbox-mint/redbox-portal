import { strict as assert } from 'node:assert';
import { resolveCompanionConfiguration } from '../../src/config/companionDefaults';

const enabled = { UPPY_COMPANION_ENABLED: 'true' };
const google = { UPPY_GOOGLE_KEY: 'google', UPPY_GOOGLE_SECRET: 'google-secret' };
const microsoft = { UPPY_ONEDRIVE_KEY: 'microsoft', UPPY_ONEDRIVE_SECRET: 'microsoft-secret' };
const warning =
  'UPPY_COMPANION_ENABLED=true but no complete provider credentials were found. ' +
  'Provide UPPY_GOOGLE_KEY+UPPY_GOOGLE_SECRET and/or UPPY_ONEDRIVE_KEY+UPPY_ONEDRIVE_SECRET. ' +
  'Disabling Uppy Companion to prevent runtime provider initialization errors.';

function loadIsolated(environment: NodeJS.ProcessEnv) {
  const adapter = require.resolve('../../src/config/companion.config');
  const defaults = require.resolve('../../src/config/companionDefaults');
  const cached = [adapter, defaults].map(id => [id, require.cache[id]] as const);
  const original = process.env;
  const warn = console.warn;
  const warnings: string[] = [];
  try {
    process.env = { ...environment };
    console.warn = message => warnings.push(message);
    for (const [id] of cached) delete require.cache[id];
    const pure: typeof import('../../src/config/companionDefaults') = require(defaults);
    assert.deepEqual(pure.resolveCompanionConfiguration(), resolveCompanionConfiguration({}));
    pure.resolveCompanionConfiguration(enabled);
    assert.deepEqual(warnings, []);
    const active: typeof import('../../src/config/companion.config') = require(adapter);
    return { companion: active.companion, warnings };
  } finally {
    process.env = original;
    console.warn = warn;
    for (const [id, entry] of cached) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

describe('Companion configuration', () => {
  it('returns independent middleware defaults', () => {
    const first = resolveCompanionConfiguration();
    first.server.host = 'changed';
    first.providerOptions.drive.key = 'changed';
    first.providerOptions.onedrive.secret = 'changed';
    first.uploadUrls.push('changed');
    assert.deepEqual(resolveCompanionConfiguration(), {
      metrics: false,
      enabled: false,
      route: '/companion',
      secret: '',
      bearerToken: '',
      attachmentSecret: '',
      attachmentSecretHeader: 'x-companion-secret',
      attachmentLocalOnly: true,
      filePath: '/tmp/companion',
      uploadUrls: [],
      tusDeferredUploadLength: true,
      server: { host: 'localhost:1500', protocol: 'http', path: '/companion' },
      providerOptions: { drive: { key: '', secret: '' }, onedrive: { key: '', secret: '' } },
    });
  });

  for (const [provider, credentials] of Object.entries({ google, microsoft, both: { ...google, ...microsoft } })) {
    it('enables Companion with complete credentials for ' + provider, () => {
      const environment = { ...enabled, ...credentials };
      const config = resolveCompanionConfiguration(environment, assert.fail);
      assert.equal(config.enabled, true);
      assert.deepEqual(loadIsolated(environment), { companion: config, warnings: [] });
    });
  }

  it('requires explicit enablement and a complete pair from the same provider', () => {
    const disabled = { ...google, UPPY_COMPANION_ENABLED: 'TRUE' };
    assert.equal(resolveCompanionConfiguration(disabled, assert.fail).enabled, false);
    assert.deepEqual(loadIsolated(disabled).warnings, []);
    for (const environment of [
      enabled,
      { ...enabled, ...google, UPPY_GOOGLE_SECRET: ' ', UPPY_ONEDRIVE_SECRET: 's' },
    ]) {
      const warnings: string[] = [];
      const companion = resolveCompanionConfiguration(environment, message => warnings.push(message));
      assert.equal(companion.enabled, false);
      assert.deepEqual(warnings, [warning]);
      assert.deepEqual(loadIsolated(environment), { companion, warnings });
    }
  });

  it('preserves attachment fallback, provider values and explicit server and upload settings', () => {
    const environment = {
      ...enabled,
      ...google,
      ...microsoft,
      UPPY_COMPANION_SECRET: 'shared',
      UPPY_COMPANION_BEARER_TOKEN: 'token',
      UPPY_COMPANION_ATTACHMENT_SECRET_HEADER: 'x-custom',
      UPPY_COMPANION_ATTACHMENT_LOCAL_ONLY: 'false',
      UPPY_COMPANION_FILE_PATH: '/uploads',
      UPPY_COMPANION_UPLOAD_URLS: ' https://one.test, ,https://two.test,',
      UPPY_COMPANION_TUS_DEFERRED_UPLOAD_LENGTH: 'false',
      UPPY_COMPANION_HOST: 'example.test',
      UPPY_COMPANION_PROTOCOL: 'https',
      UPPY_COMPANION_PATH: '/custom',
    };
    assert.equal(resolveCompanionConfiguration(environment).attachmentSecret, 'shared');
    const overrides = { ...environment, UPPY_COMPANION_ATTACHMENT_SECRET: 'attachment' };
    const companion = resolveCompanionConfiguration(Object.freeze(overrides));
    assert.deepEqual(companion, {
      metrics: false,
      enabled: true,
      route: '/companion',
      secret: 'shared',
      bearerToken: 'token',
      attachmentSecret: 'attachment',
      attachmentSecretHeader: 'x-custom',
      attachmentLocalOnly: false,
      filePath: '/uploads',
      uploadUrls: ['https://one.test', 'https://two.test'],
      tusDeferredUploadLength: false,
      server: { host: 'example.test', protocol: 'https', path: '/custom' },
      providerOptions: {
        drive: { key: 'google', secret: 'google-secret' },
        onedrive: { key: 'microsoft', secret: 'microsoft-secret' },
      },
    });
    assert.deepEqual(loadIsolated(overrides), { companion, warnings: [] });
  });
});
