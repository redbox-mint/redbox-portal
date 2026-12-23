import type { Request, RequestHandler } from 'express';
import { Passport } from 'passport';
import { Strategy as BearerStrategy } from 'passport-http-bearer';
import { Strategy as LocalStrategy } from 'passport-local';
import type { AuthenticatedActor, HttpIdentity } from './identity';
import { trackHttpRequestWork } from '../../middleware/requestLifetime';

function trackedSession(middleware: RequestHandler): RequestHandler {
  return (req, res, next) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    trackHttpRequestWork(req, promise);
    try {
      middleware(req, res, error => {
        try {
          next(error);
        } finally {
          resolve();
        }
      });
    } catch (error) {
      try {
        next(error);
      } finally {
        resolve();
      }
    }
  };
}

function actor(value: unknown): value is AuthenticatedActor {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof Reflect.get(value, 'id') === 'string' &&
    typeof Reflect.get(value, 'username') === 'string' &&
    Array.isArray(Reflect.get(value, 'roles'))
  );
}

// A later attempt supersedes both a prior success and any still-running callback.
type BearerAttempt = { verified?: Pick<AuthenticatedActor, 'id' | 'username'> };
const bearerAttempts = new WeakMap<Request, BearerAttempt>();

export function hasVerifiedBearer(req: Request, id: unknown, username: unknown): boolean {
  const verified = bearerAttempts.get(req)?.verified;
  return verified !== undefined && verified.id === id && verified.username === username;
}

/** Fresh Passport instance; only this application's serializers/strategies are installed. */
export function createHttpAuthentication(identity: HttpIdentity): {
  passport: InstanceType<typeof Passport>;
  initialize: RequestHandler;
  session: RequestHandler;
  local: RequestHandler;
  authenticate(req: Request): Promise<AuthenticatedActor | false>;
} {
  const passport = new Passport();
  passport.serializeUser((user, done) => {
    if (!actor(user)) {
      done(new Error('Invalid authenticated actor.'));
      return;
    }
    done(null, user.id);
  });
  passport.deserializeUser((id: string, done) => {
    void identity.session(id).then(user => done(null, user), done);
  });
  passport.use(
    'bearer',
    new BearerStrategy((token, done) => {
      void identity.bearer(token).then(user => done(null, user), done);
    })
  );
  passport.use(
    'local',
    new LocalStrategy((username, password, done) => {
      void identity.local(username, password).then(user => done(null, user), done);
    })
  );
  return {
    passport,
    initialize: passport.initialize() as RequestHandler,
    session: trackedSession(passport.session() as RequestHandler),
    /** For the explicit browser login adapter and its CSRF/session boundary. */
    local: ((req, res, next) => {
      const work = new Promise<void>((resolve, reject) => {
        const middleware: RequestHandler = passport.authenticate('local', (error: unknown, user: unknown) => {
          if (error) {
            reject(error);
            return;
          }
          if (!actor(user)) {
            res.status(401).json({ message: 'Authentication required', details: '' });
            resolve();
            return;
          }
          req.logIn(user, loginError => {
            if (loginError) reject(loginError);
            else {
              Reflect.set(req.session, 'authenticationVersion', 6);
              try {
                next();
                resolve();
              } catch (error) {
                reject(error);
              }
            }
          });
        });
        middleware(req, res, reject);
      });
      trackHttpRequestWork(req, work);
      void work.catch(error => next(error || new Error('Rejected promise')));
    }) satisfies RequestHandler,
    authenticate(req: Request): Promise<AuthenticatedActor | false> {
      bearerAttempts.delete(req);
      // An explicit invalid bearer credential must not recover through a session.
      if (req.headers.authorization === undefined && req.isAuthenticated() && actor(req.user))
        return Promise.resolve(req.user);
      return new Promise((resolve, reject) => {
        const attempt: BearerAttempt = {};
        const header = req.headers.authorization;
        if (typeof header === 'string' && /^Bearer +[A-Za-z0-9._~+/-]+=*$/i.test(header)) {
          bearerAttempts.set(req, attempt);
        }
        const middleware: RequestHandler = passport.authenticate(
          'bearer',
          { session: false },
          (error: unknown, user: unknown) => {
            if (error) return reject(error);
            if (!actor(user)) return resolve(false);
            if (bearerAttempts.get(req) === attempt && user.id.trim() && user.username.trim()) {
              attempt.verified = { id: user.id, username: user.username };
            }
            resolve(user);
          }
        );
        // Bearer authentication with a callback never writes a response or session.
        middleware(req, req.res!, reject);
      });
    },
  };
}
