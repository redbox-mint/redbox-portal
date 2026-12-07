import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Collection, Db, Document, IndexDescription } from 'mongodb';
import sinon from 'sinon';
import { storage } from '../../src/config/storage';
import { MongoIndexConflictError } from '../../src/services/mongoIndexes';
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
  let recordIndexes: IndexDescription[];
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
    recordIndexes = [...storage.mongodb.indices];

    Object.values(log).forEach(spy => spy.resetHistory());
    emit.resetHistory();
    const globals = {
      sails: {
        config: {
          storage: { ...storage, mongodb: { ...storage.mongodb, indices: recordIndexes } },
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
    const converted = await oidIndex();
    await new Services.MongoStorageService().init();

    assert.deepEqual(await oidIndex(), converted);
    assert.equal(converted.unique, true);
    assert.equal(converted.prepareUnique, undefined);
    assert.equal(await records.countDocuments(), 2);
    await assert.rejects(records.insertOne({ redboxOid: 'legacy-a' }), { code: 11000 });
    sinon.assert.calledTwice(emit.withArgs('hook:redbox:storage:ready'));
    sinon.assert.calledOnceWithExactly(
      log.info,
      `MongoStorageService:: Upgraded index "redboxOid_1" on "${identity}.record" to unique.`
    );
  });

  describe('with a non-simple collection default collation', function () {
    beforeEach(async function () {
      await records.drop();
      const db = adapter.datastores[identity].manager;
      await db.createCollection('record', { collation: { locale: 'en', strength: 2 } });
      await records.createIndex({ redboxOid: 1 }, { name: 'redboxOid_1', collation: { locale: 'simple' } });
    });

    it('leaves the legacy index unchanged when the OID index inherits the collection collation', async function () {
      await assert.rejects(new Services.MongoStorageService().init(), MongoIndexConflictError);

      const current = await oidIndex();
      assert.equal(current.unique, undefined);
      assert.equal(current.prepareUnique, undefined);
    });

    it('converts the legacy index when the OID index requests simple collation', async function () {
      const position = recordIndexes.findIndex(index => index.unique && 'redboxOid' in index.key);
      recordIndexes[position] = { ...recordIndexes[position], collation: { locale: 'simple' } };
      await new Services.MongoStorageService().init();

      const current = await oidIndex();
      assert.equal(current.unique, true);
      assert.equal(current.collation?.locale ?? 'simple', 'simple');
      sinon.assert.calledOnce(emit.withArgs('hook:redbox:storage:ready'));
    });
  });

  it('starts twice with configured text and non-simple collation indexes', async function () {
    recordIndexes.push(
      { key: { 'metadata.title': 'text' }, name: 'record_title_text' },
      { key: { 'metadata.owner': 1 }, name: 'record_owner_collation', collation: { locale: 'en', strength: 2 } }
    );

    await new Services.MongoStorageService().init();
    await new Services.MongoStorageService().init();

    const indexes = await records.indexes();
    assert.deepEqual(indexes.find(index => index.name === 'record_title_text')?.weights, { 'metadata.title': 1 });
    assert.equal(indexes.find(index => index.name === 'record_owner_collation')?.collation?.locale, 'en');
    sinon.assert.calledTwice(emit.withArgs('hook:redbox:storage:ready'));
  });

  it('logs an equivalent audit index under another name and still initializes storage', async function () {
    const audit = adapter.datastores[identity].manager.collection('recordaudit');
    await audit.createIndex({ redboxOid: 1, createdAt: 1 }, { name: 'legacy_audit_index' });

    await new Services.MongoStorageService().init();

    sinon.assert.calledOnceWithExactly(
      log.error,
      `Failed to create record audit index on "${identity}.recordaudit" (MongoDB code 85).`
    );
    sinon.assert.calledOnce(emit.withArgs('hook:redbox:storage:ready'));
  });

  it('creates a configured full index alongside a differently named partial index with the same keys', async function () {
    const key = { 'metadata.project': 1 };
    const partialFilterExpression = { 'metadata.active': { $eq: true } };
    await records.createIndex(key, { name: 'partial_project', partialFilterExpression });
    recordIndexes.push({ key, name: 'full_project' });

    await new Services.MongoStorageService().init();

    const indexes = await records.indexes();
    assert.deepEqual(
      indexes.find(index => index.name === 'partial_project')?.partialFilterExpression,
      partialFilterExpression
    );
    assert.equal(indexes.find(index => index.name === 'full_project')?.partialFilterExpression, undefined);
    assert.deepEqual(indexes.find(index => index.name === 'full_project')?.key, key);
  });

  it('reports a MongoDB conflict for another configured unique index over a non-unique index', async function () {
    const key = { 'metadata.project': 1 };
    const name = await records.createIndex(key);
    recordIndexes.push({ key, unique: true });

    await assert.rejects(new Services.MongoStorageService().init(), (error: Error) => {
      assert.ok(error instanceof MongoIndexConflictError);
      assert.match(error.message, /MongoDB code (85|86)/);
      assert.ok(error.message.includes(name));
      return true;
    });

    const current = (await records.indexes()).find(index => index.name === name);
    assert.ok(current);
    assert.equal(current.unique, undefined);
    assert.equal(current.prepareUnique, undefined);
    const oid = await oidIndex();
    assert.equal(oid.unique, undefined);
    assert.equal(oid.prepareUnique, undefined);
  });

  it('reports a MongoDB conflict for a legacy OID index outside the record collection', async function () {
    const deletedRecords = adapter.datastores[identity].manager.collection('deletedrecord');
    await deletedRecords.createIndex({ redboxOid: 1 });

    await assert.rejects(new Services.MongoStorageService().init(), (error: Error) => {
      assert.ok(error instanceof MongoIndexConflictError);
      assert.ok(error.message.includes(`${identity}.deletedrecord`));
      return true;
    });

    const current = (await deletedRecords.indexes()).find(index => index.name === 'redboxOid_1');
    assert.ok(current);
    assert.equal(current.unique, undefined);
    assert.equal(current.prepareUnique, undefined);
    const oid = await oidIndex();
    assert.equal(oid.unique, undefined);
    assert.equal(oid.prepareUnique, undefined);
  });

  it('leaves prepareUnique set when MongoDB finds duplicates inserted after the pre-check, then converts after repair', async function () {
    const oid = 'private-oid';
    const db = adapter.datastores[identity].manager;
    const runCommand = db.command.bind(db);
    const command = sinon.stub(db, 'command').callsFake(async (spec, options) => {
      if (spec.collMod === 'record' && spec.index?.prepareUnique === true) {
        await records.insertMany([{ redboxOid: oid }, { redboxOid: oid }]);
      }
      return runCommand(spec, options);
    });

    try {
      await assert.rejects(new Services.MongoStorageService().init(), (error: Error) => {
        assert.match(error.message, /MongoDB code 359.*MongoDB reported 1 duplicated value\(s\)/);
        assert.match(error.message, /observed index state on the primary is prepared/);
        assert.ok(!error.stack?.includes(oid));
        return true;
      });
    } finally {
      command.restore();
    }

    const current = await oidIndex();
    assert.equal(current.unique, undefined);
    assert.equal(current.prepareUnique, true);
    assert.ok(!JSON.stringify(Object.values(log).flatMap(spy => spy.args)).includes(oid));

    await assert.rejects(
      records.insertOne({ redboxOid: 'private-other' }).then(() => records.insertOne({ redboxOid: 'private-other' })),
      {
        code: 11000,
      }
    );
    await records.deleteOne({ redboxOid: oid });
    await new Services.MongoStorageService().init();

    const repaired = await oidIndex();
    assert.equal(repaired.unique, true);
    assert.equal(repaired.prepareUnique, undefined);
    sinon.assert.calledOnce(emit.withArgs('hook:redbox:storage:ready'));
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
    {
      description: 'a null OID',
      data: [{ redboxOid: 'private-example' }, { redboxOid: null }],
      summary: '0 duplicated value(s) and 1 record(s)',
    },
    {
      description: 'non-string OIDs',
      data: [{ redboxOid: 'private-example' }, { redboxOid: ['private-example'] }, { redboxOid: 42 }],
      summary: '0 duplicated value(s) and 2 record(s)',
    },
  ] satisfies Array<{ description: string; data: Document[]; summary: string }>) {
    it(`rejects initialization with ${description} and keeps the index unchanged`, async function () {
      await records.insertMany(data);
      const service = new Services.MongoStorageService();

      await assert.rejects(service.init(), (error: Error) => {
        assert.ok(error.message.includes(`"redboxOid_1" on "${identity}.record"`));
        assert.ok(error.message.includes(summary));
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
