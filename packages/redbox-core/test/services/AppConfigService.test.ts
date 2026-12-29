import { repositoryFixtures, scopeRepositoryFixtures } from '../helpers/repositoryFixtures';
import { AuthorizedDomainsEmails } from '../../src/configmodels/AuthorizedDomainsEmails';
import { OniPublishing, ONI_PUBLISHING_SCHEMA } from '../../src/configmodels/OniPublishing';
import { RaidPublishing, RAID_PUBLISHING_SCHEMA } from '../../src/configmodels/RaidPublishing';
import { INTEGRATION_NOTIFICATION_SCHEMA, IntegrationNotificationConfig } from '../../src/configmodels/IntegrationNotificationConfig';
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { CreateSecretCommand, GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import _ from 'lodash';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry';
import { APP_CONFIG_SECRET_CLEAR, APP_CONFIG_SECRET_MASK, APP_CONFIG_SECRET_RETAIN_PREFIX, AppConfigs } from '../../src/configuration/AppConfigs';
import {
  DoiPublishing,
  fromDoiPublishingFormModel,
  toDoiPublishingFormModel,
} from '../../src/configmodels/DoiPublishing';
import { normalizeSiemConfiguration, SiemConfigurationError } from '../../src/configmodels/SiemConfiguration';
import { createDomainFixture } from './testHelper';
import { configurationFixtures } from '../helpers/serviceRepositories';
import { httpRouteFixture } from '../helpers/httpRouteFixture';
import { mountAdminOperationRoutes } from '../../src/http/express/adminOperations';
import { mountConfigurationWriteRoutes } from '../../src/http/express/configurationWrites';
import { resolveExtensions } from '../../src/extensions/resolution';
import { ApplicationRuntime } from '../../src/application';
import type { AppConfigSecretsConfig } from '../../src/config/appConfigSecrets.config';

function domain() {
  const appConfigSecrets: Partial<AppConfigSecretsConfig> = {};
  return createDomainFixture({ config: { appConfigSecrets } });
}

function makeBrand(name = 'default') {
  return Object.assign(new BrandingModel(), { id: 'brand1', name });
}

function makeConfig(fixture: ReturnType<typeof domain>, models = new ConfigModelRegistry()) {
  return new AppConfigs({
    repository: configurationFixtures(), models, log: fixture.log, config: fixture.config,
    availableBrands: () => ['default'], getBrand: makeBrand,
  });
}

async function configurationHttp(settings: AppConfigs, run: (
  request: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>
) => Promise<void>) {
  const server = await httpRouteFixture((router, input) => {
    mountAdminOperationRoutes(router, {
      ...input, settings, audit: async () => {}, reloadTranslations: async () => {}, invalidateAssets() {},
    });
    const unused = (): never => { throw new Error('Unexpected configuration collaborator'); };
    mountConfigurationWriteRoutes(router, {
      ...input, appConfigs: settings, reloadTranslations: unused,
      translations: { setEntry: unused, deleteEntry: unused, setBundle: unused, updateBundleEnabled: unused },
      dashboardConfig: { saveTargetSettings: unused, validateTargetSettings: unused, previewCopy: unused, applyCopy: unused },
    });
  });
  try {
    server.getBrand.resolves(makeBrand());
    server.authenticate.resolves({ ...server.actor, roles: [{ id: 'admin', name: 'Admin', brandId: 'brand1' }] });
    await run((method, path, body) => server.request('/default/portal' + path, { method, body }));
  } finally {
    await server.close();
  }
}

describe('AppConfigService', function () {
  scopeRepositoryFixtures('AppConfig');
  let service: AppConfigs;
  let fixture: ReturnType<typeof domain>;
  let models: ConfigModelRegistry;

  beforeEach(function () {
    fixture = domain();
    models = new ConfigModelRegistry();

    const mockDeferred = (result: unknown) => {
      const p: any = Promise.resolve(result);
      p.exec = sinon.stub().yields(null, result);
      return p;
    };

    repositoryFixtures.AppConfig = {
      find: sinon.stub().callsFake(() => mockDeferred([])),
      findOne: sinon.stub().callsFake(() => mockDeferred(null)),
      create: sinon.stub().callsFake((data: Record<string, unknown>) => mockDeferred({ configData: {}, ...data })),
      updateOne: sinon.stub().returns({ set: sinon.stub().callsFake(() => mockDeferred({ configData: {} })) }),
    };

    sinon.stub(models, 'getConfigKeys').returns([]);
    sinon.stub(models, 'getModelInfo').returns({ modelName: 'MockModel', class: class MockModel {} });

    service = makeConfig(fixture, models);
    service.brandingAppConfigMap = {};
  });

  afterEach(async function () {
    await service.close();
    sinon.restore(); // Restores models stubs
  });

  describe('generation provider keys', () => {
    beforeEach(() => {
      (models.getModelInfo as sinon.SinonStub).returns({ modelName: 'GenerationProviderSecrets', class: class { keys = {}; }, secretFields: ['keys.*'] });
    });
    it('stores, masks, resolves and clears provider keys without losing another provider', async () => {
      let stored: any;
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).callsFake(async () => stored ? [{ configData: stored }] : []);
      (repositoryFixtures.AppConfig.create as sinon.SinonStub).callsFake(async data => { stored = data.configData; return data; });
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set: async (data: any) => { stored = data.configData; return data; } });
      await Promise.all([service.setGenerationProviderKey('brand1', 'first', 'FIRST_PRIVATE'), service.setGenerationProviderKey('brand1', 'second', 'SECOND_PRIVATE')]);
      expect(service.getGenerationProviderKey('brand1', 'first')).to.equal('FIRST_PRIVATE');
      expect(service.getGenerationProviderKey('brand1', 'second')).to.equal('SECOND_PRIVATE');
      expect(JSON.stringify(await service.getAppConfigByBrandAndKey('brand1', 'generationProviderSecrets'))).not.to.contain('PRIVATE');
      await service.setGenerationProviderKey('brand1', 'first', '');
      expect(service.getGenerationProviderKey('brand1', 'first')).to.equal('');
      expect(service.getGenerationProviderKey('brand1', 'second')).to.equal('SECOND_PRIVATE');
    });
    it('rejects unsafe provider key paths', async () => {
      for (const key of ['__proto__', 'constructor', 'a.b', 'a[b]']) {
        let failed = false;
        try { await service.setGenerationProviderKey('brand1', key, 'PRIVATE'); } catch { failed = true; }
        expect(failed).to.equal(true);
      }
    });
  });

  describe('authorized rules save normalization', () => {
    const input = () => ({ enabled: true,
      domainsAaf: [' Uni.EDU.au. ', 'uni.edu.au', 'STAFF.uni.edu.au'],
      emailsAaf: [' J.Smith@Uni.edu.au ', 'j.smith@uni.edu.au'],
      domainsOidc: [' UNI.edu.au ', 'uni.edu.au.'],
      emailsOidc: [' J.Smith@Uni.edu.au ', 'j.smith@uni.edu.au'],
      futureExtension: { keep: true },
    });
    const expected = { enabled: true, domainsAaf: ['uni.edu.au', 'staff.uni.edu.au'],
      emailsAaf: ['j.smith@uni.edu.au'], domainsOidc: ['uni.edu.au'],
      emailsOidc: ['j.smith@uni.edu.au'], futureExtension: { keep: true } };
    beforeEach(() => {
      (models.getModelInfo as sinon.SinonStub).returns({ modelName: 'AuthorizedDomainsEmails', class: AuthorizedDomainsEmails });
    });
    for (const mode of ['create', 'upsert', 'update', 'api', 'admin-api']) {
      it(`normalizes every list independently through ${mode}, without mutating input`, async () => {
        const body = input(), before = JSON.stringify(body);
        const set = sinon.stub().callsFake(async data => ({ configData: data.configData }));
        (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
        if (mode === 'update') (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'authorizedDomainsEmails', configData: input() }]);
        if (mode.endsWith('api')) {
          const write = sinon.spy(service, 'createOrUpdateConfig');
          await configurationHttp(service, async request => {
            const prefix = mode === 'api' ? '/api/appconfig/' : '/api/admin/config/';
            const result = await request('POST', prefix + 'authorizedDomainsEmails', body);
            expect(result.status).to.equal(200);
            sinon.assert.calledOnce(write);
            expect(JSON.stringify(write.firstCall.args[2])).to.equal(before);
            if (mode === 'api') expect(result.body).to.deep.equal(body);
          });
        } else if (mode === 'create') await service.createConfig('default', 'authorizedDomainsEmails', body);
        else await service.createOrUpdateConfig(makeBrand('default'), 'authorizedDomainsEmails', body);
        const stored = mode === 'update' ? set.firstCall.args[0] : (repositoryFixtures.AppConfig.create as sinon.SinonStub).firstCall.args[0];
        expect(stored.configData).to.deep.equal(expected);
        expect(service.getAppConfigurationForBrand('default').authorizedDomainsEmails).to.deep.include(expected);
        expect(JSON.stringify(body)).to.equal(before);
      });
    }
    it('preserves partial configurations and blank list entries', async () => {
      await service.createOrUpdateConfig(makeBrand('default'), 'authorizedDomainsEmails', { domainsAaf: [' ', ''] });
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).firstCall.args[0].configData).to.deep.equal({ domainsAaf: [''] });
    });
    for (const invalid of [null, [], { domainsAaf: 'example.org' }, { emailsOidc: [42] }]) {
      it('rejects non-string lists before writing', async () => {
        try {
          await service.createOrUpdateConfig(makeBrand('default'), 'authorizedDomainsEmails', invalid as any);
          expect.fail('Expected rejection');
        } catch (error) { expect((error as any).status).to.equal(400); }
        expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).called).to.equal(false);
        expect((repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).called).to.equal(false);
      });
    }
  });

  for (const [key, Model, schema, patch] of [
    ['oniPublishing', OniPublishing, ONI_PUBLISHING_SCHEMA, { sites: { 'site.one[2]': { enabled: false, extension: { keep: [false, null, 0] } } } }],
    ['raidPublishing', RaidPublishing, RAID_PUBLISHING_SCHEMA, { mapping: { dmp: { 'rule.one[2]': { engine: 'jsonata', dest: 'title', expression: 'record.metadata.title', future: { keep: [false, null, 0] } } } } }],
    ['integrationNotification', IntegrationNotificationConfig, INTEGRATION_NOTIFICATION_SCHEMA, { perIntegration: { oni: { recipients: [], extension: { keep: [false, null, 0] } } } }],
  ] as const) {
    it(`${key}: service save and reload round-trip preserves dictionary entries and unknown fields`, async () => {
      (models.getModelInfo as sinon.SinonStub).returns({ modelName: key, class: Model, schema });
      const model = JSON.parse(JSON.stringify({ ...new Model(), ...patch }));
      const expected = JSON.stringify(model);
      await service.createOrUpdateConfig(makeBrand('default'), key, model);
      const stored = (repositoryFixtures.AppConfig.create as sinon.SinonStub).lastCall.args[0];
      expect(JSON.stringify(stored.configData)).to.equal(expected);
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([stored]);
      service.brandingAppConfigMap.default = await service.loadAppConfigurationModel('brand1') as any;
      const form = await service.getAppConfigForm(makeBrand('default'), key);
      expect(JSON.stringify(form.model)).to.equal(expected);
    });
  }

  it('retains database secrets through literal-key dictionary rename and rejects non-secret sources', async () => {
    (models.getModelInfo as sinon.SinonStub).returns({ modelName: 'MockModel', class: class {}, secretFields: ['sites.*.ingestion.adminToken'] });
    const old = { sites: { 'old.site[0]': { ingestion: { adminToken: 'private-token' } } }, other: 'not-a-secret' };
    (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: old }]);
    await service.createOrUpdateConfig(makeBrand('default'), 'test', {
      sites: { renamed: { ingestion: { adminToken: APP_CONFIG_SECRET_RETAIN_PREFIX + JSON.stringify(['sites', 'old.site[0]', 'ingestion', 'adminToken']) } } }
    });
    expect((repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).lastCall.returnValue.set.lastCall.args[0].configData.sites.renamed.ingestion.adminToken).to.equal('private-token');
    for (const source of [['other'], ['sites', 'missing', 'ingestion', 'adminToken'], ['anotherBrand', 'token']]) {
      try {
        await service.createOrUpdateConfig(makeBrand('default'), 'test', { sites: { bad: { ingestion: { adminToken: APP_CONFIG_SECRET_RETAIN_PREFIX + JSON.stringify(source) } } } });
        expect.fail('Expected rejection');
      } catch (error) { expect((error as any).status).to.equal(400); }
    }
  });

  describe('reset to defaults', function () {
    beforeEach(() => {
      repositoryFixtures.AppConfig.destroy = sinon.stub().resolves([]);
      Reflect.set(fixture.config, 'brandingConfigurationDefaults', { test: { enabled: false } });
      (models.getConfigKeys as sinon.SinonStub).returns(['test']);
      (models.getModelInfo as sinon.SinonStub).returns({ modelName: 'MockModel', class: class { enabled = true; style = 'info'; }, schema: {} });
      service.brandingAppConfigMap.default = { test: { enabled: true }, other: { keep: true } } as any;
      service.brandingAppConfigMap.other = { test: { enabled: true } } as any;
    });
    it('removes all duplicates for just this brand/key and immediately replaces the runtime cache', async () => {
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test' }, { configKey: 'test' }]);
      expect(await service.resetConfig(makeBrand('default'), 'test')).to.deep.equal({ reset: true });
      expect((repositoryFixtures.AppConfig.destroy as sinon.SinonStub).calledOnceWithExactly({ branding: 'brand1', configKey: 'test' })).to.equal(true);
      expect((service.getAppConfigurationForBrand('default') as any).test).to.deep.equal({ enabled: false, style: 'info' });
      expect((service.getAppConfigurationForBrand('default') as any).other).to.deep.equal({ keep: true });
      expect((service.getAppConfigurationForBrand('other') as any).test.enabled).to.equal(true);
      const form = await service.getAppConfigForm(makeBrand('default'), 'test');
      expect(form.model).to.deep.equal({ enabled: false, style: 'info' });
    });
    it('succeeds without an override and reports that fact in the form', async () => {
      expect(await service.resetConfig(makeBrand('default'), 'test')).to.deep.equal({ reset: false });
      const form = await service.getAppConfigForm(makeBrand('default'), 'test');
      expect(form.hasOverride).to.equal(false);
    });
    it('serializes a reset with saves to the same key', async () => {
      let finishDelete!: () => void;
      let deletionStarted!: () => void;
      const started = new Promise<void>(resolve => { deletionStarted = resolve; });
      (repositoryFixtures.AppConfig.destroy as sinon.SinonStub).callsFake(() => {
        deletionStarted();
        return new Promise<void>(resolve => { finishDelete = resolve; });
      });
      const reset = service.resetConfig(makeBrand('default'), 'test');
      await started;
      const save = service.createOrUpdateConfig(makeBrand('default'), 'test', { enabled: true });
      await Promise.resolve();
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).called).to.equal(false);
      finishDelete(); await reset; await save;
      expect((service.getAppConfigurationForBrand('default') as any).test.enabled).to.equal(true);
    });
    it('preserves a different config saved while the reset deletion awaits', async () => {
      (repositoryFixtures.AppConfig.destroy as sinon.SinonStub).callsFake(async () => {
        await service.createOrUpdateConfig(makeBrand('default'), 'other', { keep: 'new' });
      });
      await service.resetConfig(makeBrand('default'), 'test');
      expect((service.getAppConfigurationForBrand('default') as any).other).to.deep.equal({ keep: 'new' });
    });
    it('keeps the cache intact when deletion fails', async () => {
      (repositoryFixtures.AppConfig.destroy as sinon.SinonStub).rejects(new Error('DB unavailable'));
      try { await service.resetConfig(makeBrand('default'), 'test'); expect.fail('Expected rejection'); }
      catch (error) { expect(String(error)).to.contain('DB unavailable'); }
      expect((service.getAppConfigurationForBrand('default') as any).test.enabled).to.equal(true);
    });
    it('rejects unknown, retired and unsafe keys before deletion', async () => {
      (models.getModelInfo as sinon.SinonStub).returns(undefined);
      for (const key of ['unknown', 'menu.items', '__proto__', 'dashboardTableConfig']) {
        let rejected = false;
        try { await service.resetConfig(makeBrand('default'), key); }
        catch { rejected = true; }
        expect(rejected).to.equal(true);
      }
      expect((repositoryFixtures.AppConfig.destroy as sinon.SinonStub).called).to.equal(false);
    });
  });

  it('rejects invalid system message styles on all service save paths and accepts legacy configs', async () => {
    for (const style of ['danger', null, 5, {}]) {
      for (const write of [() => service.createOrUpdateConfig(makeBrand('default'), 'systemMessage', { style }), () => service.createConfig('default', 'systemMessage', { style })]) {
        try { await write(); expect.fail('Expected rejection'); }
        catch (error) { expect((error as any).status).to.equal(400); }
      }
    }
    expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).called).to.equal(false);
    await service.createOrUpdateConfig(makeBrand('default'), 'systemMessage', { enabled: true });
    expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).calledOnce).to.equal(true);
  });

  describe('form field order', function () {
    for (const order of [undefined, [], ['third', 'unknown', 'first', 'third']]) {
      it(`preserves all schema properties with order ${JSON.stringify(order)}`, async function () {
        class Model {}
        if (order !== undefined) Object.assign(Model, { getFieldOrder: () => order });
        (models.getModelInfo as sinon.SinonStub).returns({
          modelName: 'OrderedModel', class: Model,
          schema: { type: 'object', properties: { first: { type: 'string' }, second: { type: 'string' }, third: { type: 'string' } } }
        });
        const form = await service.getAppConfigForm(makeBrand('default'), 'test');
        expect(form.fieldOrder).to.deep.equal(order?.length ? ['third', 'first', 'second'] : ['first', 'second', 'third']);
      });
    }
  });

  it('returns presentation metadata separately from the unchanged masked model', async function () {
    const schema = { type: 'object', properties: { connection: { type: 'object' } } };
    const sections = [{ titleKey: 'connection-label', fields: ['connection'] }];
    (models.getModelInfo as sinon.SinonStub).returns({
      modelName: 'MetadataModel', class: class {}, schema, title: 'Integration',
      descriptionKey: 'integration-description', sections, secretFields: ['connection.token']
    });
    service.brandingAppConfigMap.default = { connection: {} } as any;
    (service.brandingAppConfigMap.default as any).test = { connection: { token: 'secret', baseUrl: 'https://example.org' } };
    const form = await service.getAppConfigForm(makeBrand('default'), 'test');
    expect(form.title).to.equal('Integration');
    expect(form.descriptionKey).to.equal('integration-description');
    expect(form.sections).to.deep.equal(sections);
    expect(form.secretFields).to.deep.equal(['connection.token']);
    expect(form.model).to.deep.equal({ connection: { token: APP_CONFIG_SECRET_MASK, baseUrl: 'https://example.org' } });
    expect((service.brandingAppConfigMap.default as any).test.connection.token).to.equal('secret');
  });

  describe('AWS secret storage', function () {
    const arn = 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:test-123456';
    const reference = { $appConfigSecret: { provider: 'aws-secrets-manager', arn } };
    let send: sinon.SinonStub;

    beforeEach(function () {
      fixture.config.appConfigSecrets = { provider: 'aws-secrets-manager', namePrefix: 'test/appconfig', region: 'ap-southeast-2' };
      (models.getModelInfo as sinon.SinonStub).returns({
        modelName: 'SecretModel', class: class {}, secretFields: ['connection.token']
      });
      send = sinon.stub(SecretsManagerClient.prototype, 'send');
      send.callsFake(async (command: unknown) => {
        if (command instanceof CreateSecretCommand) return { ARN: arn };
        if (command instanceof GetSecretValueCommand) return { SecretString: 'aws-secret' };
        throw new Error('Unexpected AWS command');
      });
    });

    it('stores and hydrates SIEM array credentials and literal secret headers in AWS mode', async function () {
      (models.getModelInfo as sinon.SinonStub).returns({
        modelName: 'Siem', class: class {}, secretFields: ['destinations[].token', 'destinations[].password']
      });
      const result = await service.createOrUpdateConfig(makeBrand('default'), 'siem', {
        destinations: [{ id: 'collector', endpointUrl: 'https://collector.example/events', adapterType: 'http',
          token: 'aws-secret', headers: { 'X.Private[0]': 'aws-secret', Accept: 'application/json' } }]
      });
      const stored = (repositoryFixtures.AppConfig.create as sinon.SinonStub).firstCall.args[0].configData;
      expect(stored.destinations[0].token).to.deep.equal(reference);
      expect(stored.destinations[0].headers['X.Private[0]']).to.deep.equal(reference);
      expect(_.get(result, ['destinations', '0', 'token'])).to.equal(APP_CONFIG_SECRET_MASK);
      expect(_.get(result, ['destinations', '0', 'headers', 'X.Private[0]'])).to.equal(APP_CONFIG_SECRET_MASK);
      const hydrated = _.get(service.getAppConfigurationForBrand('default'), ['siem', 'destinations', '0']);
      expect(_.get(hydrated, 'token')).to.equal('aws-secret');
      expect(_.get(hydrated, 'headers')).to.deep.equal({ 'X.Private[0]': 'aws-secret', Accept: 'application/json' });
    });

    it('replaces an unreadable old ARN in AWS mode without persisting plaintext', async function () {
      const oldArn = arn + '-deleted';
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: { $appConfigSecret: { provider: 'aws-secrets-manager', arn: oldArn } } } } }]);
      send.callsFake(async command => {
        if (command instanceof CreateSecretCommand) return { ARN: arn };
        if (command instanceof GetSecretValueCommand && command.input.SecretId === oldArn) throw new Error('old secret deleted');
        return { SecretString: 'replacement' };
      });
      const set = sinon.stub().callsFake(async data => ({ configData: data.configData }));
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      const result = await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token: 'replacement' } });
      expect(set.firstCall.args[0].configData.connection.token).to.deep.equal(reference);
      expect(result).to.deep.equal({ connection: { token: APP_CONFIG_SECRET_MASK } });
      expect(_.get(service.getAppConfigurationForBrand('default'), 'test.connection.token')).to.equal('replacement');
    });

    it('does not downgrade an unreadable ARN in database mode', async function () {
      fixture.config.appConfigSecrets.provider = 'database';
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: reference } } }]);
      send.rejects(new Error('old secret deleted'));
      try {
        await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token: 'replacement' } });
        expect.fail('Expected rejection');
      } catch (error) { expect(String(error)).to.contain('Unable to resolve'); }
      expect((repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).called).to.equal(false);
      expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
    });

    it('rejects path-like config keys before AWS, DB or cache changes', async function () {
      const cache = { connection: { token: 'original' } };
      Object.assign(service.brandingAppConfigMap, { default: { test: cache } });
      for (const key of ['test.connection', 'test[connection]', '__proto__', 'constructor']) {
        for (const write of [
          () => service.createConfig('default', key, { token: 'replacement' }),
          () => service.createOrUpdateConfig(makeBrand('default'), key, { token: 'replacement' })
        ]) {
          try { await write(); expect.fail('Expected rejection'); }
          catch (error) { expect(String(error)).to.contain('single safe configuration name'); }
        }
      }
      expect(cache.connection.token).to.equal('original');
      expect((repositoryFixtures.AppConfig.find as sinon.SinonStub).called).to.equal(false);
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).called).to.equal(false);
      expect(send.called).to.equal(false);
    });

    for (const provider of ['database', 'aws-secrets-manager'] as const) {
      for (const operation of ['create', 'update']) {
        it(`preserves masked deployment defaults on ${operation} in ${provider} mode`, async function () {
          fixture.config.appConfigSecrets.provider = provider;
          const defaults = { test: { connection: { token: 'aws-secret' } } };
          Reflect.set(fixture.config, 'brandingConfigurationDefaults', defaults);
          const data = { connection: { token: APP_CONFIG_SECRET_MASK } };
          const result = operation === 'create'
            ? await service.createConfig('default', 'test', data)
            : await service.createOrUpdateConfig(makeBrand('default'), 'test', data);
          const stored = (repositoryFixtures.AppConfig.create as sinon.SinonStub).firstCall.args[0].configData;
          expect(stored.connection.token).to.deep.equal(provider === 'database' ? 'aws-secret' : reference);
          expect(result).to.deep.equal(data);
          expect(_.get(service.getAppConfigurationForBrand('default'), 'test.connection.token')).to.equal('aws-secret');
          expect(defaults.test.connection.token).to.equal('aws-secret');
        });
      }
    }

    it('hydrates and masks legacy own constructor site keys while refusing new writes', async function () {
      (models.getModelInfo as sinon.SinonStub).returns({ modelName: 'SecretModel', class: class {}, secretFields: ['sites.*.ingestion.adminToken'] });
      const data = JSON.parse(JSON.stringify({ sites: { constructor: { ingestion: { adminToken: reference } } } }));
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: data }]);
      const loaded = await service.loadAppConfigurationModel('brand1');
      expect(_.get(loaded, ['test', 'sites', 'constructor', 'ingestion', 'adminToken'])).to.equal('aws-secret');
      const masked = await service.getAppConfigByBrandAndKey('brand1', 'test');
      expect(_.get(masked, ['sites', 'constructor', 'ingestion', 'adminToken'])).to.equal(APP_CONFIG_SECRET_MASK);
      expect(data.sites.constructor.ingestion.adminToken).to.deep.equal(reference);
      try {
        await service.createOrUpdateConfig(makeBrand('default'), 'test', { sites: { constructor: { ingestion: { adminToken: 'new' } } } });
        expect.fail('Expected rejection');
      } catch (error) { expect(String(error)).to.contain('Unsafe'); }
      expect(Object.prototype).not.to.have.property('ingestion');
    });

    it('excludes legacy dotted rows from backend configuration, admin views and forms', async function () {
      (models.getConfigKeys as sinon.SinonStub).returns(['test']);
      (models.getModelInfo as sinon.SinonStub).callsFake((key: string) => key === 'test'
        ? { modelName: 'SecretModel', class: class {}, schema: {}, secretFields: ['connection.token'] }
        : undefined);
      const rows = [
        { configKey: 'test', configData: { connection: { token: reference } } },
        { configKey: 'test.js', configData: { connection: { token: 'legacy-plaintext' } } },
        { configKey: 'test[0]', configData: { token: 'legacy-plaintext' } }
      ];
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves(rows);
      const loaded = await service.loadAppConfigurationModel('brand1');
      expect(_.get(loaded, 'test.connection.token')).to.equal('aws-secret');
      expect(_.get(loaded, 'test.js')).to.equal(undefined);
      expect(JSON.stringify(loaded)).not.to.contain('legacy-plaintext');
      Object.assign(service.brandingAppConfigMap, { default: loaded });
      const masked = service.getMaskedAppConfigurationForBrand('default');
      expect(_.get(masked, 'test.connection.token')).to.equal(APP_CONFIG_SECRET_MASK);
      expect(JSON.stringify(masked)).not.to.contain('legacy-plaintext');
      const form = await service.getAppConfigForm(makeBrand('default'), 'test');
      expect(_.get(form.model, 'connection.token')).to.equal(APP_CONFIG_SECRET_MASK);
      expect(JSON.stringify(form.model)).not.to.contain('legacy-plaintext');
      expect([...Reflect.get(loaded, Symbol.for('redbox.appConfig.presentKeys'))]).to.deep.equal(['test']);
      expect(fixture.log.warn.calledWithMatch('Skipping legacy AppConfig row')).to.equal(true);
      try { await service.getAppConfigByBrandAndKey('brand1', 'test.js'); expect.fail('Expected rejection'); }
      catch (error) { expect(String(error)).to.contain('single safe configuration name'); }
    });

    it('stores only an ARN in the database and masks the create response', async function () {
      const incoming = { connection: { token: 'aws-secret' }, url: 'example' };
      const result = await service.createConfig('default', 'test', incoming);
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).firstCall.args[0].configData)
        .to.deep.equal({ connection: { token: reference }, url: 'example' });
      expect(result).to.deep.equal({ connection: { token: APP_CONFIG_SECRET_MASK }, url: 'example' });
      expect(incoming.connection.token).to.equal('aws-secret');
      const command = send.firstCall.args[0] as CreateSecretCommand;
      expect(command.input.SecretString).to.equal('aws-secret');
      expect(command.input.Name).to.match(/^test\/appconfig\/[a-f0-9]+\//);
    });

    for (const provider of ['database', 'aws-secrets-manager'] as const) {
      it(`preserves the ARN on unchanged plaintext resubmission in ${provider} mode`, async function () {
        fixture.config.appConfigSecrets.provider = provider;
        (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: reference } } }]);
        const set = sinon.stub().callsFake(async data => ({ configData: data.configData }));
        (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
        const result = await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token: 'aws-secret' } });
        expect(set.firstCall.args[0].configData.connection.token).to.deep.equal(reference);
        expect(result).to.deep.equal({ connection: { token: APP_CONFIG_SECRET_MASK } });
        expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
        expect(send.callCount).to.equal(1); // Reuse the comparison for hydration.
        expect(_.get(service.getAppConfigurationForBrand('default'), 'test.connection.token')).to.equal('aws-secret');
      });
    }

    it('makes zero AWS calls when a cached field secret is preserved or resubmitted unchanged', async function () {
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: reference } } }]);
      const set = sinon.stub().callsFake(async data => ({ configData: data.configData }));
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      service.brandingAppConfigMap.default = await service.loadAppConfigurationModel('brand1');
      send.resetHistory();
      for (const token of [APP_CONFIG_SECRET_MASK, 'aws-secret']) {
        await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token }, label: 'edited' });
      }
      expect(send.called).to.equal(false);
    });

    it('updates only the saved cache key and preserves defaults and present-key metadata', async function () {
      const symbol = Symbol.for('redbox.appConfig.presentKeys');
      Reflect.set(fixture.config, 'brandingConfigurationDefaults', { defaultOnly: { enabled: true } });
      await service.createConfig('default', 'first', { connection: { token: 'aws-secret' } });
      const cache = service.getAppConfigurationForBrand('default');
      const unrelated = { connection: { token: 'previously-hydrated' } };
      Object.assign(cache, { unrelated });
      send.resetHistory();
      send.callsFake(async command => {
        if (command instanceof GetSecretValueCommand) throw new Error('unrelated secret unavailable');
        return { ARN: arn };
      });
      const result = await service.createConfig('default', 'second', { enabled: true });
      const updated = service.getAppConfigurationForBrand('default');
      expect(result).to.deep.equal({ enabled: true });
      expect(_.get(updated, 'second.enabled')).to.equal(true);
      expect(_.get(updated, 'defaultOnly.enabled')).to.equal(true);
      expect(_.get(updated, 'unrelated')).to.equal(unrelated);
      expect([...Reflect.get(updated, symbol)]).to.deep.equal(['first', 'second']);
      expect(send.called).to.equal(false);
    });

    it('retains cache changes from concurrent saves to different keys', async function () {
      let releaseFirst: () => void;
      const firstWritten = new Promise<void>(resolve => { releaseFirst = resolve; });
      (repositoryFixtures.AppConfig.create as sinon.SinonStub).callsFake(async data => {
        if (data.configKey === 'first') await firstWritten;
        return data;
      });
      const first = service.createConfig('default', 'first', { value: 1 });
      await new Promise(resolve => setImmediate(resolve));
      await service.createConfig('default', 'second', { value: 2 });
      releaseFirst!();
      await first;
      expect(_.get(service.getAppConfigurationForBrand('default'), 'first.value')).to.equal(1);
      expect(_.get(service.getAppConfigurationForBrand('default'), 'second.value')).to.equal(2);
      expect([...Reflect.get(service.getAppConfigurationForBrand('default'), Symbol.for('redbox.appConfig.presentKeys'))]).to.have.members(['first', 'second']);
    });

    it('serializes same-key updates through DB replies and cache publication', async function () {
      fixture.config.appConfigSecrets.provider = 'database';
      let persisted = { configKey: 'test', configData: { connection: { token: 'original-secret' }, value: 0 } };
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).callsFake(async () => [persisted]);
      let releaseFirst!: () => void;
      const firstReply = new Promise<void>(resolve => { releaseFirst = resolve; });
      const set = sinon.stub().callsFake(async data => {
        persisted = { configKey: 'test', configData: data.configData };
        if (data.configData.value === 1) await firstReply;
        return persisted;
      });
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      const brand = makeBrand('default');
      const first = service.createOrUpdateConfig(brand, 'test', { connection: { token: 'new-secret' }, value: 1 });
      await new Promise(resolve => setImmediate(resolve));
      const second = service.createOrUpdateConfig(brand, 'test', { connection: { token: APP_CONFIG_SECRET_MASK }, value: 2 });
      await new Promise(resolve => setImmediate(resolve));
      expect(set.callCount).to.equal(1);
      expect((repositoryFixtures.AppConfig.find as sinon.SinonStub).callCount).to.equal(1);
      releaseFirst();
      await Promise.all([first, second]);
      expect(set.callCount).to.equal(2);
      expect(persisted.configData).to.deep.equal({ connection: { token: 'new-secret' }, value: 2 });
      expect(_.get(service.getAppConfigurationForBrand('default'), 'test')).to.deep.equal(persisted.configData);
    });

    it('uses the same write gate for creation and updates of one key', async function () {
      let persisted: Record<string, unknown> | undefined;
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).callsFake(async () => persisted ? [persisted] : []);
      let releaseCreate!: () => void;
      const createReply = new Promise<void>(resolve => { releaseCreate = resolve; });
      (repositoryFixtures.AppConfig.create as sinon.SinonStub).callsFake(async data => {
        persisted = data;
        await createReply;
        return data;
      });
      const set = sinon.stub().callsFake(async data => {
        persisted = { configKey: 'test', configData: data.configData };
        return persisted;
      });
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      const create = service.createConfig('default', 'test', { value: 1 });
      await new Promise(resolve => setImmediate(resolve));
      const update = service.createOrUpdateConfig(makeBrand('default'), 'test', { value: 2 });
      await new Promise(resolve => setImmediate(resolve));
      expect(set.called).to.equal(false);
      releaseCreate();
      await Promise.all([create, update]);
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).callCount).to.equal(1);
      expect(set.calledOnce).to.equal(true);
      expect(_.get(service.getAppConfigurationForBrand('default'), 'test.value')).to.equal(2);
    });

    it('releases the same-key write gate after failures', async function () {
      (repositoryFixtures.AppConfig.create as sinon.SinonStub).onFirstCall().rejects(new Error('database failed'));
      const first = service.createConfig('default', 'test', { value: 1 });
      const failed = first.then(() => expect.fail('Expected rejection'), error => expect(error.message).to.equal('database failed'));
      const second = service.createConfig('default', 'test', { value: 2 });
      await Promise.all([failed, second]);
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).callCount).to.equal(2);
      expect(_.get(service.getAppConfigurationForBrand('default'), 'test.value')).to.equal(2);
    });

    it('hydrates a newly created reference from the submitted value without an AWS read-back', async function () {
      send.withArgs(sinon.match.instanceOf(GetSecretValueCommand)).rejects(new Error('KMS AccessDenied arn:private'));
      await service.createConfig('default', 'test', { connection: { token: 'aws-secret' } });
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).calledOnce).to.equal(true);
      expect(_.get(service.getAppConfigurationForBrand('default'), 'test.connection.token')).to.equal('aws-secret');
      expect(send.calledOnce).to.equal(true);
      expect(send.firstCall.args[0]).to.be.instanceOf(CreateSecretCommand);
    });

    it('handles nested wildcard secrets with literal dynamic keys through their full lifecycle', async function () {
      (models.getModelInfo as sinon.SinonStub).returns({ modelName: 'Sites', class: class {}, secretFields: ['sites.*.ingestion.adminToken'] });
      const incoming = { sites: {
        'site.one[2]': { ingestion: { adminToken: 'aws-secret', endpoint: 'one' }, enabled: true },
        'site-two': { ingestion: { adminToken: 'aws-secret', endpoint: 'two' } }
      }, label: 'unchanged' };
      await service.createConfig('default', 'test', incoming);
      const stored = (repositoryFixtures.AppConfig.create as sinon.SinonStub).firstCall.args[0].configData;
      expect(stored.sites['site.one[2]'].ingestion.adminToken).to.deep.equal(reference);
      expect(stored.sites['site-two'].ingestion.adminToken).to.deep.equal(reference);
      expect(stored.sites['site.one[2]'].ingestion.endpoint).to.equal('one');
      const masked = service.getMaskedAppConfigurationForBrand('default', 'test') as typeof incoming;
      expect(masked.sites['site.one[2]'].ingestion.adminToken).to.equal(APP_CONFIG_SECRET_MASK);
      expect(incoming.sites['site.one[2]'].ingestion.adminToken).to.equal('aws-secret');
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: stored }]);
      const set = sinon.stub().callsFake(async data => ({ configData: data.configData }));
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      send.resetHistory();
      masked.sites['site-two'].ingestion.adminToken = APP_CONFIG_SECRET_CLEAR;
      await service.createOrUpdateConfig(makeBrand('default'), 'test', masked);
      const saved = set.firstCall.args[0].configData;
      expect(saved.sites['site.one[2]'].ingestion.adminToken).to.deep.equal(reference);
      expect(saved.sites['site-two'].ingestion).to.deep.equal({ endpoint: 'two' });
      expect(saved.label).to.equal('unchanged');
      expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
      const loaded = await service.loadAppConfigurationModel('brand1');
      expect(_.get(loaded, ['test', 'sites', 'site.one[2]', 'ingestion', 'adminToken'])).to.equal('aws-secret');
      for (const value of [reference, 42]) {
        try {
          await service.createOrUpdateConfig(makeBrand('default'), 'test', { sites: { 'site.one[2]': { ingestion: { adminToken: value } } } });
          expect.fail('Expected rejection');
        } catch (error) { expect(String(error)).to.contain('must be a string'); }
      }
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([]);
      try {
        await service.createConfig('default', 'other', JSON.parse('{"sites":{"__proto__":{"ingestion":{"adminToken":"secret"}}}}'));
        expect.fail('Expected rejection');
      } catch (error) { expect(String(error)).to.contain('Unsafe'); }
      expect(Object.prototype).not.to.have.property('ingestion');
    });

    it('applies unchanged hook overrides repeatedly without creating secrets and catches override failures', async function () {
      (models.getModelInfo as sinon.SinonStub).callsFake((key: string) =>
        key === 'test' ? { modelName: 'SecretModel', class: class {}, secretFields: ['connection.token'] } : undefined
      );
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([
        { configKey: 'test', configData: { connection: { token: reference } } },
      ]);
      const set = sinon.stub().callsFake(async data => ({ configData: data.configData }));
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      const run = async () => {
        await service.createOrUpdateConfig(makeBrand(), 'test', {
          connection: { token: 'aws-secret' },
        });
      };
      for (let i = 0; i < 2; i++) {
        const app = new ApplicationRuntime(createDomainFixture(), [], {
          extensionBootstrap: [{ name: 'test-override', run }],
        });
        await app.initialize();
        await app.stop();
      }
      expect(set.callCount).to.equal(2);
      expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
      expect(set.secondCall.args[0].configData.connection.token).to.deep.equal(reference);
      expect(send.callCount).to.equal(1);
      set.rejects(new Error('Database unavailable'));
      const failed = new ApplicationRuntime(createDomainFixture(), [], {
        extensionBootstrap: [{ name: 'test-override', run }],
      });
      try {
        await failed.initialize();
        expect.fail('Expected startup failure');
      } catch (error) {
        expect(String(error)).to.contain('Database unavailable');
        expect(failed.status().failure?.stage).to.equal('extensionBootstrap:test-override');
        expect(failed.status().state).to.equal('failed');
      }
      await failed.stop();
      expect(set.callCount).to.equal(3);
    });

    it('rejects duplicate explicit hook work names before execution while allowing names across stages', async () => {
      const run = sinon.stub().resolves();
      for (const stage of ['bootstrap', 'migrations']) {
        expect(() =>
          resolveExtensions([
            {
              name: 'test-hook',
              root: '/hook',
              declaration: {
                apiVersion: 1,
                [stage]: [
                  { name: 'duplicate', run },
                  { name: 'duplicate', run },
                ],
              },
            },
          ])
        ).to.throw(new RegExp(stage + ' require unique bounded names'));
        expect(run.called).to.equal(false);
      }
      const row = { configKey: 'shared', configData: { value: 'initial' } };
      const create = sinon.spy(service, 'createConfig');
      const update = sinon.spy(service, 'createOrUpdateConfig');
      const seed = async () => {
        await service.createConfig('default', 'shared', row.configData);
        repositoryFixtures.AppConfig.find.resolves([row]);
      };
      const override = async () => {
        await service.createOrUpdateConfig(makeBrand(), 'shared', { value: 'overridden' });
      };
      const resolved = resolveExtensions([
        {
          name: 'test-hook',
          root: '/hook',
          declaration: { apiVersion: 1, bootstrap: [{ name: 'shared', run: override }], migrations: [{ name: 'shared', run: seed }] },
        },
      ]);
      expect(resolved.bootstrap).to.have.length(1);
      expect(resolved.migrations).to.have.length(1);
      expect(run.called).to.equal(false);
      expect(resolved.migrations[0].declaration.run).to.equal(seed);
      expect(resolved.bootstrap[0].declaration.run).to.equal(override);
      sinon.assert.notCalled(create);
      sinon.assert.notCalled(update);
      const app = new ApplicationRuntime(createDomainFixture(), [], {
        migrations: seed, extensionBootstrap: [{ name: resolved.bootstrap[0].declaration.name, run: override }],
      });
      try {
        await app.initialize();
        sinon.assert.calledOnce(create);
        sinon.assert.calledOnce(update);
        expect(create.firstCall.args.slice(0, 2)).to.deep.equal(['default', 'shared']);
        expect(update.firstCall.args[1]).to.equal('shared');
        expect(create.calledBefore(update)).to.equal(true);
        expect(_.get(service.getAppConfigurationForBrand('default'), 'shared.value')).to.equal('overridden');
      } finally {
        await app.stop();
      }
    });

    it('masks webservice single/all responses without mutating the cache and accepts masked round trips', async function () {
      await service.createConfig('default', 'test', { connection: { token: 'aws-secret' }, visible: true });
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([
        { configKey: 'test', configData: { connection: { token: reference }, visible: true } },
      ]);
      const set = sinon.stub().callsFake(async data => ({ configData: data.configData }));
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      await configurationHttp(service, async request => {
        for (const configKey of [undefined, 'test', 'test.connection.token']) {
          const response = await request('GET', '/api/admin/config' + (configKey ? '/' + configKey : ''));
          expect(response.status).to.equal(200);
          const result = response.body;
          expect(
            configKey === 'test.connection.token'
              ? result
              : _.get(result, configKey ? 'connection.token' : 'test.connection.token')
          ).to.equal(APP_CONFIG_SECRET_MASK);
          expect(JSON.stringify(result)).not.to.contain('aws-secret');
          expect(JSON.stringify(result)).not.to.contain(arn);
          expect(_.get(service.getAppConfigurationForBrand('default'), 'test.connection.token')).to.equal('aws-secret');
        }
        const masked = service.getMaskedAppConfigurationForBrand('default', 'test');
        send.resetHistory();
        expect((await request('POST', '/api/admin/config/test', masked)).status).to.equal(200);
        expect(set.lastCall.args[0].configData.connection.token).to.deep.equal(reference);
        expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
      });
    });

    for (const operation of ['store', 'resolve']) {
      it(`returns a generic API error for AWS ${operation} failures`, async function () {
        if (operation === 'resolve')
          (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([
            { configKey: 'test', configData: { connection: { token: reference } } },
          ]);
        const error = Object.assign(
          new Error('Access denied for arn:aws:iam::123456789012:role/private; value=aws-secret'),
          { name: 'AccessDeniedException' }
        );
        send.rejects(error);
        const write = sinon.spy(service, 'createOrUpdateConfig');
        await configurationHttp(service, async request => {
          const response = await request('POST', '/api/admin/config/test', {
            connection: { token: operation === 'resolve' ? APP_CONFIG_SECRET_MASK : 'aws-secret' },
          });
          expect(response.status).to.equal(500);
          sinon.assert.calledOnce(write);
          const failure = await write.firstCall.returnValue.catch(error => String(error));
          expect(failure).to.contain(`Unable to ${operation} AppConfig secret`);
          expect(JSON.stringify(fixture.log.error.args)).to.contain('AccessDeniedException');
          expect(JSON.stringify(response.body)).to.contain('Administration operation failed');
          expect(JSON.stringify(response.body)).not.to.contain('arn:');
          expect(JSON.stringify(response.body)).not.to.contain('aws-secret');
          expect(JSON.stringify(fixture.log.error.args)).not.to.contain('arn:');
          expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).called).to.equal(false);
          expect((repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).called).to.equal(false);
        });
      });
    }

    it('hydrates backend configuration without mutating stored references', async function () {
      const record = { configKey: 'test', configData: { connection: { token: reference } } };
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([record]);
      const loaded = await service.loadAppConfigurationModel('brand1');
      expect(_.get(loaded, 'test.connection.token')).to.equal('aws-secret');
      expect(record.configData.connection.token).to.deep.equal(reference);
      const result = await service.getAppConfigByBrandAndKey('brand1', 'test');
      expect(result).to.deep.equal({ connection: { token: APP_CONFIG_SECRET_MASK } });
      expect(send.calledOnce).to.equal(true); // Admin reads do not need AWS.
    });

    it('preserves masked references without creating another secret', async function () {
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: reference } } }]);
      const set = sinon.stub().resolves({ configData: { connection: { token: reference } } });
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token: APP_CONFIG_SECRET_MASK } });
      expect(set.firstCall.args[0].configData.connection.token).to.deep.equal(reference);
      expect(send.getCalls().every(call => call.args[0] instanceof GetSecretValueCommand)).to.equal(true);
    });

    it('migrates a preserved plaintext secret on the next save', async function () {
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: 'legacy-secret' } } }]);
      const set = sinon.stub().resolves({ configData: { connection: { token: reference } } });
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token: APP_CONFIG_SECRET_MASK } });
      expect((send.firstCall.args[0] as CreateSecretCommand).input.SecretString).to.equal('legacy-secret');
      expect(set.firstCall.args[0].configData.connection.token).to.deep.equal(reference);
    });

    it('clears references and leaves empty fields without writing AWS secrets', async function () {
      const result = await service.createConfig('default', 'test', { connection: { token: APP_CONFIG_SECRET_CLEAR } });
      expect(result).to.deep.equal({ connection: {} });
      await service.createConfig('default', 'test', { connection: { token: '' } });
      expect(send.called).to.equal(false);
    });

    it('refuses client-supplied references', async function () {
      try {
        await service.createConfig('default', 'test', { connection: { token: reference } });
        expect.fail('Expected rejection');
      } catch (error) {
        expect(String(error)).to.contain('must be a string');
      }
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).called).to.equal(false);
    });

    it('does not write plaintext to the database when AWS fails', async function () {
      send.rejects(new Error('AWS unavailable'));
      try {
        await service.createConfig('default', 'test', { connection: { token: 'aws-secret' } });
        expect.fail('Expected rejection');
      } catch (error) {
        expect(String(error)).to.contain('AppConfig secret in AWS Secrets Manager');
      }
      expect((repositoryFixtures.AppConfig.create as sinon.SinonStub).called).to.equal(false);
    });

    it('keeps an old ARN intact when a replacement database write fails', async function () {
      const existing = { configKey: 'test', configData: { connection: { token: reference } } };
      service.brandingAppConfigMap = { default: { test: { connection: { token: 'aws-secret' } } } } as unknown as typeof service.brandingAppConfigMap;
      const previousCache = service.getAppConfigurationForBrand('default');
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([existing]);
      const set = sinon.stub().rejects(new Error('Database unavailable'));
      (repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).returns({ set });
      send.withArgs(sinon.match.instanceOf(CreateSecretCommand)).resolves({ ARN: arn + '-new' });
      try {
        await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token: 'replacement' } });
        expect.fail('Expected rejection');
      } catch (error) {
        expect(String(error)).to.contain('Database unavailable');
      }
      expect(set.firstCall.args[0].configData.connection.token.$appConfigSecret.arn).to.equal(arn + '-new');
      expect(existing.configData.connection.token.$appConfigSecret.arn).to.equal(arn);
      expect(service.getAppConfigurationForBrand('default')).to.equal(previousCache);
      expect(send.getCalls().some(call => call.args[0] instanceof CreateSecretCommand)).to.equal(true);
    });

    it('resolves existing references in database mode but refuses a plaintext downgrade', async function () {
      fixture.config.appConfigSecrets.provider = 'database';
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: reference } } }]);
      const loaded = await service.loadAppConfigurationModel('brand1');
      expect(_.get(loaded, 'test.connection.token')).to.equal('aws-secret');
      try {
        await service.createOrUpdateConfig(makeBrand('default'), 'test', { connection: { token: 'replacement' } });
        expect.fail('Expected rejection');
      } catch (error) {
        expect(String(error)).to.contain('Enable AWS Secrets Manager');
      }
      expect((repositoryFixtures.AppConfig.updateOne as sinon.SinonStub).called).to.equal(false);
    });

    it('fails hydration rather than returning an unresolved reference', async function () {
      (repositoryFixtures.AppConfig.find as sinon.SinonStub).resolves([{ configKey: 'test', configData: { connection: { token: reference } } }]);
      send.rejects(new Error('AWS unavailable'));
      try {
        await service.loadAppConfigurationModel('brand1');
        expect.fail('Expected rejection');
      } catch (error) {
        expect(String(error)).to.contain('AppConfig secret in AWS Secrets Manager');
      }
    });
  });

  it('registers Oni ingestion tokens as scoped wildcard secrets', function () {
    (models.getModelInfo as sinon.SinonStub).restore();
    expect(models.getModelInfo('oniPublishing')?.secretFields).to.include('sites.*.ingestion.adminToken');
  });

  describe('bootstrap', function () {
    it('should load config for brands', async function () {
      await service.bootstrap();
      // Should populate brandingAppConfigMap
      const config = service.getAppConfigurationForBrand('default');
      expect(config).to.not.be.undefined;
    });
  });

  describe('createConfig', function () {
    it('reports override presence and resets only the requested brand/key before reloading defaults', async function () {
      const destroy = sinon.stub().resolves([]);
      Object.assign(repositoryFixtures.AppConfig, { destroy });
      const branding = makeBrand();
      const defaults = Object.assign(await service.loadAppConfigurationModel('brand1'), { systemMessage: { enabled: false } });
      const refresh = sinon.stub(service, 'loadAppConfigurationModel').resolves(defaults);
      const read = sinon.stub(service, 'getAppConfigByBrandAndKey').resolves({ enabled: false });

      expect(await service.hasConfigOverride('brand1', 'systemMessage')).to.equal(false);
      expect(await service.resetConfigOverride(branding, 'systemMessage')).to.deep.equal({ enabled: false });
      expect(destroy.calledOnceWithExactly({ branding: 'brand1', configKey: 'systemMessage' })).to.equal(true);
      expect(refresh.calledOnceWithExactly('brand1')).to.equal(true);
      expect(service.brandingAppConfigMap.default).to.deep.equal(defaults);
      expect(read.calledOnceWithExactly('brand1', 'systemMessage')).to.equal(true);
      expect(destroy.calledBefore(refresh)).to.equal(true);
    });

    it('should create new config', async function () {
      // Need to populate map first or mock refreshBrandingAppConfigMap
      // We can just rely on refreshBrandingAppConfigMap calling loadAppConfigurationModel which works with mocks

      const data = { key: 'val' };
      const result = await service.createConfig('default', 'key', data);

      expect(result).to.deep.equal(data);
      expect(repositoryFixtures.AppConfig.create.called).to.be.true;
    });

    it('should throw if config exists', async function () {
      const mockDeferred = (result: unknown) => {
        const p: any = Promise.resolve(result);
        p.exec = sinon.stub().yields(null, result);
        return p;
      };

      repositoryFixtures.AppConfig.find.callsFake(() => mockDeferred([{}]));
      try {
        await service.createConfig('default', 'key', {});
        expect.fail('Should have thrown');
      } catch (e: unknown) {
        expect(e instanceof Error ? e.message : String(e)).to.contain('already exists');
      }
    });
  });

  describe('retired dashboard keys', function () {
    it('refuses generic writes to legacy dashboard configuration keys', async function () {
      for (const configKey of ['dashboardTableConfig', 'dashboardConfigLegacySnapshot']) {
        for (const write of [
          () => service.createOrUpdateConfig({ id: 'brand1', name: 'default' } as any, configKey, { recordTypes: {} }),
          () => service.createConfig('default', configKey, { recordTypes: {} }),
        ]) {
          try {
            await write();
            expect.fail('write should be refused');
          } catch (error: any) {
            expect(error.status).to.equal(410);
            expect(error.code).to.equal('legacy-operation-retired');
          }
        }
      }
      expect(repositoryFixtures.AppConfig.create.called).to.equal(false);
      expect(repositoryFixtures.AppConfig.updateOne.called).to.equal(false);
    });
  });

  describe('secret fields', function () {
    it('should mask secret fields when reading config', async function () {
      class SecretModel {
        connection = { token: 'secret-token' };
      }
      (models.getModelInfo as sinon.SinonStub).returns({
        modelName: 'SecretModel',
        class: SecretModel,
        secretFields: ['connection.token'],
      });
      repositoryFixtures.AppConfig.findOne = sinon.stub().callsFake(() => {
        const p: any = Promise.resolve({ configData: { connection: { token: 'secret-token' } } });
        p.exec = sinon.stub().yields(null, { configData: { connection: { token: 'secret-token' } } });
        return p;
      });

      const result: any = await service.getAppConfigByBrandAndKey('brand1', 'figsharePublishing');
      expect(result.connection.token).to.equal(APP_CONFIG_SECRET_MASK);
    });

    it('should preserve existing secrets when the mask placeholder is submitted', async function () {
      class SecretModel {
        connection = { token: '' };
      }
      (models.getModelInfo as sinon.SinonStub).returns({
        modelName: 'SecretModel',
        class: SecretModel,
        secretFields: ['connection.token'],
      });

      const existingRecord = { configData: { connection: { token: 'secret-token' } } };
      const updateSet = sinon.stub().callsFake((data: Record<string, unknown>) => {
        const updatedRecord = { configData: data.configData };
        const p: any = Promise.resolve(updatedRecord);
        p.exec = sinon.stub().yields(null, updatedRecord);
        return p;
      });

      repositoryFixtures.AppConfig.find = sinon.stub().callsFake(() => {
        const p: any = Promise.resolve([existingRecord]);
        p.exec = sinon.stub().yields(null, [existingRecord]);
        return p;
      });
      repositoryFixtures.AppConfig.updateOne = sinon.stub().returns({ set: updateSet });

      const result: any = await service.createOrUpdateConfig(
        { id: 'brand1', name: 'default' } as any,
        'figsharePublishing',
        { connection: { token: APP_CONFIG_SECRET_MASK } }
      );

      expect(updateSet.calledOnce).to.be.true;
      expect(updateSet.firstCall.args[0]).to.deep.equal({
        configData: { connection: { token: 'secret-token' } },
      });
      expect(result.connection.token).to.equal(APP_CONFIG_SECRET_MASK);
    });

    it('should mask and preserve SIEM destination array secrets', async function () {
      (models.getModelInfo as sinon.SinonStub).returns({
        modelName: 'SiemConfiguration',
        class: class SiemConfigurationMock {},
        secretFields: [
          'destinations[].token',
          'destinations[].password',
          'destinations[].headers.Authorization',
          'destinations[].headers.X-Splunk-Token',
        ],
      });

      const existingRecord = {
        configData: {
          enabled: true,
          destinations: [
            {
              id: 'splunk',
              name: 'Splunk',
              enabled: true,
              adapterType: 'splunk-hec-json',
              endpointUrl: 'https://splunk.example/services/collector',
              token: 'stored-token',
              password: 'stored-password',
              headers: {
                Authorization: 'Bearer stored-auth',
                'X-Splunk-Token': 'stored-splunk-token',
                Accept: 'application/json',
              },
            },
          ],
        },
      };
      const updateSet = sinon.stub().callsFake((data: Record<string, unknown>) => {
        const updatedRecord = { configData: data.configData };
        const p: any = Promise.resolve(updatedRecord);
        p.exec = sinon.stub().yields(null, updatedRecord);
        return p;
      });

      repositoryFixtures.AppConfig.find = sinon.stub().callsFake(() => {
        const p: any = Promise.resolve([existingRecord]);
        p.exec = sinon.stub().yields(null, [existingRecord]);
        return p;
      });
      repositoryFixtures.AppConfig.findOne = sinon.stub().callsFake(() => {
        const p: any = Promise.resolve(existingRecord);
        p.exec = sinon.stub().yields(null, existingRecord);
        return p;
      });
      repositoryFixtures.AppConfig.updateOne = sinon.stub().returns({ set: updateSet });

      const maskedRead: any = await service.getAppConfigByBrandAndKey('brand1', 'siem');
      expect(maskedRead.destinations[0].token).to.equal(APP_CONFIG_SECRET_MASK);
      expect(maskedRead.destinations[0].password).to.equal(APP_CONFIG_SECRET_MASK);
      expect(maskedRead.destinations[0].headers.Authorization).to.equal(APP_CONFIG_SECRET_MASK);
      expect(maskedRead.destinations[0].headers['X-Splunk-Token']).to.equal(APP_CONFIG_SECRET_MASK);
      expect(maskedRead.destinations[0].headers.Accept).to.equal('application/json');

      const result: any = await service.createOrUpdateConfig({ id: 'brand1', name: 'default' } as any, 'siem', {
        enabled: true,
        destinations: [
          {
            id: 'splunk',
            name: 'Splunk',
            enabled: true,
            adapterType: 'splunk-hec-json',
            endpointUrl: 'https://splunk.example/services/collector',
            token: APP_CONFIG_SECRET_MASK,
            password: APP_CONFIG_SECRET_MASK,
            headers: {
              Authorization: APP_CONFIG_SECRET_MASK,
              'X-Splunk-Token': APP_CONFIG_SECRET_MASK,
              Accept: 'text/plain',
            },
          },
        ],
      });

      expect(updateSet.firstCall.args[0].configData.destinations[0].token).to.equal('stored-token');
      expect(updateSet.firstCall.args[0].configData.destinations[0].password).to.equal('stored-password');
      expect(updateSet.firstCall.args[0].configData.destinations[0].headers.Authorization).to.equal(
        'Bearer stored-auth'
      );
      expect(updateSet.firstCall.args[0].configData.destinations[0].headers['X-Splunk-Token']).to.equal(
        'stored-splunk-token'
      );
      expect(updateSet.firstCall.args[0].configData.destinations[0].headers.Accept).to.equal('text/plain');
      expect(result.destinations[0].token).to.equal(APP_CONFIG_SECRET_MASK);
    });

    it('should preserve SIEM destination secrets by id when destinations are reordered', async function () {
      (models.getModelInfo as sinon.SinonStub).returns({
        modelName: 'SiemConfiguration',
        class: class SiemConfigurationMock {},
        secretFields: ['destinations[].token'],
      });

      const existingRecord = {
        configData: {
          destinations: [
            { id: 'splunk', token: 'splunk-token' },
            { id: 'otel', token: 'otel-token' },
          ],
        },
      };
      const updateSet = sinon.stub().callsFake((data: Record<string, unknown>) => {
        const updatedRecord = { configData: data.configData };
        const p: any = Promise.resolve(updatedRecord);
        p.exec = sinon.stub().yields(null, updatedRecord);
        return p;
      });

      repositoryFixtures.AppConfig.find = sinon.stub().callsFake(() => {
        const p: any = Promise.resolve([existingRecord]);
        p.exec = sinon.stub().yields(null, [existingRecord]);
        return p;
      });
      repositoryFixtures.AppConfig.updateOne = sinon.stub().returns({ set: updateSet });

      await service.createOrUpdateConfig({ id: 'brand1', name: 'default' } as any, 'siem', {
        destinations: [
          { id: 'otel', token: APP_CONFIG_SECRET_MASK },
          { id: 'splunk', token: APP_CONFIG_SECRET_MASK },
        ],
      });

      expect(updateSet.firstCall.args[0].configData.destinations[0].token).to.equal('otel-token');
      expect(updateSet.firstCall.args[0].configData.destinations[1].token).to.equal('splunk-token');
    });

    it('should prefer the most recently updated duplicate config record when loading app config', async function () {
      (models.getConfigKeys as sinon.SinonStub).returns(['doiPublishing']);
      (models.getModelInfo as sinon.SinonStub).callsFake((key: string) => {
        if (key === 'doiPublishing') {
          return {
            modelName: 'DoiPublishing',
            class: DoiPublishing,
          };
        }
        return {
          modelName: 'MockModel',
          class: class MockModel {},
        };
      });

      const duplicateRecords = [
        {
          branding: 'brand1',
          configKey: 'doiPublishing',
          updatedAt: '2026-04-15T03:00:00.000Z',
          configData: {
            enabled: true,
            defaultProfile: 'dataPublication',
            connection: {
              baseUrl: 'https://api.test.datacite.org',
              username: 'old-user',
              password: null,
              timeoutMs: 30000,
              retry: {
                maxAttempts: 3,
                baseDelayMs: 500,
                maxDelayMs: 4000,
                retryOnStatusCodes: [408, 429, 500, 502, 503, 504],
                retryOnMethods: ['get', 'put', 'patch', 'delete'],
              },
            },
            operations: {
              createEvent: 'publish',
              updateEvent: 'publish',
              allowDeleteDraft: true,
              allowStateChange: true,
            },
            profiles: {},
          },
        },
        {
          branding: 'brand1',
          configKey: 'doiPublishing',
          updatedAt: '2026-04-15T03:04:11.122Z',
          configData: {
            enabled: true,
            defaultProfile: 'dataPublication',
            connection: {
              baseUrl: 'https://api.test.datacite.org',
              username: 'new-user',
              password: 'new-password',
              timeoutMs: 30000,
              retry: {
                maxAttempts: 3,
                baseDelayMs: 500,
                maxDelayMs: 4000,
                retryOnStatusCodes: [408, 429, 500, 502, 503, 504],
                retryOnMethods: ['get', 'put', 'patch', 'delete'],
              },
            },
            operations: {
              createEvent: 'publish',
              updateEvent: 'publish',
              allowDeleteDraft: true,
              allowStateChange: true,
            },
            profiles: {},
          },
        },
      ];

      repositoryFixtures.AppConfig.find = sinon.stub().callsFake((criteria: Record<string, unknown>) => {
        const records = duplicateRecords.filter(record => {
          return Object.entries(criteria).every(([key, value]) => (record as Record<string, unknown>)[key] === value);
        });
        const p: any = Promise.resolve(records);
        p.exec = sinon.stub().yields(null, records);
        return p;
      });

      const loaded: any = await service.loadAppConfigurationModel('brand1');

      expect(loaded.doiPublishing.connection.username).to.equal('new-user');
      expect(loaded.doiPublishing.connection.password).to.equal('new-password');
    });
  });

  describe('form adapters', function () {
    it('should convert doiPublishing profiles between map and array form shapes', async function () {
      class DoiPublishingFormMock {
        static getFieldOrder() {
          return ['profiles'];
        }
      }

      (models.getModelInfo as sinon.SinonStub).callsFake((key: string) => {
        if (key === 'doiPublishing') {
          return {
            modelName: 'DoiPublishing',
            class: DoiPublishingFormMock,
            schema: {
              type: 'object',
              properties: {
                profiles: {
                  type: 'array',
                },
              },
            },
            formAdapter: {
              toForm: toDoiPublishingFormModel,
              fromForm: fromDoiPublishingFormModel,
            },
          };
        }
        return {
          modelName: 'MockModel',
          class: class MockModel {},
        };
      });

      const doiPublishing = new DoiPublishing();
      doiPublishing.profiles = {
        dataPublication: {
          enabled: true,
          label: 'Data Publication',
          metadata: {} as any,
          writeBack: {
            citationUrlPath: 'metadata.citation_url',
            citationDoiPath: 'metadata.citation_doi',
          },
          validation: {
            requireUrl: true,
            requirePublisher: true,
            requirePublicationYear: true,
            requireCreators: true,
            requireTitles: true,
          },
        } as any,
      };
      service.brandingAppConfigMap = {
        default: {
          doiPublishing,
        },
      } as any;

      const branding = { id: 'brand1', name: 'default' } as any;
      const appConfigForm: any = await service.getAppConfigForm(branding, 'doiPublishing');

      expect(Array.isArray(appConfigForm.model.profiles)).to.equal(true);
      expect(appConfigForm.model.profiles[0].name).to.equal('dataPublication');

      const savedConfig: any = await service.createConfig('default', 'doiPublishing', appConfigForm.model);
      expect(savedConfig.profiles.dataPublication).to.exist;
      expect(savedConfig.profiles.dataPublication.name).to.be.undefined;
    });
  });
});

