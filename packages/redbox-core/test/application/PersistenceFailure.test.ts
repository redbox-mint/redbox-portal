import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { MongoClient } from 'mongodb';
import { ApplicationRuntime } from '../../src/application/Application';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import { cleanupPersistence, initializeOwnedPersistence, mongoDatabase, persistenceStatus, registerPersistenceResource } from '../../src/persistence/runtime';

describe('persistence startup failure cleanup', () => {
  afterEach(() => sinon.restore());

  for (const stage of ['preparation', 'module']) {
    it(`settles ${stage} group failure before application drain and closes acquired pools`, async () => {
      sinon.stub(MongoClient.prototype, 'connect').resolvesThis();
      const close = sinon.stub(MongoClient.prototype, 'close').resolves();
      const owner = { config: { datastores: { mongodb: { url: 'mongodb://fixture/startup' } } }, log: { warn() {} } };
      const failure = new Error('index readiness failed');
      const group = definePersistenceGroup<object, PersistenceOwner>('failing', async () => {
        await mongoDatabase(owner, 'mongodb');
        throw failure;
      });
      const initialize = () => group.initializeOwned(owner);
      const app = new ApplicationRuntime(
        owner,
        stage === 'module' ? [{ name: 'failing', create: () => ({ initialize, async close() {} }) }] : [],
        stage === 'preparation' ? { preparePersistence: initialize } : {}
      );
      await assert.rejects(app.initialize(), error => error === failure);
      assert.equal(app.status().cleanupPending, false);
      assert.equal(app.status().ready, false);
      assert.equal(persistenceStatus(owner).operations, 0);
      assert.equal(persistenceStatus(owner).pools, 0);
      assert.deepEqual(persistenceStatus(owner).resources, []);
      assert.equal(close.callCount, 1);
    });
  }

  it('preserves the factory error and leaves a refused cleanup for explicit retry', async () => {
    const owner = Object.freeze({ config: Object.freeze({}), log: { warn() {} } });
    const failure = new Error('factory failed');
    let drains = 0, closes = 0;
    initializeOwnedPersistence(owner);
    registerPersistenceResource(owner, 'held', {
      async drain() {
        if (++drains === 1) throw new Error('refused');
      },
      async close() { closes++; },
    });
    const group = definePersistenceGroup<object, PersistenceOwner>('failed', async () => { throw failure; });
    await assert.rejects(group.initializeOwned(owner), error => error === failure);
    await assert.rejects(group.initializeOwned(owner), { code: 'not-initialized' });
    assert.equal(persistenceStatus(owner).cleanupPending, true);
    assert.deepEqual([drains, closes], [1, 0]);
    await cleanupPersistence(owner);
    assert.deepEqual([drains, closes], [2, 1]);
  });

  it('still cleans an independently initialized failing group', async () => {
    sinon.stub(MongoClient.prototype, 'connect').resolvesThis();
    const close = sinon.stub(MongoClient.prototype, 'close').resolves();
    const owner = { config: { datastores: { mongodb: { url: 'mongodb://fixture/standalone' } } }, log: { warn() {} } };
    const failure = new Error('standalone group failure');
    const group = definePersistenceGroup<object, PersistenceOwner>('standalone', async () => {
      await mongoDatabase(owner, 'mongodb');
      throw failure;
    });
    initializeOwnedPersistence(owner);
    await assert.rejects(group.initializeOwned(owner), error => error === failure);
    assert.equal(persistenceStatus(owner).pools, 0);
    assert.equal(close.callCount, 1);
  });
});

describe('owned group admission', () => {
  for (const started of [false, true]) {
    it(`rejects a ${started ? 'started' : 'cold'} group after quiescence without draining modules`, async () => {
      const owner = { config: Object.freeze({}), log: { warn() {} } };
      let drains = 0, closes = 0, starts = 0;
      const app = new ApplicationRuntime(owner, [{
        name: 'held',
        create: () => ({
          async initialize() {},
          async drain() { drains++; },
          async close() { closes++; },
        }),
      }]);
      const group = definePersistenceGroup<object, PersistenceOwner>('test', async () => {
        starts++;
        return {};
      });
      await assert.rejects(group.initializeOwned(owner), { code: 'not-initialized' });
      await app.initialize();
      if (started) await group.initializeOwned(owner);
      app.quiesce();
      await assert.rejects(group.initializeOwned(owner));
      assert.deepEqual([starts, drains, closes], [Number(started), 0, 0]);
      await app.stop();
      assert.deepEqual([drains, closes], [1, 1]);
    });
  }

  it('coalesces admitted starts and rejects late peers while preparation finishes', async () => {
    const owner = { config: Object.freeze({}), log: { warn() {} } };
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let starts = 0, reads = 0;
    const group = definePersistenceGroup<{ read(): Promise<void> }, PersistenceOwner>('slow', async () => {
      starts++;
      entered.resolve();
      await gate.promise;
      return { async read() { reads++; } };
    });
    const app = new ApplicationRuntime(owner, [], {
      async preparePersistence() {
        await Promise.all([group.initializeOwned(owner), group.initializeOwned(owner)]);
        await group.initializeOwned(owner);
        await group.get(owner).read();
      },
    });
    const initializing = assert.rejects(app.initialize(), /stop has begun/);
    await entered.promise;
    const stop = app.stop();
    const late = assert.rejects(group.initializeOwned(owner));
    try {
      assert.equal(await Promise.race([late.then(() => true), new Promise(resolve => setImmediate(resolve, false))]), true);
    } finally {
      gate.resolve();
      await Promise.all([initializing, stop, late]);
    }
    assert.deepEqual([starts, reads, persistenceStatus(owner).operations], [1, 1, 0]);
  });
});
