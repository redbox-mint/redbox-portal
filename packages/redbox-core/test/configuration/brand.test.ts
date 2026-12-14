import assert from 'node:assert/strict';
import * as keys from '../../src/configuration/dashboardKeys';
import { AppConfigAlreadyExistsError, resolveBrandConfiguration } from '../../src/configuration';
import { ApplicationRuntime } from '../../src/application';

describe('dynamic brand settings and declared configuration writes', () => {
  it('reads invalidated dynamic state each time and retains false/null and startup defaults', () => {
    const defaults = Object.freeze({ feature: Object.freeze({ enabled: true }) });
    let current: unknown = { feature: { enabled: false } };
    const input = { defaultBrand: 'default', defaults, readBrand: (name: string) => (name === 'other' ? {} : current) };
    assert.deepEqual(resolveBrandConfiguration('default', 'feature', input), { enabled: false });
    current = { feature: { enabled: true, revision: 2 } };
    assert.deepEqual(resolveBrandConfiguration('other', 'feature', input), { enabled: true, revision: 2 });
    current = { feature: null };
    assert.equal(resolveBrandConfiguration('default', 'feature', input), null);
    current = {};
    assert.equal(resolveBrandConfiguration('default', 'feature', input), defaults.feature);
    assert.equal(defaults.feature.enabled, true);
  });
  it('awaits declared configuration writes before readiness and cleanup and preserves their failure', async () => {
    const owner = { config: {}, log: { warn() {} } };
    const failure = Error('private database failure');
    let done!: () => void, entered!: () => void;
    const pending = new Promise<void>(resolve => {
      done = resolve;
    });
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const application = new ApplicationRuntime(owner, [], {
      coreBootstrap: [
        {
          name: 'configuration-write',
          run: async () => {
            entered();
            await pending;
            throw failure;
          },
        },
      ],
    });
    let settled = false,
      closed = false;
    const waiting = application.initialize().catch(error => {
      settled = true;
      throw error;
    });
    const rejection = assert.rejects(waiting, error => error === failure);
    await started;
    const cleanup = application.stop().then(() => {
      closed = true;
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(application.status().ready, false);
    assert.equal(settled, false);
    assert.equal(closed, false);
    done();
    await rejection;
    await cleanup;
    assert.equal(application.status().state, 'failed');
    assert.equal(application.status().cleanupPending, false);
    assert.deepEqual(application.status().failure, {
      phase: 'initialize',
      module: undefined,
      stage: 'coreBootstrap:configuration-write',
    });
    assert.equal(application.status().persistence.resources.length, 0);
  });

  it('uses only undefined for fallback through nested brand, default, startup and legacy settings', () => {
    for (const value of [false, 0, '', null]) {
      const calls: string[] = [];
      const input = {
        defaultBrand: 'primary',
        readBrand(name: string) {
          calls.push(name);
          return { feature: { value: name === 'primary' ? value : undefined } };
        },
        defaults: { feature: { value: true } },
        legacy: { feature: { value: { tenant: value, primary: true } } },
      };
      const resolve = (name: string) => resolveBrandConfiguration(name, 'feature.value', input);
      assert.equal(resolve('tenant'), value);
      assert.deepEqual(calls, ['tenant', 'primary']);
      calls.length = 0;
      assert.equal(resolve(''), value);
      assert.deepEqual(calls, ['primary']);
      const missing = { ...input, readBrand: () => undefined };
      assert.equal(resolveBrandConfiguration('tenant', 'feature.value', missing), true);
      const legacyOnly = { ...missing, defaults: {} };
      assert.equal(resolveBrandConfiguration('tenant', 'feature.value', legacyOnly), value);
      assert.equal(resolveBrandConfiguration('other', 'feature.value', legacyOnly), true);
      assert.equal(resolveBrandConfiguration('other', 'absent', legacyOnly), undefined);
    }
  });

  it('keeps live settings isolated between readers sharing frozen defaults', () => {
    const defaults = Object.freeze({ enabled: false });
    const first = { defaultBrand: 'primary', defaults, readBrand: () => ({ enabled: true }) };
    const second = { ...first, readBrand: () => undefined };
    assert.equal(resolveBrandConfiguration('tenant', 'enabled', first), true);
    assert.equal(resolveBrandConfiguration('tenant', 'enabled', second), false);
  });

  it('identifies duplicate writes and reserves both migration keys in order', () => {
    const error = new AppConfigAlreadyExistsError('menu', 'tenant');
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'AppConfigAlreadyExistsError');
    assert.equal(error.message, 'Config with key menu for branding tenant already exists');
    assert.equal(keys.DASHBOARD_LEGACY_OVERRIDE_KEY, 'dashboardTableConfig');
    assert.equal(keys.DASHBOARD_LEGACY_SNAPSHOT_KEY, 'dashboardConfigLegacySnapshot');
    assert.deepEqual(keys.RESERVED_DASHBOARD_APP_CONFIG_KEYS, [
      keys.DASHBOARD_LEGACY_OVERRIDE_KEY,
      keys.DASHBOARD_LEGACY_SNAPSHOT_KEY,
    ]);
  });

  it('activates only after the declared configuration write completes', async () => {
    const writes: string[] = [];
    const app = new ApplicationRuntime({ config: {}, log: { warn() {} } }, [], {
      coreBootstrap: [
        {
          name: 'configuration-write',
          run: async () => {
            await new Promise<void>(resolve => setImmediate(resolve));
            writes.push('menu');
          },
        },
      ],
    });
    try {
      await app.initialize();
      assert.deepEqual(writes, ['menu']);
      assert.equal(app.status().ready, false);
      await app.activate();
      assert.equal(app.status().ready, true);
    } finally {
      await app.stop();
    }
    assert.equal(app.status().state, 'stopped');
  });
});
