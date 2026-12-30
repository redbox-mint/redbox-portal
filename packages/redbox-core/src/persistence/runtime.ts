import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { getCallSites } from 'node:util';
import type { PersistenceOwner } from './owner.js';
import type { Db, MongoClient } from 'mongodb';
import { PersistenceError, safePersistenceFailure } from './errors.js';
import { assertPersistenceConfiguration } from './selection.js';
import type { PersistenceResource } from './types.js';
import type { PersistenceIndexInspection } from './indexes.js';
import type { CorePrismaClient, StoragePrismaClient } from './prisma/client.js';

// Anchor to the emitted file in either module format using only built-ins on the offline path.
const loadPreflight = createRequire(getCallSites(1, { sourceMap: false })[0].scriptName);

export { initializeReferencePersistence } from './reference/runtime.js';

export { getReferenceRepositories } from './reference/runtime.js';

// Group modules defer concrete factories; preflight imports stay lazy for offline startup.
export { initializeMigrationPersistence } from './migration/runtime.js';

export { getMigrationLedgerRepository } from './migration/runtime.js';

export function inspectMigrationPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection> {
  const preflight: typeof import('./migration/preflight.js') = loadPreflight('./migration/preflight');
  return preflight.inspectMigrationPersistence(app);
}

export function ensureMigrationPersistenceIndex(app: PersistenceOwner): Promise<PersistenceIndexInspection> {
  const preflight: typeof import('./migration/preflight.js') = loadPreflight('./migration/preflight');
  return preflight.ensureMigrationPersistenceIndex(app);
}

export function inspectReferencePersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./reference/preflight.js') = loadPreflight('./reference/preflight');
  return preflight.inspectReferencePersistence(app);
}
export function ensureReferencePersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./reference/preflight.js') = loadPreflight('./reference/preflight');
  return preflight.ensureReferencePersistenceIndexes(app);
}
export { registerNamedQueryTarget } from './reference/NamedQueryExecution.js';

export { initializeConfigurationPersistence } from './configuration/runtime.js';
export { getConfigurationRepositories } from './configuration/runtime.js';
export function inspectConfigurationPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./configuration/preflight.js') = loadPreflight('./configuration/preflight');
  return preflight.inspectConfigurationPersistence(app);
}
export function ensureConfigurationPersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./configuration/preflight.js') = loadPreflight('./configuration/preflight');
  return preflight.ensureConfigurationPersistenceIndexes(app);
}

export { initializeProgressPersistence } from './progress/runtime.js';
export { getProgressRepositories } from './progress/runtime.js';
export function inspectProgressPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./progress/preflight.js') = loadPreflight('./progress/preflight');
  return preflight.inspectProgressPersistence(app);
}

export { initializeHarvestPersistence } from './harvest/runtime.js';
export { getHarvestRepositories } from './harvest/runtime.js';
export function inspectHarvestPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./harvest/preflight.js') = loadPreflight('./harvest/preflight');
  return preflight.inspectHarvestPersistence(app);
}
export function ensureHarvestPersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./harvest/preflight.js') = loadPreflight('./harvest/preflight');
  return preflight.ensureHarvestPersistenceIndexes(app);
}

interface Pool {
  client: MongoClient;
  connected: Promise<void>;
}
interface Runtime {
  ready: boolean;
  quiescing?: boolean;
  context: AsyncLocalStorage<{ active: boolean }>;
  closed?: boolean;
  needsCleanup?: boolean;
  closing?: Promise<void>;
  pools: Map<string, Pool>;
  failedClients: Set<MongoClient>;
  databases: Map<string, Promise<Db>>;
  prisma: Map<string, { datastore: string; client: Promise<CorePrismaClient | StoragePrismaClient> }>;
  resources: Map<string, PersistenceResource>;
  active: Set<Promise<unknown>>;
}
const runtimeKey: unique symbol = Symbol.for('@researchdatabox/redbox-core/persistence/v1');
type RuntimeApplication = PersistenceOwner & { [runtimeKey]?: Runtime };
function stateFor(app: PersistenceOwner): Runtime {
  const holder = app as RuntimeApplication;
  if (!holder[runtimeKey])
    Object.defineProperty(holder, runtimeKey, {
      value: {
        ready: false,
        context: new AsyncLocalStorage<{ active: boolean }>(),
        pools: new Map(),
        failedClients: new Set(),
        databases: new Map(),
        prisma: new Map(),
        resources: new Map(),
        active: new Set(),
      },
    });
  return holder[runtimeKey]!;
}

