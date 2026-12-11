import { expect } from 'chai';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Disk } from 'flydrive';
import * as sinon from 'sinon';
import { OniPublishing } from '../../../src/configmodels/OniPublishing';
import type { DatastreamService } from '../../../src/DatastreamService';
import type { Services } from '../../../src/services/StorageManagerService';
import { buildOniRoCrate } from '../../../src/services/oni-v2/crate';
import { createOniRepository } from '../../../src/services/oni-v2/repository';

describe('Oni OCFL upgrades with FlyDrive', function () {
  this.timeout(30000);

  async function publish(disk: Disk) {
    const config = new OniPublishing();
    config.rootCollection.targetRepoColName = 'Published collection';
    config.rootCollection.rootCollectionId = 'collection';
    const site = config.sites.public;
    const manager = { disk: () => disk } as unknown as Services.StorageManager;
    const streams = { getDatastream: async () => ({ body: 'payload' }) } as unknown as DatastreamService;
    const open = () => createOniRepository(config, site, streams, manager);
    const original = open();
    await original.ensureStorageRoot();
    await original.ensureRootCollection(config);
    const prefix = site.storage.prefix + '/';
    expect(await disk.driver.get(prefix + '0%3Docfl_1.1')).to.equal('ocfl_1.1\n');

    delete site.storage.keyEncoding;
    config.metadata.writeLegacyJsonld = true;
    config.metadata.htmlPreviewFilename = 'preview/index.html';
    config.rootCollection.targetRepoColName = 'Changed default';
    const upgraded = open();
    await upgraded.ensureStorageRoot();
    await upgraded.ensureRootCollection(config);
    await upgraded.ensureRootCollection(config);
    expect(await disk.driver.exists(prefix + '0=ocfl_1.1')).to.equal(false);
    const root = prefix + 'collection/__object__/';
    const inventory = JSON.parse(await disk.driver.get(root + 'inventory.json'));
    expect(inventory.head).to.equal('v2');
    expect(Object.values(inventory.versions.v2.state).flat()).to.have.members([
      'ro-crate-metadata.json', 'ro-crate-metadata.jsonld', 'preview/index.html',
    ]);
    expect(await disk.driver.get(root + 'v2/content/preview/index.html')).to.include('Published collection');
    const descriptor = JSON.parse(await disk.driver.get(root + 'v2/content/ro-crate-metadata.jsonld'));
    expect(descriptor['@graph'][0]['@id']).to.equal('ro-crate-metadata.jsonld');

    config.metadata.datapubFilename = 'datapub.json';
    config.rootCollection.targetRepoNamespace = 'repo';
    const record = {
      metadata: {
        title: 'Published dataset',
        dataRecord: { oid: 'data' },
        dataLocations: [
          { type: 'attachment', selected: true, isc: 'public', fileId: 'file', name: 'data.txt' },
          { type: 'attachment', selected: true, fileId: 'other', name: 'unclassified.txt' },
        ],
      },
    };
    const input = { oid: 'dataset', record, options: {}, user: {}, creator: {} };
    const crate = await buildOniRoCrate({ ...input, config, site, siteName: 'public', approver: {} });
    await upgraded.writeDatasetObject(crate, input);
    const content = prefix + 'arcp_name_repo/dataset/__object__/v1/content/';
    expect(await disk.driver.get(content + 'files/file/data.txt')).to.equal('payload');
    const preview = await disk.driver.get(content + 'preview/index.html');
    expect(preview).to.include('Published dataset');
    expect(preview).to.include('href="../files/file/data.txt"');
    const snapshot = JSON.parse(await disk.driver.get(content + 'datapub.json'));
    expect(snapshot.dataLocations).to.deep.equal([{ type: 'attachment', location: 'files/file/data.txt' }]);
    expect(await disk.driver.exists(content + 'files/other/unclassified.txt')).to.equal(false);
  }

  let previousSails: PropertyDescriptor | undefined;
  beforeEach(() => {
    previousSails = Object.getOwnPropertyDescriptor(global, 'sails');
    Object.assign(global, { sails: { log: { verbose: sinon.stub() } } });
  });
  afterEach(() => {
    if (previousSails) Object.defineProperty(global, 'sails', previousSails);
    else Reflect.deleteProperty(global, 'sails');
  });

  it('preserves root read errors swallowed by OCFL and never initializes over them', async () => {
    const config = new OniPublishing();
    const failure = Object.assign(new Error('The specified bucket does not exist'), {
      name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 },
    });
    const disk = {
      get: sinon.stub().rejects(failure),
      listAll: sinon.stub().resolves({ objects: [] }),
      put: sinon.stub().resolves(),
    };
    const repository = createOniRepository(
      config, config.sites.public, {} as DatastreamService,
      { disk: () => disk } as unknown as Services.StorageManager
    );
    await assert.rejects(repository.ensureStorageRoot(), error => error === failure);
    expect(disk.put.called).to.be.false;
  });

  it('reopens an encoded filesystem repository and adds only missing root artifacts once', async () => {
    const { FSDriver } = await import('flydrive/drivers/fs');
    const location = await mkdtemp(join(tmpdir(), 'oni-ocfl-'));
    try {
      await publish(new Disk(new FSDriver({ location, visibility: 'private' })));
    } finally {
      await rm(location, { recursive: true, force: true });
    }
  });

  it('publishes and upgrades through the S3 driver against a local test endpoint', async function () {
    const endpoint = process.env.ONI_TEST_S3_ENDPOINT;
    if (!endpoint) this.skip();
    const { S3Driver } = await import('flydrive/drivers/s3');
    const { S3Client, CreateBucketCommand, DeleteBucketCommand } = await import('@aws-sdk/client-s3');
    const client = new S3Client({
      endpoint, region: 'us-east-1', forcePathStyle: true,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
    const bucket = 'oni-test-' + randomUUID();
    const disk = new Disk(new S3Driver({ client, bucket, visibility: 'private', supportsACL: false }));
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      try {
        await publish(disk);
      } finally {
        await disk.driver.deleteAll('ocfl/');
        await client.send(new DeleteBucketCommand({ Bucket: bucket }));
      }
    } finally {
      client.destroy();
    }
  });
});
