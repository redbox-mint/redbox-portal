import { stubModule } from '../support/native-module-stubs.js';
import { ApplicationRuntime } from '../../src/application/index.js';
import type { PersistenceOwner } from '../../src/persistence/owner.js';
import { cachePersistenceFailureForLog } from '../../src/persistence/cache/errors.js';
import assert from 'node:assert/strict';
import * as sinon from 'sinon';
import { assertPersistenceConfiguration } from '../../src/persistence/selection.js';
import { CachePersistenceError } from '../../src/persistence/cache/errors.js';
import {
  initializeCachePersistence,
  cleanupCachePersistence,
  getCacheEntryRepository,
} from '../../src/persistence/cache/runtime.js';
import * as runtime from '../../src/persistence/runtime.js';
import * as preflight from '../../src/persistence/cache/preflight.js';
import { InvalidCacheEntryError } from '../../src/persistence/cache/validation.js';
import { inspect } from 'node:util';

function fixture(): PersistenceOwner {
  const log = { verbose: sinon.stub(), error: sinon.stub(), warn: sinon.stub() };
  return { config: {}, log };
}

describe('cache persistence selection and lifecycle', function () {
  const apps: PersistenceOwner[] = [];
  afterEach(async function () {
    for (const app of apps.splice(0)) await cleanupCachePersistence(app);
    sinon.restore();
  });
  const use = () => {
    const app = fixture();
    apps.push(app);
    return app;
  };

  beforeEach(() => {
    stubModule(runtime, 'prismaDatabase').resolves({ orm: {} } as any);
    stubModule(runtime, 'mongoDatabase').resolves({} as any);
    stubModule(preflight, 'inspectCachePersistence').resolves({
      index: 'ready',
      mongoMajor: 9,
      duplicateNameGroups: 0,
    } as any);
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
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
    await Promise.all([initializeCachePersistence(app), initializeCachePersistence(app)]);
    const repository = getCacheEntryRepository(app);
    await initializeCachePersistence(app);
    assert.equal(getCacheEntryRepository(app), repository);
    assert.equal(repository.constructor.name, 'PrismaCacheEntryRepository');
    await Promise.all([cleanupCachePersistence(app), cleanupCachePersistence(app)]);
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
    await initializeCachePersistence(app);
    assert.notEqual(getCacheEntryRepository(app), repository);
  });

  it('shares one application runtime across separately loaded module instances', async function () {
    const app = use();
    await initializeCachePersistence(app);
    const repository = getCacheEntryRepository(app);
    const url = new URL('../../src/persistence/cache/runtime.js?copy', import.meta.url);
    const reloaded: typeof import('../../src/persistence/cache/runtime.js') = await import(url.href);
    assert.notEqual(reloaded.getCacheEntryRepository, getCacheEntryRepository);
    assert.equal(reloaded.getCacheEntryRepository(app), repository);
    await reloaded.initializeCachePersistence(app);
    await reloaded.cleanupCachePersistence(app);
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
  });

  it('coalesces stop while a later module cleanup fails and retains the original cause', async () => {
    const app = use(),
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
      { preparePersistence: () => initializeCachePersistence(app) }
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
    await assert.rejects(repository.findByName('stale'), /no longer active/);
    refuse = false;
    await runtime.stop();
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
    await runtime.stop();
  });

  it('retains a thrown shutdown failure until retry and then completes cleanup', async () => {
    const app = use(),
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
      { preparePersistence: () => initializeCachePersistence(app) }
    );
    await runtime.initialize();
    await assert.rejects(runtime.stop());
    assert.equal(runtime.status().stopFailed, true);
    refuse = false;
    await runtime.stop();
    assert.throws(() => getCacheEntryRepository(app), /not been initialized/);
  });

  it('initialization failure closes persistence before returning the original error', async () => {
    const app = use(),
      failure = new Error('original extension failure');
    const runtime = new ApplicationRuntime(app, [], {
      preparePersistence: () => initializeCachePersistence(app),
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
      const app = use();
      const runtime = new ApplicationRuntime(app, [], {
        preparePersistence: () => initializeCachePersistence(app),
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