/** Offline initialization; clients are acquired only by concrete operation owners. */
export async function initializePersistence(app: PersistenceOwner): Promise<void> {
  const state = stateFor(app);
  if (state.closing)
    throw new PersistenceError('lifecycle', 'Persistence is shutting down. Await cleanup before initialization.');
  if (state.needsCleanup)
    throw new PersistenceError('lifecycle', 'Finish failed persistence cleanup before reinitializing.');
  if (state.ready) return;
  assertPersistenceConfiguration(app.config);
  state.ready = true;
  state.quiescing = false;
  state.closed = false;
}

/** App-owned queue/session/blob resources; callbacks expose no driver types. */
export function registerPersistenceResource(app: PersistenceOwner, name: string, resource: PersistenceResource): void {
  const state = stateFor(app);
  if (state.closing || state.needsCleanup || state.closed || (state.quiescing && !state.context.getStore()?.active))
    throw new PersistenceError(
      'lifecycle',
      'Cannot register a resource during or after shutdown. Await cleanup and initialize persistence before acquiring resources.'
    );
  if (state.resources.has(name))
    throw new PersistenceError('lifecycle', `Persistence resource ${name} is already registered.`);
  state.resources.set(name, resource);
  if (state.quiescing) resource.quiesce?.();
}

/**
 * Acquire the application-owned database for a first-party concrete adapter.
 * @internal
 * @remarks Driver handles must stay inside concrete adapters. Hooks use domain
 * repositories; this seam does not authorize new pools or transactional units.
 */
export async function mongoDatabase(app: PersistenceOwner, name: string): Promise<Db> {
  return ownedDatabase(app, name, async () => {
    const { resolveApplicationDatastore } = await import('./mongodb/configuration.js');
    return resolveApplicationDatastore(app, name);
  });
}

/** Borrow a datastore's resolved URL and credentials under a distinct driver
 * policy. Pools still belong to the application and share only equal policies. */
export async function mongoDatastoreResource(
  app: PersistenceOwner,
  datastore: string,
  resource: string,
  options: { socketTimeoutMS: number; waitQueueTimeoutMS?: number }
): Promise<Db> {
  const { resolveApplicationDatastore } = await import('./mongodb/configuration.js');
  const base = resolveApplicationDatastore(app, datastore);
  return mongoResourceDatabase(app, resource, {
    mongoUrl: base.url,
    dbName: base.database,
    mongoOptions: { ...base.options, ...options },
  });
}

/** Native binary storage can be hosted on a separate MongoDB server. */
export function mongoGridFSDatabase(app: PersistenceOwner, legacyDatastore: string): Promise<Db> {
  return mongoDatabase(app, app.config.datastores?.gridfs ? 'gridfs' : legacyDatastore);
}

/** Internal native session owner. The session URL keeps its existing configuration key. */
export async function mongoSessionDatabase(app: PersistenceOwner, config: Record<string, unknown>): Promise<Db> {
  return mongoResourceDatabase(app, 'sessions', config);
}

/** Shared transport for native URL-configured resources. Not a CRUD boundary. @internal */
export async function mongoResourceDatabase(
  app: PersistenceOwner,
  name: string,
  config: Record<string, unknown>
): Promise<Db> {
  return ownedDatabase(app, 'native:' + name, async () => {
    const { resolveSessionDatastore } = await import('./mongodb/configuration.js');
    return resolveSessionDatastore(config);
  });
}

