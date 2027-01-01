let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry.js';
let ConfigModels: ConfigModelRegistry;
beforeEach(() => {
  ConfigModels = new ConfigModelRegistry();
});

describe('ConfigModels', function () {
  class TestConfigClass {}

  describe('getModelInfo', function () {
    it('should return model info for known key', function () {
      const info = ConfigModels.getModelInfo('systemMessage');
      expect(info).to.have.property('modelName', 'SystemMessage');
    });

    it('should expose a form adapter for doiPublishing', function () {
      const info = ConfigModels.getModelInfo('doiPublishing');
      expect(info).to.have.property('formAdapter');
      expect(info?.formAdapter?.toForm).to.be.a('function');
      expect(info?.formAdapter?.fromForm).to.be.a('function');
    });

    it('should return undefined for unknown key', function () {
      const info = ConfigModels.getModelInfo('unknown');
      expect(info).to.be.undefined;
    });

    it('should return model info for webAnalytics with class and schema', function () {
      const info = ConfigModels.getModelInfo('webAnalytics');
      expect(info).to.have.property('modelName', 'WebAnalytics');
      expect(info?.class).to.be.a('function');
      expect(info?.schema).to.be.an('object');
    });
  });

  describe('getConfigKeys', function () {
    it('should return array of keys', function () {
      const keys = ConfigModels.getConfigKeys();
      expect(keys).to.be.an('array');
      expect(keys).to.include('systemMessage');
      expect(keys).to.include('menu');
      expect(keys).to.include('doiPublishing');
      expect(keys).to.include('oniPublishing');
      expect(keys).to.include('webAnalytics');
      expect(keys).to.not.include('datapubs');
    });
  });

  describe('register', function () {
    it('should register new model', function () {
      ConfigModels.register('newModel', { modelName: 'NewModel', class: TestConfigClass, schema: {} });
      const info = ConfigModels.getModelInfo('newModel');
      expect(info).to.have.property('modelName', 'NewModel');
    });

    it('should override existing model if preventOverride is false', function () {
      const original = ConfigModels.getModelInfo('menu');
      try {
        ConfigModels.register('menu', { modelName: 'Overridden', class: TestConfigClass, schema: {} });
        const info = ConfigModels.getModelInfo('menu');
        expect(info).to.have.property('modelName', 'Overridden');
      } finally {
        // Restore the original model so other tests can access it.
        if (original) {
          ConfigModels.register('menu', original);
        }
      }
    });

    it('should not override if preventOverride is true', function () {
      // Revert menu override first (or assume test order)
      // Since it's static, order matters.
      // I can't easily revert static state without clearing the map, which is private.
      // But I can register a new key.

      ConfigModels.register('uniqueKey', { modelName: 'Original', class: TestConfigClass, schema: {} });
      ConfigModels.register(
        'uniqueKey',
        { modelName: 'New', class: TestConfigClass, schema: {} },
        { preventOverride: true }
      );

      const info = ConfigModels.getModelInfo('uniqueKey');
      expect(info).to.have.property('modelName', 'Original');
    });
  });
});
