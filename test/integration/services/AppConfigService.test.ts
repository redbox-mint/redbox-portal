import { fixtureBuild } from '../../helpers/fixtureBuild';
const { portalFixture: fixture } = require('../../helpers/portalFixture.cjs');
import { fixtureRows, fixtureRemove } from '../../helpers/persistenceFixtures';
const { APP_CONFIG_SECRET_MASK } = fixtureBuild(
  'redbox-core',
  'services/AppConfigService'
) as typeof import('../../../packages/redbox-core/dist/services/AppConfigService');

describe('appConfigService', function () {
  let appConfigService;
  let originalBrandingAppConfigMap;
  let testStartTime;

  beforeEach(() => {
    appConfigService = fixture.services.AppConfigService;
    // Save original state
    originalBrandingAppConfigMap = appConfigService.brandingAppConfigMap;
    // Generate unique suffix for test models to avoid conflicts
    testStartTime = Date.now();
  });

  afterEach(() => {
    // Restore original state to prevent test interference
    if (originalBrandingAppConfigMap !== undefined) {
      appConfigService.brandingAppConfigMap = originalBrandingAppConfigMap;
    }
  });

  it('round-trips AWS references through Mongo insert and update while backend values and admin masks stay consistent', async () => {
    const { createRequire } = require('node:module');
    const coreRequire = createRequire(require.resolve('@researchdatabox/redbox-core'));
    const { SecretsManagerClient, CreateSecretCommand, GetSecretValueCommand } = coreRequire(
      '@aws-sdk/client-secrets-manager'
    );
    const sinon = require('sinon');
    const arn = 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:integration';
    const reference = { $appConfigSecret: { provider: 'aws-secrets-manager', arn } };
    const originalSecretsConfig = fixture.config.appConfigSecrets;
    const brand = fixture.services.BrandingService.getBrand('default');
    const key = `appConfigSecretRegression${testStartTime}`;
    appConfigService.registerConfigModel({
      key,
      modelName: key,
      class: class {},
      schema: {},
      secretFields: ['sites.*.ingestion.adminToken'],
    });
    fixture.config.appConfigSecrets = {
      provider: 'aws-secrets-manager',
      region: 'ap-southeast-2',
      namePrefix: 'integration/appconfig',
    };
    const send = sinon.stub(SecretsManagerClient.prototype, 'send').callsFake(async command => {
      if (command instanceof CreateSecretCommand) return { ARN: arn };
      if (command instanceof GetSecretValueCommand) return { SecretString: 'integration-token' };
      throw new Error('Unexpected command');
    });
    try {
      const data = {
        sites: { 'site.one[2]': { ingestion: { adminToken: 'integration-token', endpoint: 'unchanged' } } },
      };
      const created = await appConfigService.createConfig('default', key, data);
      expect(created.sites['site.one[2]'].ingestion.adminToken).to.equal(APP_CONFIG_SECRET_MASK);
      let rows = await fixtureRows('AppConfig', { branding: brand.id, configKey: key });
      expect(rows[0].configData.sites['site.one[2]'].ingestion.adminToken).to.deep.equal(reference);
      send.resetHistory();
      await appConfigService.createOrUpdateConfig(brand, key, data);
      rows = await fixtureRows('AppConfig', { branding: brand.id, configKey: key });
      expect(rows).to.have.length(1);
      expect(rows[0].configData.sites['site.one[2]'].ingestion.adminToken).to.deep.equal(reference);
      expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
      const loaded = await appConfigService.loadAppConfigurationModel(brand.id);
      expect(loaded[key].sites['site.one[2]'].ingestion.adminToken).to.equal('integration-token');
      const masked = await appConfigService.getAppConfigByBrandAndKey(brand.id, key);
      await appConfigService.createOrUpdateConfig(brand, key, masked);
      expect(appConfigService.getAppConfigurationForBrand('default')[key].sites['site.one[2]'].ingestion).to.deep.equal(
        { adminToken: 'integration-token', endpoint: 'unchanged' }
      );
    } finally {
      send.restore();
      fixture.config.appConfigSecrets = originalSecretsConfig;
      await fixtureRemove('AppConfig', { branding: brand.id, configKey: key });
    }
  });

  it('should get the app configuration for a brand', () => {
    const brandName = 'default';
    const appConfig = appConfigService.getAppConfigurationForBrand(brandName);
    expect(appConfig.systemMessage).to.not.be.null;
  });

  it('should get the app configuration by brand and key from database', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configKey = 'systemMessage';
    const configData = await appConfigService.getAppConfigByBrandAndKey(branding.id, configKey);
    expect(configData.message ?? '').to.eq('');
  });

  it('should create or update a configuration', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configKey = 'systemMessage';
    const message = 'test message';
    const enabled = true;

    let configData: any = {};
    configData.message = message;
    configData.enabled = enabled;
    fixture.log.error('branding:');
    fixture.log.error(branding);
    const updatedConfigData = await appConfigService.createOrUpdateConfig(branding, configKey, configData);
    const updatedConfig = appConfigService.getAppConfigurationForBrand(brandName);

    expect(updatedConfig[configKey].message).to.eq(message);
    expect(updatedConfig[configKey].enabled).to.eq(enabled);
  });

  it('should get all configurations for a brand from the database', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configurations = await appConfigService.getAllConfigurationForBrand(branding.id);
    expect(configurations).to.not.be.null;
    expect(configurations.length).to.be.greaterThan(0);
  });

  it('should get the app configuration by brand and key from database', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configKey = 'systemMessage';
    const configData = await appConfigService.getAppConfigByBrandAndKey(branding.id, configKey);
    expect(configData.message).to.eq('test message');
  });

  it('should throw an error when key does not exist', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configKey = 'fakeConfigKey';
    try {
      const configData = await appConfigService.getAppConfigByBrandAndKey(branding.id, configKey);
      expect.fail('Should have thrown error');
    } catch (err) {
      expect(err).to.be.an('error');
    }
  });

  it('should create a configuration', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configKey = 'exampleConfigKey';
    const configData = { example: 'data' };
    const createdConfigData = await appConfigService.createConfig(brandName, configKey, configData);

    expect(createdConfigData.example).to.eq(configData.example);
    const updatedConfig = appConfigService.getAppConfigurationForBrand(brandName);
    expect(updatedConfig[configKey].example).to.eq(configData.example);
  });

  it('should get the app config form', async () => {
    const branding = fixture.services.BrandingService.getBrand('default');
    const configForm = 'systemMessage';
    const appConfigForm = await appConfigService.getAppConfigForm(branding, configForm);
    expect(appConfigForm).to.not.be.null;
    expect(appConfigForm.schema).to.not.be.null;
    expect(appConfigForm.fieldOrder).to.deep.equal(['enabled', 'title', 'message', 'dismissalDurationHours', 'style']);
    expect(appConfigForm.schema.properties.style).to.deep.include({
      type: 'string',
      enum: ['info', 'warning', 'critical'],
      default: 'info',
    });
  });

  it('should get the authorized domains and emails app config form', async () => {
    const branding = fixture.services.BrandingService.getBrand('default');
    const configForm = 'authorizedDomainsEmails';
    const appConfigForm = await appConfigService.getAppConfigForm(branding, configForm);
    expect(appConfigForm).to.not.be.null;
    expect(appConfigForm.schema).to.not.be.null;
    expect(appConfigForm.fieldOrder).to.deep.equal(['enabled', 'domainsAaf', 'emailsAaf', 'domainsOidc', 'emailsOidc']);
  });

  it('should register a new config model with schema', () => {
    const mockClass = class TestModel {
      [key: string]: any;
      constructor() {
        this.testProperty = 'default';
      }
      static getFieldOrder() {
        return ['testProperty'];
      }
    };

    const mockSchema = {
      type: 'object',
      properties: {
        testProperty: { type: 'string' },
      },
    };

    const configInfo = {
      key: 'testConfig',
      modelName: 'TestModel',
      class: mockClass,
      schema: mockSchema,
    };

    appConfigService.registerConfigModel(configInfo);

    // A repeated registration of the same model is allowed.
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();
  });

  it('rejects registrations that use tsGlob', () => {
    for (const tsGlob of ['src/model.ts', ['src/model.ts']]) {
      const configInfo = { key: 'legacy', modelName: 'LegacyModel', class: class {}, tsGlob };
      expect(() => appConfigService.registerConfigModel(configInfo)).to.throw(
        /"legacy".*tsGlob.*register it as schema/
      );
    }
  });

  it('should handle config model registration with class instantiation error', () => {
    // Test the error handling by mocking the instantiation process
    const originalWarn = fixture.log.warn;
    let warnMessage = '';
    fixture.log.warn = msg => {
      warnMessage = msg;
    };

    // Create a class that works normally
    const mockClass = class TestModelErrorHandling {
      [key: string]: any;
      constructor() {
        this.safeProperty = 'safe value';
      }
      static getFieldOrder() {
        return ['safeProperty'];
      }
    };

    // Ensure brandingAppConfigMap exists
    if (!appConfigService.brandingAppConfigMap) {
      appConfigService.brandingAppConfigMap = {};
    }
    appConfigService.brandingAppConfigMap['testBrandSafe'] = {};

    const configInfo = {
      key: 'testSafeConfig',
      modelName: 'TestModelErrorHandling',
      class: mockClass,
      schema: {},
    };

    // Should work without throwing an error
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();

    // Restore original warn function
    fixture.log.warn = originalWarn;
  });

  it('should not override existing branding config when registering new model', () => {
    const mockClass = class TestModelNonOverride {
      [key: string]: any;
      constructor() {
        this.nonOverrideProperty = 'new default';
      }
      static getFieldOrder() {
        return ['nonOverrideProperty'];
      }
    };

    // Set up existing config
    if (!appConfigService.brandingAppConfigMap) {
      appConfigService.brandingAppConfigMap = {};
    }
    appConfigService.brandingAppConfigMap['testBrand'] = {
      testNonOverrideConfig: { nonOverrideProperty: 'existing value' },
    };

    const configInfo = {
      key: 'testNonOverrideConfig',
      modelName: 'TestModelNonOverride',
      class: mockClass,
      schema: {},
    };

    appConfigService.registerConfigModel(configInfo);

    // Should not override existing value
    expect(appConfigService.brandingAppConfigMap['testBrand']['testNonOverrideConfig'].nonOverrideProperty).to.equal(
      'existing value'
    );
  });

  it('should handle getAppConfigForm with prebuilt schema', async () => {
    const mockClass = class TestFormModelWithSchema {
      [key: string]: any;
      constructor() {
        this.formProperty = 'default';
      }
      static getFieldOrder() {
        return ['formProperty'];
      }
    };

    const formSchema = {
      type: 'object',
      properties: {
        formProperty: { type: 'string' },
      },
    };

    // Register model with schema
    appConfigService.registerConfigModel({
      key: 'testFormWithSchema',
      modelName: 'TestFormModelWithSchema',
      class: mockClass,
      schema: formSchema,
    });

    const branding = fixture.services.BrandingService.getBrand('default');
    const appConfigForm = await appConfigService.getAppConfigForm(branding, 'testFormWithSchema');

    expect(appConfigForm).to.not.be.null;
    expect(appConfigForm.schema).to.deep.equal(formSchema);
    expect(appConfigForm.model).to.be.instanceOf(mockClass);
    expect(appConfigForm.fieldOrder).to.deep.equal(['formProperty']);
  });

  it('should handle registerConfigModel when brandingAppConfigMap is null', () => {
    const originalMap = appConfigService.brandingAppConfigMap;
    appConfigService.brandingAppConfigMap = null;

    const mockClass = class TestModelNullMap {
      [key: string]: any;
      constructor() {
        this.nullMapProperty = 'default';
      }
      static getFieldOrder() {
        return ['nullMapProperty'];
      }
    };

    const configInfo = {
      key: 'testNullMap',
      modelName: 'TestModelNullMap',
      class: mockClass,
      schema: {},
    };

    // Should not throw an error when brandingAppConfigMap is null
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();

    // Restore original map
    appConfigService.brandingAppConfigMap = originalMap;
  });

  it('should preserve masked secret fields when updating figsharePublishing config', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configKey = 'figsharePublishing';

    await appConfigService.createOrUpdateConfig(branding, configKey, {
      enabled: true,
      connection: {
        baseUrl: 'https://api.figshare.com',
        frontEndUrl: 'https://figshare.com',
        token: 'top-secret',
        timeoutMs: 1000,
        operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] },
      },
    });

    const updated = await appConfigService.createOrUpdateConfig(branding, configKey, {
      enabled: true,
      connection: {
        baseUrl: 'https://api.figshare.com',
        frontEndUrl: 'https://figshare.com',
        token: APP_CONFIG_SECRET_MASK,
        timeoutMs: 1000,
        operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] },
      },
    });

    expect(updated.connection.token).to.equal(APP_CONFIG_SECRET_MASK);
    const maskedUpdatedAgain = await appConfigService.createOrUpdateConfig(branding, configKey, {
      enabled: true,
      connection: {
        baseUrl: 'https://api.figshare.com',
        frontEndUrl: 'https://figshare.com',
        token: APP_CONFIG_SECRET_MASK,
        timeoutMs: 1000,
        operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] },
      },
    });

    expect(maskedUpdatedAgain.connection.token).to.equal(APP_CONFIG_SECRET_MASK);
    const loaded = appConfigService.getAppConfigurationForBrand(brandName);
    expect(loaded.figsharePublishing.connection.token).to.equal('top-secret');
  });

  it('should leave empty secret fields visible as empty', async () => {
    const brandName = 'default';
    const branding = fixture.services.BrandingService.getBrand(brandName);
    const configKey = 'figsharePublishing';

    const updated = await appConfigService.createOrUpdateConfig(branding, configKey, {
      enabled: true,
      connection: {
        baseUrl: 'https://api.figshare.com',
        frontEndUrl: 'https://figshare.com',
        token: '',
        timeoutMs: 1000,
        operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] },
      },
    });

    expect(updated.connection.token).to.equal('');
  });
});