describe('SIEM secret-header policy', () => {
  scopeRepositoryFixtures('AppConfig');
  let service: AppConfigs;
  let fixture: ReturnType<typeof domain>;
  beforeEach(() => {
    fixture = domain();
    const models = new ConfigModelRegistry();
    service = makeConfig(fixture, models);
    sinon.stub(models, 'getModelInfo').returns({ modelName: 'Siem', class: class {} });
  });
  afterEach(async () => {
    await service.close();
    sinon.restore();
  });
  const stored = {
    destinations: [
      {
        id: 'first',
        headers: {
          Authorization: 'first-auth',
          'X-Api-Key': 'first-key',
          'X-Private': 'private',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
      },
      { id: 'second', headers: { authorization: 'second-auth', 'x-api-key': 'second-key' } },
    ],
  };
  it('masks arbitrary secret headers regardless of casing and keeps Accept public', () => {
    const masked = service['maskSecretFields']('siem', stored);
    expect(masked.destinations[0].headers.Authorization).to.equal(APP_CONFIG_SECRET_MASK);
    expect(masked.destinations[0].headers['X-Api-Key']).to.equal(APP_CONFIG_SECRET_MASK);
    expect(masked.destinations[0].headers['X-Private']).to.equal(APP_CONFIG_SECRET_MASK);
    expect(masked.destinations[0].headers.Accept).to.equal('application/json');
    expect(masked.destinations[0].headers['Content-Type']).to.equal('application/json');
    expect(masked.destinations[1].headers.authorization).to.equal(APP_CONFIG_SECRET_MASK);
  });
  it('matches preserved headers by destination ID and case after reordering; explicitly clears secrets', () => {
    const merged = service['mergeSecretFields'](
      'siem',
      {
        destinations: [
          { id: 'second', headers: { Authorization: APP_CONFIG_SECRET_MASK, 'X-API-KEY': APP_CONFIG_SECRET_MASK } },
          { id: 'first', headers: { authorization: APP_CONFIG_SECRET_MASK, 'x-api-key': '__CLEAR_SECRET__' } },
          { id: 'new', headers: { Authorization: APP_CONFIG_SECRET_MASK } },
        ],
      },
      stored,
    );
    expect(_.get(merged, 'destinations[0].headers')).to.deep.equal({ Authorization: 'second-auth', 'X-API-KEY': 'second-key' });
    expect(_.get(merged, 'destinations[1].headers')).to.deep.equal({ authorization: 'first-auth' });
    expect(_.get(merged, 'destinations[2].headers')).to.deep.equal({});
  });
  it('masks configured runtime defaults when there is no stored row', async () => {
    Reflect.set(repositoryFixtures, 'AppConfig', { find: sinon.stub().resolves([]) });
    Reflect.set(fixture.config, 'brandingConfigurationDefaults', { siem: stored });
    const result = await service.getAppConfigByBrandAndKey('brand', 'siem');
    expect(JSON.stringify(result)).not.to.include('first-auth');
    expect(JSON.stringify(result)).not.to.include('first-key');
  });
  it('masks reserved literal header names in legacy stored config reads', async () => {
    const headers = JSON.parse(
      '{"constructor":"legacy-constructor","prototype":"legacy-prototype","__proto__":"legacy-proto","Accept":"visible"}'
    );
    const legacy = { destinations: [{ id: 'legacy', headers }] };
    Reflect.set(repositoryFixtures, 'AppConfig', { find: sinon.stub().resolves([{ configData: legacy }]) });
    const result = await service.getAppConfigByBrandAndKey('brand', 'siem');
    expect(JSON.stringify(result)).not.to.include('legacy-constructor');
    expect(JSON.stringify(result)).not.to.include('legacy-prototype');
    expect(JSON.stringify(result)).not.to.include('legacy-proto');
    expect(JSON.stringify(result)).to.include('visible');
    expect(headers.constructor).to.equal('legacy-constructor');
    expect(Object.getPrototypeOf(headers)).to.equal(Object.prototype);
  });
});

describe('SIEM generic AppConfig persistence validation', () => {
  scopeRepositoryFixtures('AppConfig');
  afterEach(() => {
    sinon.restore();
  });
  it('rejects invalid configuration through the registered form adapter before writes', async () => {
    const create = sinon.stub();
    const updateOne = sinon.stub();
    Reflect.set(repositoryFixtures, 'AppConfig', { find: sinon.stub().resolves([]), create, updateOne });
    const service = makeConfig(domain());
    const brand = Object.assign(new BrandingModel(), { id: 'brand', name: 'default' });
    let rejected = false;
    try {
      await service.createOrUpdateConfig(brand, 'siem', { delivery: { batchSize: -1 } });
    } catch (error) {
      rejected = error instanceof Error && error.message.includes('batchSize');
    } finally {
      await service.close();
    }
    expect(rejected).to.equal(true);
    expect(create.called).to.equal(false);
    expect(updateOne.called).to.equal(false);
  });
});

// Exercise the public persistence entry point with the real SIEM model registration.
describe('SIEM credentials remain bound to their collector target', () => {
  scopeRepositoryFixtures('AppConfig');
  const target = { id: 'one', adapterType: 'cef', endpointUrl: 'https://collector.example/ingest' };
  const stored = {
    destinations: [
      {
        ...target,
        token: 'original-token',
        password: 'original-password',
        headers: { 'X-Private': 'original-private', 'X-Api-Key': 'original-key', 'X-Test': 'original-test' },
      },
    ],
  };
  let service: AppConfigs;
  let create: sinon.SinonStub;
  let updateOne: sinon.SinonStub;
  let set: sinon.SinonStub;
  beforeEach(() => {
    service = makeConfig(domain());
    create = sinon.stub();
    set = sinon.stub().callsFake(async data => data);
    updateOne = sinon.stub().returns({ set });
    Reflect.set(repositoryFixtures, 'AppConfig', { find: sinon.stub().resolves([{ configData: stored }]), create, updateOne });
  });
  afterEach(async () => {
    await service.close();
    sinon.restore();
  });
  const brand = () => Object.assign(new BrandingModel(), { id: 'brand', name: 'default' });
  for (const change of [
    { endpointUrl: 'https://edited.example/ingest' },
    { endpointUrl: 'https://collector.example/another-path' },
    { endpointUrl: 'https://collector.example/ingest?target=edited' },
    { adapterType: 'leef' },
  ]) {
    for (const secret of [
      { token: APP_CONFIG_SECRET_MASK },
      { password: APP_CONFIG_SECRET_MASK },
      { headers: { 'x-private': APP_CONFIG_SECRET_MASK } },
      { headers: { 'x-api-key': APP_CONFIG_SECRET_MASK } },
      { headers: { 'x-test': APP_CONFIG_SECRET_MASK } },
    ]) {
      it(`rejects changed target ${JSON.stringify(change)} with ${JSON.stringify(secret)} before writes`, async () => {
        let message = '';
        try {
          await service.createOrUpdateConfig(brand(), 'siem', { destinations: [{ ...target, ...change, ...secret }] });
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        expect(message).to.include('Replace or explicitly clear every masked credential');
        expect(create.called).to.equal(false);
        expect(updateOne.called).to.equal(false);
      });
    }
  }
  it('masks custom X-Test headers on public reads and restores their masks on same-target saves', async () => {
    const config = {
      destinations: [
        {
          ...target,
          headers: {
            'X-Test': 'staging-secret',
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'ReDBox',
          },
        },
      ],
    };
    Reflect.set(repositoryFixtures, 'AppConfig', {
      find: sinon.stub().resolves([{ configData: config }]),
      create,
      updateOne,
    });
    const masked = normalizeSiemConfiguration(await service.getAppConfigByBrandAndKey('brand', 'siem'));
    const headers = masked.destinations[0].headers;
    if (!headers) throw new Error('Missing masked SIEM headers');
    expect(headers['X-Test']).to.equal(APP_CONFIG_SECRET_MASK);
    expect(headers.Accept).to.equal('application/json');
    expect(headers['Content-Type']).to.equal('application/json');
    expect(headers['User-Agent']).to.equal('ReDBox');
    expect(JSON.stringify(masked)).not.to.include('staging-secret');
    await service.createOrUpdateConfig(brand(), 'siem', {
      destinations: [{ ...target, headers: { 'x-test': APP_CONFIG_SECRET_MASK, Accept: 'text/plain' } }],
    });
    expect(set.firstCall.args[0].configData.destinations[0].headers).to.deep.equal({
      'x-test': 'staging-secret',
      Accept: 'text/plain',
    });
  });
  it('saves an adapter switch with hidden credentials omitted and visible credentials replaced', async () => {
    await service.createOrUpdateConfig(brand(), 'siem', {
      destinations: [
        {
          ...target,
          adapterType: 'splunk-hec-json',
          token: 'replacement-token',
          headers: { 'X-Private': '', 'X-Api-Key': '' },
        },
      ],
    });
    const destination = set.firstCall.args[0].configData.destinations[0];
    expect(destination.token).to.equal('replacement-token');
    expect(destination.password).to.equal(undefined);
    expect(destination.headers).to.deep.equal({ 'X-Private': '', 'X-Api-Key': '' });
    expect(JSON.stringify(destination)).not.to.include('original-');
  });
  it('saves a token-to-text adapter switch without restoring the omitted token', async () => {
    Reflect.set(repositoryFixtures, 'AppConfig', {
      find: sinon
        .stub()
        .resolves([
          { configData: { destinations: [{ ...target, adapterType: 'splunk-hec-json', token: 'original-token' }] } },
        ]),
      create,
      updateOne,
    });
    await service.createOrUpdateConfig(brand(), 'siem', {
      destinations: [{ ...target, username: 'replacement-user', password: 'replacement-password' }],
    });
    const destination = set.firstCall.args[0].configData.destinations[0];
    expect(destination.adapterType).to.equal('cef');
    expect(destination.token).to.equal(undefined);
    expect(destination.username).to.equal('replacement-user');
    expect(destination.password).to.equal('replacement-password');
    expect(JSON.stringify(destination)).not.to.include('original-token');
  });
  it('allows explicit replacement and clearing of credentials for an edited target', async () => {
    await service.createOrUpdateConfig(brand(), 'siem', {
      destinations: [
        {
          ...target,
          endpointUrl: 'https://edited.example/ingest',
          token: 'replacement-token',
          password: '__CLEAR_SECRET__',
          headers: { 'X-Private': '__CLEAR_SECRET__', 'X-Api-Key': 'replacement-key' },
        },
      ],
    });
    const destination = set.firstCall.args[0].configData.destinations[0];
    expect(destination.token).to.equal('replacement-token');
    expect(destination.password).to.equal(undefined);
    expect(destination.headers).to.deep.equal({ 'X-Api-Key': 'replacement-key' });
    expect(JSON.stringify(destination)).not.to.include('original-');
  });
  it('rejects moving masked runtime-default credentials on the first persisted save', async () => {
    Reflect.set(repositoryFixtures, 'AppConfig', { find: sinon.stub().resolves([]), create, updateOne });
    service.brandingAppConfigMap.default = Object.assign(service.getAppConfigurationForBrand('default'), { siem: stored });
    let message = '';
    try {
      await service.createOrUpdateConfig(brand(), 'siem', {
        destinations: [{ ...target, endpointUrl: 'https://edited.example/ingest', token: APP_CONFIG_SECRET_MASK }],
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).to.include('Replace or explicitly clear');
    expect(create.called).to.equal(false);
    expect(updateOne.called).to.equal(false);
  });
  it('rejects retained SIEM credentials when the destination target changes', () => {
    expect(() => service['mergeSecretFields']('siem', {
      destinations: [{ ...target, endpointUrl: 'https://edited.example/ingest',
        token: APP_CONFIG_SECRET_RETAIN_PREFIX + JSON.stringify(['destinations', '0', 'token']) }],
    }, stored)).to.throw('Replace or explicitly clear');
    expect(set.called).to.equal(false);
  });

  it('preserves same-target masks through routine edits and header casing changes', async () => {
    await service.createOrUpdateConfig(brand(), 'siem', {
      destinations: [
        {
          ...target,
          name: 'Renamed collector',
          enabled: false,
          token: APP_CONFIG_SECRET_MASK,
          password: APP_CONFIG_SECRET_MASK,
          headers: { 'x-private': APP_CONFIG_SECRET_MASK },
        },
      ],
    });
    const destination = set.firstCall.args[0].configData.destinations[0];
    expect(destination.token).to.equal('original-token');
    expect(destination.password).to.equal('original-password');
    expect(destination.headers).to.deep.equal({ 'x-private': 'original-private' });
  });
  it('returns a 400 from generic AppConfig save for credential target validation errors', async () => {
    const save = sinon
      .stub(service, 'createOrUpdateConfig')
      .rejects(new SiemConfigurationError('Replace or explicitly clear every masked credential'));
    await configurationHttp(service, async request => {
      const response = await request('POST', '/appconfig/form/siem', stored);
      expect(response.status).to.equal(400);
      expect(JSON.stringify(response.body)).to.contain('Replace or explicitly clear every masked credential');
      sinon.assert.calledOnce(save);
    });
  });
});
