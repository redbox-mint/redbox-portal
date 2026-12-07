import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Collection, Db, Document, IndexDescription } from 'mongodb';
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

  it('converts a legacy non-simple collation index and accepts it on the next startup', async function () {
    const key = { 'metadata.owner': 1 };
    const name = 'record_owner_collation';
    const collation = { locale: 'en', strength: 2 };
    await records.createIndex(key, { name, collation });
    recordIndexes.push({ key, name, unique: true, collation });
    await records.insertMany([
      { redboxOid: 'first', metadata: { owner: 'Alice' } },
      { redboxOid: 'second', metadata: { owner: 'Bob' } },
    ]);

    await new Services.MongoStorageService().init();
    const converted = (await records.indexes()).find(index => index.name === name);
    assert.equal(converted?.unique, true);
    assert.equal(converted.collation?.strength, 2);
    await assert.rejects(records.insertOne({ redboxOid: 'third', metadata: { owner: 'alice' } }), { code: 11000 });

    await new Services.MongoStorageService().init();

    assert.deepEqual(
      (await records.indexes()).find(index => index.name === name),
      converted
    );
    sinon.assert.calledOnce(
      log.info.withArgs(`MongoStorageService:: Upgraded index "${name}" on "${identity}.record" to unique.`)
    );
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

  it('converts the deleted record OID index with a single missing value', async function () {
    const deletedRecords = adapter.datastores[identity].manager.collection('deletedrecord');
    await deletedRecords.createIndex({ redboxOid: 1 });
    await deletedRecords.insertOne({});

    await new Services.MongoStorageService().init();

    assert.equal((await deletedRecords.indexes()).find(index => index.name === 'redboxOid_1')?.unique, true);
  });

  it('checks duplicate keys inside the partial filter when converting an index', async function () {
    const key = { 'metadata.project': 1 };
    const partialFilterExpression = { 'metadata.active': { $eq: true } };
    await records.createIndex(key, { partialFilterExpression });
    recordIndexes.push({ key, unique: true, partialFilterExpression });
    await records.insertMany([
      { redboxOid: 'active', metadata: { project: 'shared', active: true } },
      { redboxOid: 'inactive', metadata: { project: 'shared', active: false } },
    ]);

    await new Services.MongoStorageService().init();

    assert.equal((await records.indexes()).find(index => index.name === 'metadata.project_1')?.unique, true);
  });

  it('converts a sparse index despite multiple unindexed records', async function () {
    const key = { 'metadata.project': 1 };
    await records.createIndex(key, { sparse: true });
    recordIndexes.push({ key, unique: true, sparse: true });
    await records.insertMany([{ redboxOid: 'first' }, { redboxOid: 'second' }]);

    await new Services.MongoStorageService().init();

    assert.equal((await records.indexes()).find(index => index.name === 'metadata.project_1')?.unique, true);
  });

  it('converts a compound multikey index whose indexed pairs are distinct', async function () {
    const key = { 'items.a': 1, 'items.b': 1 };
    const name = await records.createIndex(key);
    recordIndexes.push({ key, name, unique: true });
    // Both documents project to the same values for each subfield but produce different indexed pairs.
    await records.insertMany([
      {
        redboxOid: 'first',
        items: [
          { a: 1, b: 2 },
          { a: 3, b: 4 },
        ],
      },
      { redboxOid: 'second', items: [{ a: 1 }, { a: 3, b: 2 }, { b: 4 }] },
    ]);

    await new Services.MongoStorageService().init();

    assert.equal((await records.indexes()).find(index => index.name === name)?.unique, true);
  });

  it('clears prepareUnique after MongoDB finds duplicate sparse index keys', async function () {
    const key = { 'metadata.project': 1 };
    await records.createIndex(key, { sparse: true });
    recordIndexes.push({ key, unique: true, sparse: true });
    await records.insertMany([
      { redboxOid: 'first', metadata: { project: 'private-example' } },
      { redboxOid: 'second', metadata: { project: 'private-example' } },
    ]);

    await assert.rejects(new Services.MongoStorageService().init(), (error: Error) => {
      assert.match(error.message, /MongoDB found 1 duplicated value\(s\)/);
      assert.ok(!error.stack?.includes('private-example'));
      return true;
    });
    const index = (await records.indexes()).find(index => index.name === 'metadata.project_1');
    assert.ok(index);
    assert.equal(index.unique, undefined);
    assert.equal(index.prepareUnique, undefined);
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
