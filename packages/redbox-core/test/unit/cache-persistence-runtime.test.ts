import { ApplicationRuntime } from '../../src/application';
import type { PersistenceOwner } from '../../src/persistence/owner';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { assertPersistenceConfiguration } from '../../src/persistence/selection';
import { cachePersistenceFailureForLog, CachePersistenceError } from '../../src/persistence/cache/errors';
import {
  initializeCachePersistence,
  initializeOwnedCachePersistence,
  cleanupCachePersistence,
  getCacheEntryRepository,
} from '../../src/persistence/cache/runtime';
import { createGeneratedBootstrap } from '../../src/loader/bootstrapShimRuntime';
import * as runtime from '../../src/persistence/runtime';
import * as preflight from '../../src/persistence/cache/preflight';
import { InvalidCacheEntryError } from '../../src/persistence/cache/validation';
import { inspect } from 'node:util';

function fixture(previous?: (cb: (error?: unknown) => void) => void): Sails.Application {
  return {
    config: { beforeShutdown: previous },
    log: { verbose: sinon.stub(), error: sinon.stub(), warn: sinon.stub() },
    services: {},
  } as unknown as Sails.Application;
}

describe('cache persistence selection and lifecycle', function () {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'sails');
  const apps: PersistenceOwner[] = [];
  afterEach(async function () {
    for (const app of apps.splice(0)) await cleanupCachePersistence(app);
    if (saved) Object.defineProperty(globalThis, 'sails', saved);
    else Reflect.deleteProperty(globalThis, 'sails');
    sinon.restore();
  });
  const use = (previous?: (cb: (error?: unknown) => void) => void) => {
    const app = fixture(previous);
    apps.push(app);
    Object.assign(globalThis, { sails: app });
    return app;
  };

  let prisma: sinon.SinonStubbedFunction<typeof runtime.prismaDatabase>;
  let inspectCache: sinon.SinonStubbedFunction<typeof preflight.inspectCachePersistence>;
  beforeEach(() => {
    prisma = sinon.stub(runtime, 'prismaDatabase').resolves();
    sinon.stub(runtime, 'mongoDatabase').resolves({} as any);
    inspectCache = sinon
      .stub(preflight, 'inspectCachePersistence')
      .resolves({ index: 'ready', mongoMajor: 9, duplicateNameGroups: 0 });
  });
  it('defaults to Prisma and rejects every obsolete explicit selector', () => {
    assertPersistenceConfiguration({});
    for (const backend of ['waterline', 'mongodb', 'prisma'])
      assert.throws(
        () => assertPersistenceConfiguration({ persistence: { cache: { backend } } }),
        /selectors have been removed/
      );
  });

  it('requires explicit initialization, reuses one repository per app, and uses the Prisma owner', async function () {
    const app = use();
    assert.throws(getCacheEntryRepository, /not been initialized/);
    await Promise.all([initializeCachePersistence(app), initializeCachePersistence(app)]);
    const repository = getCacheEntryRepository();
    await initializeCachePersistence(app);
    assert.equal(getCacheEntryRepository(), repository);
    assert.equal(repository.constructor.name, 'PrismaCacheEntryRepository');
    await Promise.all([cleanupCachePersistence(app), cleanupCachePersistence(app)]);
    assert.throws(getCacheEntryRepository, /not been initialized/);
    await initializeCachePersistence(app);
    assert.notEqual(getCacheEntryRepository(), repository);
  });

  it('shares one application runtime across Sails module-cache invalidation', async function () {
    const app = use();
    await initializeCachePersistence(app);
    const repository = getCacheEntryRepository();
    const hook = app.config.beforeShutdown;
    const runtimePath = require.resolve('../../src/persistence/cache/runtime');
    const savedModule = require.cache[runtimePath];
    try {
      delete require.cache[runtimePath];
      const reloaded: typeof import('../../src/persistence/cache/runtime') = require(runtimePath);
      assert.equal(reloaded.getCacheEntryRepository(), repository);
      await reloaded.initializeCachePersistence(app);
      assert.equal(app.config.beforeShutdown, hook);
      await reloaded.cleanupCachePersistence(app);
      assert.throws(getCacheEntryRepository, /not been initialized/);
    } finally {
      if (savedModule) require.cache[runtimePath] = savedModule;
    }
  });

  it('chains the previous shutdown hook, preserves its error, and safely repeats cleanup', async function () {
    const failure = new Error('existing shutdown failure');
    const previous = sinon.stub().callsFake(cb => cb(failure));
    const app = use(previous);
    await initializeCachePersistence(app);
    const hook = app.config.beforeShutdown;
    await initializeCachePersistence(app);
    assert.equal(app.config.beforeShutdown, hook);
    for (let i = 0; i < 2; i++) {
      const error = await new Promise<unknown>(resolve => app.config.beforeShutdown!(resolve));
      assert.equal(error, failure);
      assert.throws(getCacheEntryRepository, /not been initialized/);
    }
    assert.equal(previous.callCount, 2);
  });

  it('preserves thrown shutdown errors and continues cleanup', async function () {
    const failure = new Error('existing hook throw');
    const app = use(() => {
      throw failure;
    });
    await initializeCachePersistence(app);
    assert.equal(await new Promise(resolve => app.config.beforeShutdown!(resolve)), failure);
    assert.throws(getCacheEntryRepository, /not been initialized/);
  });

  it('generated-bootstrap failure closes persistence before returning the original error', async function () {
    const app = use();
    const failure = new Error('original hook failure');
    const bootstrap = createGeneratedBootstrap(
      () => initializeCachePersistence(app),
      async () => {},
      [
        {
          name: 'broken',
          bootstrap: async () => {
            throw failure;
          },
        },
      ]
    );
    assert.equal(await new Promise(resolve => bootstrap(resolve)), failure);
    assert.throws(getCacheEntryRepository, /not been initialized/);
  });

  it('logs direct and wrapped cache startup failures without native payloads while preserving the original error', async function () {
    const native = new Error('synthetic-private-cache-payload');
    const invalid = new InvalidCacheEntryError('Cache data must contain only finite JSON values', { cause: native });
    for (const failure of [invalid, new Error('migration failure', { cause: invalid })]) {
      const app = use();
      const errors = app.log.error as sinon.SinonStub;
      const bootstrap = createGeneratedBootstrap(
        () => initializeCachePersistence(app),
        async () => {
          throw failure;
        },
        []
      );
      assert.equal(await new Promise(resolve => bootstrap(resolve)), failure);
      assert.equal(invalid.cause, native);
      assert.equal(errors.callCount, 1);
      assert.doesNotMatch(inspect(errors.args, { depth: null }), /synthetic-private-cache-payload/);
      assert.deepEqual(errors.firstCall.args, [{ name: invalid.name, message: invalid.message }]);
      assert.throws(getCacheEntryRepository, /not been initialized/);
    }
  });

  function owner(): PersistenceOwner {
    const app = { config: Object.freeze({}), log: { warn: sinon.stub() } };
    apps.push(app);
    return app;
  }

  it('requires an initialized owner, coalesces starts and isolates stale handles across owners', async () => {
    const left = owner();
    const right = owner();
    await assert.rejects(initializeOwnedCachePersistence(left), { code: 'not-initialized' });
    sinon.assert.notCalled(inspectCache);
    runtime.initializeOwnedPersistence(left);
    runtime.initializeOwnedPersistence(right);
    await Promise.all([initializeOwnedCachePersistence(left), initializeOwnedCachePersistence(left)]);
    const first = getCacheEntryRepository(left);
    await initializeOwnedCachePersistence(left);
    assert.equal(first, getCacheEntryRepository(left));
    assert.equal(first.constructor.name, 'PrismaCacheEntryRepository');
    sinon.assert.calledOnce(prisma);
    await initializeOwnedCachePersistence(right);
    const second = getCacheEntryRepository(right);
    assert.notEqual(first, second);
    await Promise.all([cleanupCachePersistence(left), cleanupCachePersistence(left)]);
    await assert.rejects(initializeOwnedCachePersistence(left), { code: 'not-initialized' });
    await assert.rejects(first.findByName('stale'), { code: 'lifecycle' });
    assert.equal(getCacheEntryRepository(right), second);
    sinon.assert.calledTwice(prisma);
  });

  it('rejects a missing index before opening Prisma and rolls back owned startup', async () => {
    const app = owner();
    inspectCache.resolves({
      index: 'missing',
      mongoMajor: 9,
      duplicateNameGroups: 0,
    });
    const application = new ApplicationRuntime(app, [], {
      preparePersistence: () => initializeOwnedCachePersistence(app),
    });
    await assert.rejects(
      application.initialize(),
      error => error instanceof CachePersistenceError && error.code === 'missing-index'
    );
    sinon.assert.notCalled(prisma);
    assert.deepEqual(runtime.persistenceStatus(app).resources, []);
    await application.stop();
  });

  it('converts native owned startup failures to safe cache diagnostics', async () => {
    const app = owner();
    runtime.initializeOwnedPersistence(app);
    inspectCache.rejects(new Error('synthetic-private-cache-payload'));
    await assert.rejects(initializeOwnedCachePersistence(app), error => {
      assert(error instanceof CachePersistenceError);
      assert.equal(error.code, 'connection');
      assert.doesNotMatch(inspect(error, { depth: null }), /synthetic-private-cache-payload/);
      return true;
    });
    sinon.assert.notCalled(prisma);
  });

  it('shares one application runtime across module-cache invalidation', async function () {
    const app = owner();
    runtime.initializeOwnedPersistence(app);
    await initializeOwnedCachePersistence(app);
    const repository = getCacheEntryRepository(app);
    const runtimePath = require.resolve('../../src/persistence/cache/runtime');
    const savedModule = require.cache[runtimePath];
    try {
      delete require.cache[runtimePath];
      const reloaded: typeof import('../../src/persistence/cache/runtime') = require(runtimePath);
      assert.equal(reloaded.getCacheEntryRepository(app), repository);
      await reloaded.initializeOwnedCachePersistence(app);
      await reloaded.cleanupCachePersistence(app);
      assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
    } finally {
      if (savedModule) require.cache[runtimePath] = savedModule;
    }
  });

  it('coalesces stop while a later module cleanup fails and retains the original cause', async () => {
    const app = owner(),
      failure = new Error('existing shutdown failure');
    let refuse = true;
    const runtime = new ApplicationRuntime(
      app,
      [
        {
          name: 'cacheConsumer',
          create: () => ({
            initialize: async () => {},
            close: async () => {
              if (refuse) throw failure;
            },
          }),
        },
      ],
      { preparePersistence: () => initializeOwnedCachePersistence(app) }
    );
    await runtime.initialize();
    const repository = getCacheEntryRepository(app);
    const [first, second] = await Promise.all([
      runtime.stop().catch(error => error),
      runtime.stop().catch(error => error),
    ]);
    assert(first instanceof Error);
    assert.equal(second, first);
    assert.equal(runtime.status().cleanupPending, true);
    assert(runtime.status().persistence.resources.includes('module:cacheConsumer'));
    await assert.rejects(repository.findByName('stale'), { code: 'lifecycle' });
    refuse = false;
    await runtime.stop();
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
    await runtime.stop();
  });

  it('retains a thrown shutdown failure until retry and then completes cleanup', async () => {
    const app = owner(),
      failure = new Error('existing cleanup throw');
    let refuse = true;
    const runtime = new ApplicationRuntime(
      app,
      [
        {
          name: 'cacheConsumer',
          create: () => ({
            initialize: async () => {},
            close: async () => {
              if (refuse) throw failure;
            },
          }),
        },
      ],
      { preparePersistence: () => initializeOwnedCachePersistence(app) }
    );
    await runtime.initialize();
    await assert.rejects(runtime.stop());
    assert.equal(runtime.status().stopFailed, true);
    refuse = false;
    await runtime.stop();
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
  });

  it('initialization failure closes persistence before returning the original error', async () => {
    const app = owner(),
      failure = new Error('original extension failure');
    const runtime = new ApplicationRuntime(app, [], {
      preparePersistence: () => initializeOwnedCachePersistence(app),
      extensionBootstrap: [
        {
          name: 'broken',
          run: async () => {
            throw failure;
          },
        },
      ],
    });
    await assert.rejects(runtime.initialize(), error => error === failure);
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
    await runtime.stop();
  });

  it('redacts direct and wrapped cache startup failures while preserving their original identity', async () => {
    const native = new Error('synthetic-private-cache-payload');
    const invalid = new InvalidCacheEntryError('Cache data must contain only finite JSON values', { cause: native });
    for (const failure of [invalid, new Error('migration failure', { cause: invalid })]) {
      const app = owner();
      const runtime = new ApplicationRuntime(app, [], {
        preparePersistence: () => initializeOwnedCachePersistence(app),
        migrations: async () => {
          throw failure;
        },
      });
      await assert.rejects(runtime.initialize(), error => error === failure);
      assert.equal(invalid.cause, native);
      const diagnostic = cachePersistenceFailureForLog(failure);
      assert.doesNotMatch(inspect(diagnostic, { depth: null }), /synthetic-private-cache-payload/);
      assert.deepEqual(diagnostic, { name: invalid.name, message: invalid.message });
      assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
      await runtime.stop();
    }
  });
});