async function ownedDatabase(
  app: PersistenceOwner,
  name: string,
  resolve: () => Promise<import('./mongodb/configuration.js').ResolvedDatastore>
): Promise<Db> {
  const state = stateFor(app);
  if (!operationAdmitted(state))
    throw new PersistenceError(
      'not-initialized',
      'Await persistence initialization before acquiring a datastore; shutdown refuses new work.'
    );
  let database = state.databases.get(name);
  if (!database) {
    database = (async () => {
      const resolved = await resolve();
      const { MongoClient } = await import('mongodb');
      let pool = state.pools.get(resolved.poolKey);
      if (!pool) {
        const client = new MongoClient(resolved.url, resolved.options);
        pool = {
          client,
          connected: Promise.resolve()
            .then(() => client.connect())
            .then(() => {})
            .catch(async error => {
              // Failed acquisitions are retryable, but a failed close must not
              // discard ownership of the client. Shutdown retries its cleanup.
              state.pools.delete(resolved.poolKey);
              state.failedClients.add(client);
              try {
                await client.close();
                state.failedClients.delete(client);
              } catch {
                /* retain ownership and the original acquisition failure */
              }
              throw safePersistenceFailure(error);
            }),
        };
        state.pools.set(resolved.poolKey, pool);
      }
      try {
        await pool.connected;
      } catch (error) {
        throw safePersistenceFailure(error);
      }
      return pool.client.db(resolved.database);
    })();
    state.databases.set(name, database);
    void database.catch(() => {
      if (state.databases.get(name) === database) state.databases.delete(name);
    });
  }
  return database;
}

/** One lazy Prisma client per logical datastore; all clients borrow runtime-owned pools.
 * @internal The schemas are separate even when MongoDB connection policies share a pool.
 */
export function prismaDatabase(app: PersistenceOwner, name: 'mongodb', datastore?: string): Promise<CorePrismaClient>;
export function prismaDatabase(
  app: PersistenceOwner,
  name: 'redboxStorage',
  datastore?: string
): Promise<StoragePrismaClient>;
export function prismaDatabase(
  app: PersistenceOwner,
  name: 'mongodb' | 'redboxStorage',
  datastore: string = name
): Promise<CorePrismaClient | StoragePrismaClient> {
  const state = stateFor(app);
  if (!operationAdmitted(state))
    return Promise.reject(new PersistenceError('not-initialized', 'Persistence is unavailable or draining.'));
  let entry = state.prisma.get(name);
  if (entry && entry.datastore !== datastore)
    return Promise.reject(
      new PersistenceError(
        'configuration',
        `The ${name} Prisma schema is already bound to another application datastore. Use the fixed mongodb/redboxStorage logical datastores. Model datastore overrides are unsupported.`
      )
    );
  if (!entry) {
    const client = mongoDatabase(app, datastore).then(async db => {
      const factories = await import('./prisma/client.js');
      return name === 'mongodb'
        ? factories.createCorePrismaClient(db.client, db.databaseName)
        : factories.createStoragePrismaClient(db.client, db.databaseName);
    });
    entry = { datastore, client };
    state.prisma.set(name, entry);
    void client.catch(() => {
      if (state.prisma.get(name) === entry) state.prisma.delete(name);
    });
  }
  return entry.client;
}

/** Internal readiness guard for repository getters; never acquires resources. */
export function persistenceReady(app: PersistenceOwner): boolean {
  const state = stateFor(app);
  return operationAdmitted(state);
}

/** Safe ownership diagnostics; no clients, credentials or configuration escape. */
export function persistenceStatus(app: PersistenceOwner) {
  const state = stateFor(app);
  return {
    ready: state.ready && !state.closing && !state.quiescing,
    cleanupPending: state.needsCleanup === true,
    resources: [...state.resources.keys()],
    operations: state.active.size,
    prismaClients: state.prisma.size,
    pools: state.pools.size + state.failedClients.size,
  };
}

/**
 * Track a concrete adapter operation through application draining.
 * @internal
 * @remarks Retained adapter references refuse work once shutdown begins.
 */
function operationAdmitted(state: Runtime): boolean {
  return (
    !state.closed && ((state.ready && !state.quiescing && !state.closing) || state.context.getStore()?.active === true)
  );
}

/** Native completion owners may report results while their caller's admitted work remains active. */
export function hasActivePersistenceWork(app: PersistenceOwner): boolean {
  return stateFor(app).context.getStore()?.active === true;
}

/** A bounded caller-owned lifetime. Detached descendants lose admission on settlement. */
export function runAcceptedPersistenceWork<T>(app: PersistenceOwner, operation: () => Promise<T>): Promise<T> {
  const state = stateFor(app);
  if (!operationAdmitted(state))
    return Promise.reject(new PersistenceError('lifecycle', 'Persistence is unavailable or draining.'));
  const scope = { active: true };
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  state.active.add(promise);
  const settled = () => {
    scope.active = false;
    state.active.delete(promise);
  };
  void promise.then(settled, settled);
  state.context.run(scope, () => {
    try {
      Promise.resolve(operation()).then(resolve, reject);
    } catch (error) {
      reject(error);
    }
  });
  return promise;
}

