import assert from 'node:assert/strict';
import { AppConfigs, APP_CONFIG_SECRET_MASK } from '../../src/configuration/AppConfigs.js';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry.js';
import { loadPortalConfiguration } from '../../src/configuration/portal.js';
import type {
  AppConfiguration,
  ConfigurationRepositories,
} from '../../src/persistence/configuration/ConfigurationRepositories.js';
import { configurationFixtures } from '../helpers/serviceRepositories.js';
import { createDomainFixture } from './testHelper.js';
import { BrandingModel } from '../../src/model/storage/BrandingModel.js';

describe('Generation configuration', () => {
  it('installs the matching execution and maintenance jobs only when enabled', async () => {
    const env = { REDBOX_SESSION_SECRET: 'fixture-configuration-secret-at-least-32-characters' };
    const defaults = await loadPortalConfiguration({ env });
    const queue = defaults.generation.queue;
    assert.equal(defaults.agendaQueue.jobs[queue.executeJobName], undefined);
    assert.equal(defaults.agendaQueue.jobs[queue.cleanupJobName], undefined);
    const enabled = await loadPortalConfiguration({
      env: {
        ...env,
        REDBOX_GENERATION_ENABLED: 'true',
        REDBOX_GENERATION_ADAPTERS: 'fake',
        REDBOX_GENERATION_QUEUE_CONCURRENCY: '3',
        REDBOX_GENERATION_DOCUMENTS_MAX_FILES: '2',
        REDBOX_GENERATION_ARTIFACTS_ENCRYPTION_KEY_REF: 'env:TEST_KEY',
      },
    });
    assert.deepEqual(enabled.generation.adapters, ['fake']);
    assert.equal(enabled.generation.documents.maxFiles, 2);
    assert.equal(enabled.agendaQueue.jobs[queue.executeJobName].options?.concurrency, 3);
    assert.equal(enabled.agendaQueue.jobs[queue.cleanupJobName].schedule?.method, 'every');
  });
  it('resolves current provider credentials across processes and masks them outside AI administration', async () => {
    const repository: ConfigurationRepositories = configurationFixtures();
    const rows: AppConfiguration[] = [];
    repository.appConfigs.listForBrand = async (branding, key) =>
      rows.filter(row => row.branding === branding && (!key || row.configKey === key));
    repository.appConfigs.createConfiguration = async row => {
      const saved = { id: 'id', branding: row.branding!, configKey: row.configKey!, configData: row.configData };
      rows.push(saved);
      return saved;
    };
    repository.appConfigs.replaceForBrandAndKey = async (branding, key, configData) => {
      const row = rows.find(item => item.branding === branding && item.configKey === key)!;
      row.configData = configData;
      return row;
    };
    const brand = Object.assign(new BrandingModel(), { id: 'brand', name: 'default' });
    const input = {
      repository,
      models: new ConfigModelRegistry(),
      config: {},
      log: createDomainFixture().log,
      availableBrands: () => ['default'],
      getBrand: () => brand,
    };
    const editor = new AppConfigs(input),
      worker = new AppConfigs(input);
    const key = 'generationProviderSecrets';
    try {
      await Promise.all([
        editor.setGenerationProviderKey(brand.id, 'demo', 'fixture-one'),
        editor.setGenerationProviderKey(brand.id, 'second', 'fixture-two'),
      ]);
      assert.equal(await worker.getGenerationProviderKey(brand.id, 'demo'), 'fixture-one');
      assert.equal(await worker.getGenerationProviderKey('other', 'demo'), '');
      assert.deepEqual(await editor.getAppConfigByBrandAndKey(brand.id, key), {
        keys: { demo: APP_CONFIG_SECRET_MASK, second: APP_CONFIG_SECRET_MASK },
      });
      assert(!Object.hasOwn(await editor.loadAppConfigurationModel(brand.id), key));
      await assert.rejects(editor.createOrUpdateConfig(brand, key, {}), { status: 403 });
      await assert.rejects(editor.resetConfig(brand, key), { status: 403 });
      await assert.rejects(editor.resetConfigOverride(brand, key), { status: 403 });
      await editor.setGenerationProviderKey(brand.id, 'demo', '');
      assert.equal(await worker.getGenerationProviderKey(brand.id, 'demo'), '');
      assert.equal(await worker.getGenerationProviderKey(brand.id, 'second'), 'fixture-two');
    } finally {
      await editor.close();
      await worker.close();
    }
  });
});
