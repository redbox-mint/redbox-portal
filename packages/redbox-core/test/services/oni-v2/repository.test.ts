let expect: Chai.ExpectStatic;
import('chai').then(mod => expect = mod.expect);
import { Readable } from 'node:stream';
import * as sinon from 'sinon';
import type { OniPublishingSiteConfig } from '../../../src/configmodels/OniPublishing';
import type { DatastreamService } from '../../../src/DatastreamService';
import type { Services as StorageManagerServices } from '../../../src/services/StorageManagerService';
import { createOniRepository } from '../../../src/services/oni-v2/repository';
import type {
  OcflModuleAdapter,
  OniCrateBuildResult,
  OniPublishInput,
  ResolvedOniPublishingConfigData,
} from '../../../src/services/oni-v2/types';

describe('Oni v2 OCFL repository', () => {
  const config = {
    rootCollection: { rootCollectionId: 'root-collection' },
    metadata: { jsonldFilename: 'ro-crate-metadata.json' },
  } as unknown as ResolvedOniPublishingConfigData;
  const site = {
    storage: {
      driver: 'flydrive',
      diskName: 'oni',
      rootPath: 'objects',
      workspacePath: 'workspace',
      prefix: 'prefix',
      keyEncoding: 'uri',
    },
  } as unknown as OniPublishingSiteConfig;

  function makeHarness(useImplementationFactory = false) {
    const transaction = { write: sinon.stub().resolves() };
    const rootObject = {
      load: sinon.stub().rejects(Object.assign(new Error('not found'), { code: 'ENOENT' })),
      update: sinon.stub().callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const datasetObject = {
      load: sinon.stub().resolves(),
      update: sinon.stub().callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const storage = {
      load: sinon.stub().resolves(),
      create: sinon.stub().resolves(),
      object: sinon.stub().callsFake((id: string) => id === 'root-collection' ? rootObject : datasetObject),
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
    const repository = createOniRepository(config, site, datastreamService, storageManager, loadOcflModule);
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

  beforeEach(() => {
    (global as unknown as { sails: unknown }).sails = {
      log: { verbose: sinon.stub() },
      config: {},
      services: {},
    };
  });

  afterEach(() => {
    sinon.restore();
    delete (global as unknown as { sails?: unknown }).sails;
  });

  it('rejects unsupported storage drivers before constructing a repository', () => {
    const invalidSite = {
      storage: { ...site.storage, driver: 'filesystem' },
    } as unknown as OniPublishingSiteConfig;

    expect(() => createOniRepository(
      config,
      invalidSite,
      {} as DatastreamService,
      {} as StorageManagerServices.StorageManager
    )).to.throw("storage driver 'filesystem' is not supported");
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
    harness.rootObject.update.resetHistory();
    await harness.repository.ensureRootCollection(config);
    expect(harness.rootObject.update.called).to.be.false;
  });

  it('treats the S3 NoSuchKey response as a missing root collection', async () => {
    const harness = makeHarness();
    harness.rootObject.load.rejects(Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }));

    await harness.repository.ensureRootCollection(config, site);

    expect(harness.rootObject.update.calledOnce).to.be.true;
  });

  it('writes crate metadata and both streamed and buffered attachments in source order', async () => {
    const harness = makeHarness();
    const stream = Readable.from(['streamed']);
    (harness.datastreamService.getDatastream as sinon.SinonStub)
      .onFirstCall().resolves({ readstream: stream, size: 8 })
      .onSecondCall().resolves({ body: 'buffered' });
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
    const streamedWrite = harness.transaction.write.getCall(1).args;
    expect(streamedWrite[0]).to.equal('files/one.txt');
    expect(streamedWrite[1]).to.be.instanceOf(ReadableStream);
    expect(streamedWrite[2]).to.deep.equal({ contentLength: 8 });
    let content = '';
    for await (const chunk of streamedWrite[1]) {
      content += Buffer.from(chunk).toString();
    }
    expect(content).to.equal('streamed');
    expect(harness.transaction.write.getCall(2).args).to.deep.equal(['files/two.txt', 'buffered']);
  });

  for (const [description, metadata] of [
    ['without size', {}],
    ['with the unknown-size zero fallback', { size: 0 }],
  ] as const) {
    it(`writes a streamed attachment ${description} using undefined write options`, async () => {
      const harness = makeHarness();
      (harness.datastreamService.getDatastream as sinon.SinonStub)
        .resolves({ readstream: Readable.from(['streamed']), ...metadata });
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
        defaultLicense: { '@id': 'http://creativecommons.org/licenses/by/4.0', '@type': 'OrganizationReuseLicense', name: 'CC BY 4.0' },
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
      update: sinon.stub().callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const datasetObject = {
      load: sinon.stub().resolves(),
      update: sinon.stub().callsFake(async (updater: (tx: typeof transaction) => Promise<void>) => updater(transaction)),
    };
    const storage = {
      load: sinon.stub().resolves(),
      create: sinon.stub().resolves(),
      object: sinon.stub().callsFake((id: string) =>
        id === richConfig.rootCollection.rootCollectionId ? rootObject : datasetObject
      ),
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
      richConfig,
      site,
      datastreamService,
      storageManager,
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
