import { strict as assert } from 'node:assert';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import * as sinon from 'sinon';
import {
  AppConfigs,
  type AppConfigsInput,
  ConfigModelRegistry,
  AppConfigAlreadyExistsError,
  APP_CONFIG_SECRET_MASK as mask,
  APP_CONFIG_SECRET_CLEAR as clear,
} from '../../src/configuration';
import type {
  AppConfiguration,
  SecretLeaseRepository,
} from '../../src/persistence/configuration/ConfigurationRepositories';
import { BrandingModel } from '../../src/model/storage/BrandingModel';

const primary = Object.assign(new BrandingModel(), { id: 'one', name: 'first' });
const other = Object.assign(new BrandingModel(), { id: 'two', name: 'second' });

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release };
}

describe('Injected AppConfigs', () => {
  const sandbox = sinon.createSandbox();
  const apps = new Set<AppConfigs>();

  afterEach(async () => {
    for (const app of apps) await app.close();
    apps.clear();
    sandbox.restore();
  });

  function fixture(testIntegrationConnection?: AppConfigsInput['testIntegrationConnection']) {
    const rows: AppConfiguration[] = [];
    const models = new ConfigModelRegistry();
    const repository: AppConfigsInput['repository'] = {
      get secretLeases(): SecretLeaseRepository {
        throw new Error('unexpected lease');
      },
      appConfigs: {
        async listForBrand(id, key) {
          return structuredClone(rows.filter(row => row.branding === id && (!key || row.configKey === key)));
        },
        async findForBrandAndKey(id, key) {
          return (await this.listForBrand(id, key))[0] ?? null;
        },
        async createConfiguration({ branding, configKey, configData }) {
          assert(branding && configKey);
          const row = { id: String(rows.length), branding, configKey, configData: structuredClone(configData) };
          rows.push(row);
          return row;
        },
        async replaceForBrandAndKey(id, key, data) {
          const row = rows.find(item => item.branding === id && item.configKey === key);
          if (!row) return null;
          row.configData = structuredClone(data);
          return row;
        },
        async removeForBrandAndKey(id, key) {
          for (const row of [...rows])
            if (row.branding === id && row.configKey === key) rows.splice(rows.indexOf(row), 1);
        },
      },
    };
    const app = new AppConfigs({
      config: { appConfigSecrets: { region: 'ap-southeast-2' } },
      models,
      repository,
      log: nothingLogger,
      availableBrands: () => [primary.name, other.name],
      getBrand(name) {
        const brand = [primary, other].find(item => item.name === name);
        assert(brand);
        return brand;
      },
      testIntegrationConnection,
    });
    apps.add(app);
    return { app, rows, models, repo: repository.appConfigs };
  }

  it('waits for schemas and propagates rejection before any brand reads', async () => {
    const { app, repo } = fixture();
    const read = sandbox.spy(repo, 'listForBrand');
    const ready = gate();
    const failure = new Error('schema');
    sandbox.stub(app, 'initAllConfigFormSchemas').onFirstCall().returns(ready.promise).onSecondCall().rejects(failure);
    const start = app.initialize();
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.notCalled(read);
    ready.release();
    await start;
    sinon.assert.calledTwice(read);
    await assert.rejects(app.initialize(), error => error === failure);
    sinon.assert.calledTwice(read);
  });

  it('isolates registered defaults and round trips custom form adapters without mutating inputs', async () => {
    const { app } = fixture();
    await app.initialize();
    app.registerConfigModel({
      key: 'extra',
      modelName: 'Extra',
      class: class {
        items: string[] = [];
      },
      schema: { properties: { display: {} } },
      formAdapter: {
        fromForm: value => ({ items: [Reflect.get(Object(value), 'display')] }),
        toForm: value => ({ display: Reflect.get(Object(value), 'items')[0] }),
      },
    });
    const first = Reflect.get(app.brandingAppConfigMap.first, 'extra');
    first.items.push('one');
    assert.deepEqual(Reflect.get(app.brandingAppConfigMap.second, 'extra').items, []);
    assert.equal(fixture().models.getModelInfo('extra'), undefined);
    const draft = { display: 'saved' };
    await app.createConfig('first', 'extra', draft);
    assert.deepEqual(draft, { display: 'saved' });
    const form = await app.getAppConfigForm(primary, 'extra');
    assert.deepEqual(form.model, draft);
    assert.deepEqual(form.fieldOrder, ['display']);
    assert.equal(form.hasOverride, true);
    await assert.rejects(app.createConfig('first', 'extra', {}), AppConfigAlreadyExistsError);
    assert.deepEqual(await app.resetConfig(primary, 'extra'), { reset: true });
    assert.equal(await app.hasConfigOverride('one', 'extra'), false);
  });

  it('rejects unsafe, retired and invalid values before persistence and normalizes authorized rules', async () => {
    const { app, rows, repo } = fixture();
    const remove = sandbox.spy(repo, 'removeForBrandAndKey');
    for (const key of ['dashboardTableConfig', 'dashboardConfigLegacySnapshot']) {
      await assert.rejects(app.createConfig('first', key, {}), { status: 410 });
      await assert.rejects(app.resetConfigOverride(primary, key), { status: 410 });
    }
    sinon.assert.notCalled(remove);
    await assert.rejects(app.createConfig('first', 'nested.key', {}), /safe/);
    await assert.rejects(app.createOrUpdateConfig(primary, 'systemMessage', { style: 'bad' }), { status: 400 });
    await assert.rejects(app.createOrUpdateConfig(primary, 'oniPublishing', { sites: 'sensitive' }), {
      status: 400,
      message: 'Invalid integration configuration',
    });
    await assert.rejects(app.createConfig('first', 'authorizedDomainsEmails', { emailsOidc: [true] }), { status: 400 });
    assert.equal(rows.length, 0);
    await app.createConfig('first', 'authorizedDomainsEmails', {
      domainsAaf: [' A.invalid. ', 'a.invalid'],
      emailsOidc: [' A@B.invalid '],
    });
    assert.deepEqual(rows[0].configData, { domainsAaf: ['a.invalid'], emailsOidc: ['a@b.invalid'] });
    assert.equal((await app.getAppConfigForm(primary, 'authorizedDomainsEmails')).sections?.length, 2);
  });

  it('loads the latest row and isolates wildcard generation keys by brand ID', async () => {
    const { app, rows } = fixture();
    for (const year of ['2025', '2024'])
      rows.push({
        id: year,
        branding: 'one',
        configKey: 'systemMessage',
        updatedAt: year + '-01-01',
        configData: { title: year },
      });
    await app.initialize();
    assert.deepEqual(await app.getAppConfigByBrandAndKey('one', 'systemMessage'), { title: '2025' });
    await app.setGenerationProviderKey('one', 'provider-a', 'opaque');
    await app.setGenerationProviderKey('one', 'provider-b', 'other');
    assert.equal(app.getGenerationProviderKey('one', 'provider-a'), 'opaque');
    assert.equal(app.getGenerationProviderKey('two', 'provider-a'), '');
    assert.deepEqual(app.getMaskedAppConfigurationForBrand('first', 'generationProviderSecrets'), {
      keys: { 'provider-a': mask, 'provider-b': mask },
    });
    await app.setGenerationProviderKey('one', 'provider-a', '');
    assert.equal(app.getGenerationProviderKey('one', 'provider-a'), '');
    assert.equal(app.getGenerationProviderKey('one', 'provider-b'), 'other');
    assert.throws(() => app.getGenerationProviderKey('missing', 'provider-a'), /Unknown brand/);
  });

  it('rebases concurrent publications and releases a failed write without publishing it', async () => {
    const { app, repo } = fixture();
    const started = gate(),
      release = gate();
    const create = repo.createConfiguration.bind(repo);
    sandbox.stub(repo, 'createConfiguration').callsFake(async row => {
      if (row.configKey === 'firstKey') {
        started.release();
        await release.promise;
      }
      return create(row);
    });
    const pending = app.createConfig('first', 'firstKey', { value: 1 });
    await started.promise;
    await app.createConfig('first', 'secondKey', { value: 2 });
    release.release();
    await pending;
    const failedWrite = sandbox.stub(repo, 'replaceForBrandAndKey').rejects(new Error('write'));
    await assert.rejects(app.createOrUpdateConfig(primary, 'firstKey', { value: 3 }), /write/);
    failedWrite.restore();
    assert.deepEqual(app.getMaskedAppConfigurationForBrand('first', 'firstKey'), { value: 1 });
    await app.createOrUpdateConfig(primary, 'firstKey', { value: 4 });
    assert.deepEqual(app.getMaskedAppConfigurationForBrand('first', 'firstKey'), { value: 4 });
    assert.deepEqual(app.getMaskedAppConfigurationForBrand('first', 'secondKey'), { value: 2 });
  });

  it('binds masked SIEM credentials to the original target and clears explicitly', async () => {
    const { app, rows } = fixture();
    const destination = {
      id: 'one',
      name: 'One',
      enabled: false,
      adapterType: 'cef',
      endpointUrl: 'https://collector.invalid/ingest',
    };
    await app.createConfig('first', 'siem', { destinations: [{ ...destination, token: 'opaque' }] });
    const edited = { ...destination, endpointUrl: 'https://other.invalid/ingest' };
    await assert.rejects(
      app.createOrUpdateConfig(primary, 'siem', { destinations: [{ ...edited, token: mask }] }),
      /Replace or explicitly clear/
    );
    assert(JSON.stringify(rows).includes('opaque'));
    await app.createOrUpdateConfig(primary, 'siem', { destinations: [{ ...edited, token: clear }] });
    assert(!JSON.stringify(rows).includes('opaque'));
  });

  it('injects only the connection probe, scopes rate limits and redacts thrown errors', async () => {
    const probe = sandbox.stub().rejects(new Error('private'));
    const { app } = fixture(probe);
    await app.createConfig('first', 'figsharePublishing', { connection: { token: 'private' } });
    await assert.rejects(app.testConnection('first', 'user', 'figsharePublishing', { connection: { token: mask } }), {
      message: 'Connection test failed',
    });
    assert.equal(probe.firstCall.args[1].connection.token, 'private');
    assert((await app.testConnection('first', 'user', 'doiPublishing')).retryAfter);
    sinon.assert.calledOnce(probe);
    await assert.rejects(app.testConnection('second', 'user', 'doiPublishing'), /Connection test failed/);
    sinon.assert.calledTwice(probe);
    await app.close();
    await assert.rejects(app.testConnection('first', 'user', 'doiPublishing'), /Connection test failed/);
    sinon.assert.calledThrice(probe);
    await assert.rejects(fixture().app.testConnection('first', 'user', 'doiPublishing'), /unavailable/);
  });

  it('keeps secret clients independent and closes them once after hydration', async () => {
    const send = sandbox.stub(SecretsManagerClient.prototype, 'send');
    const destroy = sandbox.stub(SecretsManagerClient.prototype, 'destroy');
    const a = fixture(),
      b = fixture();
    for (const [index, owner] of [a, b].entries()) {
      send.onCall(index).resolves({ SecretString: String(index) });
      owner.rows.push({
        id: 'ref',
        branding: 'one',
        configKey: 'generationProviderSecrets',
        configData: {
          keys: { provider: { $appConfigSecret: { provider: 'aws-secrets-manager', arn: 'arn:offline:field' } } },
        },
      });
      await owner.app.initialize();
      assert.equal(owner.app.getGenerationProviderKey('one', 'provider'), String(index));
    }
    assert.notEqual(send.thisValues[0], send.thisValues[1]);
    await a.app.close();
    await a.app.close();
    sinon.assert.calledOnce(destroy);
    assert.equal(destroy.firstCall.thisValue, send.thisValues[0]);
    assert.deepEqual(a.app.brandingAppConfigMap, {});
    assert.deepEqual(a.app.modelSchemaMap, {});
    assert.equal(b.app.getGenerationProviderKey('one', 'provider'), '1');
  });

  it('rejects a missing generation replacement without publishing or disclosing it and permits retry', async () => {
    const { app, repo } = fixture();
    await app.setGenerationProviderKey('one', 'provider', 'original');
    const conflict = sandbox.stub(repo, 'replaceForBrandAndKey').resolves(null);
    await assert.rejects(app.setGenerationProviderKey('one', 'provider', 'unpersisted'), {
      message: 'AppConfig update failed',
    });
    assert.equal(app.getGenerationProviderKey('one', 'provider'), 'original');
    conflict.restore();
    await app.setGenerationProviderKey('one', 'provider', 'retried');
    assert.equal(app.getGenerationProviderKey('one', 'provider'), 'retried');
  });

  it('orders an override reset after a pending create and returns the masked default', async () => {
    const { app, repo, rows } = fixture();
    app.registerConfigModel({
      key: 'custom',
      modelName: 'Custom',
      schema: {},
      class: class {
        token = 'default-token';
      },
      secretFields: ['token'],
    });
    const entered = gate(),
      resume = gate();
    const create = repo.createConfiguration.bind(repo);
    sandbox.stub(repo, 'createConfiguration').callsFake(async data => {
      entered.release();
      await resume.promise;
      return create(data);
    });
    const remove = sandbox.spy(repo, 'removeForBrandAndKey');
    const pending = app.createConfig('first', 'custom', { token: 'override' });
    await entered.promise;
    const reset = app.resetConfigOverride(primary, 'custom');
    await new Promise(resolve => setImmediate(resolve));
    const early = remove.called;
    resume.release();
    const [, answer] = await Promise.all([pending, reset]);
    assert.equal(early, false);
    sinon.assert.calledOnce(remove);
    assert.equal(rows.length, 0);
    assert.equal(Reflect.get(Object(answer), 'token'), mask);
    assert.equal(Reflect.get(app.brandingAppConfigMap.first, 'custom').token, 'default-token');
  });

  it('rebases a paused override reload on independent writes and resets including presence metadata', async () => {
    const { app, repo } = fixture();
    await app.createConfig('first', 'systemMessage', { title: 'override' });
    await app.createConfig('first', 'authorizedDomainsEmails', { enabled: true });
    const entered = gate(),
      resume = gate();
    const list = repo.listForBrand.bind(repo);
    sandbox.stub(repo, 'listForBrand').callsFake(async (id, key) => {
      const snapshot = await list(id, key);
      if (!key) {
        entered.release();
        await resume.promise;
      }
      return snapshot;
    });
    const reset = app.resetConfigOverride(primary, 'systemMessage');
    await entered.promise;
    try {
      await app.setGenerationProviderKey('one', 'provider', 'concurrent');
      await app.resetConfig(primary, 'authorizedDomainsEmails');
    } finally {
      resume.release();
    }
    await reset;
    assert.equal(app.getGenerationProviderKey('one', 'provider'), 'concurrent');
    const cache = app.getAppConfigurationForBrand('first');
    assert.notEqual(Reflect.get(cache, 'systemMessage').title, 'override');
    assert.notEqual(cache.authorizedDomainsEmails?.enabled, true);
    assert.deepEqual(
      Reflect.get(cache, Symbol.for('redbox.appConfig.presentKeys')),
      new Set(['generationProviderSecrets'])
    );
  });

  for (const previous of [false, true]) {
    it(`fences override deletion for ${previous ? 'previous bundle references' : 'shared bundles'} and releases after conflicts`, async () => {
      const { repo, rows, models } = fixture();
      const acquire = sandbox
        .stub()
        .onFirstCall()
        .rejects(Object.assign(new Error('busy'), { code: 11000 }))
        .onSecondCall()
        .resolves()
        .onThirdCall()
        .resolves();
      const renew = sandbox.stub().onFirstCall().resolves(false).onSecondCall().resolves(true);
      const release = sandbox.stub().resolves(true);
      const leases: SecretLeaseRepository = {
        acquire,
        renew,
        release,
        inspect: async () => ({ expiresAt: Date.now() + 120000 }),
        publishToken: async () => {
          throw new Error('unexpected publish');
        },
      };
      const app = new AppConfigs({
        models,
        log: nothingLogger,
        repository: { appConfigs: repo, secretLeases: leases },
        config: {
          appConfigSecrets: {
            region: 'ap-southeast-2',
            provider: previous ? 'database' : 'aws-secrets-manager',
            layout: previous ? 'per-field' : 'brand-json',
          },
        },
        availableBrands: () => ['first'],
        getBrand: () => primary,
      });
      apps.add(app);
      const ref = { $appConfigSecret: { provider: 'aws-secrets-manager', arn: 'arn:offline:bundle', key: 'field' } };
      rows.push({
        id: 'row',
        branding: 'one',
        configKey: 'generationProviderSecrets',
        configData: { keys: { provider: previous ? ref : 'original' } },
      });
      const remove = sandbox.spy(repo, 'removeForBrandAndKey');
      const reset = () => app.resetConfigOverride(primary, 'generationProviderSecrets');
      await assert.rejects(reset(), /in progress/);
      sinon.assert.notCalled(release);
      await assert.rejects(reset(), /lost or aborted/);
      sinon.assert.calledOnce(release);
      sinon.assert.notCalled(remove);
      assert.equal(rows.length, 1);
      await reset();
      sinon.assert.calledThrice(acquire);
      sinon.assert.calledTwice(renew);
      sinon.assert.calledTwice(release);
      sinon.assert.calledOnce(remove);
      assert.equal(rows.length, 0);
    });
  }
});
