import type { Request, Response } from 'express';
import type { AuthenticatedActor } from './identity';
import { sendApiErrors } from './responses';
import { administratorRefusal } from '../actors';

export function requireAdministrator(
  req: Request,
  res: Response,
  actor: AuthenticatedActor | undefined,
  brandId: string
): actor is AuthenticatedActor {
  const refusal = administratorRefusal(actor, brandId);
  if (refusal) {
    sendApiErrors(req, res, refusal.status, [{ detail: refusal.detail }]);
    return false;
  }
  return true;
}

export { userFromActor } from '../actors';

export function browserSession(req: Request, actor: AuthenticatedActor): boolean {
  const passport = req.session && Reflect.get(req.session, 'passport');
  return req.headers.authorization === undefined && req.isAuthenticated?.() === true &&
    !!actor.id && !!actor.username && !!req.user && Reflect.get(req.user, 'id') === actor.id &&
    Reflect.get(req.user, 'username') === actor.username && !!passport && typeof passport === 'object' &&
    Reflect.get(passport, 'user') === actor.id && Reflect.get(req.session, 'authenticationVersion') === 6;
}

export function requireBrowserAdministrator(
  req: Request,
  res: Response,
  actor: AuthenticatedActor | undefined,
  brandId: string
): actor is AuthenticatedActor {
  if (!requireAdministrator(req, res, actor, brandId)) return false;
  if (browserSession(req, actor)) return true;
  sendApiErrors(req, res, 403, [{ detail: 'Access Denied' }]);
  return false;
}
