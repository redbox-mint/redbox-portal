import type { FastifyRequest } from 'fastify';
import type { RouteFormSession } from '../../forms/FormDelivery.js';
import { routeFormStore, sessionFormRowKey } from './session.js';

/** Keep session-backed grants separate from all client-supplied form parameters. */
export function routeFormSession(request: FastifyRequest): RouteFormSession | undefined {
  const sessionId = request.session?.sessionId;
  const store = sessionId && routeFormStore(request);
  return store ? { sessionId, store, rowKey: () => sessionFormRowKey(request) } : undefined;
}
