import assert from 'node:assert/strict';
import {
  type IndexDescription,
  type IndexDescriptionInfo,
  MongoClient,
  MongoNetworkError,
  MongoServerError,
} from 'mongodb';
import sinon from 'sinon';
import { ensureIndexes, indexBuildOptions, MongoIndexConflictError } from '../../src/services/mongoIndexes';

describe('Mongo storage index reconciliation', function () {
  const db = new MongoClient('mongodb://127.0.0.1').db('storage_test');
  const collection = db.collection('record');
  const majority = db.collection('record');
  const majorityConcern = { writeConcern: { w: 'majority' as const, wtimeoutMS: 60_000 } };
  const commandConcern = { w: 'majority', wtimeout: 60_000 };
  const oidIndex = { key: { redboxOid: 1 }, unique: true };
  const nonUniqueOid = { name: 'redboxOid_1', key: { redboxOid: 1 }, v: 2 };
  const options = { ...indexBuildOptions, readPreference: 'primary' as const };
  const sandbox = sinon.createSandbox();

  function setup(
    existing: IndexDescriptionInfo[] = [nonUniqueOid],
    strict = false,
    required: IndexDescription = oidIndex,
    collectionOptions: Record<string, unknown> = {}
  ) {
    const indexes = sandbox.stub(collection, 'indexes').resolves(existing);
    const listCollections = sandbox
      .stub(db, 'listCollections')
      .returns({ toArray: async () => [{ name: 'record', type: 'collection', options: collectionOptions }] } as never);
    const createIndexes = sandbox.stub(collection, 'createIndexes').resolves([]);
    sandbox.replace(majority, 'createIndexes', createIndexes as unknown as typeof majority.createIndexes);
    const majorityCollection = sandbox.stub(db, 'collection').returns(majority);
    const cursor = collection.aggregate();
    const stats = sandbox.stub(cursor, 'next').resolves(null);
    const aggregate = sandbox.stub(collection, 'aggregate').returns(cursor);
    const command = sandbox.stub(db, 'command').resolves({ ok: 1 });
    command.onFirstCall().resolves({ ok: 1, prepareUnique_old: false, prepareUnique_new: true });
    command.onSecondCall().resolves({ ok: 1, unique_new: true });
    const onUpgrade = sandbox.spy();
    const reconcile = () =>
      ensureIndexes(db, collection, [required], onUpgrade, {
        buildOptions: indexBuildOptions,
        convertLegacyRecordOid: true,
        strict,
      });
    return {
      indexes,
      listCollections,
      createIndexes,
      majorityCollection,
      stats,
      aggregate,
      command,
      onUpgrade,
      reconcile,
    };
  }

  afterEach(() => sandbox.restore());

  it('leaves an equivalent index to MongoDB in non-strict mode', async function () {
    const current = { ...nonUniqueOid, unique: true, collation: { locale: 'simple' } };
    const { indexes, createIndexes, aggregate, command, reconcile } = setup([current]);
    await reconcile();

    sinon.assert.calledOnce(indexes);
    sinon.assert.calledOnce(createIndexes);
    assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
    sinon.assert.notCalled(aggregate);
    sinon.assert.notCalled(command);
  });

  it('converts the legacy index when the configuration names the simple collation', async function () {
    const required = { ...oidIndex, collation: { locale: 'simple' } };
    const { command, createIndexes, onUpgrade, reconcile } = setup([nonUniqueOid], false, required);
    await reconcile();

    sinon.assert.calledTwice(command);
    sinon.assert.calledOnce(onUpgrade);
    assert.deepEqual(createIndexes.firstCall.args, [[required], indexBuildOptions]);
  });

  it('converts the legacy index when the configuration sets background', async function () {
    const required = { ...oidIndex, background: true };
    const { command, onUpgrade, createIndexes, reconcile } = setup([nonUniqueOid], false, required);
    await reconcile();

    sinon.assert.calledTwice(command);
    sinon.assert.calledOnce(onUpgrade);
    assert.deepEqual(createIndexes.firstCall.args, [[required], indexBuildOptions]);
  });

  for (const option of ['sparse', 'hidden'] as const) {
    it(`converts the legacy index when the configuration sets ${option} to false`, async function () {
      const required = { ...oidIndex, [option]: false };
      const { command, onUpgrade, reconcile } = setup([nonUniqueOid], false, required);
      await reconcile();

      sinon.assert.calledTwice(command);
      sinon.assert.calledOnce(onUpgrade);
    });
  }

  it('leaves the legacy index alone when the collection default collation is not simple', async function () {
    const legacy = { ...nonUniqueOid, collation: { locale: 'simple' } };
    const { listCollections, createIndexes, aggregate, command, reconcile } = setup([legacy], false, oidIndex, {
      collation: { locale: 'en', strength: 2 },
    });
    await reconcile();

    sinon.assert.calledOnce(listCollections);
    sinon.assert.notCalled(aggregate);
    sinon.assert.notCalled(command);
    assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
  });

  it('does not copy partial filter values into strict conflict errors', async function () {
    const existing = {
      name: 'redboxOid_1',
      key: { redboxOid: 1 },
      v: 2,
      partialFilterExpression: { tenant: 'tenant-secret' },
    };
    const { reconcile } = setup([existing], true);

    await assert.rejects(reconcile, error => {
      assert.ok(error instanceof MongoIndexConflictError);
      assert.match(error.message, /differs in: unique, partialFilterExpression\./);
      assert.doesNotMatch(error.message, /tenant-secret/);
      return true;
    });
  });

  it('checks for invalid data and converts a matching index in place', async function () {
    const required = { ...oidIndex, name: 'redboxOid_1' };
    const { indexes, createIndexes, majorityCollection, aggregate, command, onUpgrade, reconcile } = setup(
      [{ ...nonUniqueOid, collation: { locale: 'simple' } }],
      false,
      required
    );
    await reconcile();

    sinon.assert.callOrder(indexes, aggregate, command, createIndexes, onUpgrade);
    assert.equal(createIndexes.lastCall.thisValue, majority);
    sinon.assert.calledOnceWithExactly(majorityCollection, 'record', majorityConcern);
    sinon.assert.calledTwice(command);
    assert.deepEqual(command.firstCall.args, [
      { collMod: 'record', index: { name: 'redboxOid_1', prepareUnique: true }, writeConcern: commandConcern },
      options,
    ]);
    assert.deepEqual(command.secondCall.args, [
      { collMod: 'record', index: { name: 'redboxOid_1', unique: true }, writeConcern: commandConcern },
      options,
    ]);
    sinon.assert.calledOnceWithExactly(onUpgrade, 'Upgraded index "redboxOid_1" on "storage_test.record" to unique.');
    sinon.assert.calledOnce(createIndexes);
    assert.deepEqual(createIndexes.firstCall.args, [[required], indexBuildOptions]);
  });

  it('builds the other required indexes before converting the legacy index', async function () {
    const other = { key: { 'metaMetadata.brandId': 1 } };
    const { createIndexes, command, onUpgrade } = setup([nonUniqueOid], false, oidIndex);
    const required = [other, oidIndex];
    await ensureIndexes(db, collection, required, onUpgrade, {
      buildOptions: indexBuildOptions,
      convertLegacyRecordOid: true,
    });

    sinon.assert.calledTwice(command);
    sinon.assert.calledTwice(createIndexes);
    assert.ok(createIndexes.firstCall.calledBefore(command.firstCall));
    assert.ok(command.secondCall.calledBefore(createIndexes.secondCall));
    assert.ok(createIndexes.secondCall.calledBefore(onUpgrade.firstCall));
    assert.deepEqual(createIndexes.firstCall.args, [[other], indexBuildOptions]);
    assert.equal(createIndexes.firstCall.thisValue, collection);
    assert.equal(createIndexes.secondCall.thisValue, majority);
    assert.deepEqual(createIndexes.secondCall.args, [[oidIndex], indexBuildOptions]);
  });

  it('leaves the legacy index unchanged when another required index conflicts', async function () {
    const other = { key: { 'metaMetadata.brandId': 1 } };
    const { createIndexes, command, onUpgrade } = setup([nonUniqueOid], false, oidIndex);
    createIndexes.onFirstCall().rejects(new MongoServerError({ errmsg: 'private', code: 85 }));

    await assert.rejects(
      ensureIndexes(db, collection, [other, oidIndex], onUpgrade, { convertLegacyRecordOid: true }),
      MongoIndexConflictError
    );
    sinon.assert.notCalled(command);
    sinon.assert.notCalled(onUpgrade);
  });

  it('rejects before modifying an index when the preflight finds duplicated values', async function () {
    const { stats, command, createIndexes, onUpgrade, reconcile } = setup();
    stats.resolves({ duplicatedValues: 2, invalidRecords: 0 });

    await assert.rejects(reconcile, /"redboxOid_1" on "storage_test.record".*2 duplicated value\(s\).*0 record\(s\)/);

    sinon.assert.notCalled(command);
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(onUpgrade);
  });

  it('rejects a second configured definition named like the record OID index', async function () {
    const { indexes, createIndexes, command, onUpgrade } = setup();

    await assert.rejects(
      ensureIndexes(db, collection, [{ key: { redboxOid: 1 } }, oidIndex], onUpgrade, { convertLegacyRecordOid: true }),
      /Index "redboxOid_1" on "storage_test.record" is configured more than once/
    );
    sinon.assert.notCalled(indexes);
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(command);
  });

  it('rejects before modifying an index when the preflight finds only invalid records', async function () {
    const { stats, command, createIndexes, onUpgrade, reconcile } = setup();
    stats.resolves({ duplicatedValues: 0, invalidRecords: 3 });

    await assert.rejects(reconcile, /0 duplicated value\(s\) and 3 record\(s\) with missing, null or non-string/);

    sinon.assert.notCalled(command);
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(onUpgrade);
  });

  it('uses the datastore write concern when the OID index is already unique', async function () {
    const { createIndexes, majorityCollection, command, onUpgrade, reconcile } = setup([
      { ...nonUniqueOid, unique: true },
    ]);
    await reconcile();

    sinon.assert.notCalled(command);
    sinon.assert.notCalled(majorityCollection);
    sinon.assert.calledOnce(createIndexes);
    assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
    assert.equal(createIndexes.firstCall.thisValue, collection);
    sinon.assert.notCalled(onUpgrade);
  });

  for (const [description, existing, required] of [
    ['another name', { ...nonUniqueOid, name: 'custom_oid' }, oidIndex],
    ['compound keys', { ...nonUniqueOid, key: { redboxOid: 1, brand: 1 } }, oidIndex],
    ['a descending key', { ...nonUniqueOid, key: { redboxOid: -1 } }, oidIndex],
    ['a sparse legacy index', { ...nonUniqueOid, sparse: true }, oidIndex],
    ['a partial legacy index', { ...nonUniqueOid, partialFilterExpression: { active: true } }, oidIndex],
    ['a non-simple legacy collation', { ...nonUniqueOid, collation: { locale: 'en' } }, oidIndex],
    ['a configured alternate name', nonUniqueOid, { ...oidIndex, name: 'custom_oid' }],
    ['a configured non-simple collation', nonUniqueOid, { ...oidIndex, collation: { locale: 'en' } }],
    ['a configured sparse index', nonUniqueOid, { ...oidIndex, sparse: true }],
    ['a configured partial index', nonUniqueOid, { ...oidIndex, partialFilterExpression: { active: true } }],
  ] satisfies [string, IndexDescriptionInfo, IndexDescription][]) {
    it(`passes ${description} to createIndexes without conversion`, async function () {
      const { createIndexes, aggregate, command, reconcile } = setup([existing], false, required);
      await reconcile();

      sinon.assert.calledOnce(createIndexes);
      assert.deepEqual(createIndexes.firstCall.args, [[required], indexBuildOptions]);
      sinon.assert.notCalled(aggregate);
      sinon.assert.notCalled(command);
    });
  }

  for (const attempt of [0, 1]) {
    it(`confirms without logging if the index is unique after a collMod error on command ${attempt + 1}`, async function () {
      const { indexes, command, onUpgrade, createIndexes, majorityCollection, reconcile } = setup();
      command.onCall(attempt).rejects(new MongoNetworkError('Connection lost'));
      indexes.onSecondCall().resolves([{ ...nonUniqueOid, unique: true }]);

      await reconcile();

      assert.equal(command.callCount, attempt + 1);
      assert.deepEqual(indexes.secondCall.args, [{ readPreference: 'primary' }]);
      sinon.assert.notCalled(onUpgrade);
      sinon.assert.calledOnceWithExactly(majorityCollection, 'record', majorityConcern);
      sinon.assert.calledOnce(createIndexes);
      assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
      assert.equal(createIndexes.firstCall.thisValue, majority);
    });
  }

  function invalidConversion(privateOid: string) {
    return new MongoServerError({
      errmsg: privateOid,
      code: 359,
      codeName: 'CannotConvertIndexToUnique',
      violations: [{ ids: [privateOid] }],
    });
  }

  function assertRecovery(error: Error, state: string, privateOid: string) {
    assert.ok(error.message.includes(`observed index state on the primary is ${state}.`));
    assert.ok(error.message.includes('db.runCommand({"listIndexes":"record"})'));
    assert.ok(
      error.message.includes('db.runCommand({"collMod":"record","index":{"name":"redboxOid_1","prepareUnique":false}})')
    );
    assert.ok(!error.message.includes(privateOid));
    assert.ok(!JSON.stringify(error).includes(privateOid));
    assert.ok(!error.stack?.includes(privateOid));
    assert.equal(error.cause, undefined);
    return true;
  }

  it('leaves prepareUnique active when the prepare reply is lost', async function () {
    const { indexes, command, onUpgrade, reconcile } = setup();
    const privateOid = 'private-oid';
    command.onFirstCall().rejects(new MongoNetworkError(privateOid));
    indexes.onSecondCall().resolves([{ ...nonUniqueOid, prepareUnique: true }]);

    await assert.rejects(reconcile, (error: Error) => assertRecovery(error, 'prepared', privateOid));

    sinon.assert.calledOnce(command);
    assert.deepEqual(indexes.secondCall.args, [{ readPreference: 'primary' }]);
    sinon.assert.notCalled(onUpgrade);
  });

  it('leaves prepareUnique set after a definite conversion failure and reports counts only', async function () {
    const { indexes, command, onUpgrade, reconcile } = setup();
    indexes.onSecondCall().resolves([{ ...nonUniqueOid, prepareUnique: true }]);
    const privateOid = 'private-oid';
    command.onSecondCall().rejects(invalidConversion(privateOid));

    await assert.rejects(reconcile, (error: Error) => {
      assert.match(error.message, /MongoDB code 359.*MongoDB reported 1 duplicated value\(s\)/);
      return assertRecovery(error, 'prepared', privateOid);
    });
    sinon.assert.calledTwice(command);
    sinon.assert.notCalled(onUpgrade);
  });

  it('leaves prepareUnique active when the conversion reply is lost', async function () {
    const { indexes, command, reconcile } = setup();
    const privateOid = 'private-oid';
    command.onSecondCall().rejects(new MongoNetworkError(privateOid));
    indexes.onSecondCall().resolves([{ ...nonUniqueOid, prepareUnique: true }]);

    await assert.rejects(reconcile, (error: Error) => assertRecovery(error, 'prepared', privateOid));

    sinon.assert.calledTwice(command);
  });

  it('leaves a prepared index in place after a write concern error', async function () {
    const { indexes, command, reconcile } = setup();
    const privateOid = 'private-oid';
    command.onSecondCall().resolves({ ok: 1, writeConcernError: { code: 64, errmsg: privateOid } });
    indexes.onSecondCall().resolves([{ ...nonUniqueOid, prepareUnique: true }]);

    await assert.rejects(reconcile, (error: Error) => {
      assert.match(error.message, /MongoDB code 64/);
      return assertRecovery(error, 'prepared', privateOid);
    });

    sinon.assert.calledTwice(command);
  });

  it('completes the conversion from an index left prepared by an earlier attempt', async function () {
    const { command, onUpgrade, createIndexes, reconcile } = setup([{ ...nonUniqueOid, prepareUnique: true }]);
    await reconcile();

    sinon.assert.calledTwice(command);
    assert.deepEqual(command.secondCall.args[0].index, { name: 'redboxOid_1', unique: true });
    sinon.assert.calledOnce(onUpgrade);
    assert.equal(createIndexes.firstCall.thisValue, majority);
  });

  it('reports an unprepared index after an unknown conversion error', async function () {
    const { indexes, command, reconcile } = setup();
    const privateOid = 'private-oid';
    command.onSecondCall().rejects(new MongoServerError({ errmsg: privateOid, code: 123 }));

    await assert.rejects(reconcile, (error: Error) => {
      assert.match(error.message, /MongoDB code 123/);
      return assertRecovery(error, 'not prepared', privateOid);
    });
    sinon.assert.calledTwice(command);
    assert.deepEqual(indexes.secondCall.args, [{ readPreference: 'primary' }]);
  });

  it('provides recovery commands when the index state cannot be read', async function () {
    const { indexes, command, createIndexes, onUpgrade, reconcile } = setup();
    const privateOid = 'private-oid';
    command.onSecondCall().rejects(new MongoNetworkError(privateOid));
    indexes.onSecondCall().rejects(new MongoNetworkError(privateOid));

    await assert.rejects(reconcile, (error: Error) => assertRecovery(error, 'unverifiable', privateOid));

    sinon.assert.calledTwice(command);
    assert.deepEqual(indexes.secondCall.args, [{ readPreference: 'primary' }]);
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(onUpgrade);
  });

  it('names the differing properties when a strict index has a different key', async function () {
    const { createIndexes, command, reconcile } = setup([{ ...nonUniqueOid, key: { redboxOid: -1 } }], true);

    await assert.rejects(reconcile, error => {
      assert.ok(error instanceof MongoIndexConflictError);
      assert.match(error.message, /"redboxOid_1" on "storage_test.record"/);
      assert.match(error.message, /Existing index "redboxOid_1" differs in: key, unique\./);
      return true;
    });
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(command);
  });

  for (const code of [85, 86]) {
    it(`maps MongoDB index conflict code ${code} without leaking the server response`, async function () {
      const { createIndexes, command, reconcile } = setup([{ ...nonUniqueOid, key: { redboxOid: -1 } }]);
      const privateOid = 'private-oid';
      createIndexes.rejects(Object.assign(new Error(privateOid), { code, keyValue: { redboxOid: privateOid } }));

      await assert.rejects(reconcile, error => {
        assert.ok(error instanceof MongoIndexConflictError);
        assert.ok(error.message.includes(`MongoDB code ${code}`));
        assert.ok(error.message.includes('redboxOid_1'));
        assert.ok(!error.message.includes(privateOid));
        assert.ok(!error.stack?.includes(privateOid));
        assert.equal(error.cause, undefined);
        assert.ok(!JSON.stringify({ ...error }).includes(privateOid));
        return true;
      });
      sinon.assert.calledOnce(createIndexes);
      assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
      sinon.assert.notCalled(command);
    });
  }

  it('creates a missing index using the build options', async function () {
    const { indexes, createIndexes, aggregate, command, reconcile } = setup([]);
    await reconcile();

    sinon.assert.calledOnce(indexes);
    sinon.assert.calledOnce(createIndexes);
    assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
    sinon.assert.notCalled(aggregate);
    sinon.assert.notCalled(command);
  });
});
