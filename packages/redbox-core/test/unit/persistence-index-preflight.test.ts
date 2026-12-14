import * as cache from '../../src/persistence/cache/preflight';
import * as collections from '../../src/persistence/indexPreflight';
import type { PersistenceOwner } from '../../src/persistence/owner';
import { strict as assert } from 'node:assert';
import * as sinon from 'sinon';
import * as runtime from '../../src/persistence/runtime';
import * as indexes from '../../src/persistence/indexes';
import * as catalog from '../../src/persistence/prisma/catalog';
import { persistenceIndexPreflight } from '../../src/persistence/indexPreflight';

/** A late failure must leave earlier, otherwise safe indexes untouched. */
describe('shared persistence index barrier', () => {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());
  it('refuses all DDL when the last inspected index conflicts or its audit finds duplicates', async () => {
    sandbox.stub(runtime, 'persistenceOperation').callsFake(async (_app, run) => run());
    sandbox.stub(runtime, 'mongoDatabase').resolves({ command: async () => ({ version: '9.0.4' }) } as never);
    sandbox.stub(catalog, 'persistenceCollections').resolves([]);
    const inspect = sandbox.stub(indexes, 'inspectPersistenceIndex');
    const ensure = sandbox.stub(indexes, 'ensurePersistenceIndex');
    const descriptors: indexes.PersistenceIndex[] = ['first', 'last'].map(name => ({
      datastore: 'mongodb',
      collection: name,
      name,
      keys: { key: 1 },
      unique: true,
    }));
    for (const failure of ['conflict', 'audit']) {
      inspect.reset();
      inspect.callsFake(async (_app, index) => ({
        ...index,
        index: index.name === 'last' && failure === 'conflict' ? 'conflicting' : 'missing',
      }));
      const preflight = persistenceIndexPreflight({
        collections: { mongodb: ['first', 'last'] },
        indexes: descriptors,
        audit: async (_app, reports) => {
          if (failure === 'audit') reports[1].duplicateKeyGroups = 1;
        },
      });
      await assert.rejects(preflight.ensure({} as PersistenceOwner), /Required persistence index/);
      assert.equal(inspect.callCount, 2);
      assert.equal(ensure.callCount, 0);
    }
  });
});

describe('persistence preflight ownership', () => {
  const sandbox = sinon.createSandbox();
  const methods = [cache.inspectCachePersistence, cache.ensureCachePersistenceIndex];
  let inspectCollections: sinon.SinonStub;
  beforeEach(() => {
    inspectCollections = sandbox.stub(collections, 'inspectPersistenceCollections').resolves(9);
    for (const method of ['inspectPersistenceIndex', 'ensurePersistenceIndex'] as const)
      sandbox.stub(indexes, method).callsFake(async (_owner, index) => ({ ...index, index: 'ready' }));
  });
  afterEach(() => sandbox.restore());

  for (const method of methods) {
    it(`${method.name} requires explicit owned restart after cleanup`, async () => {
      const owner: PersistenceOwner = { config: {}, log: { warn() {} } };
      runtime.initializeOwnedPersistence(owner);
      await runtime.cleanupPersistence(owner);
      try {
        await assert.rejects(method(owner), { code: 'lifecycle' });
        assert.equal(runtime.persistenceReady(owner), false);
        sinon.assert.notCalled(inspectCollections);
        assert.deepEqual(owner.config, {});
        runtime.initializeOwnedPersistence(owner);
        assert.deepEqual(await method(owner), { mongoMajor: 9, duplicateNameGroups: 0, index: 'ready' });
        assert.deepEqual(owner.config, {});
      } finally {
        await runtime.cleanupPersistence(owner);
      }
    });
  }

  it('finishes admitted cache and identity inspections while cleanup waits', async () => {
    const owner: PersistenceOwner = { config: Object.freeze({}), log: { warn() {} } };
    sandbox.stub(catalog, 'persistenceCollections').resolves([]);
    runtime.initializeOwnedPersistence(owner);
    const gate = Promise.withResolvers<void>();
    const work = runtime.runAcceptedPersistenceWork(owner, async () => {
      await gate.promise;
      for (const method of methods) assert.equal((await method(owner)).index, 'ready');
      for (const method of [runtime.inspectIdentityPersistence, runtime.ensureIdentityPersistenceIndexes]) {
        const reports = await method(owner);
        assert(reports.some(report => report.collection === 'user' && report.index === 'ready'));
      }
    });
    const cleanup = runtime.cleanupPersistence(owner);
    try {
      for (const method of methods) await assert.rejects(method(owner), { code: 'lifecycle' });
    } finally {
      gate.resolve();
      await Promise.all([work, cleanup]);
    }
    assert.equal(runtime.persistenceReady(owner), false);
    assert.deepEqual(owner.config, {});
  });

  it('chains the legacy Sails shutdown hook once per startup and preserves it on restart', async () => {
    const { Sails: Application } = require('sails');
    const app: Sails.Application = new Application();
    const previous = sinon.spy((done: () => void) => done());
    Reflect.set(app, 'config', { beforeShutdown: previous });
    assert.equal((await methods[0](app)).index, 'ready');
    const shutdown = app.config.beforeShutdown;
    assert(shutdown && shutdown !== previous);
    for (const method of methods) {
      assert.equal((await method(app)).index, 'ready');
      assert.equal(app.config.beforeShutdown, shutdown);
      await new Promise<void>((resolve, reject) => shutdown(error => error ? reject(error) : resolve()));
      assert.equal(runtime.persistenceReady(app), false);
    }
    sinon.assert.calledTwice(previous);
  });
});
