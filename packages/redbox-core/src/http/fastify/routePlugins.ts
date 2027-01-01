import type { RouteOptions } from 'fastify';
import type { ApiRouteDefinition } from '../../api-routes/types.js';
import type { ControllerAction, ControllerRegistration } from '../contracts.js';
import { defineController } from '../controllers.js';
import type { NativePreHandler, NativePreHandlers } from './policies.js';
import { awaitRoutePlugin, type FastifyPreparation } from './preparation.js';
import type { ResolvedHttpRoute, RouteBinding } from './routes.js';

interface RoutePluginRoute<Input> {
  readonly api: ApiRouteDefinition;
  handler(input: Input): ControllerAction;
}

export interface BoundRoutePlugin {
  readonly controller: ControllerRegistration;
  readonly handlers: ReadonlyMap<ApiRouteDefinition, ControllerAction>;
  readonly preHandlers: readonly NativePreHandler[] | undefined;
  register(app: FastifyPreparation, routes: readonly RouteOptions[]): Promise<void>;
}

/** The executable API source supplies Zod validation and OpenAPI metadata. Let
 * the portal plan resolve the native paths, methods and host hook sequence. */
export function defineRoutePlugin<Input>(definition: {
  readonly routes: readonly [RoutePluginRoute<Input>, ...RoutePluginRoute<Input>[]];
  preHandler(guards: NativePreHandlers): readonly NativePreHandler[];
}) {
  const { routes } = definition;
  const name = routes[0].api.controller;
  if (routes.some(route => route.api.controller !== name))
    throw new TypeError('Route plugin APIs must share a controller target for API2 compatibility.');
  // Older API2 registrations still address these exact controller/action targets.
  const controller = defineController({
    name,
    actions: routes.map(route => route.api.action),
    create: (input: Input) => Object.fromEntries(routes.map(route => [route.api.action, route.handler(input)])),
  });
  return {
    controller,
    bind(input: Input, guards: NativePreHandlers | undefined): BoundRoutePlugin {
      return {
        controller,
        handlers: new Map(routes.map(route => [route.api, route.handler(input)])),
        preHandlers: guards && definition.preHandler(guards),
        async register(app, options) {
          app.register(async scope => {
            for (const route of options) scope.route(route);
          });
          await awaitRoutePlugin(app);
        },
      };
    },
  };
}

/** Preserve native registration order as well as the offline plan. HEAD-first
 * installation can split a family's bindings into multiple consecutive runs. */
export async function publishRoutePlugins(
  app: FastifyPreparation,
  routes: readonly { binding: RouteBinding; options: RouteOptions }[],
  plugins: ReadonlyMap<ResolvedHttpRoute, BoundRoutePlugin>
): Promise<void> {
  for (let index = 0; index < routes.length;) {
    const plugin = plugins.get(routes[index].binding.route);
    if (!plugin) {
      app.route(routes[index++].options);
      continue;
    }
    const scoped: RouteOptions[] = [];
    while (index < routes.length && plugins.get(routes[index].binding.route) === plugin) {
      const { binding, options } = routes[index++];
      const { api } = binding.route.declaration;
      const handler =
        api && (binding.kind === 'action' || binding.kind === 'implicit-head') ? plugin.handlers.get(api) : undefined;
      scoped.push(handler ? { ...options, handler } : options);
    }
    await plugin.register(app, scoped);
  }
}