/** Re-enter one still-owned accepted scope without replacing other plugin contexts. @internal */
export function bindAcceptedPersistenceContext(app: PersistenceOwner): <T>(invoke: () => T) => T {
  const state = stateFor(app);
  const scope = state.context.getStore();
  if (!scope?.active) throw new PersistenceError('lifecycle', 'An active accepted persistence scope is required.');
  return invoke => state.context.run(scope, invoke);
}

export function persistenceOperation<T>(app: PersistenceOwner, operation: () => Promise<T>): Promise<T> {
  return runAcceptedPersistenceWork(app, () => Promise.resolve().then(operation));
}

/** Fence producers immediately; completion scopes retain access to their existing dependencies. */
export function quiescePersistence(app: PersistenceOwner): void {
  const state = stateFor(app);
  state.quiescing = true;
  let failed = false;
  for (const resource of state.resources.values()) {
    try {
      resource.quiesce?.();
    } catch {
      failed = true;
    }
  }
  if (failed) throw new PersistenceError('cleanup', 'Resource quiesce failed. Ownership is retained; retry stop.');
}

/** Native completion owners call this before their final drain. No new registry. @internal */
export async function drainAcceptedPersistenceWork(app: PersistenceOwner): Promise<void> {
  const state = stateFor(app);
  while (state.active.size) await Promise.allSettled(state.active);
}

