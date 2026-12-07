import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import sinon from 'sinon';
import { ensureIndexes, indexBuildOptions, MongoIndexConflictError } from '../../src/services/mongoIndexes';

describe('Mongo storage index reconciliation', function () {
  const db = new MongoClient('mongodb://127.0.0.1').db('storage_test');
  const collection = db.collection('record');
  const oidIndex = { key: { redboxOid: 1 }, unique: true };
  const nonUniqueOid = { name: 'redboxOid_1', key: { redboxOid: 1 }, v: 2 };
  const options = { ...indexBuildOptions, readPreference: 'primary' };
  const sandbox = sinon.createSandbox();

  function setup(existing = [nonUniqueOid], strict = false) {
    const indexes = sandbox.stub(collection, 'indexes').resolves(existing);
    const createIndexes = sandbox.stub(collection, 'createIndexes').resolves([]);
    const cursor = collection.aggregate();
    const stats = sandbox.stub(cursor, 'next').resolves(null);
    const aggregate = sandbox.stub(collection, 'aggregate').returns(cursor);
    const command = sandbox.stub(db, 'command').resolves({ ok: 1 });
    const onUpgrade = sandbox.spy();
    const reconcile = () =>
      ensureIndexes(db, collection, [oidIndex], onUpgrade, {
        buildOptions: indexBuildOptions,
        requiredFields: ['redboxOid'],
        strict,
      });
    return { indexes, createIndexes, stats, aggregate, command, onUpgrade, reconcile };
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
    const { indexes, createIndexes, aggregate, command, onUpgrade, reconcile } = setup();
    command.onSecondCall().resolves({ ok: 1, unique_new: true });

    await reconcile();

    sinon.assert.callOrder(indexes, aggregate, command, onUpgrade);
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
    sinon.assert.notCalled(createIndexes);
  });

  it('rejects before modifying an index when the preflight finds duplicated values', async function () {
    const { stats, command, createIndexes, onUpgrade, reconcile } = setup();
    stats.resolves({ duplicatedValues: 2, missingRecords: 0 });

    await assert.rejects(reconcile, /"redboxOid_1" on "storage_test.record".*2 duplicated value\(s\).*group records/);

    sinon.assert.notCalled(command);
    sinon.assert.notCalled(createIndexes);
    sinon.assert.notCalled(onUpgrade);
  });

  it('clears prepareUnique and redacts record identifiers when final conversion fails', async function () {
    const { command, onUpgrade, reconcile } = setup();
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
    const { command, onUpgrade, reconcile } = setup();
    const privateOid = 'private-oid';
    command.onSecondCall().rejects(Object.assign(new Error(privateOid), { code: 123 }));
    command.onThirdCall().rejects(new Error(privateOid));

    await assert.rejects(reconcile, (error: Error) => {
      assert.match(error.message, /MongoDB code 123/);
      assert.match(error.message, /left with prepareUnique enabled/);
      assert.ok(
        error.message.includes(
          'db.runCommand({"collMod":"record","index":{"name":"redboxOid_1","prepareUnique":false}}) in "storage_test"'
        )
      );
      assert.ok(!error.stack?.includes(privateOid));
      assert.equal(error.cause, undefined);
      return true;
    });
    sinon.assert.calledThrice(command);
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
