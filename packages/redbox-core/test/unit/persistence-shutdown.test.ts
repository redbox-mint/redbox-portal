import assert from 'node:assert/strict';
import { ApplicationRuntime } from '../../src/application/Application';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { cleanupPersistence, initializePersistence, quiescePersistence, registerPersistenceResource } from '../../src/persistence/runtime';

describe('persistence owner cleanup', () => {
  it('returns a failed drain without closing resources, then permits a safe retry', async () => {
    const application: PersistenceOwner = { config: {}, log: { warn() {} } };
    await initializePersistence(application);
    const group = definePersistenceGroup('late', async () => ({}));
    let refuse = true, closed = 0, peersClosed = 0, drains = 0;
    registerPersistenceResource(application, 'peer', { close: async () => { peersClosed++; } });
    registerPersistenceResource(application, 'held', {
      drain: async () => { drains++; if (refuse) throw new Error('Synthetic drain failure.'); },
      close: async () => { closed++; },
    });
    const stop = () => cleanupPersistence(application).catch(error => error);
    const [failure, concurrent] = await Promise.all([stop(), stop()]);
    try {
      assert(failure instanceof Error);
      assert.equal(concurrent, failure);
      assert.equal(drains, 1);
      await assert.rejects(group.initialize(application));
      assert.equal(drains, 1);
      assert.equal(peersClosed, 0);
      assert.equal(closed, 0);
    } finally { refuse = false; await cleanupPersistence(application); }
    assert.equal(peersClosed, 1);
    assert.equal(closed, 1);
  });

  it('allows cold owner startup and restart only after cleanup completes', async () => {
    const application: PersistenceOwner = { config: {}, log: { warn() {} } };
    let starts = 0;
    const group = definePersistenceGroup('restart', async () => ({ generation: ++starts }));
    await assert.rejects(group.initializeOwned(application), { code: 'not-initialized' });
    assert.equal(starts, 0);
    await group.initialize(application);
    quiescePersistence(application);
    await assert.rejects(group.initialize(application));
    assert.equal(starts, 1);
    await cleanupPersistence(application);
    await group.initialize(application);
    assert.equal(group.get(application).generation, 2);
    await cleanupPersistence(application);
  });
});

describe('owned application persistence shutdown', () => {
  it('coalesces a failed drain, retains resources and permits an explicit retry', async () => {
    const owner = { config: {}, log: { warn() {} } };
    const application = new ApplicationRuntime(owner, []);
    await application.initialize();
    let refuse = true, closed = 0, drains = 0;
    registerPersistenceResource(owner, 'held', {
      drain: async () => { drains++; if (refuse) throw new Error('Synthetic drain failure.'); },
      close: async () => { closed++; },
    });
    const stop = () => application.stop().catch(error => error);
    const [failure, concurrent] = await Promise.all([stop(), stop()]);
    try {
      assert(failure instanceof Error);
      assert.equal(concurrent, failure);
      assert.equal(drains, 1);
      const group = definePersistenceGroup<object, PersistenceOwner>('late', async () => ({}));
      await assert.rejects(group.initializeOwned(owner));
      assert.equal(drains, 1);
      assert.equal(application.status().state, 'failed');
      assert.equal(application.status().cleanupPending, true);
      assert.equal(closed, 0);
    } finally { refuse = false; await application.stop(); }
    assert.equal(application.status().state, 'stopped');
    assert.equal(application.status().cleanupPending, false);
    assert.equal(closed, 1);
  });
});
