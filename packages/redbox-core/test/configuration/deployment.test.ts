import assert from 'node:assert/strict';
import {
  convertLegacyDeployment,
  convertLegacyEnvironment,
  deploymentDefaults,
  deploymentEnvironmentInputs,
  deploymentSchema,
  loadDeploymentConfiguration,
  resolveStartupConfiguration,
} from '../../src/configuration';

describe('deployment conversion', () => {
  for (const { rootContext, expectedPrefix } of [
    { rootContext: '', expectedPrefix: '' },
    { rootContext: '/', expectedPrefix: '' },
    { rootContext: 'research', expectedPrefix: '/research' },
    { rootContext: '/research/', expectedPrefix: '/research' },
    { rootContext: 'research/portal/', expectedPrefix: '/research/portal' },
    { rootContext: '/research/portal', expectedPrefix: '/research/portal' },
  ]) {
    it(`converts legacy deployment and environment roots from ${JSON.stringify(rootContext)}`, async () => {
      const config = resolveStartupConfiguration({
        schema: deploymentSchema,
        core: deploymentDefaults(),
        application: convertLegacyDeployment({ http: { rootContext } }),
      });
      assert.equal(config.server.rootContext, expectedPrefix);
      const env = convertLegacyEnvironment({ sails_http__rootContext: rootContext });
      assert.equal(env.REDBOX_ROOT_CONTEXT, expectedPrefix);
      const loaded = await loadDeploymentConfiguration({ environment: 'test', env, argv: [] });
      assert.equal(loaded.server.rootContext, expectedPrefix);
    });
  }

  it('rejects ambiguous, malformed and unsafe legacy roots before loading', () => {
    for (const rootContext of [
      '//', '//host', 'a//b', '/a//', '.', '..', '/a/../b', '/./a', '%2e%2e', 'a%2Fb',
      'a\\b', 'a?b', 'a#b', ' a', 'a ', 'a\n', 'a\0b', 'https://example.invalid',
    ]) {
      assert.throws(() => convertLegacyDeployment({ http: { rootContext } }), /invalid legacy root context/);
      assert.throws(() => convertLegacyEnvironment({ sails_http__rootContext: rootContext }), /invalid legacy root context/);
    }
    for (const rootContext of [false, null, 1, ['a']])
      assert.throws(() => convertLegacyDeployment({ http: { rootContext } }), /invalid legacy root context/);
  });

  it('leaves canonical roots strict and preserves canonical precedence', async () => {
    const env = convertLegacyEnvironment({ REDBOX_ROOT_CONTEXT: '/native', sails_http__rootContext: 'legacy/' });
    assert.equal(env.REDBOX_ROOT_CONTEXT, '/native');
    for (const rootContext of ['/', 'research', '/research/', 'research/portal/']) {
      const native = convertLegacyEnvironment({ sails_http__rootContext: '/legacy', REDBOX_ROOT_CONTEXT: rootContext });
      assert.equal(native.REDBOX_ROOT_CONTEXT, rootContext);
      assert.throws(() =>
        resolveStartupConfiguration({
          schema: deploymentSchema,
          core: deploymentDefaults(),
          application: { source: 'native', values: { server: { rootContext } } },
        })
      );
      await assert.rejects(loadDeploymentConfiguration({ environment: 'test', env: native, argv: [] }));
    }
  });

  it('retains distinct datastores, session/auth and storage and converts host/proxy/root paths', () => {
    const legacy = {
      port: 1600,
      host: '127.0.0.1',
      appUrl: 'https://portal.example.invalid/research',
      http: { rootContext: '/research', trustProxy: ['loopback'] },
      session: false,
      datastores: {
        mongodb: { url: 'mongodb://localhost:27017/core' },
        redboxStorage: { url: 'mongodb://storage:27017/bytes' },
      },
      redboxSession: {
        name: 'redbox.v6.sid',
        adapter: 'mongo',
        secret: 'test-only-secret-01234567890123456789',
        mongoUrl: 'mongodb://sessions:27017/sessions',
        cookie: { secure: true, sameSite: 'lax' },
      },
      auth: { defaultBrand: 'example', defaultPortal: 'rdmp' },
      brandingConfigurationDefaults: {
        auth: { active: ['local', 'oidc'], oidc: { opts: { issuer: 'https://id.example.invalid' } } },
      },
      storage: {
        primaryDisk: 'objects',
        disks: { objects: { driver: 'gridfs', config: { datastore: 'redboxStorage' } } },
      },
    };
    const config = resolveStartupConfiguration({
      schema: deploymentSchema,
      core: deploymentDefaults('production'),
      application: convertLegacyDeployment(legacy),
    });
    assert.equal(config.server.port, 1600);
    assert.equal(config.server.rootContext, '/research');
    assert.deepEqual(config.server.trustProxy, ['loopback']);
    assert.equal(config.datastores.redboxStorage.url, legacy.datastores.redboxStorage.url);
    assert.deepEqual(config.redboxSession, legacy.redboxSession);
    assert.deepEqual(config.brandingConfigurationDefaults, legacy.brandingConfigurationDefaults);
    assert.equal(config.storage.disks?.objects.driver, 'gridfs');
    assert(!Object.isFrozen(legacy.datastores));
  });
  it('converts the named env aliases with explicit canonical precedence', async () => {
    const env = convertLegacyEnvironment({
      sails_port: '1601',
      sails_datastores__mongodb__url: 'mongodb://localhost/test',
      REDBOX_PORT: '1700',
      sails__agendaQueue_options_backend: 'mongodb',
      sails_agendaQueue__options__historyRetentionHours: '12.5',
      NODE_ENV: 'test',
    });
    const config = await loadDeploymentConfiguration({
      environment: 'test',
      env,
      argv: ['--root-context=/institution'],
    });
    assert.equal(config.server.port, 1700);
    assert.equal(config.datastores.mongodb.url, 'mongodb://localhost/test');
    assert.equal(config.server.rootContext, '/institution');
    assert.equal(config.environment, 'test');
    assert.equal(config.agendaQueue.options.historyRetentionHours, 12.5);
    assert.throws(
      () => convertLegacyEnvironment({ sails__redboxSession_secret: 'one', sails_redboxSession__secret: 'two' }),
      /ambiguous/
    );
  });
  it('fails unsupported and malformed meaningful inputs before constructing an owner, without exposing credentials', () => {
    for (const values of [{ models: { password: 'do-not-expose' } }, { http: { middleware: 'do-not-expose' } }])
      assert.throws(
        () => convertLegacyDeployment(values),
        error => error instanceof Error && !error.message.includes('do-not-expose')
      );
    for (const values of [
      { datastores: { mongodb: { url: 'mongodb://user:do-not-expose@localhost/core', adapter: 'sails-mongo' } } },
      { server: { publicUrl: 'do-not-expose' } },
      { redboxSession: { secret: 'do-not-expose', client: 'external' } },
    ])
      assert.throws(
        () =>
          resolveStartupConfiguration({
            schema: deploymentSchema,
            core: deploymentDefaults(),
            local: { source: 'local', values },
          }),
        error => error instanceof Error && error.message.includes('local') && !error.message.includes('do-not-expose')
      );
    assert.throws(() => convertLegacyEnvironment({ sails_unknown: 'do-not-expose' }), /unsupported legacy input/);
    assert.throws(
      () =>
        resolveStartupConfiguration({
          schema: deploymentSchema,
          core: deploymentDefaults(),
          env: { REDBOX_PORT: '-1' },
          environmentInputs: deploymentEnvironmentInputs,
        }),
      /invalid input/
    );
  });
});

