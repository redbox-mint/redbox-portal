import { strict as assert } from 'node:assert';
import { isAbsolute } from 'node:path';
import { ConfigModelRegistry } from '../src/configuration';

describe('ConfigModels', function () {
  let registry: ConfigModelRegistry;
  const extension = { modelName: 'Extension', class: class Extension {} };

  beforeEach(() => {
    registry = new ConfigModelRegistry();
  });

  it('should get existing config keys', () => {
    assert.deepEqual(registry.getConfigKeys(), [
      'generationProviderSecrets',
      'systemMessage',
      'authorizedDomainsEmails',
      'menu',
      'homePanels',
      'adminSidebar',
      'figsharePublishing',
      'oniPublishing',
      'doiPublishing',
      'siem',
      'integrationNotification',
      'raidPublishing',
      'webAnalytics',
    ]);
  });

  it('should get model info for existing key', () => {
    const info = registry.getModelInfo('systemMessage');
    assert.equal(info.modelName, 'SystemMessage');
    assert.equal(info.title, 'admin-nav-system-msg');
    assert.equal(typeof info.class, 'function');
  });

  it('should return undefined for non-existing key', () => {
    assert.equal(registry.getModelInfo('nonExistentKey'), undefined);
    assert.equal(registry.getModelInfo('toString'), undefined);
  });

  it('should expose navigation config models with schema metadata', () => {
    for (const key of ['menu', 'homePanels', 'adminSidebar'] as const) {
      const info = registry.getModelInfo(key);
      assert.ok(info.schema);
      assert.ok(typeof info.tsGlob === 'string' && isAbsolute(info.tsGlob));
      assert.ok(info.tsGlob.endsWith('src/configmodels/' + info.modelName + '.ts'));
    }
  });

  it('should register a new config model', () => {
    registry.register('custom', extension);
    assert.equal(registry.getModelInfo('custom'), extension);
    assert.equal(registry.getConfigKeys().at(-1), 'custom');
  });

  it('should register a config model with schema', () => {
    const schema = { type: 'object' };
    registry.register('custom', { ...extension, schema });
    assert.equal(registry.getModelInfo('custom')?.schema, schema);
  });

  it('should register a config model with tsGlob', () => {
    registry.register('custom', { ...extension, tsGlob: 'src/*.ts' });
    assert.equal(registry.getModelInfo('custom')?.tsGlob, 'src/*.ts');
  });

  it('should register a config model with array of tsGlobs', () => {
    const tsGlob = ['src/*.ts', 'lib/*.ts'];
    registry.register('custom', { ...extension, tsGlob });
    assert.deepEqual(registry.getModelInfo('custom')?.tsGlob, tsGlob);
  });

  it('should overwrite existing config model by default', () => {
    const keys = registry.getConfigKeys();
    registry.register('menu', extension);
    assert.equal(registry.getModelInfo('menu'), extension);
    assert.deepEqual(registry.getConfigKeys(), keys);
  });

  it('should not overwrite existing config model when preventOverride is true', () => {
    const original = registry.getModelInfo('menu');
    registry.register('menu', extension, { preventOverride: true });
    assert.equal(registry.getModelInfo('menu'), original);
  });

  it('should allow registration with preventOverride when key does not exist', () => {
    registry.register('custom', extension, { preventOverride: true });
    registry.register('custom', registry.getModelInfo('menu'), { preventOverride: true });
    assert.equal(registry.getModelInfo('custom'), extension);
  });

  it('should handle preventOverride set to false explicitly', () => {
    registry.register('custom', registry.getModelInfo('menu'));
    registry.register('custom', extension, { preventOverride: false });
    assert.equal(registry.getModelInfo('custom'), extension);
  });

  it('keeps application registries independent in both directions', () => {
    const other = new ConfigModelRegistry();
    const original = other.getModelInfo('menu');
    registry.register('custom', extension);
    registry.register('menu', extension);
    assert.equal(other.getModelInfo('menu'), original);
    assert.equal(other.getModelInfo('custom'), undefined);
    const replacement = { ...extension, modelName: 'SecondApplication' };
    other.register('menu', replacement);
    assert.equal(other.getModelInfo('menu'), replacement);
    assert.equal(registry.getModelInfo('menu'), extension);
    const fresh = new ConfigModelRegistry();
    assert.equal(fresh.getModelInfo('menu').modelName, 'MenuConfig');
    assert.equal(fresh.getModelInfo('custom'), undefined);
  });

  it('allocates nested registration metadata independently', () => {
    const existing = new ConfigModelRegistry();
    const info = registry.getModelInfo('figsharePublishing');
    assert.equal(info.sections?.length, 12);
    assert.ok(info.sections && info.secretFields);
    info.sections[0].fields.push('custom');
    info.secretFields.length = 0;
    for (const other of [existing, new ConfigModelRegistry()]) {
      const clean = other.getModelInfo('figsharePublishing');
      assert.deepEqual(clean.sections?.[0].fields, ['connection']);
      assert.deepEqual(clean.secretFields, ['connection.token']);
      assert.notEqual(clean.schema, info.schema);
      assert.equal(clean.class, info.class);
    }
    assert.deepEqual(registry.getModelInfo('generationProviderSecrets').secretFields, ['keys.*']);
    assert.equal(registry.getModelInfo('authorizedDomainsEmails').sections?.length, 2);
  });

  it('preserves localized titles and descriptions', () => {
    const titles = [
      'system-msg',
      'domains',
      'menu',
      'homepanels',
      'adminsidebar',
      'figsharepublishing',
      'onipublishing',
      'doipublishing',
      'notifications',
      'raidpublishing',
      'web-analytics',
    ];
    const keys = registry.getConfigKeys().filter(key => key !== 'generationProviderSecrets' && key !== 'siem');
    keys.forEach((key, index) => {
      const info = registry.getModelInfo(key);
      assert.equal(info?.title, 'admin-nav-' + titles[index]);
      assert.equal(info?.descriptionKey, 'admin-config-description-' + key);
    });
    assert.equal(registry.getModelInfo('siem').title, 'SIEM Configuration');
  });

  it('round trips named DOI profiles and rejects duplicates', () => {
    const adapter = registry.getModelInfo('doiPublishing').formAdapter;
    assert.ok(adapter?.toForm && adapter.fromForm);
    const model = { profiles: { first: { title: 'First' }, second: { title: 'Second' } } };
    assert.deepEqual(adapter.fromForm(adapter.toForm(model)), model);
    assert.throws(() => adapter.fromForm?.({ profiles: [{ name: 'same' }, { name: 'same' }] }), /Duplicate DOI/);
  });

  it('omits absent optional SIEM credentials from normalized destinations', () => {
    const fromForm = registry.getModelInfo('siem').formAdapter?.fromForm;
    assert.ok(fromForm);
    const destination = {
      id: 'offline',
      name: 'Offline',
      adapterType: 'otel-otlp-logs',
      endpointUrl: 'https://example.invalid',
    };
    const normalized = fromForm({ destinations: [destination] });
    assert.ok(normalized && typeof normalized === 'object' && 'destinations' in normalized);
    assert.ok(Array.isArray(normalized.destinations));
    assert.equal(normalized.destinations.length, 1);
    for (const key of ['token', 'username', 'password']) {
      assert.equal(Object.hasOwn(normalized.destinations[0], key), false);
    }
  });
});
