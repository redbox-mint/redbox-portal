import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { retainedMounts } from './retainedMounts';
import type { RequestHandler, Router } from 'express';
import * as progress from '../../../src/http/express/progressOperations';
import * as sockets from '../../../src/http/express/progressSockets';
export const progressBaseline = 'a24fe7a99';
// Frozen F5 sources, independent of the installed F6 adapters.
const sources: Record<string, string> = {
  'progressOperations': `import { executeProgressGrant } from '../actions/progressGrant';
import type { Router, RequestHandler } from 'express';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as Progress } from '../../progress/Asynchs';
import type { RecordsService } from '../../RecordsService';
import { authorizeProgressRoom } from '../../progress/authorization';
import type { PoliciesConfig } from '../../config/policies.config';
import type { createHttpCsrf } from './csrf';
import { bindHttpPolicies, resolveEffectivePolicies, requestContext } from './policies';
import { httpAction, singleHttpResult } from './middleware';
import { sendApiData, sendApiErrors } from './responses';
import type { ProgressSockets } from './progressSockets';
export const progressOperationRoutes = [
  ...(['post', 'put', 'delete', 'get'] as const).map((method, index) => ({
    method,
    path: '/:branding/:portal/asynch',
    controller: 'AsynchController',
    action: ['start', 'update', 'stop', 'progress'][index]!,
  })),
  {
    method: 'get' as const,
    path: '/:branding/:portal/asynch/subscribe/:roomId',
    controller: 'AsynchController',
    action: 'subscribe',
  },
  {
    method: 'delete' as const,
    path: '/:branding/:portal/asynch/subscribe/:roomId',
    controller: 'AsynchController',
    action: 'unsubscribe',
  },
];
export const progressSocketGrantRoute = {
  method: 'post' as const,
  path: '/:branding/:portal/asynch/socket-token',
  controller: 'AsynchController',
  action: 'subscribe',
};
export function mountProgressOperationRoutes(
  router: Router,
  input: {
    readonly progress: Pick<Progress.Asynchs, 'start' | 'update' | 'finish' | 'get'>;
    readonly records: Pick<RecordsService, 'getMeta' | 'hasViewAccess'>;
    readonly sockets: Pick<ProgressSockets, 'issue' | 'emit'>;
    audit(actor: { id: string; username: string }, action: string, context: { brandId: string }): Promise<unknown>;
    readonly csrf: Pick<ReturnType<typeof createHttpCsrf>, 'apiProtect'>;
    readonly policies: Readonly<Record<string, RequestHandler>>;
    readonly policyConfiguration: PoliciesConfig;
    readonly log: ILogger;
  }
): void {
  const bindings = [...progressOperationRoutes, progressSocketGrantRoute].map(route => ({
    route,
    policies: bindHttpPolicies(resolveEffectivePolicies(route, input.policyConfiguration), input.policies),
  }));
  for (const { route, policies } of bindings)
    router[route.method](
      route.path,
      ...policies,
      ...(route.method === 'get' ? [] : [input.csrf.apiProtect]),
      httpAction(async (req, res) => {
        if (route === progressSocketGrantRoute)
          return executeProgressGrant(
            input,
            {
              params: req.params,
              query: req.query,
              headers: req.headers,
              context: () => requestContext(req),
              sessionId: req.sessionID,
            },
            res
          );
        try {
          const { actor, brand } = requestContext(req);
          if (!actor) {
            sendApiErrors(req, res, 401, [{ detail: 'Authentication required' }]);
            return;
          }
          if (!actor.roles.some(r => r.brandId === brand.id)) {
            sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
            return;
          }
          if (route.action === 'subscribe' || route.action === 'unsubscribe') {
            sendApiErrors(req, res, 410, [
              { detail: 'Use direct Socket.IO subscribe/unsubscribe events with an owned socket grant.' },
            ]);
            return;
          }
          const body = req.body ?? {};
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            sendApiErrors(req, res, 400, [{ detail: 'Invalid progress payload' }]);
            return;
          }
          const permitted = (room: string) => authorizeProgressRoom(room, brand, actor, input);
          if (route.action === 'progress') {
            let query: unknown = req.query.fq;
            if (typeof query === 'string')
              try {
                query = JSON.parse(query);
              } catch {
                sendApiErrors(req, res, 400, [{ detail: 'Invalid progress query' }]);
                return;
              }
            if (!query || typeof query !== 'object' || Array.isArray(query)) {
              sendApiData(req, res, { status: false, message: 'Empty queries are not allowed.' });
              return;
            }
            const where = Reflect.get(query, 'where') ?? query;
            if (!where || typeof where !== 'object' || Array.isArray(where)) {
              sendApiErrors(req, res, 400, [{ detail: 'Invalid progress query' }]);
              return;
            }
            const filter: Record<string, unknown> = { branding: brand.id };
            for (const [key, value] of Object.entries(where)) {
              if (
                !['id', 'name', 'relatedRecordId', 'taskType', 'status', 'started_by'].includes(key) ||
                typeof value !== 'string'
              ) {
                sendApiErrors(req, res, 400, [{ detail: 'Invalid progress query' }]);
                return;
              }
              filter[key] = value;
            }
            const rows = await singleHttpResult(input.progress.get({ where: filter, limit: 1000 }));
            const readable = [];
            for (const row of rows.slice(0, 1000))
              if (typeof row.relatedRecordId === 'string' && (await permitted(row.relatedRecordId))) readable.push(row);
            sendApiData(req, res, readable);
            return;
          }
          const id = body.id ?? req.query.id;
          let existing: Record<string, unknown> | undefined;
          if (route.action !== 'start') {
            if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) {
              sendApiErrors(req, res, 400, [{ detail: 'Progress identifier is required' }]);
              return;
            }
            existing = (await singleHttpResult(input.progress.get({ id, branding: brand.id })))[0];
            if (
              !existing ||
              existing.started_by !== actor.username ||
              typeof existing.relatedRecordId !== 'string' ||
              !(await permitted(existing.relatedRecordId))
            ) {
              sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
              return;
            }
          }
          const relatedRecordId = body.relatedRecordId ?? existing?.relatedRecordId;
          if (typeof relatedRecordId !== 'string' || !(await permitted(relatedRecordId))) {
            sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
            return;
          }
          if (existing && relatedRecordId !== existing.relatedRecordId) {
            sendApiErrors(req, res, 400, [{ detail: 'Progress record ownership cannot change' }]);
            return;
          }
          const values: Record<string, unknown> = { branding: brand.id, started_by: actor.username, relatedRecordId };
          for (const key of ['name', 'status', 'message', 'taskType', 'metadata', 'targetIdx', 'currentIdx'])
            if (body[key] !== undefined) values[key] = body[key];
          if (
            (route.action === 'start' && (typeof values.name !== 'string' || !values.name.trim())) ||
            ['name', 'status', 'message', 'taskType'].some(
              key => values[key] !== undefined && (typeof values[key] !== 'string' || String(values[key]).length > 8192)
            ) ||
            ['targetIdx', 'currentIdx'].some(
              key => values[key] !== undefined && (!Number.isSafeInteger(values[key]) || Number(values[key]) < 0)
            )
          ) {
            sendApiErrors(req, res, 400, [{ detail: 'Invalid progress fields' }]);
            return;
          }
          const result =
            route.action === 'start'
              ? await singleHttpResult(input.progress.start(values))
              : route.action === 'stop'
                ? (await singleHttpResult(input.progress.finish(String(id))))[0]
                : (
                    await singleHttpResult(
                      input.progress.update({ id, branding: brand.id, started_by: actor.username }, values)
                    )
                  )[0];
          if (!result) throw new Error('Progress write returned no result');
          await input.sockets.emit(route.action === 'update' ? 'update' : route.action, result);
          await input.audit(actor, 'progress-' + route.action, { brandId: brand.id });
          sendApiData(req, res, result);
        } catch (_error) {
          input.log.error('Progress operation failed');
          sendApiErrors(req, res, 500, [
            { detail: 'Progress operation failed. Review current state before retrying.' },
          ]);
        }
      })
    );
}
`,
  'progressSockets': `import { Server as SocketServer, type Socket } from 'socket.io';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { HttpOwnerDeclaration } from './ownedRoutes';
import type { Server, IncomingMessage, RequestListener } from 'node:http';
import type { Socket as NetworkSocket } from 'node:net';
import { randomBytes } from 'node:crypto';
import type { AuthenticatedActor } from './identity';
import type { RecordsService } from '../../RecordsService';
import type { Services as Progress } from '../../progress/Asynchs';
import { authorizeProgressRoom } from '../../progress/authorization';
import type { PersistenceOwner } from '../../persistence/owner';
import { hasActivePersistenceWork, runAcceptedPersistenceWork } from '../../persistence/runtime';
import { HttpFailure, writeHttpError } from '../fastify/errorBoundary';
export const progressSocketPath = '/portal-socket.io';
/** Socket.IO serves its packaged client files before Engine.IO's Origin guard.
 * Describe that same order for an unselected protocol owner; no protocol action
 * or static root is installed by these selection declarations. */
export function progressSocketHttpOwners(canonicalOrigin: string): readonly HttpOwnerDeclaration[] {
  const clientFiles = readdirSync(path.join(path.dirname(require.resolve('socket.io/package.json')), 'client-dist'));
  return [
    ...clientFiles.map(file => ({
      route: { method: 'all', path: progressSocketPath + '/' + file },
      csrf: 'none' as const,
      actorRequired: false,
      rawTarget: true,
    })),
    {
      route: { method: 'all', path: progressSocketPath + '/*transportPath' },
      csrf: 'none',
      actorRequired: false,
      rawTarget: true,
      canonicalOrigin,
    },
  ];
}
export interface ProgressCredential {
  sessionId?: string;
  authorization?: string;
}
interface Grant {
  credential: ProgressCredential;
  brand: { id: string; name?: string };
  actorId: string;
  expires: number;
}
interface Connection {
  grant: Grant;
  rooms: Set<string>;
  subscriptions: Map<string, Subscription>;
}
interface Subscription {
  pending: number;
}
const attachments = new WeakSet<Server>();
// Retired forwarding nodes can remain reachable inside a later integration's
// opaque wrapper. Keep them inert; never register a predecessor a second time.
const retiredRequests = new WeakMap<RequestListener, readonly RequestListener[]>();
function liveRequests(listeners: readonly RequestListener[]): RequestListener[] {
  return listeners.flatMap(listener => {
    const previous = retiredRequests.get(listener);
    return previous ? liveRequests(previous) : [listener];
  });
}
/** The portal owns this namespace; Companion attaches its own distinct socket path. */
export class ProgressSockets {
  private readonly grants = new Map<string, Grant>();
  private readonly connections = new Map<Socket, Connection>();
  private readonly pending = new Set<Promise<unknown>>();
  private closing = false;
  private closed = false;
  private borrowedServer = false;
  private readonly upgraded = new Set<Promise<void>>();
  private io?: SocketServer;
  private detachUpgrade?: () => void;
  constructor(
    private readonly input: {
      owner: PersistenceOwner;
      path: string;
      origins: readonly string[];
      records: Pick<RecordsService, 'getMeta' | 'hasViewAccess'>;
      progress: Pick<Progress.Asynchs, 'get'>;
      authenticate(credential: ProgressCredential): Promise<AuthenticatedActor | false>;
    }
  ) {}
  attach(server: Server, options: { borrowedServer?: boolean; isReady?: () => boolean } = {}): void {
    if (this.io || attachments.has(server)) throw new Error('Portal sockets already attached');
    attachments.add(server);
    const upgrades = new Set(server.listeners('upgrade'));
    const before = new Map(['request', 'upgrade', 'close', 'listening'].map(event => [event, server.listeners(event)]));
    const io = (this.io = new SocketServer(server, {
      path: this.input.path,
      serveClient: true,
      maxHttpBufferSize: 16384,
      allowRequest: (req, callback) => {
        const origin = req.headers.origin;
        callback(
          null,
          !this.closing &&
            typeof origin === 'string' &&
            this.input.origins.includes(origin) &&
            (options.isReady?.() ?? true)
        );
      },
    }));
    // allowRequest runs only for the initial handshake. Existing polling sids
    // and polling-to-WebSocket upgrades must pass the same origin check before
    // Engine.IO can dispatch bytes to an authenticated namespace.
    io.engine.use((request: IncomingMessage, _response: unknown, next: () => void) => {
      const origin = request.headers.origin;
      if (typeof origin !== 'string' || !this.input.origins.includes(origin)) {
        writeHttpError(new HttpFailure(403), { socket: request.socket });
        return;
      }
      next();
    });
    // Engine.IO closes transports but leaves its HTTP upgrade listener installed.
    // Retain only this attachment's listeners so Companion/other owners survive.
    const attached = server.listeners('upgrade').filter(listener => !upgrades.has(listener));
    this.detachUpgrade = () =>
      attached.forEach(listener => server.off('upgrade', listener as (...args: unknown[]) => void));
    if (options.borrowedServer) {
      this.borrowedServer = true;
      const previous = before.get('request') as RequestListener[];
      let requestHandlers: readonly RequestListener[] | undefined = server.listeners('request') as RequestListener[];
      for (const listener of requestHandlers) server.off('request', listener);
      const dispatch: RequestListener = (request, response) => {
        const handlers =
          requestHandlers && (request.url ?? '').startsWith(this.input.path.replace(/\\/$/, '') + '/')
            ? requestHandlers
            : liveRequests(previous);
        for (const handler of handlers) handler.call(server, request, response);
      };
      server.on('request', dispatch);
      // Engine.IO's client registry clears before the WebSocket's underlying TCP
      // transport actually closes. Retain accepted upgrades through that close,
      // including failed handshakes and disconnects during namespace auth.
      server.prependListener('upgrade', (request: IncomingMessage, socket: NetworkSocket) => {
        if (!(request.url ?? '').startsWith(this.input.path.replace(/\\/$/, '') + '/')) return;
        const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
        this.upgraded.add(closed);
        void closed.then(() => this.upgraded.delete(closed));
      });
      const added = new Map(
        [...before].map(([event, prior]) => [event, server.listeners(event).filter(fn => !prior.includes(fn))])
      );
      this.detachUpgrade = () => {
        requestHandlers = undefined;
        retiredRequests.set(dispatch, previous);
        const directlyInstalled = server.listeners('request').includes(dispatch);
        for (const [event, listeners] of added) {
          if (event === 'request') continue;
          for (const listener of listeners) server.off(event, listener as (...args: unknown[]) => void);
        }
        if (directlyInstalled) {
          server.off('request', dispatch);
          for (const listener of liveRequests(previous).reverse()) server.prependListener('request', listener);
        }
        attachments.delete(server);
      };
    }
    const authenticated = new WeakMap<Socket, Grant>();
    io.use((socket, next) => {
      const token = socket.handshake.auth.token;
      const grant = typeof token === 'string' ? this.grants.get(token) : undefined;
      if (typeof token === 'string') this.grants.delete(token);
      if (!grant || grant.expires < Date.now() || this.closing) {
        next(new Error('Authentication required'));
        return;
      }
      const work = runAcceptedPersistenceWork(this.input.owner, () => this.input.authenticate(grant.credential))
        .then(
          actor => {
            if (!actor || actor.id !== grant.actorId || !actor.roles.some(r => r.brandId === grant.brand.id))
              throw new Error('Authentication required');
            authenticated.set(socket, grant);
            next();
          },
          () => next(new Error('Authentication required'))
        )
        .catch(() => next(new Error('Authentication required')));
      this.retain(work);
    });
    io.on('connection', socket => {
      const grant = authenticated.get(socket);
      authenticated.delete(socket);
      if (!grant || this.closing) {
        socket.disconnect(true);
        return;
      }
      // A transport can close while authentication is pending; only live
      // connections acquire a retained session binding and disconnect cleanup.
      this.connections.set(socket, { grant, rooms: new Set(), subscriptions: new Map() });
      socket.on('subscribe', (room: unknown, ack: unknown) => {
        const work = runAcceptedPersistenceWork(this.input.owner, () => this.subscribe(socket, room, ack)).catch(() => {
          if (typeof ack === 'function') ack({ status: false });
        });
        this.retain(work);
      });
      socket.on('unsubscribe', (room: unknown, ack: unknown) => {
        const connection = this.connections.get(socket);
        if (typeof room === 'string') {
          connection?.subscriptions.delete(room);
          connection?.rooms.delete(room);
        }
        if (typeof ack === 'function') ack({ status: true });
      });
      socket.on('disconnect', () => this.connections.delete(socket));
    });
  }
  issue(credential: ProgressCredential, brand: { id: string; name?: string }, actor: AuthenticatedActor): string {
    if (this.closing) throw new Error('Progress is draining');
    for (const [token, grant] of this.grants) if (grant.expires < Date.now()) this.grants.delete(token);
    if (this.grants.size >= 10000) throw new Error('Too many pending socket grants');
    const token = randomBytes(32).toString('hex');
    this.grants.set(token, {
      credential: { ...credential },
      brand: { ...brand },
      actorId: actor.id,
      expires: Date.now() + 30000,
    });
    return token;
  }
  private retain(work: Promise<unknown>): void {
    this.pending.add(work);
    void work.then(
      () => this.pending.delete(work),
      () => this.pending.delete(work)
    );
  }
  private async permitted(connection: Connection, room: string): Promise<boolean> {
    const actor = await this.input.authenticate(connection.grant.credential);
    return (
      !!actor &&
      actor.id === connection.grant.actorId &&
      (await authorizeProgressRoom(room, connection.grant.brand, actor, this.input))
    );
  }
  private async subscribe(socket: Socket, room: unknown, ack: unknown): Promise<void> {
    const connection = this.connections.get(socket);
    let request: Subscription | undefined;
    try {
      if (!connection || this.closing || typeof room !== 'string') {
        if (typeof ack === 'function') ack({ status: false });
        return;
      }
      const rooms = new Set([...connection.rooms, ...connection.subscriptions.keys()]);
      if (!rooms.has(room) && rooms.size >= 100) {
        if (typeof ack === 'function') ack({ status: false });
        return;
      }
      // Duplicate subscriptions express the same room intent until unsubscribe.
      // Keep it alive until every concurrent authorization has acknowledged.
      request = connection.subscriptions.get(room) ?? { pending: 0 };
      request.pending++;
      connection.subscriptions.set(room, request);
      const permitted = await this.permitted(connection, room);
      const allowed =
        permitted &&
        !this.closing &&
        this.connections.get(socket) === connection &&
        connection.subscriptions.get(room) === request;
      if (allowed) connection.rooms.add(room);
      if (typeof ack === 'function') ack({ status: !!allowed });
    } catch {
      if (typeof ack === 'function') ack({ status: false });
    } finally {
      if (
        connection &&
        request &&
        --request.pending === 0 &&
        typeof room === 'string' &&
        connection.subscriptions.get(room) === request
      )
        connection.subscriptions.delete(room);
    }
  }
  emit(event: string, progress: Record<string, unknown>): Promise<void> {
    if (this.closed || (this.closing && !hasActivePersistenceWork(this.input.owner)))
      return Promise.reject(new Error('Progress is draining'));
    const work = runAcceptedPersistenceWork(this.input.owner, () => this.emitAccepted(event, progress));
    this.retain(work);
    return work;
  }
  private async emitAccepted(event: string, progress: Record<string, unknown>): Promise<void> {
    const rooms = [
      progress.relatedRecordId,
      progress.id,
      progress.taskType ? \`\${progress.relatedRecordId}-\${progress.taskType}\` : undefined,
    ].filter((v): v is string => typeof v === 'string' && !!v);
    for (const [socket, connection] of this.connections) {
      if (connection.grant.brand.id !== progress.branding) continue;
      for (const room of rooms) {
        if (
          connection.rooms.has(room) &&
          (await this.permitted(connection, room)) &&
          this.connections.get(socket) === connection &&
          connection.rooms.has(room)
        ) {
          socket.emit(event, progress);
          break;
        }
      }
    }
  }
  quiesce(): void {
    this.closing = true;
    this.grants.clear();
  }
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled(this.pending);
  }
  async close(): Promise<void> {
    this.quiesce();
    await this.drain();
    this.closed = true;
    if (this.io) {
      if (this.borrowedServer) {
        // Only the root namespace exists in this owner. Use public disposal
        // operations; Socket.IO.close() also closes the borrowed HTTP server.
        this.io.disconnectSockets(true);
        await this.io.of('/').adapter.close();
        this.io.engine.close();
        while (this.upgraded.size) await Promise.all(this.upgraded);
      } else await new Promise<void>(resolve => this.io!.close(() => resolve()));
      this.detachUpgrade?.();
      this.detachUpgrade = undefined;
      this.io = undefined;
    }
    this.connections.clear();
  }
}
`,
};
const expected: Record<string, string> = {
  'progressOperations': '8cba7261d11bf655a47dba8a1d786e8654fb4ac2c5c93b385d28b434614d05d8',
  'progressSockets': '2725a57b8a459e64fd246ab67b64650deaceef68c7347a974c752e9ab96d59f2',
};

