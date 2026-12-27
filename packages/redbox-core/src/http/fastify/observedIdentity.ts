import type { FastifyRequest } from 'fastify';
import type { NativeAuthentication } from './authentication';
import type { FastifyPreparation } from './preparation';
import { requestContext, type AuthenticatedActor } from '../context';

type Identity = Pick<AuthenticatedActor, 'id' | 'username'>;
type SessionObservation = Identity & { sessionId: string };
type Attempt = { verified?: Identity & { authorization: string } };
const sessions = new WeakMap<FastifyRequest, SessionObservation>();
const attempts = new WeakMap<FastifyRequest, Attempt>();

function valid(actor: AuthenticatedActor | undefined | false): actor is AuthenticatedActor {
  return !!actor && typeof actor.id === 'string' && !!actor.id.trim() &&
    typeof actor.username === 'string' && !!actor.username.trim() && Array.isArray(actor.roles);
}

/** Observe the actor hydrated by the session plugin, before the policy chain. */
export function observeIntegrationSession(request: FastifyRequest, authentication: Pick<NativeAuthentication, 'actor'>) {
  sessions.delete(request);
  const actor = authentication.actor(request);
  const session = request.session;
  if (valid(actor) && session?.sessionId && session.get('authenticationVersion') === 6 &&
      session.get('passport')?.user === actor.id)
    sessions.set(request, { id: actor.id, username: actor.username, sessionId: session.sessionId });
}

export function prepareIntegrationIdentity(app: FastifyPreparation, authentication: NativeAuthentication) {
  app.addHook('preValidation', async request => { observeIntegrationSession(request, authentication); });
}

/** Publish only the latest invocation, including when its predecessor settles last. */
export async function authenticateIntegrationRequest(request: FastifyRequest,
  authentication: Pick<NativeAuthentication, 'authenticate'>) {
  const attempt: Attempt = {};
  attempts.set(request, attempt);
  const authorization = request.headers.authorization;
  const actor = await authentication.authenticate(request);
  if (attempts.get(request) === attempt && typeof authorization === 'string' &&
      /^Bearer +[A-Za-z0-9._~+/-]+=*$/i.test(authorization) &&
      request.headers.authorization === authorization && valid(actor))
    attempt.verified = { id: actor.id, username: actor.username, authorization };
  return actor;
}

function same(actor: Identity, value?: Identity) {
  return !!value && value.id === actor.id && value.username === actor.username;
}
function sessionMatches(request: FastifyRequest, actor: Identity) {
  const saved = sessions.get(request);
  return !!saved && same(actor, saved) && request.session?.sessionId === saved.sessionId &&
    request.session.get('authenticationVersion') === 6 && request.session.get('passport')?.user === actor.id;
}
function bearerMatches(request: FastifyRequest, actor: Identity) {
  const proof = attempts.get(request)?.verified;
  return !!proof && proof.authorization === request.headers.authorization && same(actor, proof);
}
export function verifiedBrowser(request: FastifyRequest, expected?: Identity): boolean {
  const actor = requestContext(request).actor;
  return valid(actor) && (!expected || same(actor, expected)) && request.headers.authorization === undefined &&
    sessionMatches(request, actor);
}
export function verifiedQueryIdentity(request: FastifyRequest, requireHeader = false): boolean {
  const actor = requestContext(request).actor;
  if (!valid(actor)) return false;
  const saved = sessions.get(request);
  const passport = request.session?.get('passport');
  if ((saved && saved.id !== actor.id) || (passport && passport.user !== actor.id)) return false;
  if (requireHeader && request.headers.authorization !== undefined) return bearerMatches(request, actor);
  return sessionMatches(request, actor) || bearerMatches(request, actor);
}
export function verifiedReporter(request: FastifyRequest): boolean {
  if (request.headers.authorization === undefined) return verifiedBrowser(request);
  const actor = requestContext(request).actor;
  const saved = sessions.get(request);
  return valid(actor) && bearerMatches(request, actor) && (!saved || same(actor, saved));
}
