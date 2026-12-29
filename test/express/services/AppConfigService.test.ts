import { expect } from 'chai';
const { current, service } = require('../../helpers/portalFixture.cjs');
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('Fixture cleanup failures: ' + failures);
}
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
const identity = () => getIdentityRepositories(current().owner);
const collection = (name: string) => name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'IntegrationAudit';
  const client = storage ? await prismaDatabase(current().owner, 'redboxStorage') : await prismaDatabase(current().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return identity().list(collection(name) as any, where, { populate: [options.populate] });
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User' || name === 'Role') {
      await release(
        async () => identity().replaceMemberships(collection(name), row.id, []),
        async () => name === 'User' && row.username && fixtureRemove('UserAudit', { 'user.username': row.username }),
        remove);
    } else await remove();
  }));
  return rows;
}
const { mongoDatabase } = require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { configurationId } = require('@researchdatabox/redbox-core/dist/persistence/configuration/physical.js');
async function appRows() {
  return (await mongoDatabase(current().owner, 'mongodb')).collection('appconfig');
}
import { cloneDeep } from 'lodash';
const { APP_CONFIG_SECRET_MASK, AppConfigs } = require('@researchdatabox/redbox-core/configuration');

describe('appConfigService', function () {
  let appConfigService;
  let originalBrandingAppConfigMap;
  let testStartTime;
  let ConfigModels;

  this.timeout(60000);
  let dbRows: any[], records: any, scope: any;
  before(async () => {
    records = await appRows();
    scope = { branding: configurationId(service('BrandingService').getBrand('default').id),
      configKey: { $in: ['systemMessage', 'exampleConfigKey', 'figsharePublishing'] } };
    dbRows = await records.find(scope).toArray();
  });
  after(async () => {
    if (dbRows) {
      await records.deleteMany(scope);
      if (dbRows.length) await records.insertMany(dbRows);
      await service('AppConfigService').bootstrap();
    }
  });
  beforeEach(async () => {
    const bound = service('AppConfigService');
    appConfigService = new AppConfigs({ ...bound.input, models: cloneDeep(bound.input.models),
      config: cloneDeep(bound.input.config), log: Object.create(bound.input.log) });
    await appConfigService.initialize();
    ConfigModels = appConfigService.input.models;
    // Save original state
    originalBrandingAppConfigMap = appConfigService.brandingAppConfigMap;
    // Generate unique suffix for test models to avoid conflicts
    testStartTime = Date.now();

    // Cleanup Polluted Keys from previous runs (Fix for split-brain ConfigModels)
    // We register safe dummies with schemas to prevent initAllConfigFormSchemas from crashing
    // when accessing these keys on the internal ConfigModels instance.
    const polluters = [
      'testConfigWithGlob',
      'testConfigWithMultipleGlobs',
      'testSafeConfig',
      'testNonOverrideConfig',
      'testFilterGlobs',
      'testNullMap',
      'testSingleGlob',
    ];
    const safeSchema = { type: 'object', properties: {} };
    class SafeDummy {
      [key: string]: any;
      static getFieldOrder() {
        return [];
      }
    }

    polluters.forEach(key => {
      appConfigService.registerConfigModel({
        key,
        modelName: 'SafeDummy' + key,
        class: SafeDummy,
        schema: safeSchema,
      });
    });

    // Clear extraTsGlobs to prevent TJS from looking for non-existent globs
    if (appConfigService.extraTsGlobs) {
      appConfigService.extraTsGlobs.clear();
    }
  });

  afterEach(async () => {
    // Restore original state to prevent test interference
    if (originalBrandingAppConfigMap !== undefined) {
      appConfigService.brandingAppConfigMap = originalBrandingAppConfigMap;
    }
    await appConfigService?.close();
  });

  it('round-trips AWS references through Mongo insert and update while backend values and admin masks stay consistent', async () => {
    const { createRequire } = require('node:module');
    const coreRequire = createRequire(require.resolve('@researchdatabox/redbox-core/package.json'));
    const { SecretsManagerClient, CreateSecretCommand, GetSecretValueCommand } = coreRequire('@aws-sdk/client-secrets-manager');
    const sinon = require('sinon');
    const arn = 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:integration';
    const reference = { $appConfigSecret: { provider: 'aws-secrets-manager', arn } };
    const originalSecretsConfig = appConfigService.input.config.appConfigSecrets;
    const brand = service('BrandingService').getBrand('default');
    const key = `appConfigSecretRegression${testStartTime}`;
    appConfigService.registerConfigModel({ key, modelName: key, class: class {}, schema: {}, secretFields: ['sites.*.ingestion.adminToken'] });
    appConfigService.input.config.appConfigSecrets = { provider: 'aws-secrets-manager', region: 'ap-southeast-2', namePrefix: 'integration/appconfig' };
    const send = sinon.stub(SecretsManagerClient.prototype, 'send').callsFake(async command => {
      if (command instanceof CreateSecretCommand) return { ARN: arn };
      if (command instanceof GetSecretValueCommand) return { SecretString: 'integration-token' };
      throw new Error('Unexpected command');
    });
    try {
      const data = { sites: { 'site.one[2]': { ingestion: { adminToken: 'integration-token', endpoint: 'unchanged' } } } };
      const created = await appConfigService.createConfig('default', key, data);
      expect(created.sites['site.one[2]'].ingestion.adminToken).to.equal(APP_CONFIG_SECRET_MASK);
      let rows = await fixtureRows("AppConfig", { branding: brand.id, configKey: key });
      expect(rows[0].configData.sites['site.one[2]'].ingestion.adminToken).to.deep.equal(reference);
      send.resetHistory();
      await appConfigService.createOrUpdateConfig(brand, key, data);
      rows = await fixtureRows("AppConfig", { branding: brand.id, configKey: key });
      expect(rows).to.have.length(1);
      expect(rows[0].configData.sites['site.one[2]'].ingestion.adminToken).to.deep.equal(reference);
      expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
      const loaded = await appConfigService.loadAppConfigurationModel(brand.id);
      expect(loaded[key].sites['site.one[2]'].ingestion.adminToken).to.equal('integration-token');
      const masked = await appConfigService.getAppConfigByBrandAndKey(brand.id, key);
      await appConfigService.createOrUpdateConfig(brand, key, masked);
      expect(appConfigService.getAppConfigurationForBrand('default')[key].sites['site.one[2]'].ingestion)
        .to.deep.equal({ adminToken: 'integration-token', endpoint: 'unchanged' });
    } finally {
      send.restore();
      appConfigService.input.config.appConfigSecrets = originalSecretsConfig;
      await fixtureRemove("AppConfig", { branding: brand.id, configKey: key });
    }
  });

  it('should get the app configuration for a brand', () => {
    const brandName = 'default';
    const appConfig = appConfigService.getAppConfigurationForBrand(brandName);
    expect(appConfig.systemMessage).to.not.be.null;
  });

  it('should get the app configuration by brand and key from database', async () => {
    const brandName = 'default';
    const branding = service('BrandingService').getBrand(brandName);
    const configKey = 'systemMessage';
    const configData = await appConfigService.getAppConfigByBrandAndKey(branding.id, configKey);
    expect(configData.message ?? '').to.eq('');
  });

  it('should create or update a configuration', async () => {
    const brandName = 'default';
    const branding = service('BrandingService').getBrand(brandName);
    const configKey = 'systemMessage';
    const message = 'test message';
    const enabled = true;

    let configData: any = {};
    configData.message = message;
    configData.enabled = enabled;
    current().log.error('branding:');
    current().log.error(branding);
    const updatedConfigData = await appConfigService.createOrUpdateConfig(branding, configKey, configData);
    const updatedConfig = appConfigService.getAppConfigurationForBrand(brandName);

    expect(updatedConfig[configKey].message).to.eq(message);
    expect(updatedConfig[configKey].enabled).to.eq(enabled);
  });

  it('should get all configurations for a brand from the database', async () => {
    const brandName = 'default';
    const branding = service('BrandingService').getBrand(brandName);
    const configurations = await appConfigService.getAllConfigurationForBrand(branding.id);
    expect(configurations).to.not.be.null;
    expect(configurations.length).to.be.greaterThan(0);
  });

  it('should get the app configuration by brand and key from database', async () => {
    const brandName = 'default';
    const branding = service('BrandingService').getBrand(brandName);
    const configKey = 'systemMessage';
    const configData = await appConfigService.getAppConfigByBrandAndKey(branding.id, configKey);
    expect(configData.message).to.eq('test message');
  });

  it('should throw an error when key does not exist', async () => {
    const brandName = 'default';
    const branding = service('BrandingService').getBrand(brandName);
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
    const branding = service('BrandingService').getBrand(brandName);
    const configKey = 'exampleConfigKey';
    const configData = { example: 'data' };
    const createdConfigData = await appConfigService.createConfig(brandName, configKey, configData);

    expect(createdConfigData.example).to.eq(configData.example);
    const updatedConfig = appConfigService.getAppConfigurationForBrand(brandName);
    expect(updatedConfig[configKey].example).to.eq(configData.example);
  });

  it('should get the app config form', async () => {
    const branding = service('BrandingService').getBrand('default');
    const configForm = 'systemMessage';
    const appConfigForm = await appConfigService.getAppConfigForm(branding, configForm);
    expect(appConfigForm).to.not.be.null;
    expect(appConfigForm.schema).to.not.be.null;
    expect(appConfigForm.fieldOrder).to.deep.equal(['enabled', 'title', 'message', 'dismissalDurationHours', 'style']);
    // Exercise the historical schema through the same production form builder.
    const historicalSchema = {
    type: 'object',
    title: 'System Messages',
    properties: {
        enabled: {
            type: 'boolean',
            title: 'Enabled',
            default: false
        },
        title: {
            type: 'string',
            title: 'Message Title',
            default: ''
        },
        message: {
            type: 'string',
            title: 'Message Body',
            default: '',
            widget: {
                formlyConfig: {
                    type: 'textarea'
                }
            }
        },
        dismissalDurationHours: {
            type: 'number',
            title: 'Dismissal Duration (hours)',
            default: 8
        }
    },
    required: ['enabled', 'title', 'message', 'dismissalDurationHours']
};
    const original = ConfigModels.getModelInfo(configForm);
    appConfigService.registerConfigModel({ ...original, key: configForm, modelName: 'HistoricalSystemMessage', schema: historicalSchema });
    const historicalForm = await appConfigService.getAppConfigForm(branding, configForm);
    expect(historicalForm.fieldOrder).to.deep.equal(['enabled', 'title', 'message', 'dismissalDurationHours']);
  });

  it('should get the authorized domains and emails app config form', async () => {
    const branding = service('BrandingService').getBrand('default');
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

    // Verify the schema is cached by checking if the method doesn't throw
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();
  });

  it('should register a new config model with tsGlob', () => {
    const mockClass = class TestModelWithGlob {
      [key: string]: any;
      constructor() {
        this.testGlobProperty = 'default';
      }
      static getFieldOrder() {
        return ['testGlobProperty'];
      }
    };

    const configInfo = {
      key: 'testConfigWithGlob',
      modelName: 'TestModelWithGlob',
      class: mockClass,
      tsGlob: '/some/test/path/*.ts',
    };

    // Should not throw an error when registering with tsGlob
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();
  });

  it('should register a new config model with array of tsGlobs', () => {
    const mockClass = class TestModelWithMultipleGlobs {
      [key: string]: any;
      constructor() {
        this.testMultiProperty = 'default';
      }
      static getFieldOrder() {
        return ['testMultiProperty'];
      }
    };

    const configInfo = {
      key: 'testConfigWithMultipleGlobs',
      modelName: 'TestModelWithMultipleGlobs',
      class: mockClass,
      tsGlob: ['/path/one/*.ts', '/path/two/*.ts'],
    };

    appConfigService.registerConfigModel(configInfo);

    // Should not throw an error when registering with array of globs
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();
  });

  it('should handle config model registration with class instantiation error', () => {
    // Test the error handling by mocking the instantiation process
    const originalWarn = appConfigService.input.log.warn;
    let warnMessage = '';
    appConfigService.input.log.warn = msg => {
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
    };

    // Should work without throwing an error
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();

    // Restore original warn function
    appConfigService.input.log.warn = originalWarn;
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
    };

    appConfigService.registerConfigModel(configInfo);

    // Should not override existing value
    expect(appConfigService.brandingAppConfigMap['testBrand']['testNonOverrideConfig'].nonOverrideProperty).to.equal(
      'existing value'
    );
  });

  it('should filter out falsy tsGlob values', () => {
    const mockClass = class TestModelFilterGlobs {
      [key: string]: any;
      constructor() {
        this.filterProperty = 'default';
      }
    };

    const configInfo = {
      key: 'testFilterGlobs',
      modelName: 'TestModelFilterGlobs',
      class: mockClass,
      tsGlob: ['/valid/path/*.ts', null, '', '/another/valid/path/*.ts'],
    };

    // Should not throw an error when registering with mixed valid/falsy globs
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();
  });

  it('should handle initAllConfigFormSchemas with prebuilt schemas', async () => {
    // Create a mock to avoid processing models from other tests
    const originalGetConfigKeys = ConfigModels.getConfigKeys;
    const originalGetModelInfo = ConfigModels.getModelInfo;

    const mockClass = class TestModelWithPrebuiltSchema {
      [key: string]: any;
      constructor() {
        this.prebuiltProperty = 'default';
      }
      static getFieldOrder() {
        return ['prebuiltProperty'];
      }
    };

    const prebuiltSchema = {
      type: 'object',
      properties: {
        prebuiltProperty: { type: 'string' },
      },
    };

    const testModelInfo = {
      modelName: 'TestModelWithPrebuiltSchemaOnly',
      class: mockClass,
      schema: prebuiltSchema,
    };

    // Mock ConfigModels to only return our test model
    ConfigModels.getConfigKeys = () => ['testPrebuiltSchemaOnly'];
    ConfigModels.getModelInfo = key => {
      if (key === 'testPrebuiltSchemaOnly') {
        return testModelInfo;
      }
      return undefined;
    };

    // Call initAllConfigFormSchemas - this should not fail with prebuilt schemas
    try {
      await appConfigService.initAllConfigFormSchemas();
      // If we get here, the method completed successfully
      expect(true).to.be.true;
    } catch (error) {
      // Should not throw an error
      expect.fail(`initAllConfigFormSchemas should not throw: ${error.message}`);
    } finally {
      // Restore original methods
      ConfigModels.getConfigKeys = originalGetConfigKeys;
      ConfigModels.getModelInfo = originalGetModelInfo;
    }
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

    const branding = service('BrandingService').getBrand('default');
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
    };

    // Should not throw an error when brandingAppConfigMap is null
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();
    expect(ConfigModels.getModelInfo(configInfo.key).class).to.equal(mockClass);
    expect(appConfigService.brandingAppConfigMap).to.equal(null);

    // Restore original map
    appConfigService.brandingAppConfigMap = originalMap;
  });

  it('should handle single tsGlob string', () => {
    const mockClass = class TestModelSingleGlob {
      [key: string]: any;
      constructor() {
        this.singleGlobProperty = 'default';
      }
      static getFieldOrder() {
        return ['singleGlobProperty'];
      }
    };

    const configInfo = {
      key: 'testSingleGlob',
      modelName: 'TestModelSingleGlob',
      class: mockClass,
      tsGlob: '/single/path/*.ts',
    };

    appConfigService.registerConfigModel(configInfo);

    // Should not throw an error when registering with single glob
    expect(() => appConfigService.registerConfigModel(configInfo)).to.not.throw();
  });

  it('should preserve masked secret fields when updating figsharePublishing config', async () => {
    const brandName = 'default';
    const branding = service('BrandingService').getBrand(brandName);
    const configKey = 'figsharePublishing';

    await appConfigService.createOrUpdateConfig(branding, configKey, {
      enabled: true,
      connection: {
        baseUrl: 'https://api.figshare.com',
        frontEndUrl: 'https://figshare.com',
        token: 'top-secret',
        timeoutMs: 1000,
        operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] }
      }
    });

    const updated = await appConfigService.createOrUpdateConfig(branding, configKey, {
      enabled: true,
      connection: {
        baseUrl: 'https://api.figshare.com',
        frontEndUrl: 'https://figshare.com',
        token: APP_CONFIG_SECRET_MASK,
        timeoutMs: 1000,
        operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] }
      }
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
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] }
      }
    });

    expect(maskedUpdatedAgain.connection.token).to.equal(APP_CONFIG_SECRET_MASK);
    const loaded = appConfigService.getAppConfigurationForBrand(brandName);
    expect(loaded.figsharePublishing.connection.token).to.equal('top-secret');
  });

  it('should leave empty secret fields visible as empty', async () => {
    const brandName = 'default';
    const branding = service('BrandingService').getBrand(brandName);
    const configKey = 'figsharePublishing';

    const updated = await appConfigService.createOrUpdateConfig(branding, configKey, {
      enabled: true,
      connection: {
        baseUrl: 'https://api.figshare.com',
        frontEndUrl: 'https://figshare.com',
        token: '',
        timeoutMs: 1000,
        operationTimeouts: { metadataMs: 1000, uploadInitMs: 1000, uploadPartMs: 1000, publishMs: 1000 },
        retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, retryOnStatusCodes: [] }
      }
    });

    expect(updated.connection.token).to.equal('');
  });
});