describe('deployment data boundaries', () => {
  it('retains datastore socket limits and both auxiliary disks', async () => {
    const config = await loadDeploymentConfiguration();
    assert.equal(config.datastores.mongodb.socketTimeoutMS, 120000);
    assert.equal(config.datastores.redboxStorage.socketTimeoutMS, 120000);
    assert.deepEqual(config.storage.disks?.exports, {
      driver: 'gridfs',
      config: { datastore: 'mongodb', bucketName: 'adminExports', visibility: 'private' },
    });
    assert.deepEqual(config.storage.disks?.['figshare-staging'], {
      driver: 'fs',
      config: { root: '/attachments/figshare-staging' },
    });
  });
  it('rejects dangerous legacy keys and unreadable properties without invoking getters', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      assert.throws(() => convertLegacyDeployment({ storage: { disks: { [key]: {} } } }), /unsafe/);
      assert.throws(() => convertLegacyEnvironment({ [key]: 'secret' }), /unsafe/);
    }
    const unreadable = Object.defineProperty({}, 'sails_port', {
      enumerable: true,
      get() {
        throw Error('private-value');
      },
    });
    assert.throws(() => convertLegacyEnvironment(unreadable), /data property/);
    assert.throws(() => convertLegacyDeployment({ auth: unreadable }), /data property/);
  });
});
