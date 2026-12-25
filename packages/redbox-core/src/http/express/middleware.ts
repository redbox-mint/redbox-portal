import { PARTY_CSV_MAX_BYTES } from '../../records/PartyImport';
import express, { type ErrorRequestHandler, type RequestHandler, type Request, type Router } from 'express';
import type session from 'express-session';
import { isObservable, lastValueFrom, single, type Observable } from 'rxjs';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { PersistenceOwner } from '../../persistence/owner';
import { prepareSessionIndexes } from '../../persistence/sessions/indexes';
import { composeHttpSession } from './session';
import { createHttpAuthentication } from './authentication';
import type { HttpIdentity } from './identity';
import { sendApiErrors } from './responses';
import { httpAction } from './action';
import {
  RequestChronicleHelper,
  defaultRequestChronicleSettings,
  type RequestChronicleSettings,
} from '../../utilities/RequestChronicle';
import { runWithRequestChronicle } from '../../utilities/RequestChronicleContext';

/** Ordinary endpoints require one emission and completion, including asynchronous error delivery. */
export async function singleHttpResult<T>(result: Observable<T> | Promise<T> | T): Promise<T> {
  return isObservable(result) ? lastValueFrom(result.pipe(single())) : result;
}

export { httpAction };

export interface HttpMiddlewareInput {
  readonly owner: PersistenceOwner;
  readonly identity: HttpIdentity;
  /** Session is loaded but Passport has not deserialized the account yet. */
  readonly beforePassportSession?: RequestHandler;
  configureAuthentication?(passport: ReturnType<typeof createHttpAuthentication>['passport']): Promise<void>;
  readonly session: session.SessionOptions & { [key: string]: unknown };
  readonly log: ILogger;
  readonly logSettings?: Partial<RequestChronicleSettings> | (() => Partial<RequestChronicleSettings> | undefined);
  /** Explicit raw/upload mounts excluded from these parsers; pilot mounts none. */
  privateRequest?(req: Request): boolean;
  /** Omit the request chronicle without bypassing parsing or session middleware. */
  redactRequest?(req: Request): boolean;
  readonly parserExclusions?: readonly string[];
}

/** Observability failures must not alter request dispatch or escape response events. */
export function httpRequestChronicle(log: ILogger, settings?: HttpMiddlewareInput['logSettings']): RequestHandler {
  const warn = (message: string) => {
    try {
      log.warn(message);
    } catch {
      /* A failed log transport cannot break HTTP. */
    }
  };
  return (req, res, next) => {
    let chronicle: RequestChronicleHelper | undefined;
    try {
      chronicle = RequestChronicleHelper.fromReq(log, req, {
        settings: (typeof settings === 'function' ? settings() : settings) ?? defaultRequestChronicleSettings,
      });
      chronicle.start();
      chronicle.updateReq(req);
      const helper = chronicle;
      const finish = () => {
        try {
          if (helper.finish(res)) helper.log(log);
        } catch {
          warn('Request chronicle: could not complete the request chronicle.');
        }
      };
      res.once('finish', finish);
      res.once('close', finish);
    } catch {
      chronicle = undefined;
      warn('Request chronicle: could not start the request chronicle.');
    }
    // Keep downstream dispatch outside the observation catch; never invoke it twice.
    if (chronicle) runWithRequestChronicle(chronicle, next);
    else next();
  };
}

class HttpBodyParserError extends Error {
  constructor(
    readonly status: number,
    readonly type?: string
  ) {
    super('Invalid request');
  }
}

/** Parser errors cross the extension boundary without raw body fragments or nested causes. */
export function httpBodyParser(parserExclusions?: readonly string[], extended = true, portalImports = false): RequestHandler {
  // Each ASCII byte can occupy six JSON bytes as a Unicode escape.
  const importJson = express.json({ limit: 6 * PARTY_CSV_MAX_BYTES + 4096 });
  const parsers = [express.json({ limit: '1mb' }), express.urlencoded({ extended, limit: '1mb' })];
  const exclusions = parserExclusions?.map(path => path.toLowerCase());
  return (req, res, next) => {
    const requestPath = req.path.toLowerCase();
    if (exclusions?.some(path => requestPath === path || requestPath.startsWith(path + '/'))) {
      next();
      return;
    }
    const complete = (error?: unknown) => {
      if (!error) {
        next();
        return;
      }
      const type = typeof error === 'object' ? Reflect.get(error, 'type') : undefined;
      const status = typeof error === 'object' ? Reflect.get(error, 'status') : undefined;
      next(
        new HttpBodyParserError(
          [400, 413, 415].includes(status) ? status : 500,
          typeof type === 'string' ? type : undefined
        )
      );
    };
    const isImport = portalImports && req.method === 'POST' &&
      /^\/[_a-z0-9-]{1,100}\/[^/]+\/admin\/parties\/import\/(inspect|preview|apply)\/?$/.test(requestPath);
    const json = isImport ? importJson : parsers[0];
    json(req, res, error => (error ? complete(error) : parsers[1](req, res, complete)));
  };
}

