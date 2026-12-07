import assert from 'node:assert/strict';
import { type IndexDescription, type IndexDescriptionInfo, MongoClient } from 'mongodb';
import sinon from 'sinon';
import { ensureIndexes, indexBuildOptions, MongoIndexConflictError } from '../../src/services/mongoIndexes';

describe('Mongo storage index reconciliation', function () {
  const db = new MongoClient('mongodb://127.0.0.1').db('storage_test');
  const collection = db.collection('record');
  const oidIndex = { key: { redboxOid: 1 }, unique: true };
  const nonUniqueOid = { name: 'redboxOid_1', key: { redboxOid: 1 }, v: 2 };
  const options = { ...indexBuildOptions, readPreference: 'primary' as const };
  const sandbox = sinon.createSandbox();

  function setup(
    existing: IndexDescriptionInfo[] = [nonUniqueOid],
    strict = false,
    required: IndexDescription = oidIndex
  ) {
    const indexes = sandbox.stub(collection, 'indexes').resolves(existing);
    const createIndexes = sandbox.stub(collection, 'createIndexes').resolves([]);
    const cursor = collection.aggregate();
    const stats = sandbox.stub(cursor, 'next').resolves(null);
    const aggregate = sandbox.stub(collection, 'aggregate').returns(cursor);
    const countDocuments = sandbox.stub(collection, 'countDocuments').resolves(0);
    const command = sandbox.stub(db, 'command').resolves({ ok: 1 });
    const onUpgrade = sandbox.spy();
    const reconcile = () =>
      ensureIndexes(db, collection, [required], onUpgrade, {
        buildOptions: indexBuildOptions,
        requiredFields: ['redboxOid'],
        strict,
      });
    return { indexes, createIndexes, stats, aggregate, countDocuments, command, onUpgrade, reconcile };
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

  it('checks for invalid data and converts a matching index in place', async function () {
    const { indexes, createIndexes, aggregate, countDocuments, command, onUpgrade, reconcile } = setup();
    command.onSecondCall().resolves({ ok: 1, unique_new: true });

    await reconcile();

    sinon.assert.callOrder(indexes, aggregate, countDocuments, command, onUpgrade, createIndexes);
    sinon.assert.calledTwice(command);
    assert.deepEqual(command.firstCall.args, [
      { collMod: 'record', index: { name: 'redboxOid_1', prepareUnique: true } },
      options,
    ]);
    assert.deepEqual(command.secondCall.args, [
      { collMod: 'record', index: { name: 'redboxOid_1', unique: true } },
      options,
    ]);
    sinon.assert.calledOnceWithExactly(onUpgrade, 'Upgraded index "redboxOid_1" on "storage_test.record" to unique.');
    sinon.assert.calledOnce(createIndexes);
    assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
  });

  it('rejects before modifying an index when the preflight finds duplicated values', async function () {
    const { stats, command, createIndexes, onUpgrade, reconcile } = setup();
    stats.resolves({ duplicatedValues: 2 });

    await assert.rejects(reconcile, /"redboxOid_1" on "storage_test.record".*2 duplicated value\(s\).*group records/);

    sinon.assert.notCalled(command);
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(onUpgrade);
  });

  it('checks required fields within the partial filter without grouping compound keys', async function () {
    const key = { redboxOid: 1, active: 1 };
    const partialFilterExpression = { active: true };
    const existing = { name: 'redboxOid_1_active_1', key, v: 2, partialFilterExpression };
    const { aggregate, countDocuments, command, reconcile } = setup([existing], false, {
      key,
      unique: true,
      partialFilterExpression,
    });
    countDocuments.resolves(1);

    await assert.rejects(reconcile, /1 record\(s\) with null or missing required fields/);

    sinon.assert.notCalled(aggregate);
    sinon.assert.calledOnceWithExactly(
      countDocuments,
      { $and: [partialFilterExpression, { $or: [{ redboxOid: null }] }] },
      { ...options, collation: { locale: 'simple' } }
    );
    sinon.assert.notCalled(command);
  });

  for (const attempt of [0, 1]) {
    it(`logs the upgrade if the index is unique after a collMod error on command ${attempt + 1}`, async function () {
      const { indexes, command, onUpgrade, createIndexes, reconcile } = setup();
      command.onCall(attempt).rejects(new Error('Connection lost'));
      indexes.onSecondCall().resolves([{ ...nonUniqueOid, unique: true }]);

      await reconcile();

      assert.equal(command.callCount, attempt + 1);
      assert.deepEqual(indexes.secondCall.args, [{ readPreference: 'primary' }]);
      sinon.assert.calledOnceWithExactly(onUpgrade, 'Upgraded index "redboxOid_1" on "storage_test.record" to unique.');
      sinon.assert.calledOnce(createIndexes);
      assert.deepEqual(createIndexes.firstCall.args, [[oidIndex], indexBuildOptions]);
    });
  }

  it('clears prepareUnique when the prepare command is applied but its reply is lost', async function () {
    const { indexes, command, onUpgrade, reconcile } = setup();
    command.onFirstCall().rejects(new Error('Connection lost'));
    indexes.onSecondCall().resolves([{ ...nonUniqueOid, prepareUnique: true }]);

    await assert.rejects(reconcile, /Cannot make .* unique with collMod/);

    sinon.assert.calledTwice(command);
    assert.deepEqual(indexes.secondCall.args, [{ readPreference: 'primary' }]);
    assert.deepEqual(command.secondCall.args, [
      { collMod: 'record', index: { name: 'redboxOid_1', prepareUnique: false } },
      options,
    ]);
    sinon.assert.notCalled(onUpgrade);
  });

  it('clears prepareUnique and redacts record identifiers when final conversion fails', async function () {
    const { indexes, command, onUpgrade, reconcile } = setup();
    indexes.onSecondCall().resolves([{ ...nonUniqueOid, prepareUnique: true }]);
    const privateOid = 'private-oid';
    command
      .onSecondCall()
      .rejects(Object.assign(new Error(privateOid), { code: 359, violations: [{ ids: [privateOid] }] }));

    await assert.rejects(reconcile, (error: Error) => {
      assert.match(error.message, /1 duplicated value\(s\).*dryRun/);
      assert.ok(!JSON.stringify(error).includes(privateOid));
      assert.ok(!error.stack?.includes(privateOid));
      assert.equal(error.cause, undefined);
      return true;
    });
    sinon.assert.calledThrice(command);
    assert.deepEqual(command.thirdCall.args, [
      { collMod: 'record', index: { name: 'redboxOid_1', prepareUnique: false } },
      options,
    ]);
    sinon.assert.notCalled(onUpgrade);
  });

  it('reports how to clear prepareUnique when rollback also fails', async function () {
    const { indexes, command, onUpgrade, reconcile } = setup();
    indexes.onSecondCall().resolves([{ ...nonUniqueOid, prepareUnique: true }]);
    const privateOid = 'private-oid';
    command.onSecondCall().rejects(Object.assign(new Error(privateOid), { code: 123 }));
    command.onThirdCall().rejects(new Error(privateOid));

    await assert.rejects(reconcile, (error: Error) => {
      assert.match(error.message, /MongoDB code 123/);
      assert.match(error.message, /reset could not be confirmed and prepareUnique may be active/);
      assert.ok(error.message.includes('db.runCommand({"listIndexes":"record"})'));
      assert.ok(
        error.message.includes(
          'db.runCommand({"collMod":"record","index":{"name":"redboxOid_1","prepareUnique":false}})'
        )
      );
      assert.ok(!error.stack?.includes(privateOid));
      assert.equal(error.cause, undefined);
      return true;
    });
    sinon.assert.calledThrice(command);
    sinon.assert.notCalled(onUpgrade);
  });

  it('provides inspection and reset commands when the index state cannot be read', async function () {
    const { indexes, command, createIndexes, onUpgrade, reconcile } = setup();
    const privateOid = 'private-oid';
    command.onSecondCall().rejects(new Error(privateOid));
    indexes.onSecondCall().rejects(new Error(privateOid));

    await assert.rejects(reconcile, (error: Error) => {
      assert.match(error.message, /index state could not be verified on the primary and prepareUnique may be active/);
      assert.ok(error.message.includes('db.runCommand({"listIndexes":"record"})'));
      assert.ok(
        error.message.includes(
          'db.runCommand({"collMod":"record","index":{"name":"redboxOid_1","prepareUnique":false}})'
        )
      );
      assert.ok(!error.stack?.includes(privateOid));
      assert.equal(error.cause, undefined);
      return true;
    });
    sinon.assert.calledTwice(command);
    assert.deepEqual(indexes.secondCall.args, [{ readPreference: 'primary' }]);
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(onUpgrade);
  });

  it('reports the minimum server version and FCV if the server rejects prepareUnique', async function () {
    const { command, createIndexes, reconcile } = setup();
    command.rejects(Object.assign(new Error('Unknown field prepareUnique'), { code: 40415 }));

    await assert.rejects(
      reconcile,
      /storage_test\.record.*MongoDB 6\.0 or later, featureCompatibilityVersion 6\.0 or later/
    );

    sinon.assert.calledOnce(command);
    sinon.assert.notCalled(createIndexes);
  });

  it('reports both definitions when a strict index has a different key', async function () {
    const { createIndexes, command, reconcile } = setup([{ ...nonUniqueOid, key: { redboxOid: -1 } }], true);

    await assert.rejects(reconcile, error => {
      assert.ok(error instanceof MongoIndexConflictError);
      assert.match(error.message, /"redboxOid_1" on "storage_test.record"/);
      assert.match(error.message, /Existing definition .*"redboxOid":-1/);
      assert.match(error.message, /Required definition .*"redboxOid":1.*"unique":true/);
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
        assert.ok(!error.stack?.includes(privateOid));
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
