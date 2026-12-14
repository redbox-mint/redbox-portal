import assert from 'node:assert/strict';
import { ApplicationRuntime } from '../../src/application/Application';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { cleanupPersistence, initializePersistence, quiescePersistence, registerPersistenceResource } from '../../src/persistence/runtime';

describe('Sails persistence shutdown entrypoint', () => {
  it('returns a failed drain without emitting lower, then permits a safe retry', async () => {
    const { Sails: Application } = require('sails');
    const application: Sails.Application & {
      once(event: string, listener: () => void): unknown;
      lower(callback: (error?: unknown) => void): void;
    } = new Application();
    Reflect.set(application, 'config', {});
    await initializePersistence(application);
    const group = definePersistenceGroup('late', async () => ({}));
    let refuse = true, closed = 0, lowered = 0, drains = 0;
    application.once('lower', () => { lowered++; });
    registerPersistenceResource(application, 'held', {
      drain: async () => { drains++; if (refuse) throw new Error('Synthetic drain failure.'); },
      close: async () => { closed++; },
    });
    const lower = () => new Promise<unknown>(resolve => application.lower(resolve));
    const [failure, concurrent] = await Promise.all([lower(), lower()]);
    try {
      assert(failure instanceof Error);
      assert.equal(concurrent, failure);
      assert.equal(drains, 1);
      await assert.rejects(group.initialize(application));
      assert.equal(drains, 1);
      assert.equal(lowered, 0);
      assert.equal(closed, 0);
    } finally { refuse = false; await lower(); }
    assert.equal(lowered, 1);
    assert.equal(closed, 1);
  });

  it('allows cold Sails startup and restart only after cleanup completes', async () => {
    const { Sails: Application } = require('sails');
    const application: Sails.Application = new Application();
    Reflect.set(application, 'config', {});
    let starts = 0;
    const group = definePersistenceGroup('restart', async () => ({ generation: ++starts }));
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
