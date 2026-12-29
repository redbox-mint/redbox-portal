import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { PersistenceOwner } from '../../src/persistence/owner';
import {
  cleanupPersistence,
  initializeOwnedPersistence,
  persistenceStatus,
  quiescePersistence,
  runAcceptedPersistenceWork,
} from '../../src/persistence/runtime';
import { GridFSDriver } from '../../src/storage/GridFSDriver';

describe('GridFS ownership', function () {
  const owners = new Set<PersistenceOwner>();
  function start(owner: PersistenceOwner = { config: {}, log: { warn() {} } }) {
    initializeOwnedPersistence(owner);
    owners.add(owner);
    return owner;
  }

  function driver(owner: PersistenceOwner) {
    return new GridFSDriver({}, undefined, undefined, owner);
  }

  afterEach(async function () {
    for (const owner of owners) await cleanupPersistence(owner);
    owners.clear();
  });

  for (const freeze of ['before', 'after']) {
    it(`shares one registration across copies and restarts when frozen ${freeze} acquisition`, async function () {
      const owner = start();
      if (freeze === 'before') Object.freeze(owner);
      const first = driver(owner);
      if (freeze === 'after') Object.freeze(owner);
      const path = require.resolve('../../src/storage/GridFSDriver');
      const original = require.cache[path];
      delete require.cache[path];
      try {
        const copy: typeof GridFSDriver = require(path).GridFSDriver;
        const second = new copy({}, undefined, undefined, owner);
        await second.getSignedUploadUrl('live');
        assert.deepEqual(persistenceStatus(owner).resources, ['gridfs']);
        await cleanupPersistence(owner);
        start(owner);
        await driver(owner).getSignedUploadUrl('new');
        for (const stale of [first, second]) {
          assert.throws(() => stale.bucket('late'), /closed/);
          await assert.rejects(stale.getSignedUploadUrl('late'), /closed/);
        }
      } finally {
        require.cache[path] = original;
      }
    });
  }

  it('isolates inherited owners even when disposing an unused child', async function () {
    const parent = start();
    const first = driver(parent);
    const child = start(Object.create(parent));
    await GridFSDriver.dispose(child);
    await first.getSignedUploadUrl('parent');
    const second = driver(child);
    await cleanupPersistence(parent);
    await second.getSignedUploadUrl('child');
    assert.deepEqual(persistenceStatus(child).resources, ['gridfs']);
  });

  it('rejects an absent owner despite ambient state and isolates explicitly owned generations', async function () {
    const host = start();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    Object.defineProperty(globalThis, 'sails', { configurable: true, value: host });
    try {
      assert.throws(() => Reflect.construct(GridFSDriver, []), /application-owned persistence runtime/);
      assert.deepEqual(persistenceStatus(host).resources, []);
      const first = driver(host);
      const explicit = driver(start());
      await cleanupPersistence(host);
      await assert.rejects(first.getSignedUploadUrl('late'), /closed/);
      await driver(start(host)).getSignedUploadUrl('restarted');
      await assert.rejects(first.getSignedUploadUrl('stale'), /closed/);
      await explicit.bucket('other').getSignedUploadUrl('live');
    } finally {
      if (previous) Object.defineProperty(globalThis, 'sails', previous);
      else Reflect.deleteProperty(globalThis, 'sails');
    }
  });

  it('allows bounded continuations through cleanup and fences new callers immediately', async function () {
    const owner = start();
    const current = driver(owner);
    const gate = Promise.withResolvers<void>();
    const accepted = runAcceptedPersistenceWork(owner, async () => {
      await gate.promise;
      return current.bucket('accepted').getSignedUploadUrl('live');
    });
    const stopped = cleanupPersistence(owner);
    try {
      assert.throws(() => current.bucket('late'), /draining/);
      await assert.rejects(current.getSignedUploadUrl('late'), /draining/);
      await nextTurn();
    } finally {
      gate.resolve();
      await Promise.all([accepted, stopped]);
    }
    assert.throws(() => current.bucket('stale'), /closed/);
  });

  it('revokes detached descendants when their accepted scope settles', async function () {
    const owner = start();
    const current = driver(owner);
    const gate = Promise.withResolvers<void>();
    let detached!: Promise<string>;
    await runAcceptedPersistenceWork(owner, async () => {
      detached = gate.promise.then(() => current.bucket('late').getSignedUploadUrl('late'));
    });
    quiescePersistence(owner);
    gate.resolve();
    await assert.rejects(detached, /draining/);
  });

  it('fences manual disposal inside active scopes and quiesces the replacement generation', async function () {
    const owner = start();
    const old = driver(owner);
    const child = old.bucket('child');
    const admitted = old.getSignedUploadUrl('first');
    const disposed = GridFSDriver.dispose(owner);
    await runAcceptedPersistenceWork(owner, async () => {
      assert.throws(() => old.bucket('late'), /draining/);
      await assert.rejects(child.getSignedUploadUrl('late'), /draining/);
    });
    await Promise.all([admitted, disposed]);
    const fresh = driver(owner);
    await fresh.getSignedUploadUrl('fresh');
    assert.deepEqual(persistenceStatus(owner).resources, ['gridfs']);
    await assert.rejects(old.getSignedUploadUrl('stale'), /closed/);
    assert.throws(() => child.bucket('stale'), /closed/);
    quiescePersistence(owner);
    assert.throws(() => fresh.bucket('late'), /draining/);
    await assert.rejects(fresh.getSignedUploadUrl('late'), /draining/);
  });
});
