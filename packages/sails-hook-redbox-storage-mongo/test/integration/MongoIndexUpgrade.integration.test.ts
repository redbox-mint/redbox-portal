import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Collection, Db, Document } from 'mongodb';
import sinon from 'sinon';
import { storage } from '../../src/config/storage';
import { Services } from '../../src/services/MongoStorageService';

const mongoUrl = process.env.MONGO_TEST_URL;
const describeMongo = mongoUrl ? describe : describe.skip;

describeMongo('Mongo storage initialization with a legacy record OID index', function () {
  this.timeout(30_000);

  const adapter: {
    datastores: Record<string, { manager: Db }>;
    registerDatastore(config: { identity: string; url: string }, models: object, cb: (error?: Error) => void): void;
    teardown(identity: string, cb: (error?: Error) => void): void;
  } = require('sails-mongo');

  let identity: string;
  let records: Collection;
  let previous: Array<readonly [string, PropertyDescriptor | undefined]>;
  const log = {
    verbose: sinon.spy(),
    debug: sinon.spy(),
    info: sinon.spy(),
    warn: sinon.spy(),
    error: sinon.spy(),
    trace: sinon.spy(),
  };
  const emit = sinon.spy();

  beforeEach(async function () {
    assert.ok(mongoUrl);
    identity = `oid_upgrade_test_${randomUUID().replaceAll('-', '')}`;
    const url = new URL(mongoUrl);
    url.pathname = `/${identity}`;
    await new Promise<void>((resolve, reject) => {
      adapter.registerDatastore({ identity, url: url.href }, {}, error => (error ? reject(error) : resolve()));
    });
    const datastore = adapter.datastores[identity];
    records = datastore.manager.collection('record');
    await records.createIndex({ redboxOid: 1 });

    Object.values(log).forEach(spy => spy.resetHistory());
    emit.resetHistory();
    const globals = {
      sails: {
        config: {
          storage,
          log: { createNamespaceLogger: () => log, customLogger: log },
        },
        log,
        services: {},
        on: () => {},
        emit,
      },
      Record: { tableName: records.collectionName, getDatastore: () => datastore },
      DeletedRecord: { tableName: 'deletedrecord' },
      RecordAudit: { tableName: 'recordaudit' },
      RecordSchemaArtifact: { tableName: 'recordschemaartifact' },
      RecordSchemaReference: { tableName: 'recordschemareference' },
    };
    previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    Object.assign(globalThis, globals);
  });

  afterEach(async function () {
    for (const [key, descriptor] of previous ?? []) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    previous = [];
    const datastore = adapter.datastores[identity];
    if (!datastore) return;
    try {
      await datastore.manager.dropDatabase();
    } finally {
      await new Promise<void>((resolve, reject) => {
        adapter.teardown(identity, error => (error ? reject(error) : resolve()));
      });
    }
  });

  async function oidIndex() {
    const matches = (await records.indexes()).filter(index => index.name === 'redboxOid_1');
    assert.equal(matches.length, 1);
    return matches[0];
  }

  it('upgrades the legacy index and initializes storage on clean data', async function () {
    await records.insertMany([{ redboxOid: 'legacy-a' }, { redboxOid: 'legacy-b' }]);
    assert.equal((await oidIndex()).unique, undefined);

    await new Services.MongoStorageService().init();
    await new Services.MongoStorageService().init();

    assert.equal((await oidIndex()).unique, true);
    assert.equal(await records.countDocuments(), 2);
    await assert.rejects(records.insertOne({ redboxOid: 'legacy-a' }), { code: 11000 });
    sinon.assert.calledWith(emit, 'hook:redbox:storage:ready');
    sinon.assert.calledOnceWithExactly(
      log.info,
      `MongoStorageService:: Upgraded index "redboxOid_1" on "${identity}.record" to unique.`
    );
  });

  for (const { description, data, summary } of [
    {
      description: 'duplicated OIDs',
      data: [{ redboxOid: 'private-example' }, { redboxOid: 'private-example' }, { redboxOid: 'private-example' }],
      summary: '1 duplicated value(s) and 0 record(s)',
    },
    {
      description: 'a missing OID',
      data: [{ redboxOid: 'private-example' }, {}],
      summary: '0 duplicated value(s) and 1 record(s)',
    },
  ] satisfies Array<{ description: string; data: Document[]; summary: string }>) {
    it(`rejects initialization with ${description} and keeps the index unchanged`, async function () {
      await records.insertMany(data);
      const service = new Services.MongoStorageService();

      await assert.rejects(service.init(), (error: Error) => {
        assert.ok(error.message.includes(`"redboxOid_1" on "${identity}.record"`));
        assert.ok(error.message.includes(summary));
        assert.ok(error.message.includes('group records by the indexed fields (redboxOid)'));
        assert.ok(!error.message.includes('private-example'));
        return true;
      });

      const current = await oidIndex();
      assert.equal(current.unique, undefined);
      assert.equal(current.prepareUnique, undefined);
      assert.ok(!JSON.stringify(Object.values(log).flatMap(spy => spy.args)).includes('private-example'));
      sinon.assert.notCalled(emit);
      sinon.assert.notCalled(log.info);
    });
  }
});
