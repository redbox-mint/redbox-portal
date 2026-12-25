import { finished } from 'node:stream';
import type { PersistenceOwner } from '../../persistence/owner';
import { initializeOwnedPersistence, registerPersistenceResource, mongoSessionDatabase } from '../../persistence/runtime';
import {
  beginHttpRequest,
  hasActiveHttpRequest,
  failHttpResponse,
  retainHttpResponse,
  trackHttpRequestWork,
  registerHttpRequestDrain,
  runHttpRequestContext,
} from '../../middleware/requestLifetime';
import * as _ from 'lodash';
import MongoStore from 'connect-mongo';
import { resolveSessionDatastore } from '../../persistence/mongodb/configuration';
import session from 'express-session';
import { RequestHandler, type Response } from 'express';

export function buildRedboxSessionOptions(
  sessionConfig: session.SessionOptions & { [key: string]: unknown }
): session.SessionOptions & { [key: string]: unknown } {
  const defaultSessionConfig: Partial<session.SessionOptions> & { [key: string]: unknown } = {
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
    },
  };

  // set the isSessionDisabled function as a property of the defaultSessionConfig object before merging with caller-supplied config
  defaultSessionConfig.isSessionDisabled = function (req: { path: string }) {
    const path = req.path || '';
    return (
      /^\/(?:[^/]+\/[^/]+\/)?(?:js|styles|images|fonts|angular|icons)\//.test(path) ||
      /^\/(?:apple-touch-icon|favicon-|site\.webmanifest)/.test(path)
    );
  };

  return _.merge({}, defaultSessionConfig, sessionConfig);
}

