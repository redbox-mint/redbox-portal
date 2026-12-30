import { sourceDirectory } from './support/source-paths.js';
import assert from 'node:assert/strict';
import path from 'node:path';
import * as TJS from 'typescript-json-schema';
import { ConfigModelRegistry, type ConfigModelInfo } from '../src/configuration/ConfigModelRegistry.js';
import { PDFGEN_CONFIG_MODEL } from '../../sails-hook-redbox-pdfgen/src/api/configmodels/PDFGenConfig.js';
import generatedSchemas from './fixtures/app-config-tjs-schemas.json' with { type: 'json' };

let ConfigModels: ConfigModelRegistry;
beforeEach(() => {
  ConfigModels = new ConfigModelRegistry();
});
let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));

describe('ConfigModels', function () {
  it('should get existing config keys', () => {
    const keys = ConfigModels.getConfigKeys();
    expect(keys).to.be.an('array');
    expect(keys).to.include('systemMessage');
    expect(keys).to.include('authorizedDomainsEmails');
    expect(keys).to.include('menu');
    expect(keys).to.include('homePanels');
    expect(keys).to.include('adminSidebar');
  });

  it('should get model info for existing key', () => {
    const modelInfo = ConfigModels.getModelInfo('systemMessage');
    expect(modelInfo).to.not.be.null;
    expect(modelInfo.modelName).to.equal('SystemMessage');
    expect(modelInfo.title).to.equal('admin-nav-system-msg');
    expect(modelInfo.descriptionKey).to.equal('admin-config-description-systemMessage');
    expect(modelInfo.class).to.not.be.undefined;
  });

  it('should return undefined for non-existing key', () => {
    const modelInfo = ConfigModels.getModelInfo('nonExistentKey');
    expect(modelInfo).to.be.undefined;
  });

  it('should expose a static schema for every bundled config model', () => {
    for (const key of ConfigModels.getConfigKeys()) {
      expect(ConfigModels.getModelInfo(key), key).to.have.property('schema').that.is.an('object');
      expect(ConfigModels.getModelInfo(key), key).not.to.have.property('tsGlob');
    }
    expect(PDFGEN_CONFIG_MODEL).to.have.property('schema').that.is.an('object');
    expect(PDFGEN_CONFIG_MODEL).not.to.have.property('tsGlob');
  });

  it('matches the historical TJS schema generation fixture for every bundled config model', function () {
    this.timeout(120_000);
    const models: { key: string; modelName: string; file: string }[] = ConfigModels.getConfigKeys().map(key => {
      const { modelName } = ConfigModels.getModelInfo(key);
      return {
        key,
        modelName,
        file: path.join(sourceDirectory(import.meta.dirname), '../src/configmodels', modelName + '.ts'),
      };
    });
    const { key, modelName } = PDFGEN_CONFIG_MODEL;
    models.push({
      key,
      modelName,
      file: path.join(
        sourceDirectory(import.meta.dirname),
        '../../sails-hook-redbox-pdfgen/src/api/configmodels/PDFGenConfig.ts'
      ),
    });
    // The default TJS compiler options cannot resolve the model imports with today's dependencies.
    // Keep the old schema settings while enabling lodash interop and Puppeteer's private fields.
    const program = TJS.getProgramFromFiles(
      models.map(model => model.file),
      { esModuleInterop: true, target: 'ES2022', types: ['node'] }
    );
    const generator = TJS.buildGenerator(program, {});
    assert(generator);
    assert.deepEqual(Object.keys(generatedSchemas).sort(), models.map(model => model.key).sort());
    for (const { key, modelName } of models) {
      // Compare JSON values, which omit undefined properties on the generator's internal objects.
      assert.deepEqual(
        JSON.parse(JSON.stringify(generator.getSchemaForSymbol(modelName))),
        Reflect.get(generatedSchemas, key),
        key
      );
    }
  });

  it('should register a new config model', () => {
    const mockClass = class TestConfigModel {
      [key: string]: any;
      constructor() {
        this.testProperty = 'default';
      }
    };

    const modelInfo = {
      modelName: 'TestConfigModel',
      title: 'Test Config Model',
      class: mockClass,
      schema: {},
    };

    ConfigModels.register('testConfig', modelInfo);

    const retrievedInfo = ConfigModels.getModelInfo('testConfig');
    expect(retrievedInfo).to.deep.equal(modelInfo);

    const keys = ConfigModels.getConfigKeys();
    expect(keys).to.include('testConfig');
  });

  it('should register a config model with schema', () => {
    const mockClass = class TestConfigWithSchema {
      [key: string]: any;
      constructor() {
        this.schemaProperty = 'test';
      }
    };

    const mockSchema = {
      type: 'object',
      properties: {
        schemaProperty: { type: 'string' },
      },
    };

    const modelInfo = {
      modelName: 'TestConfigWithSchema',
      class: mockClass,
      schema: mockSchema,
    };

    ConfigModels.register('testConfigWithSchema', modelInfo);

    const retrievedInfo = ConfigModels.getModelInfo('testConfigWithSchema');
    expect(retrievedInfo?.schema).to.deep.equal(mockSchema);
  });

  it('rejects tsGlob even when the registration includes a schema', () => {
    for (const tsGlob of ['src/model.ts', ['src/model.ts'], undefined]) {
      const legacyInfo = { modelName: 'LegacyModel', class: class {}, schema: {}, tsGlob };
      assert.throws(() => ConfigModels.register('legacy', legacyInfo), /"legacy".*tsGlob.*register it as schema/);
    }
    assert.equal(ConfigModels.getModelInfo('legacy'), undefined);
  });

  it('rejects an undeclared or malformed schema', () => {
    for (const schema of [undefined, null, 'schema.json', []]) {
      const invalid = { modelName: 'MissingSchema', class: class {}, schema } as ConfigModelInfo;
      assert.throws(() => ConfigModels.register('invalid', invalid), /"invalid".*requires a static JSON Schema/);
    }
    assert.equal(ConfigModels.getModelInfo('invalid'), undefined);
  });

  it('should overwrite existing config model by default', () => {
    const originalClass = class OriginalModel {
      [key: string]: any;
      constructor() {
        this.original = true;
      }
    };

    const newClass = class NewModel {
      [key: string]: any;
      constructor() {
        this.original = false;
        this.new = true;
      }
    };

    // Register original
    ConfigModels.register('overwriteTest', {
      modelName: 'OriginalModel',
      class: originalClass,
      schema: {},
    });

    ConfigModels.register('overwriteTest', {
      modelName: 'NewModel',
      class: newClass,
      schema: {},
    });

    const retrievedInfo = ConfigModels.getModelInfo('overwriteTest');
    expect(retrievedInfo!.modelName).to.equal('NewModel');
    expect(retrievedInfo!.class).to.equal(newClass);
  });

  it('should not overwrite existing config model when preventOverride is true', () => {
    const originalClass = class OriginalPreventModel {
      [key: string]: any;
      constructor() {
        this.original = true;
      }
    };

    const newClass = class NewPreventModel {
      [key: string]: any;
      constructor() {
        this.original = false;
        this.new = true;
      }
    };

    ConfigModels.register('preventOverrideTest', {
      modelName: 'OriginalPreventModel',
      class: originalClass,
      schema: {},
    });

    ConfigModels.register(
      'preventOverrideTest',
      {
        modelName: 'NewPreventModel',
        class: newClass,
        schema: {},
      },
      { preventOverride: true }
    );

    const retrievedInfo = ConfigModels.getModelInfo('preventOverrideTest');
    expect(retrievedInfo!.modelName).to.equal('OriginalPreventModel');
    expect(retrievedInfo!.class).to.equal(originalClass);
  });

  it('should allow registration with preventOverride when key does not exist', () => {
    const mockClass = class PreventNewModel {
      [key: string]: any;
      constructor() {
        this.preventNew = true;
      }
    };

    const mockClassDifferent = class PreventNewModel {
      [key: string]: any;
      constructor() {
        this.preventNew = true;
      }
    };

    ConfigModels.register(
      'preventNewTest',
      {
        modelName: 'PreventNewModel',
        class: mockClass,
        schema: {},
      },
      { preventOverride: true }
    );

    const retrievedInfo = ConfigModels.getModelInfo('preventNewTest');
    expect(retrievedInfo!.modelName).to.equal('PreventNewModel');
    expect(retrievedInfo!.class).to.equal(mockClass);

    ConfigModels.register(
      'preventNewTest',
      {
        modelName: 'PreventNewModelDuplicate',
        class: mockClassDifferent,
        schema: {},
      },
      { preventOverride: true }
    );

    const duplicateRetrievedInfo = ConfigModels.getModelInfo('preventNewTest');
    expect(duplicateRetrievedInfo!.modelName).to.equal('PreventNewModel');
    expect(duplicateRetrievedInfo!.class).to.equal(mockClass);
  });

  it('should handle preventOverride set to false explicitly', () => {
    const originalClass = class OriginalExplicitModel {
      [key: string]: any;
      constructor() {
        this.original = true;
      }
    };

    const newClass = class NewExplicitModel {
      [key: string]: any;
      constructor() {
        this.original = false;
        this.new = true;
      }
    };

    ConfigModels.register('explicitOverrideTest', {
      modelName: 'OriginalExplicitModel',
      class: originalClass,
      schema: {},
    });

    ConfigModels.register(
      'explicitOverrideTest',
      {
        modelName: 'NewExplicitModel',
        class: newClass,
        schema: {},
      },
      { preventOverride: false }
    );

    const retrievedInfo = ConfigModels.getModelInfo('explicitOverrideTest');
    expect(retrievedInfo!.modelName).to.equal('NewExplicitModel');
    expect(retrievedInfo!.class).to.equal(newClass);
  });
});
