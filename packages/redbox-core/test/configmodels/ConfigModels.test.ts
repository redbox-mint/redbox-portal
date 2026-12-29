import { ConfigModelRegistry as PublicRegistry } from '../../src/configuration';
import { ConfigModelRegistry } from '../../src/configuration/ConfigModelRegistry';

describe('ConfigModels', function () {
  let expect: Chai.ExpectStatic;
  before(async () => {
    ({ expect } = await import('chai'));
  });

  class TestConfigClass {}

  describe('getModelInfo', function () {
    it('should return model info for known key', function () {
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        const info = registry.getModelInfo('systemMessage');
        expect(info).to.have.property('modelName', 'SystemMessage');
      }
    });

    it('should expose a form adapter for doiPublishing', function () {
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        const info = registry.getModelInfo('doiPublishing');
        expect(info).to.have.property('formAdapter');
        expect(info?.formAdapter?.toForm).to.be.a('function');
        expect(info?.formAdapter?.fromForm).to.be.a('function');
      }
    });

    it('should return undefined for unknown key', function () {
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        const info = registry.getModelInfo('unknown');
        expect(info).to.equal(undefined);
      }
    });

    it('should return model info for webAnalytics with class and schema', function () {
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        const info = registry.getModelInfo('webAnalytics');
        expect(info).to.have.property('modelName', 'WebAnalytics');
        expect(info?.class).to.be.a('function');
        expect(info?.schema).to.be.an('object');
      }
    });
  });

  describe('getConfigKeys', function () {
    it('should return array of keys', function () {
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        const keys = registry.getConfigKeys();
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
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        registry.register('newModel', { modelName: 'NewModel', class: TestConfigClass });
        const info = registry.getModelInfo('newModel');
        expect(info).to.have.property('modelName', 'NewModel');
      }
    });

    it('should override existing model if preventOverride is false', function () {
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        const original = registry.getModelInfo('menu');
        try {
          registry.register('menu', { modelName: 'Overridden', class: TestConfigClass });
          const info = registry.getModelInfo('menu');
          expect(info).to.have.property('modelName', 'Overridden');
        } finally {
          // Verify that restoring the original registration preserves identity.
          if (original) {
            registry.register('menu', original);
            expect(registry.getModelInfo('menu')).to.equal(original);
          }
        }
      }
    });

    it('should not override if preventOverride is true', function () {
      for (const registry of [new PublicRegistry(), new ConfigModelRegistry()]) {
        registry.register('uniqueKey', { modelName: 'Original', class: TestConfigClass });
        registry.register('uniqueKey', { modelName: 'New', class: TestConfigClass }, { preventOverride: true });

        const info = registry.getModelInfo('uniqueKey');
        expect(info).to.have.property('modelName', 'Original');
      }
    });
  });
});
