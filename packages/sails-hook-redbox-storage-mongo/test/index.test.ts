const { expect } = require('chai');

describe('storage-mongo hook exports', function () {
  this.timeout(10000);

  it('registers services and config from the package entrypoint', function () {
    const hook = require('../src');

    expect(hook.registerRedboxModels).to.equal(undefined);
    expect(hook.registerRedboxServices()).to.have.property('MongoStorageService');
    expect(hook.ServiceExports).to.have.property('MongoStorageService');
    expect(hook.registerRedboxMigrations()).to.have.length(1);
    expect(hook.registerRedboxConfig()).to.deep.equal({
      storage: require('../src/config/storage').storage,
      record: require('../src/config/record').record,
    });
  });

  it('returns a no-op hook definition without mergeHookConfig side effects', function () {
    const hookFactory = require('../src');
    const hook = hookFactory({ services: { configservice: { mergeHookConfig: () => undefined } } });

    expect(hook).to.have.property('initialize');
    expect(hook).to.have.nested.property('routes.before');
    expect(hook).to.have.nested.property('routes.after');
  });
});

describe('Explicit native storage declaration', function () {
  it('keeps the native migration separate from the synchronous Sails shim', function () {
    const entry = require('../src/extension');
    const hook = require('../src');
    const declaration = entry.registerRedboxExtension();
    expect(entry.registerRedboxServices).to.equal(undefined);
    expect(declaration.modules.map((item: any) => item.name)).to.deep.equal(['storage']);
    expect(declaration.migrations).to.have.length(1);
    expect(declaration.migrations[0].name).to.equal(hook.registerRedboxMigrations()[0].name);
    expect(declaration.migrations[0].run).to.be.a('function');
    expect(hook.registerRedboxMigrations()[0].up).to.be.a('function');
    expect(declaration.config.storage).to.deep.equal({ serviceName: hook.registerRedboxConfig().storage.serviceName });
  });
});
