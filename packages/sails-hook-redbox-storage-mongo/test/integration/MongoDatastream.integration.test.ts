import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { prismaStorage } from '../helpers/prismaStorage';
import { MongoClient, ObjectId } from 'mongodb';

const mongoUrl = process.env.MONGO_TEST_URL;
const describeMongo = mongoUrl ? describe : describe.skip;

describeMongo('Mongo datastreams with the Sails Mongo adapter', function () {
  this.timeout(20_000);

  it('writes and reads a multi-chunk datastream through the datastore manager', async function () {
    assert.ok(mongoUrl);
    const identity = `datastream_test_${randomUUID().replaceAll('-', '')}`;
    const url = new URL(mongoUrl);
    url.pathname = `/${identity}`;
    const client = await MongoClient.connect(url.href);
    const storage = await prismaStorage(client, identity);
    const bytes = randomBytes(300 * 1024);
    const globals = {
      StorageManagerService: { stagingDisk: () => ({ getStream: async () => Readable.from([bytes]) }) },
    };
    const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    try {
      Object.assign(globalThis, globals);
      await client.db(identity).createCollection('record');
      await Reflect.get(storage, 'prepareGridFs').call(storage);

      const oid = 'test-record';
      const file = { fileId: 'plan.pdf', metadata: { contentType: 'application/pdf' } };
      await storage.addDatastream(oid, file);

      const [stored] = await storage.listDatastreams(oid, file.fileId);
      assert.equal(stored?.filename, `${oid}/${file.fileId}`);
      assert.deepEqual(stored.metadata, { contentType: 'application/pdf', redboxOid: oid });
      assert.equal(await client.db(identity).collection('fs.chunks').countDocuments({ files_id: new ObjectId(String(stored._id)) }), 2);
      const { readstream } = await storage.getDatastream(oid, file.fileId);
      assert.ok(readstream);
      assert.deepEqual(await buffer(readstream), bytes);
    } finally {
      await storage.testClose();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      try {
        await client.db(identity).dropDatabase();
      } finally {
        await client.close();
      }
    }
  });
});
