let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import { strict as assert } from 'node:assert';
import { RBValidationError } from '../../../src/model/RBValidationError.js';
import { OniPublishing } from '../../../src/configmodels/OniPublishing.js';
import { Readable } from 'node:stream';
import * as sinon from 'sinon';
import type { OniPublishingSiteConfig } from '../../../src/configmodels/OniPublishing.js';
import type { DatastreamService } from '../../../src/DatastreamService.js';
import type { Services as StorageManagerServices } from '../../../src/services/StorageManagerService.js';
import { createRootCollectionCrate } from '../../../src/services/oni-v2/crate.js';
import { createOniRepository } from '../../../src/integrations/oni/repository.js';
import type {
  OcflModuleAdapter,
  OniCrateBuildResult,
  OniPublishInput,
  ResolvedOniPublishingConfigData,
} from '../../../src/services/oni-v2/types.js';

describe('Oni v2 OCFL repository', () => {
  const config = new OniPublishing();
  config.rootCollection.rootCollectionId = 'root-collection';
  const site = {
    storage: {
      driver: 'flydrive',
      diskName: 'oni',
      rootPath: 'objects',
      workspacePath: 'workspace',
      prefix: 'prefix',
      keyEncoding: 'flydrive',
    },
  } as unknown as OniPublishingSiteConfig;

  function makeHarness(useImplementationFactory = false, publishing = config) {
    const transaction = { write: sinon.stub().resolves() };
    const rootObject = {
      inventory: undefined as { files(): { logicalPath: string }[] } | undefined,
      getFile: sinon.stub(),
      load: sinon.stub().rejects(Object.assign(new Error('not found'), { code: 'ENOENT' })),
      update: sinon
        .stub()
        .callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const datasetObject = {
      load: sinon.stub().resolves(),
      update: sinon
        .stub()
        .callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const storage = {
      load: sinon.stub().resolves(),
      create: sinon.stub().resolves(),
      object: sinon.stub().callsFake((id: string) => (id === 'root-collection' ? rootObject : datasetObject)),
    };
    class FakeOcfl {
      storage = sinon.stub().returns(storage);
    }
    class FakeOcflStore {}
    const ocflModule = (useImplementationFactory
      ? {
          implementOcfl: sinon.stub().returns(new FakeOcfl()),
          OcflStore: FakeOcflStore,
        }
      : {
          Ocfl: FakeOcfl,
          OcflStore: FakeOcflStore,
        }) as unknown as OcflModuleAdapter;
    const disk = {};
    const storageManager = {
      isBootstrapped: sinon.stub().returns(false),
      bootstrap: sinon.stub().resolves(),
      disk: sinon.stub().returns(disk),
    } as unknown as StorageManagerServices.StorageManager;
    const datastreamService = {
      getDatastream: sinon.stub(),
    } as unknown as DatastreamService;
    const loadOcflModule = sinon.stub().resolves(ocflModule);
    const repository = createOniRepository(
      { storageManager, log: { verbose() {} } },
      publishing,
      site,
      datastreamService,
      loadOcflModule
    );
    return {
      repository,
      storage,
      rootObject,
      datasetObject,
      transaction,
      storageManager,
      datastreamService,
      loadOcflModule,
      ocflModule,
    };
  }

  afterEach(() => sinon.restore());

  it('rejects unsupported storage drivers before constructing a repository', () => {
    const invalidSite = {
      storage: { ...site.storage, driver: 'filesystem' },
    } as unknown as OniPublishingSiteConfig;

    expect(() =>
      createOniRepository(
        { storageManager: {} as StorageManagerServices.StorageManager, log: { verbose() {} } },
        config,
        invalidSite,
        {} as DatastreamService
      )
    ).to.throw("storage driver 'filesystem' is not supported");
  });

  it('bootstraps the disk and creates an invalid OCFL storage root', async () => {
    const harness = makeHarness();
    harness.storage.load.onFirstCall().rejects(new Error('Invalid storage root'));
    harness.storage.load.onSecondCall().resolves();

    await harness.repository.ensureStorageRoot();

    expect((harness.storageManager.bootstrap as sinon.SinonStub).calledOnce).to.be.true;
    expect((harness.storageManager.disk as sinon.SinonStub).calledOnceWithExactly('oni')).to.be.true;
    expect(harness.storage.create.calledOnce).to.be.true;
    expect(harness.storage.load.calledTwice).to.be.true;
    expect(harness.loadOcflModule.calledOnce).to.be.true;
  });

  it('supports the implementOcfl factory exported by current @ocfl/ocfl releases', async () => {
    const harness = makeHarness(true);

    await harness.repository.ensureStorageRoot();

    expect((harness.ocflModule.implementOcfl as sinon.SinonStub).calledOnce).to.be.true;
    expect(harness.storage.load.calledOnce).to.be.true;
  });

  it('propagates unexpected storage-root load failures', async () => {
    const harness = makeHarness();
    harness.storage.load.rejects(new Error('permission denied'));

    let caught: unknown;
    try {
      await harness.repository.ensureStorageRoot();
    } catch (error) {
      caught = error;
    }

    expect(caught).to.be.an('error').with.property('message', 'permission denied');
    expect(harness.storage.create.called).to.be.false;
  });

  it('creates a missing root collection and leaves an existing one unchanged', async () => {
    const harness = makeHarness();

    await harness.repository.ensureRootCollection(config);

    expect(harness.rootObject.update.calledOnce).to.be.true;
    expect(harness.transaction.write.firstCall.args[0]).to.equal('ro-crate-metadata.json');
    expect(harness.transaction.write.firstCall.args[1]).to.contain('"@graph"');
    expect(harness.rootObject.update.firstCall.args[1]).to.equal('REPLACE');

    harness.rootObject.load.resolves();
    harness.rootObject.inventory = { files: () => [{ logicalPath: 'ro-crate-metadata.json' }] };
    const descriptor = harness.transaction.write.firstCall.args[1];
    harness.rootObject.getFile.returns({ text: async () => descriptor });
    harness.rootObject.update.resetHistory();
    await harness.repository.ensureRootCollection(config);
    expect(harness.rootObject.update.called).to.be.false;
  });

  it('treats the S3 NoSuchKey response as a missing root collection', async () => {
    const harness = makeHarness();
    harness.rootObject.load.rejects(
      Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' })
    );

    await harness.repository.ensureRootCollection(config, site);

    expect(harness.rootObject.update.calledOnce).to.be.true;
  });

  it('merges missing descriptors without rewriting published metadata or unrelated root content', async () => {
    const publishing = new OniPublishing();
    publishing.rootCollection.rootCollectionId = 'root-collection';
    publishing.metadata.writeLegacyJsonld = true;
    const harness = makeHarness(false, publishing);
    const { rootObject, transaction } = harness;
    rootObject.load.resolves();
    rootObject.inventory = { files: () => [{ logicalPath: 'ro-crate-metadata.json' }, { logicalPath: 'README' }] };
    const published = new OniPublishing();
    published.rootCollection.rootCollectionId = 'root-collection';
    published.rootCollection.targetRepoColName = 'Published';
    const original = JSON.stringify(createRootCollectionCrate(published));
    rootObject.getFile.returns({ text: async () => original });
    await harness.repository.ensureRootCollection(publishing);
    expect(rootObject.update.firstCall.args[1]).to.equal('MERGE');
    expect(transaction.write.calledOnce).to.be.true;
    expect(transaction.write.firstCall.args[0]).to.equal('ro-crate-metadata.jsonld');
    published.metadata.jsonldFilename = 'ro-crate-metadata.jsonld';
    expect(JSON.parse(transaction.write.firstCall.args[1])).to.deep.equal(createRootCollectionCrate(published));
  });

  it('rejects unrelated root artifacts even when all configured paths exist', async () => {
    const canonical = 'ro-crate-metadata.json';
    const legacy = 'ro-crate-metadata.jsonld';
    const other = new OniPublishing();
    other.rootCollection.rootCollectionId = 'another-collection';
    const valid = JSON.stringify(createRootCollectionCrate(config));
    for (const [path, contents] of [
      [canonical, 'not JSON'],
      [canonical, '{}'],
      [canonical, JSON.stringify(createRootCollectionCrate(other))],
      [legacy, valid],
      [legacy, JSON.stringify({ '@graph': [] })],
      ['preview.html', '<main>Unrelated page</main>'],
      ['preview.html', '<main data-oni-preview="another-collection"></main>'],
    ]) {
      const publishing = new OniPublishing();
      publishing.rootCollection.rootCollectionId = 'root-collection';
      publishing.metadata.writeLegacyJsonld = path === legacy;
      if (path === 'preview.html') publishing.metadata.htmlPreviewFilename = path;
      const { repository, rootObject } = makeHarness(false, publishing);
      rootObject.load.resolves();
      rootObject.inventory = { files: () => [...new Set([canonical, path])].map(logicalPath => ({ logicalPath })) };
      rootObject.getFile.callsFake((name: string) => ({ text: async () => (name === path ? contents : valid) }));
      await assert.rejects(
        repository.ensureRootCollection(publishing),
        error => error instanceof RBValidationError && error.displayErrors[0].code === 'oni-root-artifact-conflict'
      );
      expect(rootObject.update.called).to.be.false;
    }
  });

  it('propagates a descriptor read failure before adding missing legacy files', async () => {
    const publishing = new OniPublishing();
    publishing.rootCollection.rootCollectionId = 'root-collection';
    publishing.metadata.writeLegacyJsonld = true;
    const { repository, rootObject } = makeHarness(false, publishing);
    rootObject.load.resolves();
    rootObject.inventory = { files: () => [{ logicalPath: publishing.metadata.jsonldFilename }] };
    const denied = Object.assign(new Error('access denied'), { statusCode: 403 });
    rootObject.getFile.returns({ text: sinon.stub().rejects(denied) });
    await assert.rejects(repository.ensureRootCollection(publishing), error => error === denied);
    expect(rootObject.update.called).to.be.false;
  });

  it('does not replace a root on an ambiguous or bucket-level load failure', async () => {
    for (const failure of [
      new Error('bucket does not exist'),
      Object.assign(new Error('not found'), { status: 404 }),
      Object.assign(new Error('not found'), { cause: { name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } } }),
    ]) {
      const { repository, rootObject } = makeHarness();
      rootObject.load.rejects(failure);
      await assert.rejects(repository.ensureRootCollection(config), error => error === failure);
      expect(rootObject.update.called).to.be.false;
    }
  });

  it('rejects invalid or conflicting outputs before opening any dataset transaction', async () => {
    const crate = {
      rootId: 'dataset',
      dataRecordOid: 'data',
      rootCollectionId: 'root-collection',
      datasetUrl: '',
      crateJson: {},
      attachments: [{ fileId: 'id', name: 'file', logicalPath: 'files/file', source: {} }],
    };
    const input = { oid: 'record', record: { metadata: {} }, user: {}, creator: {}, options: {} };
    for (const metadata of [
      { htmlPreviewFilename: 'ro-crate-metadata.json' },
      { writeLegacyJsonld: true, datapubFilename: 'ro-crate-metadata.jsonld' },
      { htmlPreviewFilename: 'preview', datapubFilename: 'preview' },
      { jsonldFilename: 'files/file' },
      { datapubFilename: 'files' },
      { htmlPreviewFilename: 'files/file/index.html' },
      { jsonldFilename: '' },
      { htmlPreviewFilename: '/outside' },
      { datapubFilename: '../outside' },
      { jsonldFilename: 'a#b' },
      { datapubFilename: 'a\\b' },
      { htmlPreviewFilename: 123 },
      { jsonldFilename: 'a//b' },
      { datapubFilename: 'a/./b' },
      { htmlPreviewFilename: 'a/../b' },
    ]) {
      const publishing = new OniPublishing();
      Object.assign(publishing.metadata, metadata);
      const { repository, datasetObject, loadOcflModule } = makeHarness(false, publishing);
      await assert.rejects(
        repository.writeDatasetObject(crate, input),
        error =>
          error instanceof RBValidationError && error.displayErrors[0].code?.startsWith('oni-output-path-') === true
      );
      expect(datasetObject.update.called).to.be.false;
      expect(loadOcflModule.called).to.be.false;
    }
  });

  it('writes crate metadata and both streamed and buffered attachments in source order', async () => {
    const harness = makeHarness();
    const stream = Readable.from(['streamed']);
    (harness.datastreamService.getDatastream as sinon.SinonStub)
      .onFirstCall()
      .resolves({ readstream: stream, size: 8 })
      .onSecondCall()
      .resolves({ body: 'buffered' });
    const crate = {
      rootId: 'dataset-1',
      dataRecordOid: 'record-1',
      crateJson: { '@id': './' },
      attachments: [
        { fileId: 'file-1', logicalPath: 'files/one.txt' },
        { fileId: 'file-2', logicalPath: 'files/two.txt' },
      ],
    } as unknown as OniCrateBuildResult;

    await harness.repository.writeDatasetObject(crate, { oid: 'record-1' } as unknown as OniPublishInput);

    expect(harness.datasetObject.update.calledOnce).to.be.true;
    expect(harness.datasetObject.update.firstCall.args[1]).to.equal('REPLACE');
    expect(harness.transaction.write.getCall(0).args[0]).to.equal('ro-crate-metadata.json');
    const [logicalPath, webStream] = harness.transaction.write.getCall(1).args;
    expect(logicalPath).to.equal('files/one.txt');
    expect(webStream).to.be.instanceOf(ReadableStream);
    expect(harness.transaction.write.getCall(1).args[2]).to.deep.equal({ contentLength: 8 });
    const chunks = [];
    for await (const chunk of webStream) chunks.push(chunk);
    expect(chunks.join('')).to.equal('streamed');
    expect(harness.transaction.write.getCall(2).args).to.deep.equal(['files/two.txt', 'buffered']);
  });

  for (const [description, metadata] of [
    ['without size', {}],
    ['with the unknown-size zero fallback', { size: 0 }],
  ] as const) {
    it(`writes a streamed attachment ${description} using undefined write options`, async () => {
      const harness = makeHarness();
      (harness.datastreamService.getDatastream as sinon.SinonStub).resolves({
        readstream: Readable.from(['streamed']),
        ...metadata,
      });
      const crate = {
        rootId: 'dataset-1',
        dataRecordOid: 'record-1',
        crateJson: { '@id': './' },
        attachments: [{ fileId: 'file-1', logicalPath: 'files/unsized.txt' }],
      } as unknown as OniCrateBuildResult;

      await harness.repository.writeDatasetObject(crate, { oid: 'record-1' } as unknown as OniPublishInput);

      const streamedWrite = harness.transaction.write.getCall(1).args;
      expect(streamedWrite).to.have.lengthOf(3);
      expect(streamedWrite[0]).to.equal('files/unsized.txt');
      expect(streamedWrite[1]).to.be.instanceOf(ReadableStream);
      expect(streamedWrite[2]).to.be.undefined;
      let content = '';
      for await (const chunk of streamedWrite[1]) {
        content += Buffer.from(chunk).toString();
      }
      expect(content).to.equal('streamed');
    });
  }

  it('writes optional legacy jsonld, sanitized preview html, and datapub snapshot when configured', async () => {
    const richConfig = {
      rootCollection: {
        rootCollectionId: 'arcp://name,uts_public_data_repo/uts_root_collection',
        dsType: ['Dataset', 'RepositoryCollection'],
        targetRepoColId: 'uts_root_collection',
        targetRepoColName: 'UTS Research Data Portal',
        targetRepoColDescription: 'Portal description',
        defaultLicense: {
          '@id': 'http://creativecommons.org/licenses/by/4.0',
          '@type': 'OrganizationReuseLicense',
          name: 'CC BY 4.0',
        },
      },
      metadata: {
        jsonldFilename: 'ro-crate-metadata.json',
        writeLegacyJsonld: true,
        htmlPreviewFilename: 'ro-crate-preview.html',
        datapubFilename: 'datapub.json',
      },
      writeBack: {
        doiUrlPlaceholder: '{ID_WILL_BE_HERE}',
      },
    } as unknown as ResolvedOniPublishingConfigData;

    const transaction = { write: sinon.stub().resolves() };
    const rootObject = {
      load: sinon.stub().rejects(Object.assign(new Error('not found'), { code: 'ENOENT' })),
      update: sinon
        .stub()
        .callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const datasetObject = {
      load: sinon.stub().resolves(),
      update: sinon
        .stub()
        .callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const storage = {
      load: sinon.stub().resolves(),
      create: sinon.stub().resolves(),
      object: sinon
        .stub()
        .callsFake((id: string) => (id === richConfig.rootCollection.rootCollectionId ? rootObject : datasetObject)),
    };
    class FakeOcfl {
      storage = sinon.stub().returns(storage);
    }
    class FakeOcflStore {}
    const ocflModule = { Ocfl: FakeOcfl, OcflStore: FakeOcflStore } as unknown as OcflModuleAdapter;
    const storageManager = {
      isBootstrapped: sinon.stub().returns(true),
      disk: sinon.stub().returns({}),
    } as unknown as StorageManagerServices.StorageManager;
    const datastreamService = {
      getDatastream: sinon.stub().resolves({ body: 'hello' }),
    } as unknown as DatastreamService;
    const repository = createOniRepository(
      { storageManager, log: { verbose() {} } },
      richConfig,
      site,
      datastreamService,
      sinon.stub().resolves(ocflModule)
    );

    await repository.ensureRootCollection(richConfig);
    const rootWrites = new Map<string, string>(
      transaction.write.getCalls().map(call => [String(call.args[0]), String(call.args[1])])
    );
    expect([...rootWrites.keys()]).to.deep.equal([
      'ro-crate-metadata.json',
      'ro-crate-metadata.jsonld',
      'ro-crate-preview.html',
    ]);
    expect(JSON.parse(rootWrites.get('ro-crate-metadata.jsonld')!)['@graph'][0]['@id']).to.equal(
      'ro-crate-metadata.jsonld'
    );
    expect(rootWrites.get('ro-crate-preview.html')).to.include('UTS Research Data Portal');
    expect(rootWrites.get('ro-crate-preview.html')).not.to.include('<script');

    transaction.write.resetHistory();
    const crate = {
      rootId: 'arcp://name,uts_public_data_repo/pub-1',
      rootCollectionId: richConfig.rootCollection.rootCollectionId,
      dataRecordOid: 'record-1',
      datasetUrl: 'https://data.example.edu/staged/pub-1/',
      attachments: [{ fileId: 'file-1', name: 'one.txt', logicalPath: 'files/file-1/one.txt', source: {} }],
      crateJson: {
        '@context': 'https://w3id.org/ro/crate/1.1/context',
        '@graph': [
          {
            '@id': 'ro-crate-metadata.json',
            '@type': 'CreativeWork',
            about: { '@id': 'arcp://name,uts_public_data_repo/pub-1' },
            conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' },
          },
          {
            '@id': 'arcp://name,uts_public_data_repo/pub-1',
            '@type': ['Dataset', 'RepositoryObject'],
            name: 'Synthetic <script>alert(1)</script> Dataset',
            hasPart: [{ '@id': 'files/file-1/one.txt' }, { '@id': 'https://external.example.edu/data' }],
          },
          { '@id': 'files/file-1/one.txt', '@type': ['File'], name: 'one.txt' },
          { '@id': 'https://external.example.edu/data', '@type': ['File'], name: 'https://external.example.edu/data' },
        ],
      },
    } as unknown as OniCrateBuildResult;
    const publishInput = {
      oid: 'pub-1',
      record: {
        metadata: {
          citation_doi: 'Cite at {ID_WILL_BE_HERE}',
          citation_publication_date: '2026-11-28',
          accessRights_text: 'Contact data manager',
          license_statement: 'Copyright UTS',
        },
      },
    } as unknown as OniPublishInput;

    await repository.writeDatasetObject(crate, publishInput);
    const datasetWrites = new Map<string, unknown>(
      transaction.write.getCalls().map(call => [String(call.args[0]), call.args[1]])
    );
    expect([...datasetWrites.keys()]).to.deep.equal([
      'ro-crate-metadata.json',
      'ro-crate-metadata.jsonld',
      'ro-crate-preview.html',
      'datapub.json',
      'files/file-1/one.txt',
    ]);
    const legacyCrate = JSON.parse(String(datasetWrites.get('ro-crate-metadata.jsonld')));
    expect(legacyCrate['@graph'][0]['@id']).to.equal('ro-crate-metadata.jsonld');
    const previewHtml = String(datasetWrites.get('ro-crate-preview.html'));
    expect(previewHtml).to.match(/^<!doctype html>/i);
    expect(previewHtml).not.to.include('<script');
    expect(previewHtml).not.to.include('<iframe');
    expect(previewHtml).to.include('Synthetic');
    const datapub = JSON.parse(String(datasetWrites.get('datapub.json')));
    expect(datapub).to.include({
      oid: 'pub-1',
      datasetUrl: 'https://data.example.edu/staged/pub-1/',
      citation_doi: 'Cite at https://data.example.edu/staged/pub-1/',
      citation_publication_date: '2026-11-28',
      accessRights_text: 'Contact data manager',
      license_statement: 'Copyright UTS',
      metadataOnly: false,
    });
    expect(datapub.dataLocations).to.deep.equal([
      { type: 'attachment', location: 'files/file-1/one.txt' },
      { type: 'url', location: 'https://external.example.edu/data' },
    ]);
  });
});
