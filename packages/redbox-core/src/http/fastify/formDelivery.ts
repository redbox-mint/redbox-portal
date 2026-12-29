import type { FastifyRequest, FastifyReply } from 'fastify';
import type { SessionData } from 'express-session';
import { formRowSigner } from '../../utilities/FormSaveMetadata';
import { readRouteForm, storeRouteForm, routeFormAllowed } from '../../RecordRouteForm';
import { hasActiveHttpRequest } from '../../middleware/requestLifetime';
import type { PersistenceOwner } from '../../persistence/owner';
import { mongoSessionDatabase } from '../../persistence/runtime';
import { getForm, type FormDeliveryInput } from '../actions/formDelivery';
import { requestContext, type AuthenticatedActor } from '../context';
import { requestString } from '../requestValues';
import { referenceRead } from './referenceReads';
import type { FastifyPreparation } from './preparation';
import { nativeSessionNamespace, type NativeSessionConfiguration } from './session';

declare module 'fastify' {
  interface Session {
    formRowProofKey?: string;
  }
}

type Scope = Parameters<typeof readRouteForm>[0];
interface GrantDocument {
  _id: string;
  expires: Date;
  entry: SessionData;
}

// Auxiliary grants have their own keys and expiry. They cannot be loaded as
// login sessions (no session version or generation), or overwrite one.
function grantStore(owner: PersistenceOwner, config: NativeSessionConfiguration): Scope['sessionStore'] {
  const collection = async () => {
    if (!hasActiveHttpRequest(owner)) throw new Error('Inactive form grant request');
    const db = await mongoSessionDatabase(owner, { ...config });
    return db.collection<GrantDocument>(config.collection ?? 'sessions');
  };
  return {
    get(key, done) {
      const _id = nativeSessionNamespace + key;
      void collection().then(rows => rows.findOne({ _id, expires: { $gt: new Date() } }))
        .then(row => done(null, row?.entry), error => done(error));
    },
    set(key, entry, done) {
      const _id = nativeSessionNamespace + key;
      const expires = new Date(entry.recordRouteFormExpires ?? 0);
      void collection().then(rows => rows.replaceOne({ _id }, { expires, entry }, { upsert: true }))
        .then(() => done?.(), error => done?.(error));
    },
  };
}

interface Browser {
  readonly id: string;
  readonly username: string;
  readonly sessionId: string;
  readonly brand: string;
  readonly portal: string;
  readonly store: Scope['sessionStore'];
}
const browsers = new WeakMap<FastifyRequest, Browser>();
const lifetimes = new WeakMap<FastifyRequest, AbortController>();

/** Register after native authentication, before route policies can alter session scope. */
export function prepareFormDelivery(
  app: FastifyPreparation, owner: PersistenceOwner, config: NativeSessionConfiguration,
  sessionActor: (request: FastifyRequest) => AuthenticatedActor | undefined
): void {
  const store = grantStore(owner, config);
  app.addHook('preValidation', async request => {
    const actor = sessionActor(request);
    const session = request.session;
    if (!actor?.id || !actor.username || !session?.sessionId || request.headers.authorization !== undefined ||
        session.get('authenticationVersion') !== 6 || session.get('passport')?.user !== actor.id) return;
    const brand = session.get('branding');
    const portal = session.get('portal');
    const params = request.params;
    if (brand && portal && params && typeof params === 'object' &&
        Reflect.get(params, 'branding') === brand && Reflect.get(params, 'portal') === portal) browsers.set(request, {
      id: actor.id, username: actor.username, sessionId: session.sessionId, brand, portal, store,
    });
  });
  app.addHook('onRequestAbort', async request => { lifetimes.get(request)?.abort(); });
  app.addHook('onTimeout', async request => { lifetimes.get(request)?.abort(); });
}

function browserScope(request: FastifyRequest): Scope | undefined {
  const saved = browsers.get(request);
  const { actor, brand, portal } = requestContext(request);
  const session = request.session;
  const params = request.params;
  if (!saved || !actor || !params || typeof params !== 'object' ||
      saved.brand !== brand.name || saved.portal !== portal ||
      Reflect.get(params, 'branding') !== saved.brand || Reflect.get(params, 'portal') !== saved.portal ||
      saved.id !== actor.id || saved.username !== actor.username || request.headers.authorization !== undefined ||
      session?.sessionId !== saved.sessionId || session.get('authenticationVersion') !== 6 ||
      session.get('passport')?.user !== saved.id || session.get('branding') !== saved.brand ||
      session.get('portal') !== saved.portal) return undefined;
  const expiry = session.cookie.expires;
  const maxAge = expiry ? new Date(expiry).getTime() - Date.now() : session.cookie.maxAge;
  if (maxAge != null && (!Number.isFinite(maxAge) || maxAge <= 0)) return undefined;
  return {
    sessionID: saved.sessionId, sessionStore: saved.store, user: actor,
    session: { cookie: { maxAge: maxAge ?? 86_400_000 } },
  };
}

export function nativeFormGrants(request: FastifyRequest, ports?: FormDeliveryInput['routeForms']) {
  if (!ports || !browserScope(request)) return undefined;
  const scope = () => {
    const current = browserScope(request);
    if (!current) throw new Error('Invalid form grant scope');
    return current;
  };
  return {
    readFingerprint: (oid: string, fingerprint: string) => readRouteForm(scope(), oid, { fingerprint }),
    read: (oid: string, formName: string) => readRouteForm(scope(), oid, { formName }),
    store: (grant: Parameters<typeof storeRouteForm>[1]) => storeRouteForm(scope(), grant),
    allowed: (record: Parameters<typeof routeFormAllowed>[0], name: string, target?: string) =>
      routeFormAllowed(record, name, step => ports.canTransition(step, requestContext(request)), target, ports.providers),
  };
}

export async function nativeFormRead(input: FormDeliveryInput, request: FastifyRequest, reply: FastifyReply) {
  if (request.raw.aborted || reply.raw.destroyed || reply.raw.writableEnded) return;
  const lifetime = new AbortController();
  lifetimes.set(request, lifetime);
  const browser = () => !!browserScope(request);
  const access = input.formAccess;
  try {
    return await referenceRead(request, reply, facts => getForm(input, facts, {
      grants: nativeFormGrants(request, input.routeForms),
      language: requestString(Reflect.get(request.session ?? {}, 'langCode')),
      generation: access?.generation && (() => access.generation?.(facts.context, lifetime.signal, browser)),
      sign: oid => formRowSigner({ session: request.session }, oid),
      figshare: async (_user, roles) => !!access && access.figshare(facts.context, browser(), roles),
    }), undefined, lifetime.signal);
  } finally {
    lifetimes.delete(request);
  }
}
