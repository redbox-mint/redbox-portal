import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { Readable } from 'node:stream';
import { GridFSBucket, MongoClient, ObjectId } from 'mongodb';
import * as runtime from '../../src/persistence/runtime';
import { Services } from '../../src/branding/BrandingLogo';
import { createDomainFixture } from './testHelper';
import { brandingFixtures } from '../helpers/serviceRepositories';

describe('legacy branding GridFS download ownership', () => {
  afterEach(() => {
    sinon.restore();
  });

  it('registers and drains a new GridFS reader for each persistence cycle', async () => {
    const app = createDomainFixture();
    Object.assign(app.config, { datastores: { mongodb: { url: 'mongodb://fixture/logos' } } });
    const service = new Services.BrandingLogo({
      repository: brandingFixtures(), config: {}, log: app.log,
      uploadImage: async () => assert.fail(), sanitize: () => assert.fail(),
      disk: () => ({ getBytes: async () => { throw new Error('ENOENT'); }, put: sinon.stub(), delete: sinon.stub(), listAll: sinon.stub(), getMetaData: sinon.stub() }),
      legacyDatabase: () => runtime.mongoDatabase(app, 'mongodb'),
      registerLegacyReader(resource) {
        runtime.registerPersistenceResource(app, 'branding-reader', resource);
        return true;
      },
    });
    const client = new MongoClient('mongodb://fixture/logos');
    const database = sinon.stub(runtime, 'mongoDatabase').resolves(client.db());
    const open = sinon.stub(GridFSBucket.prototype, 'openDownloadStream');
    const read = () => service.getBinaryAsync(new ObjectId().toHexString());
    try {
      for (let cycle = 1; cycle <= 2; cycle++) {
        await runtime.initializeOwnedPersistence(app);
        let release!: () => void;
        let started!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const closing = new Promise<void>(resolve => { started = resolve; });
        const cursor = { close: sinon.stub().callsFake(async () => { started(); await held; }) };
        const stream = Object.assign(new Readable({
          read() { this.destroy(new Error('malformed chunk')); },
        }), { s: { cursor }, abort: sinon.stub().resolves() });
        open.returns(stream as unknown as ReturnType<GridFSBucket['openDownloadStream']>);
        const pending = read();
        let finished = false;
        let cleanup: Promise<void> | undefined;
        try {
          await Promise.race([closing, pending.then(() => assert.fail('reader settled before cursor close'))]);
          cleanup = runtime.cleanupPersistence(app).then(() => { finished = true; });
          await new Promise<void>(resolve => setImmediate(resolve));
          assert.equal(cursor.close.callCount, 1);
          assert.equal(finished, false);
          await assert.rejects(read(), /draining/);
          assert.equal(open.callCount, cycle);
        } finally {
          release();
          await Promise.all([pending, cleanup]);
        }
        assert.equal(await pending, null);
        assert.equal(finished, true);
        await assert.rejects(read(), /Cannot register a resource/);
        assert.equal(database.callCount, cycle);
      }
    } finally {
      try { await runtime.cleanupPersistence(app); }
      finally { await client.close(); }
    }
  });
});
