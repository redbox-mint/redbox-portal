import type { ServerResponse } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve } from 'node:path';

interface RequestLifetime {
  app?: object;
  transportDone: boolean;
  responseEnded: boolean;
  responsePending: boolean;
  callbackPending: boolean;
  dispatching: number;
  active: Set<Promise<unknown>>;
  completed: boolean;
  queued: boolean;
  completions: Set<() => void>;
  released: WeakSet<() => void>;
  check: () => void;
}

interface HttpOwner {
  context: AsyncLocalStorage<RequestLifetime>;
  drain?: () => Promise<void>;
}
const ownerKey: unique symbol = Symbol.for('@researchdatabox/redbox-core/http-request-owner/v1');
type Application = { [ownerKey]?: HttpOwner };
function owner(app: object): HttpOwner {
  const holder = app as Application;
  if (!Object.hasOwn(holder, ownerKey))
    Object.defineProperty(holder, ownerKey, { value: { context: new AsyncLocalStorage<RequestLifetime>() } });
  return holder[ownerKey]!;
}

/** Queue shutdown must quiesce HTTP producers before finishing enqueue drain. */
export function registerHttpRequestDrain(app: object, drain: () => Promise<void>): void {
  owner(app).drain = drain;
}
export function drainHttpRequests(app: object): Promise<void> {
  return owner(app).drain?.() ?? Promise.resolve();
}
/** Only the still-owned request's asynchronous descendants can finish enqueues. */
export function hasActiveHttpRequest(app: object): boolean {
  return owner(app).context.getStore()?.completed === false;
}
export function runHttpRequestContext<T>(request: unknown, invoke: () => T): T {
  const state = lifetime(request);
  return state?.app ? owner(state.app).context.run(state, invoke) : invoke();
}

// Source and built core can coexist in development; both must see one lifetime.
const key: unique symbol = Symbol.for('@researchdatabox/redbox-core/http-request-lifetime/v1');
type RequestOwner = { [key]?: RequestLifetime };
// A sealed request facade intentionally has no symbol descriptors. Only an
// explicit binding may borrow the lifetime, never an inherited property.
// Source and dist are separate CommonJS modules in development. Publish
// only a local lookup on the module record. Never export the mutable map or
// load the sibling. Resolve lazily so either copy can be loaded first.
const requestViews = new WeakMap<object, RequestLifetime>();
const lookupKey: unique symbol = Symbol.for('@researchdatabox/redbox-core/http-request-view-lookup/v1');
type LifetimeModule = NodeModule & { [lookupKey]?: (view: object) => RequestLifetime | undefined };
Object.defineProperty(module, lookupKey, { value: (view: object) => requestViews.get(view) });
const sibling = resolve(
  __dirname,
  '../..',
  __filename.endsWith('.ts') ? 'dist/middleware/requestLifetime.js' : 'src/middleware/requestLifetime.ts'
);

function lifetime(request: unknown): RequestLifetime | undefined {
  if (!request || typeof request !== 'object') return undefined;
  if (Object.hasOwn(request, key)) return (request as RequestOwner)[key];
  const local = requestViews.get(request);
  if (local) return local;
  const peer = require.cache[sibling] as LifetimeModule | undefined;
  return peer && Object.hasOwn(peer, lookupKey) ? peer[lookupKey]?.(request) : undefined;
}

/** Associate a host-created view without exposing private lifetime state on it. @internal */
export function bindHttpRequestView(request: object, view: object): void {
  const state = lifetime(request);
  if (!state || state.completed) throw new Error('HTTP request view requires a live request.');
  if (lifetime(view)) throw new Error('HTTP request view already has a lifetime.');
  requestViews.set(view, state);
}

/** Core integration alias: the provider borrows the same accepted request lease. */
export function linkHttpRequestLifetime(request: object, alias: object): void {
  const state = lifetime(request);
  if (!state || state.completed) throw new Error('Integration requires an active HTTP lifetime.');
  const existing = lifetime(alias);
  if (existing && existing !== state) throw new Error('HTTP lifetime belongs to a different request.');
  if (!existing) Object.defineProperty(alias, key, { value: state });
}

function promiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof Reflect.get(value, 'then') === 'function'
  );
}

// A late or reentrant registration must not release the same owner twice.
function release(state: RequestLifetime, complete: () => void): void {
  if (state.released.has(complete)) return;
  state.released.add(complete);
  try {
    complete();
  } catch {
    // One failing observer must not strand other owners during shutdown.
  }
}

