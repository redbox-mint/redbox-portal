import type { Request } from 'express';
import { readRouteForm, storeRouteForm, routeFormAllowed } from '../../RecordRouteForm';
import type { FormDeliveryRequest } from '../../forms/FormDelivery';
import { requestContext } from './policies';

export interface RouteFormPorts {
  providers: Parameters<typeof routeFormAllowed>[4];
  canTransition(step: unknown, context: ReturnType<typeof requestContext>): boolean;
}

type RequestGrants = NonNullable<FormDeliveryRequest['grants']> & {
  readFingerprint(oid: string, fingerprint: string): ReturnType<typeof readRouteForm>;
};

export function requestGrants(req: Request, ports?: RouteFormPorts): RequestGrants | undefined {
  const context = requestContext(req);
  if (!ports || !context.actor || !req.session || !req.sessionID || !req.sessionStore) return undefined;
  const scope = {
    session: req.session,
    sessionID: req.sessionID,
    sessionStore: req.sessionStore,
    user: context.actor,
  };
  return {
    readFingerprint: (oid, fingerprint) => readRouteForm(scope, oid, { fingerprint }),
    read: (oid, formName) => readRouteForm(scope, oid, { formName }),
    store: grant => storeRouteForm(scope, grant),
    allowed: (record, name, target) => routeFormAllowed(
      record, name, step => ports.canTransition(step, context), target, ports.providers,
    ),
  };
}
