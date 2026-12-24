import type { Request } from 'express';
import { readRouteForm, storeRouteForm, routeFormAllowed } from '../../RecordRouteForm';
import type { FormDeliveryRequest } from '../../forms/FormDelivery';
import { requestContext } from './policies';

export interface RouteFormPorts {
  providers: NonNullable<Parameters<typeof routeFormAllowed>[4]>;
  canTransition(step: unknown, context: ReturnType<typeof requestContext>): boolean;
}

export function requestGrants(req: Request, ports?: RouteFormPorts): FormDeliveryRequest['grants'] {
  const context = requestContext(req);
  if (!ports || !context.actor || !req.session || !req.sessionID || !req.sessionStore) return undefined;
  const scope = {
    session: req.session,
    sessionID: req.sessionID,
    sessionStore: req.sessionStore,
    user: context.actor,
  } as unknown as Sails.Req;
  return {
    read: (oid, formName) => readRouteForm(scope, oid, { formName }),
    store: grant => storeRouteForm(scope, grant),
    allowed: (record, name, target) => routeFormAllowed(
      record, name, step => ports.canTransition(step, context), target, ports.providers,
    ),
  };
}
