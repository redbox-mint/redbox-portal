import { persistenceStateHolder, type PersistenceOwner } from './owner';
import { PersistenceError } from './errors';
import {
  canBootstrapPersistence,
  initializePersistence,
  persistenceReady,
  persistenceOperation,
  registerPersistenceResource,
  cleanupPersistenceAfterFailure,
} from './runtime';

interface GroupState {
  repository?: object;
  starting?: Promise<void>;
}
const key: unique symbol = Symbol.for('@researchdatabox/redbox-core/persistence-groups/v1');
function stateFor(app: PersistenceOwner, name: string): GroupState {
  const owner: { [key]?: Map<string, GroupState> } = persistenceStateHolder(app, key);
  if (!Object.hasOwn(owner, key)) Object.defineProperty(owner, key, { value: new Map() });
  if (!owner[key]!.has(name)) owner[key]!.set(name, {});
  return owner[key]!.get(name)!;
}

/** Wrap external methods only. Internal calls retain their concrete owner and admission. */
function guarded<T extends object>(
  owner: T,
  run: (method: () => Promise<unknown>, name: string) => Promise<unknown>
): T {
  const result = Object.create(owner) as T;
  const names = new Set(Object.keys(owner));
  for (
    let prototype = Object.getPrototypeOf(owner);
    prototype && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  )
    Object.getOwnPropertyNames(prototype)
      .filter(name => name !== 'constructor')
      .forEach(name => names.add(name));
  for (const name of names) {
    const value: unknown = Reflect.get(owner, name);
    if (typeof value === 'function')
      Object.defineProperty(result, name, {
        enumerable: true, configurable: true, writable: true,
        value: (...args: unknown[]) => run(() => Reflect.apply(value, owner, args), name),
      });
    else if (value && typeof value === 'object' && Object.getPrototypeOf(owner) === Object.prototype)
      Object.defineProperty(result, name, { enumerable: true, configurable: true, writable: true, value: guarded(value, run) });
  }
  return result;
}

/** One registry, readiness check and drain boundary for every repository group. Factories stay lazy. */
export function definePersistenceGroup<T extends object, Owner extends PersistenceOwner = Sails.Application>(
  name: string,
  create: (app: Owner) => Promise<T>,
  failure?: (error: unknown, method: string) => never
) {
  async function start(app: Owner, initialize?: () => Promise<void>) {
    // Admission precedes joining a peer and the failure cleanup owned by the starter.
    if (!persistenceReady(app)) {
      if (!initialize) throw new PersistenceError('not-initialized', 'Initialize the application first.');
      if (!canBootstrapPersistence(app)) throw new PersistenceError('lifecycle', 'Persistence is draining.');
    }
    const state = stateFor(app, name);
    if (state.starting) return state.starting;
    if (state.repository && persistenceReady(app)) return;
    state.starting = (async () => {
      await initialize?.();
      registerPersistenceResource(app, 'group:' + name, {
        async drain() {
          await state.starting?.catch(() => {});
        },
        async close() {
          state.repository = undefined;
        },
      });
      const concrete = await create(app);
      const repository = guarded(concrete, (operation, method) => {
        if (state.repository !== repository)
          return Promise.reject(
            new PersistenceError('lifecycle', `Resolve the active ${name} repository after initialization.`)
          );
        const pending = persistenceOperation(app, operation);
        return failure ? pending.catch(error => failure(error, method)) : pending;
      });
      state.repository = repository;
    })();
    try {
      await state.starting;
    } catch (error) {
      if (canBootstrapPersistence(app)) await cleanupPersistenceAfterFailure(app);
      throw error;
    } finally {
      state.starting = undefined;
    }
  }
  return {
    initialize: (app: Owner & Sails.Application) => start(app, () => initializePersistence(app)),
    initializeOwned: (app: Owner) => start(app),
    get(app?: PersistenceOwner): T {
      const application = app ?? (typeof sails === 'undefined' ? undefined : sails);
      const state = application && stateFor(application, name);
      if (!application || !state?.repository || state.starting || !persistenceReady(application))
        throw new PersistenceError(
          'not-initialized',
          `${name} persistence has not been initialized. Await persistence initialization before accessing repositories.`
        );
      return state.repository as T;
    },
  };
}