export async function cleanupPersistence(
  app: PersistenceOwner,
  options: { deadline?: number; cleanupGraph?: ReadonlyMap<string, readonly string[]> } = {}
): Promise<void> {
  const state = stateFor(app);
  if (state.closing) return state.closing;
  state.needsCleanup = true;
  quiescePersistence(app);
  state.ready = false;
  state.closing = (async () => {
    try {
      const drains = Array.from(state.resources.values(), resource =>
        Promise.resolve().then(() => resource.drain?.(options))
      );
      if (options.cleanupGraph) {
        // A failed drain cannot discard ownership of another still-running drain.
        // Caller deadlines bound the wait; retries join this attempt until settled.
        const outcomes = await Promise.allSettled(drains);
        if (outcomes.some(result => result.status === 'rejected')) throw new Error('Resource drain failed.');
      } else await Promise.all(drains);
    } catch {
      // Legacy callers retain fail-fast drain behavior. Dependency-safe cleanup
      // joins every drain; either path retains resources after a drain failure.
      throw new PersistenceError(
        'cleanup',
        'Persistence resource drain failed. Pools remain owned; stop users and retry cleanup.'
      );
    }
    // Bounded resource drains (including a partially started queue) must start
    // even while an accepted connection acquisition is still pending.
    await Promise.allSettled(state.databases.values());
    await Promise.allSettled(Array.from(state.prisma.values(), entry => entry.client));
    await drainAcceptedPersistenceWork(app);
    const failures: unknown[] = [];
    const assertDeadline = () => {
      if (options.cleanupGraph && options.deadline !== undefined && Date.now() >= options.deadline)
        throw new PersistenceError('cleanup', 'Cleanup deadline exceeded. Resources remain owned; retry stop.');
    };
    // Keep registration order for unannotated resources. The prevalidated module
    // graph supplies the order for modules, including when startup acquired a subset.
    const acquiredModules = [...(options.cleanupGraph?.keys() ?? [])].filter(name => state.resources.has(name));
    let moduleIndex = 0;
    const names = options.cleanupGraph
      ? [...state.resources.keys()].map(name =>
          options.cleanupGraph!.has(name) ? acquiredModules[moduleIndex++] : name
        )
      : state.resources.keys();
    for (const name of names) {
      const resource = state.resources.get(name);
      if (!resource) continue;
      // Failed consumers remain in the registry, retaining their immediate and
      // transitive dependencies. Independent branches can still close safely.
      if (
        options.cleanupGraph &&
        [...options.cleanupGraph].some(
          ([consumer, dependencies]) => state.resources.has(consumer) && dependencies.includes(name)
        )
      )
        continue;
      assertDeadline();
      try {
        await resource.close();
        state.resources.delete(name);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new PersistenceError(
        'cleanup',
        'Persistence resource close failed; retry cleanup before closing borrowed pools.'
      );
    assertDeadline();
    for (const [name, entry] of state.prisma) {
      assertDeadline();
      try {
        const client = await entry.client.catch(() => undefined);
        await client?.close();
        state.prisma.delete(name);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new PersistenceError(
        'cleanup',
        'Unable to close all Prisma clients. Retry cleanup before closing borrowed pools.'
      );
    for (const [key, pool] of state.pools) {
      assertDeadline();
      try {
        await pool.client.close();
        state.pools.delete(key);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const client of state.failedClients) {
      assertDeadline();
      try {
        await client.close();
        state.failedClients.delete(client);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length)
      throw new PersistenceError('cleanup', 'Unable to close all app-owned persistence pools. Retry cleanup.');
    state.prisma.clear();
    state.databases.clear();
    state.needsCleanup = false;
    state.closed = true;
  })();
  try {
    await state.closing;
  } finally {
    state.closing = undefined;
  }
}

/** Preserve the original bootstrap failure even if resource cleanup also fails. */
export async function cleanupPersistenceAfterFailure(app: PersistenceOwner): Promise<void> {
  // An admitted startup operation must settle before its application owner drains it.
  // Waiting for cleanup here would make that operation wait on itself.
  if (hasActivePersistenceWork(app)) return;
  try {
    await cleanupPersistence(app);
  } catch {
    app.log.warn('Persistence cleanup failed after startup failure.');
  }
}

export { initializeSiemPersistence } from './siem/runtime.js';
export { getSiemRepository } from './siem/runtime.js';

export function inspectSiemPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./siem/preflight.js') = loadPreflight('./siem/preflight');
  return preflight.inspectSiemPersistence(app);
}
export function ensureSiemPersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./siem/preflight.js') = loadPreflight('./siem/preflight');
  return preflight.ensureSiemPersistenceIndexes(app);
}

export { initializeFigsharePersistence } from './figshare/runtime.js';
export { getFigshareSyncRepository } from './figshare/runtime.js';

export function inspectFigsharePersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./figshare/preflight.js') = loadPreflight('./figshare/preflight');
  return preflight.inspectFigsharePersistence(app);
}
export function ensureFigsharePersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./figshare/preflight.js') = loadPreflight('./figshare/preflight');
  return preflight.ensureFigsharePersistenceIndexes(app);
}

export function inspectStoragePersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./storage/preflight.js') = loadPreflight('./storage/preflight');
  return preflight.inspectStoragePersistence(app);
}
export function ensureStoragePersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./storage/preflight.js') = loadPreflight('./storage/preflight');
  return preflight.ensureStoragePersistenceIndexes(app);
}

export { initializeVocabularyPersistence } from './vocabulary/runtime.js';
export { getVocabularyRepositories } from './vocabulary/runtime.js';
export function inspectVocabularyPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./vocabulary/preflight.js') = loadPreflight('./vocabulary/preflight');
  return preflight.inspectVocabularyPersistence(app);
}
export function ensureVocabularyPersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./vocabulary/preflight.js') = loadPreflight('./vocabulary/preflight');
  return preflight.ensureVocabularyPersistenceIndexes(app);
}

export { initializeBrandingPersistence } from './branding/runtime.js';

export { getBrandingRepository } from './branding/runtime.js';

export function inspectBrandingPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./branding/preflight.js') = loadPreflight('./branding/preflight');
  return preflight.inspectBrandingPersistence(app);
}

export function ensureBrandingPersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./branding/preflight.js') = loadPreflight('./branding/preflight');
  return preflight.ensureBrandingPersistenceIndexes(app);
}

export { initializeIdentityPersistence } from './identity/runtime.js';
export { getIdentityRepositories } from './identity/runtime.js';
export function inspectIdentityPersistence(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./identity/preflight.js') = loadPreflight('./identity/preflight');
  return preflight.inspectIdentityPersistence(app);
}
export function ensureIdentityPersistenceIndexes(app: PersistenceOwner): Promise<PersistenceIndexInspection[]> {
  const preflight: typeof import('./identity/preflight.js') = loadPreflight('./identity/preflight');
  return preflight.ensureIdentityPersistenceIndexes(app);
}