/** Immutable preceding adapters, installed only during production preparation. */
export async function retainedProgressExpress(beforeAction?: RequestHandler) {
  const directory = await mkdtemp(path.join(tmpdir(), 'fm035-retained-'));
  try {
    const root = path.resolve(__dirname, '../../../../..');
    const modules: Record<string, object> = {},
      hashes: Record<string, string> = {};
    for (const name of ['progressOperations', 'progressSockets']) {
      const relative = 'packages/redbox-core/src/http/express/' + name + '.ts';
      const source = sources[name]!;
      hashes[name] = createHash('sha256').update(source).digest('hex');
      if (hashes[name] !== expected[name]) throw new Error('F5 source mismatch: ' + name);
      const loader = createRequire(path.join(root, relative));
      const relocated = source.replace(
        /(['"])(\.\.?\/[^'"]+)\1/g,
        (_m, quote, specifier: string) => quote + path.resolve(root, path.dirname(relative), specifier) + quote
      );
      const compiled = ts
        .transpileModule(relocated, {
          compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
        })
        .outputText.replace(
          /require\((['"])([^'"]+)\1\)/g,
          (_m, quote, specifier: string) => 'require(' + quote + loader.resolve(specifier) + quote + ')'
        );
      const file = path.join(directory, name + '.cjs');
      await writeFile(file, compiled);
      modules[name] = require(file);
    }
    return {
      hashes,
      install() {
        const oldProgress = modules.progressOperations as typeof progress,
          oldSockets = modules.progressSockets as typeof sockets;
        return retainedMounts(sandbox => [
          sandbox.stub(progress, 'mountProgressOperationRoutes').callsFake((router, input) => {
            const boundary = beforeAction
              ? (new Proxy(router, {
                  get(target, key, receiver) {
                    const value = Reflect.get(target, key, receiver);
                    if (!['get', 'post', 'put', 'delete'].includes(String(key))) return value;
                    return (...args: unknown[]) => {
                      args.splice(args.length - 1, 0, beforeAction);
                      return Reflect.apply(value, target, args);
                    };
                  },
                }) as Router)
              : router;
            oldProgress.mountProgressOperationRoutes(boundary, input);
          }),
          sandbox.stub(sockets, 'ProgressSockets').callsFake(input => new oldSockets.ProgressSockets(input)),
        ]);
      },
      close: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
