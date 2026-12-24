import assert from 'node:assert/strict';
import { getBrandingPositiveInt } from '../../src/config/branding.config';
import { createDefaultBinding, resolveDoiConnectionPassword } from '../../src/configmodels/DoiPublishing';

describe('Injected reference configuration', () => {
  it('validates safe integers even when configuration or logging throws', () => {
    let warnings = 0;
    const log = { warn() { warnings++; throw new Error('unavailable'); } };
    const read = (config: object) => getBrandingPositiveInt(config, log, 'historyMaxVersions', 12);
    assert.equal(read({ historyMaxVersions: 7 }), 7);
    assert.equal(warnings, 0);
    for (const value of [0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, '1', undefined]) {
      assert.equal(read({ historyMaxVersions: value }), 12);
    }
    assert.equal(read({}), 12);
    assert.equal(read({ get historyMaxVersions() { throw new Error('unreadable'); } }), 12);
    assert.equal(warnings, 10);
  });

  it('falls back when host configuration and warning access both fail', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    try {
      Object.defineProperty(globalThis, 'sails', {
        configurable: true,
        value: {
          get config() { throw new Error('configuration unavailable'); },
          get log() { throw new Error('logger unavailable'); },
        },
      });
      assert.equal(getBrandingPositiveInt('historyMaxVersions', 12), 12);
    } finally {
      if (original) Object.defineProperty(globalThis, 'sails', original);
      else Reflect.deleteProperty(globalThis, 'sails');
    }
  });

  it('uses injected DOI environment values and ordered fallbacks', () => {
    const env = { REFERENCE_INPUT: '  synthetic  ' };
    assert.equal(resolveDoiConnectionPassword('$REFERENCE_INPUT', { env }), 'synthetic');
    assert.equal(resolveDoiConnectionPassword('', { env, fallbackEnvVarNames: ['MISSING', 'REFERENCE_INPUT'] }), 'synthetic');
    assert.throws(() => resolveDoiConnectionPassword('$REFERENCE_INPUT', { env: {} }));
  });

  it('omits undefined DOI defaults and retains explicit falsy defaults', () => {
    assert.deepEqual(createDefaultBinding('title'), { kind: 'path', path: 'title' });
    for (const defaultValue of [false, 0, '', null]) {
      assert.deepEqual(createDefaultBinding('title', defaultValue), { kind: 'path', path: 'title', defaultValue });
    }
  });
});
