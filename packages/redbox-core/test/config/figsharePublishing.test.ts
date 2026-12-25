import assert from 'node:assert/strict';
import Ajv from 'ajv';
import type { BrandingConfigurationDefaultsConfig } from '../../src/config/brandingConfigurationDefaults.config';
import { FigsharePublishing } from '../../src/configmodels/FigsharePublishing';
import schema from '../../src/configuration/portal-domains.schema.json';
import { resolveFigsharePublishingConfig } from '../../src/services/figshare-v2/config';

type Overrides = BrandingConfigurationDefaultsConfig['figsharePublishing'];

function resolve(supplied: Overrides) {
  const original = ['sails', 'AppConfigService'].map(
    key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  );
  try {
    Object.assign(globalThis, {
      sails: { config: { environment: 'test', figshareDev: { enabled: true, mode: 'fixture' } } },
      AppConfigService: { getAppConfigurationForBrand: () => ({ figsharePublishing: supplied }) },
    });
    return resolveFigsharePublishingConfig();
  } finally {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

describe('Figshare publishing startup overrides', () => {
  const validate = new Ajv({ strict: false }).compile<Overrides>({
    definitions: schema.definitions,
    ...schema.definitions.BrandingConfigurationDefaultsConfig.properties.figsharePublishing,
  });

  it('leaves publishing inactive when omitted or disabled', () => {
    assert.equal(resolve(undefined), null);
    for (const settings of [{}, { enabled: false }, { connection: { timeoutMs: 5000 } }]) {
      assert(validate(settings));
      assert.equal(resolve(settings), null);
    }
  });

  it('merges partial settings and path bindings only in the resolved model', () => {
    const supplied = { enabled: true, connection: { timeoutMs: 5000 }, metadata: { title: { path: 'metadata.alt' } } };
    const snapshot = structuredClone(supplied);
    assert(validate(supplied));
    const resolved = resolve(supplied);
    assert(resolved);
    const defaults = new FigsharePublishing();
    assert.deepEqual(resolved.connection, { ...defaults.connection, timeoutMs: 5000 });
    assert.deepEqual(resolved.metadata.title, { ...defaults.metadata.title, path: 'metadata.alt' });
    assert.deepEqual(supplied, snapshot);
  });

  it('restores each omitted fixed setting without filling the supplied object', () => {
    const defaults = JSON.parse(JSON.stringify(new FigsharePublishing()));
    function check(value: object, path: string[]) {
      for (const [key, child] of Object.entries(value)) {
        const supplied = structuredClone(defaults);
        supplied.enabled = true;
        const parent = path.reduce((item, name) => Reflect.get(item, name), supplied);
        Reflect.deleteProperty(parent, key);
        const snapshot = structuredClone(supplied);
        const label = [...path, key].join('.');
        assert(validate(supplied), label);
        const resolved = resolve(supplied);
        if (label === 'enabled') assert.equal(resolved, null);
        else {
          assert(resolved);
          const { runtime, ...model } = resolved;
          assert.equal(runtime.mode, 'fixture');
          assert.deepEqual(JSON.parse(JSON.stringify(model)), { ...defaults, enabled: true }, label);
        }
        assert.deepEqual(supplied, snapshot, label);
        if (child && typeof child === 'object' && !Array.isArray(child)) check(child, [...path, key]);
      }
    }
    check(defaults, []);
  });

  it('accepts complete array entries and alternate bindings', () => {
    const source = { kind: 'path', path: 'metadata.code' } as const;
    const examples: Overrides[] = [
      { authors: { lookup: [{ matchBy: 'email', value: source }] } },
      { metadata: { customFields: [{ figshareField: 'custom', value: source }] } },
      { metadata: { title: { kind: 'jsonata', expression: 'title' } } },
      { metadata: { title: { kind: 'handlebars', template: '{{title}}' } } },
      {
        metadata: {
          title: { kind: 'crosswalk', source, sourceVocabularyId: 'codes', crosswalkId: 'lookup', outputs: 'label' },
        },
      },
    ];
    for (const example of examples) assert(validate(example), JSON.stringify(example));
  });

  it('rejects malformed settings, incomplete array entries and incomplete alternate bindings', () => {
    for (const input of [
      { connection: { timeoutMs: 'invalid' } },
      { metadata: { title: { kind: 'invalid' } } },
      { metadata: { title: { kind: 'crosswalk' } } },
      { metadata: { title: { kind: 'handlebars' } } },
      { metadata: { title: { kind: 'jsonata' } } },
      { metadata: { customFields: [{ figshareField: 'custom' }] } },
      { authors: { lookup: [{ matchBy: 'email' }] } },
      { authors: { lookup: [{ matchBy: 'email', value: { kind: 'path' } }] } },
    ])
      assert.equal(validate({ enabled: true, ...input }), false, JSON.stringify(input));
  });
});