/** Own transport and controller work separately: a disconnected client does not cancel a write. */
export function beginHttpRequest(request: object, response: ServerResponse, complete: () => void, app?: object): void {
  const existing = lifetime(request);
  if (existing) {
    if (app && existing.app !== app) throw new Error('HTTP lifetime belongs to a different application.');
    if (existing.completed) release(existing, complete);
    else existing.completions.add(complete);
    return;
  }
  const state: RequestLifetime = {
    app,
    transportDone: false,
    responseEnded: false,
    responsePending: false,
    callbackPending: false,
    dispatching: 0,
    active: new Set(),
    completed: false,
    queued: false,
    completions: new Set([complete]),
    released: new WeakSet(),
    check: () => {},
  };
  Object.defineProperty(request, key, { value: state });
  const canComplete = () =>
    state.transportDone &&
    !state.responsePending &&
    !state.callbackPending &&
    state.dispatching === 0 &&
    state.active.size === 0;
  const transportDone = () => {
    state.transportDone = true;
    state.check();
  };
  state.check = () => {
    if (state.completed || state.queued || !canComplete()) return;
    state.queued = true;
    // A callback can register background work immediately after ending its response.
    queueMicrotask(() => {
      state.queued = false;
      if (state.completed || !canComplete()) return;
      state.completed = true;
      response.removeListener('finish', transportDone);
      response.removeListener('close', transportDone);
      for (const completion of state.completions) release(state, completion);
      state.completions.clear();
    });
  };
  response.once('finish', transportDone);
  response.once('close', transportDone);
  const originalEnd = response.end;
  // Install before express-session. Its saved-session callback reaches this end
  // only after the session write, including when no finish event follows an abort.
  response.end = function (this: ServerResponse, ...args: unknown[]) {
    try {
      return Reflect.apply(originalEnd, this, args);
    } finally {
      state.responseEnded = true;
      state.responsePending = false;
      state.callbackPending = false;
      state.check();
    }
  } as ServerResponse['end'];
}

/** Response middleware retains its own callback independently of action errors. */
export function retainHttpResponse(request: unknown): void {
  const state = lifetime(request);
  if (state && !state.completed && !state.responseEnded) state.responsePending = true;
}

/** A failed end attempt has no response handoff; dispatched store callbacks own their work separately. */
export function failHttpResponse(request: unknown): void {
  const state = lifetime(request);
  if (state) {
    // express-session makes its end wrapper terminal before serialization or
    // dispatch. An error response retry cannot acquire a second handoff.
    state.responseEnded = true;
    state.responsePending = false;
    state.callbackPending = false;
    state.check();
  }
}

/** An async action that hands its response to a callback must declare that handoff. */
export function retainHttpCallback(request: unknown): void {
  const state = lifetime(request);
  if (state && !state.completed && !state.responseEnded) state.callbackPending = true;
}

function ownWork(state: RequestLifetime, work: PromiseLike<unknown>, failed?: () => void): void {
  const pending = Promise.resolve(work);
  state.active.add(pending);
  const settled = () => {
    state.active.delete(pending);
    state.check();
  };
  void pending.then(settled, () => {
    failed?.();
    settled();
  });
}

/** Track explicitly detached work without changing its result or error. */
export function trackHttpRequestWork<T>(request: unknown, work: PromiseLike<T>): PromiseLike<T> {
  const state = lifetime(request);
  if (state && !state.completed) ownWork(state, work);
  return work;
}

/** Optional follow-ups retain HTTP shutdown ownership without delaying the response.
 * Workers and direct callers still await their completion in their existing scope.
 */
export function retainHttpRequestFollowup(app: object, work: Promise<void>): Promise<void> {
  const state = owner(app).context.getStore();
  if (!state || state.completed) return work;
  ownWork(state, work);
  return Promise.resolve();
}

/** Called by exported core controllers; non-HTTP direct calls retain their ordinary behavior. */
export function runHttpRequestHandler<T>(request: unknown, invoke: () => T): T | undefined {
  const state = lifetime(request);
  if (!state) return invoke();
  // Static/policy responses may finish or disconnect before controller dispatch.
  // Do not start a controller after its accepted request has already been released.
  if (state.completed) return undefined;
  state.dispatching++;
  try {
    const result = runHttpRequestContext(request, invoke);
    if (promiseLike(result)) {
      ownWork(state, result, () => {
        state.callbackPending = false;
      });
    } else if (!state.responseEnded) {
      // This includes returned RxJS subscriptions. An outer subscription can
      // complete while a nested subscription or async next callback still runs.
      state.callbackPending = true;
    }
    return result;
  } catch (error) {
    state.callbackPending = false;
    throw error;
  } finally {
    state.dispatching--;
    state.check();
  }
}

/** Native request entry points own returned work without Express callback handoff rules. @internal */
export function runHttpRequestWork<T>(request: unknown, invoke: () => T): T {
  const state = lifetime(request);
  if (!state || state.completed) return invoke();
  state.dispatching++;
  try {
    const result = runHttpRequestContext(request, invoke);
    if (promiseLike(result)) ownWork(state, result);
    return result;
  } finally {
    state.dispatching--;
    state.check();
  }
}