export async function prepareHttpMiddleware(router: Router, input: HttpMiddlewareInput) {
  const ordinary = (handler: RequestHandler): RequestHandler => (req, res, next) =>
    input.privateRequest?.(req) ? next() : handler(req, res, next);
  const chronicle = ordinary(httpRequestChronicle(input.log, input.logSettings));
  router.use((req, res, next) => input.redactRequest?.(req) ? next() : chronicle(req, res, next));
  router.use(ordinary(httpBodyParser(input.parserExclusions, true, true)));
  if (input.session.adapter === 'mongo') {
    const reports = await prepareSessionIndexes(input.owner, input.session, 'inspect');
    if (reports.some(report => report.index !== 'ready'))
      throw new Error('Session indexes are not ready. Run explicit persistence:indexes maintenance.');
  }
  const { collection, ...configuration } = input.session;
  const owned = composeHttpSession(
    {
      ...configuration,
      ...(collection ? { collectionName: collection } : {}),
      // Native TTL DDL is maintenance, not a connect-mongo startup side effect.
      ...(input.session.adapter === 'mongo' ? { autoRemove: 'disabled' } : {}),
    },
    input.owner,
    true
  );
  await owned.ready;
  const authentication = createHttpAuthentication(input.identity);
  await input.configureAuthentication?.(authentication.passport);
  router.use(
    owned.middleware,
    httpAction(async (req, _res, next) => {
      // Even a valid old cookie must not deserialize a v5 session through v6 serializers.
      if (
        (Reflect.get(req.session, 'passport') || Reflect.get(req.session, 'user')) &&
        Reflect.get(req.session, 'authenticationVersion') !== 6
      )
        await new Promise<void>((resolve, reject) =>
          req.session.regenerate(error => (error ? reject(error) : resolve()))
        );
      next();
    }),
    authentication.initialize,
    ...(input.beforePassportSession ? [input.beforePassportSession] : []),
    authentication.session
  );
  return {
    ...authentication,
    async authenticateCredential(credential: { sessionId?: string; authorization?: string }) {
      if (credential.authorization !== undefined) {
        const match = /^Bearer (.+)$/i.exec(credential.authorization);
        return match ? input.identity.bearer(match[1]!) : false;
      }
      if (!credential.sessionId) return false;
      const saved = await owned.read(credential.sessionId);
      if (!saved || Reflect.get(saved, 'authenticationVersion') !== 6) return false;
      const passport = Reflect.get(saved, 'passport');
      const id = passport && typeof passport === 'object' ? Reflect.get(passport, 'user') : undefined;
      return typeof id === 'string' ? input.identity.session(id) : false;
    },
  };
}

/** Record one safe operation failure without copying provider errors or request payloads. */
export function recordHttpFailure(
  req: Request,
  log: Pick<ILogger, 'error'> | undefined,
  operation: string,
  info: Record<string, unknown> = {}
): void {
  const chronicle = RequestChronicleHelper.existing(req);
  if (chronicle) {
    chronicle.addInfo(info);
    chronicle.addError(new Error(operation));
  } else log?.error(operation);
}

export function httpErrorHandler(log: ILogger): ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    // Never log raw datastore/auth/parser errors or user request bodies.
    const chronicle = RequestChronicleHelper.existing(req);
    chronicle?.addInfo({ httpFailure: 'request-failed' });
    if (chronicle && !chronicle.hasErrors) chronicle.addError(new Error('HTTP request failed'));
    if (res.headersSent || res.writableEnded) {
      res.destroy();
      return;
    }
    const type = error && typeof error === 'object' ? Reflect.get(error, 'type') : undefined;
    const status =
      error instanceof HttpBodyParserError
        ? error.status
        : type === 'entity.too.large' || type === 'parameters.too.many'
          ? 413
          : type === 'entity.parse.failed' || error instanceof URIError
            ? 400
            : 500;
    try {
      sendApiErrors(req, res, status, [{ detail: status === 500 ? 'Internal server error' : 'Invalid request' }]);
    } catch {
      log.warn('HTTP response could not be completed.');
      res.destroy();
    }
  };
}
