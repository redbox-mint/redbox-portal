import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { definePersistenceGroup } from '../../src/persistence/groupRuntime';
import {
  cleanupPersistence,
  initializeOwnedPersistence,
  persistenceReady,
  persistenceStatus,
  registerPersistenceResource,
} from '../../src/persistence/runtime';

describe('framework-independent persistence owner', () => {
  it('accepts a structural owner without changing its configuration or process listeners', async () => {
    const owner: PersistenceOwner = Object.freeze({ config: Object.freeze({}), log: { warn() {} } });
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGUSR2'];
    const listeners = signals.map(event => process.listeners(event));
    initializeOwnedPersistence(owner);
    await cleanupPersistence(owner);
    assert.deepEqual(Object.keys(owner.config), []);
    assert.deepEqual(signals.map(event => process.listeners(event)), listeners);
  });

  it('loads compiled persistence with no Sails global, module, or lifecycle adapter', () => {
    execFileSync(
      process.execPath,
      [
        '-e',
        String.raw`
      const assert = require('node:assert/strict');
      const Module = require('node:module');
      const load = Module._load;
      Module._load = function(name, ...args) {
        assert(!/^sails(?:\/|$)/.test(name), 'Unexpected Sails import: ' + name);
        return load.call(this, name, ...args);
      };
      assert.equal(global.sails, undefined);
      const runtime = require('./dist/persistence/runtime');
      const { definePersistenceGroup } = require('./dist/persistence/groupRuntime');
      const owner = Object.freeze({ config: Object.freeze({}), log: { warn() {} } });
      (async () => {
        runtime.initializeOwnedPersistence(owner);
        const group = definePersistenceGroup('isolated', async () => ({ read: async () => 42 }));
        await group.initializeOwned(owner);
        assert.equal(await group.get(owner).read(), 42);
        await runtime.cleanupPersistence(owner);
        assert(!Object.keys(require.cache).some(path => path.includes('/compat/sails/')));
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `,
      ],
      { cwd: process.cwd(), stdio: 'pipe' }
    );
  });
});

describe('persistence registry identity', () => {
  const makeOwner = (): PersistenceOwner => ({ config: Object.freeze({}), log: { warn() {} } });

  for (const frozen of [false, true]) {
    it(`isolates a ${frozen ? 'frozen' : 'mutable'} owner from its initialized prototype`, async () => {
      const parent = makeOwner();
      const group = definePersistenceGroup<{ read(): Promise<string> }, PersistenceOwner>('identity', async owner => ({
        read: async () => owner === parent ? 'parent' : 'child',
      }));
      let closes = 0;
      initializeOwnedPersistence(parent);
      registerPersistenceResource(parent, 'parent', { async close() { closes++; } });
      await group.initializeOwned(parent);
      const child = makeOwner();
      Object.setPrototypeOf(child, parent);
      if (frozen) Object.freeze(child);
      assert.equal(persistenceReady(child), false);
      assert.deepEqual(persistenceStatus(child).resources, []);
      initializeOwnedPersistence(child);
      assert.throws(() => group.get(child), { code: 'not-initialized' });
      await group.initializeOwned(child);
      assert.equal(await group.get(child).read(), 'child');
      await cleanupPersistence(child);
      assert.equal(closes, 0);
      assert.equal(await group.get(parent).read(), 'parent');
      await cleanupPersistence(parent);
      assert.equal(closes, 1);
    });
  }

  it('retains existing registries when the owner is frozen between group starts', async () => {
    const owner = makeOwner();
    const group = definePersistenceGroup<object, PersistenceOwner>('live', async () => ({}));
    initializeOwnedPersistence(owner);
    await group.initializeOwned(owner);
    const repository = group.get(owner);
    Object.freeze(owner);
    await group.initializeOwned(owner);
    assert.equal(group.get(owner), repository);
    await cleanupPersistence(owner);
    assert.throws(() => group.get(owner), { code: 'not-initialized' });
  });

  it('shares frozen owner repositories and cleanup across independently loaded modules', () => {
    execFileSync(process.execPath, ['-e', String.raw`
      const assert = require('node:assert/strict');
      const load = () => ({
        runtime: require('./dist/persistence/runtime'),
        group: require('./dist/persistence/groupRuntime').definePersistenceGroup('reload', async () => ({})),
      });
      (async () => {
        const first = load();
        const owner = Object.freeze({ config: Object.freeze({}), log: { warn() {} } });
        let closes = 0;
        first.runtime.initializeOwnedPersistence(owner);
        first.runtime.registerPersistenceResource(owner, 'held', { async close() { closes++; } });
        await first.group.initializeOwned(owner);
        for (const name of ['runtime', 'owner', 'groupRuntime'])
          delete require.cache[require.resolve('./dist/persistence/' + name)];
        const second = load();
        assert.notEqual(first.runtime, second.runtime);
        assert.equal(second.group.get(owner), first.group.get(owner));
        await second.runtime.cleanupPersistence(owner);
        assert.equal(closes, 1);
        assert.equal(first.runtime.persistenceReady(owner), false);
        assert.throws(() => first.group.get(owner), { code: 'not-initialized' });
        await first.runtime.cleanupPersistence(owner);
        assert.equal(closes, 1);
      })().catch(error => { console.error(error); process.exitCode = 1; });
    `], { stdio: 'pipe' });
  });
});