export function composeHttpSession(
  sessionConfig: session.SessionOptions & { [key: string]: unknown },
  app?: PersistenceOwner,
  hostOwnsRequests = false
): {
  middleware: RequestHandler;
  ready: Promise<unknown>;
  drain(): Promise<void>;
  read(id: string): Promise<session.SessionData | null | undefined>;
} {
  let ready: Promise<unknown> = Promise.resolve();
  sessionConfig = buildRedboxSessionOptions(sessionConfig);
  const configured = sessionConfig.cookie;
  if (typeof configured === 'function')
    throw new TypeError('Session cookie must be an object; per-request cookie functions are not supported.');

  const pending = new Set<Promise<void>>();
  let closing = false;
  const drain = async () => {
    closing = true;
    while (pending.size) await Promise.allSettled(pending);
  };
  if (app && !hostOwnsRequests) registerHttpRequestDrain(app, drain);

  if (sessionConfig.adapter == 'mongo') {
    // connect-mongo v4+ uses .create()
    const owned: { store?: MongoStore } = {};
    if (app)
      registerPersistenceResource(app, 'sessions', {
        quiesce: () => {
          closing = true;
        },
        drain,
        close: async () => {
          await owned.store?.close();
        },
      });
    if (!app) throw new Error('Initialize application persistence before creating MongoDB sessions.');
    initializeOwnedPersistence(app);
    const database = mongoSessionDatabase(app, sessionConfig);
    // connect-mongo closes even borrowed clients. Give it a close-only facade;
    // every database operation still uses the real runtime-owned client.
    const clientPromise = database.then(
      db =>
        new Proxy(db.client, {
          get(client, property) {
            if (property === 'close') return async () => {};
            const value = Reflect.get(client, property, client);
            return typeof value === 'function' ? value.bind(client) : value;
          },
        })
    );
    const { mongoUrl: _url, mongoOptions: _options, ...storeOptions } = sessionConfig;
    const store = MongoStore.create({
      ...storeOptions,
      clientPromise,
      dbName: resolveSessionDatastore(sessionConfig).database,
    } as unknown as Parameters<typeof MongoStore.create>[0]);
    ready = Promise.resolve(store.collectionP);
    // Observe preparation failure even when a legacy caller cannot await setup.
    void ready.catch(() => {});
    owned.store = store;
    sessionConfig.store = store;
  }

  // Store dispatch is synchronous within end(), but its callback may outlive
  // a later response-writing throw. Keep that work independently owned.
  let respondingRequest: unknown;
  let respondingResponse: Response | undefined;
  const responseStore = sessionConfig.store ?? (sessionConfig.store = new session.MemoryStore());
  for (const name of ['set', 'touch', 'destroy']) {
    const method = Reflect.get(responseStore, name);
    if (typeof method !== 'function') continue;
    Reflect.set(responseStore, name, function (this: unknown, ...args: unknown[]) {
      const callback = args[args.length - 1];
      if (!respondingRequest || typeof callback !== 'function') return Reflect.apply(method, this, args);
      const request = respondingRequest;
      const response = respondingResponse;
      const { promise, resolve: settled } = Promise.withResolvers<void>();
      trackHttpRequestWork(respondingRequest, promise);
      const complete = function (this: unknown, ...values: unknown[]) {
        try {
          if (hostOwnsRequests && values[0]) {
            // express-session can have sent a prefix while waiting for save.
            // A failed save must not complete that prefix as a successful reply.
            failHttpResponse(request);
            response?.destroy();
          }
          return Reflect.apply(callback, this, values);
        } finally {
          settled();
        }
      };
      try {
        return Reflect.apply(method, this, [...args.slice(0, -1), complete]);
      } catch (error) {
        settled();
        throw error;
      }
    });
  }

  // configure express-session using the sessionConfig object
  const middleware = session({
    ...sessionConfig,
    cookie: { ...configured, secure: configured?.secure === true ? true : ('auto' as const) },
  }) as unknown as RequestHandler;
  const handler: RequestHandler = (req, res, next) => {
    if (closing && !(app && hasActiveHttpRequest(app))) {
      next(new Error('Session store is draining.'));
      return;
    }
    const { promise: active, resolve: finish } = Promise.withResolvers<void>();
    const done = () => {
      pending.delete(active);
      finish();
    };
    pending.add(active);
    try {
      beginHttpRequest(req, res, done, app);
    } catch (error) {
      // A rejected join (for example, a foreign app) owns no session work.
      done();
      throw error;
    }
    // A late join calls done synchronously. The released request can no
    // longer own a store lookup or dispatch downstream middleware.
    if (!pending.has(active)) return;
    // The initial store lookup can outlive an aborted transport before any
    // controller exists to own the request.
    const { promise: loading, resolve: loaded } = Promise.withResolvers<void>();
    trackHttpRequestWork(req, loading);
    try {
      runHttpRequestContext(req, () =>
        middleware(req, res, error => {
          const endWithSession = res.end;
          // express-session may defer the underlying end until save/touch/
          // destroy completes. An async action can settle before that callback.
          res.end = function (this: typeof res, ...args: unknown[]) {
            // express-session only implements end(chunk, encoding). Keep Node's
            // callback overload out of its body argument and observe real finish
            // (including delayed session persistence) or transport failure.
            const callback = typeof args[args.length - 1] === 'function' ? args.pop() : undefined;
            if (typeof callback === 'function') {
              const cleanup = finished(res, { readable: false }, error => {
                cleanup();
                callback(error);
              });
            }
            retainHttpResponse(req);
            const previousRequest = respondingRequest;
            const previousResponse = respondingResponse;
            respondingRequest = req;
            respondingResponse = res;
            try {
              return Reflect.apply(endWithSession, this, args);
            } catch (error) {
              failHttpResponse(req);
              throw error;
            } finally {
              respondingRequest = previousRequest;
              respondingResponse = previousResponse;
            }
          } as typeof res.end;
          try {
            next(error);
          } finally {
            loaded();
          }
        })
      );
    } catch (error) {
      try {
        next(error);
      } finally {
        loaded();
      }
    }
  };
  return {
    middleware: handler,
    ready,
    drain,
    read(id: string): Promise<session.SessionData | null | undefined> {
      return new Promise((resolve, reject) =>
        responseStore.get(id, (error, value) => (error ? reject(error) : resolve(value)))
      );
    },
  };
}
