const { expect } = require('chai');

describe('storage-mongo hook exports', function () {
  this.timeout(10000);

  it('registers services and config from the package entrypoint', function () {
    const hook = require('../src');

    expect(hook.registerRedboxModels).to.equal(undefined);
    expect(hook.registerRedboxExtension().modules[0].create).to.equal(hook.createMongoStorageModule);
    expect(hook.Services.MongoStorageService.prototype.exports).to.be.a('function');
    expect(hook.registerRedboxMigrations()).to.have.length(1);
    expect(hook.registerRedboxConfig()).to.deep.equal({
      storage: require('../src/config/storage').storage,
      record: require('../src/config/record').record,
    });
  });

  it('declares storage without a global service cache or hook side effects', function () {
    const hook = require('../src');
    const declaration = hook.registerRedboxExtension();
    expect(declaration.modules[0].name).to.equal('storage');
    expect(hook.registerRedboxServices).to.equal(undefined);
    expect(hook.ServiceExports).to.equal(undefined);
    const a = new hook.Services.MongoStorageService({ getMeta: () => 'a' }).exports();
    const b = new hook.Services.MongoStorageService({ getMeta: () => 'b' }).exports();
    expect(a.getMeta()).to.equal('a');
    expect(b.getMeta()).to.equal('b');
    expect(declaration.modules[0].create).to.be.a('function');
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
