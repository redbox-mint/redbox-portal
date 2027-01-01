import type { ControllerInstances } from './registration.js';
import type { FastifyPreparation } from './preparation.js';
import { rawMultipartParserPlugin, stageMultipart, validatedMultipart, finishMultipart } from './rawMultipart.js';
import type { ResolvedHttpRoute, RouteComposition, RouteGuards, RouteBinding } from './routes.js';
import { publishRoutePlugins, type BoundRoutePlugin } from './routePlugins.js';

import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestContext } from '../context.js';
import { nativeJsonOutput } from './jsonOutput.js';
import { httpReplySubmitted } from './errorBoundary.js';
import { validateRouteRequest, resolvedRequestContract } from './validation.js';
import {
  datastreamUploadActorPrelude,
  datastreamUploadPreludeContract,
  prepareDatastreamUpload,
  validateDatastreamUploadBody,
  rejectDatastreamUpload,
  type DatastreamUploadInput,
} from '../actions/datastreamUpload.js';
import type { StreamingMultipart } from '../integrations/multipart.js';

export interface DatastreamUploadBoundaryInput extends DatastreamUploadInput {
  readonly multipart: StreamingMultipart;
}
export function validatedDatastreamUpload(request: FastifyRequest) {
  return validatedMultipart(request);
}
const actionRequest = (request: FastifyRequest) => ({
  params: request.params as Record<string, unknown>,
  query: request.query as Record<string, unknown>,
  headers: request.headers,
  context: () => requestContext(request),
});

/** Both validation stages precede beforeAction. A suspended receive retains
 * staging until dispatch settles, including overridden actions and early hooks.
 * onSend joins cleanup before publishing; action/hook finally handles no-send,
 * throw, hijack and disconnect without abandoning accepted provider work. */
export function createDatastreamUploadBoundary(input: () => DatastreamUploadBoundaryInput) {
  async function finish(request: FastifyRequest, reply: FastifyReply) {
    try {
      await finishMultipart(request);
    } catch (error) {
      // A submitted response's onSend owns its cleanup failure representation.
      if (!httpReplySubmitted(reply))
        rejectDatastreamUpload(input(), actionRequest(request), nativeJsonOutput(reply), error);
    }
  }
  return {
    finish,
    async prelude(request: FastifyRequest, reply: FastifyReply) {
      const ports = input(),
        req = actionRequest(request),
        res = nativeJsonOutput(reply);
      try {
        const identity = datastreamUploadActorPrelude(req, res);
        if (!identity) return;
        const route = resolvedRequestContract(request);
        const validated = await validateRouteRequest(request, reply, datastreamUploadPreludeContract(route));
        if (!validated) return;
        const prepared = await prepareDatastreamUpload(ports, req, res, identity, validated);
        if (!prepared) return;
        await stageMultipart(request, ports.multipart, received => validateDatastreamUploadBody(req, route, received));
      } catch (error) {
        rejectDatastreamUpload(ports, req, res, error);
      }
    },
    async onSend(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
      try {
        await finishMultipart(request);
      } catch (error) {
        const output = nativeJsonOutput(reply, bytes => {
          payload = bytes;
        });
        rejectDatastreamUpload(input(), actionRequest(request), output, error);
      }
      return payload;
    },
  };
}

/** Install one resolved inventory, encapsulating only its selected raw actions.
 * The inventory's synthetic OPTIONS remains a single root registration. */
export function prepareDatastreamUploads(
  app: FastifyPreparation,
  input: {
    readonly plan: RouteComposition;
    readonly routes: readonly ResolvedHttpRoute[];
    readonly controllers: Pick<ControllerInstances, 'action'>;
    readonly guards: RouteGuards;
    readonly routePlugins?: ReadonlyMap<ResolvedHttpRoute, BoundRoutePlugin>;
  }
): void | Promise<void> {
  const routes = new Set(input.routes);
  if ([...routes].some(route => !input.plan.routes.includes(route) || route.effectivePolicies.includes(false)))
    throw new TypeError('Raw parser scopes require active routes from the final resolved plan.');
  const raw = (binding: RouteBinding) => binding.kind !== 'automatic-options' && routes.has(binding.route);
  const registerRaw = () => {
    if (!routes.size) return;
    app.register(async scope => {
      scope.register(rawMultipartParserPlugin, { bindings: input.plan.bindings.filter(raw) });
      input.plan.install(scope, input.controllers, input.guards, raw);
    });
  };
  if (input.routePlugins?.size) {
    const registrations: Parameters<typeof publishRoutePlugins>[1][number][] = [];
    input.plan.install(
      app,
      input.controllers,
      input.guards,
      binding => !raw(binding),
      (binding, options) => {
        registrations.push({ binding, options });
      }
    );
    return publishRoutePlugins(app, registrations, input.routePlugins).then(registerRaw);
  }
  registerRaw();
  input.plan.install(app, input.controllers, input.guards, binding => !raw(binding));
}
