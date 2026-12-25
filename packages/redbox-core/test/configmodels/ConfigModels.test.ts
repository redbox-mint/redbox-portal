import { createRequire } from 'node:module';

// Exercise real static registration without leaving extension keys in the shared module.
function isolatedConfigModels() {
  const id = require.resolve('../../src/configmodels/ConfigModels');
  const cached = require.cache[id];
  delete require.cache[id];
  try {
    const module: typeof import('../../src/configmodels/ConfigModels') = createRequire(__filename)(id);
    return module.ConfigModels;
  } finally {
    if (cached) require.cache[id] = cached;
    else delete require.cache[id];
  }
}

import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry';

describe('ConfigModels', function () {
  let expect: Chai.ExpectStatic;
  before(async () => {
    ({ expect } = await import('chai'));
  });

  class TestConfigClass {}

  describe('getModelInfo', function () {
    it('should return model info for known key', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        const info = ConfigModels.getModelInfo('systemMessage');
        expect(info).to.have.property('modelName', 'SystemMessage');
      }
    });

    it('should expose a form adapter for doiPublishing', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        const info = ConfigModels.getModelInfo('doiPublishing');
        expect(info).to.have.property('formAdapter');
        expect(info?.formAdapter?.toForm).to.be.a('function');
        expect(info?.formAdapter?.fromForm).to.be.a('function');
      }
    });

    it('should return undefined for unknown key', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        const info = ConfigModels.getModelInfo('unknown');
        expect(info).to.equal(undefined);
      }
    });

    it('should return model info for webAnalytics with class and schema', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        const info = ConfigModels.getModelInfo('webAnalytics');
        expect(info).to.have.property('modelName', 'WebAnalytics');
        expect(info?.class).to.be.a('function');
        expect(info?.schema).to.be.an('object');
      }
    });
  });

  describe('getConfigKeys', function () {
    it('should return array of keys', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        const keys = ConfigModels.getConfigKeys();
        expect(keys).to.be.an('array');
        expect(keys).to.include('systemMessage');
        expect(keys).to.include('menu');
        expect(keys).to.include('doiPublishing');
        expect(keys).to.include('oniPublishing');
        expect(keys).to.include('webAnalytics');
        expect(keys).to.not.include('datapubs');
      }
    });
  });

  describe('register', function () {
    it('should register new model', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        ConfigModels.register('newModel', { modelName: 'NewModel', class: TestConfigClass });
        const info = ConfigModels.getModelInfo('newModel');
        expect(info).to.have.property('modelName', 'NewModel');
      }
    });

    it('should override existing model if preventOverride is false', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        const original = ConfigModels.getModelInfo('menu');
        try {
          ConfigModels.register('menu', { modelName: 'Overridden', class: TestConfigClass });
          const info = ConfigModels.getModelInfo('menu');
          expect(info).to.have.property('modelName', 'Overridden');
        } finally {
          // Restore the original model so other tests can access it.
          if (original) {
            ConfigModels.register('menu', original);
          }
        }
      }
    });

    it('should not override if preventOverride is true', function () {
      for (const ConfigModels of [isolatedConfigModels(), new ConfigModelRegistry()]) {
        ConfigModels.register('uniqueKey', { modelName: 'Original', class: TestConfigClass });
        ConfigModels.register('uniqueKey', { modelName: 'New', class: TestConfigClass }, { preventOverride: true });

        const info = ConfigModels.getModelInfo('uniqueKey');
        expect(info).to.have.property('modelName', 'Original');
      }
    });
  });
});
