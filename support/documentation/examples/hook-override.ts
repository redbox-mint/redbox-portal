import type { ExtensionBindings, ExtensionFactory, RedboxExtension, RequestHandler } from '../../../packages/redbox-core/src/extensions';

// The application supplies the health check. Registration itself acquires no resources.
interface HealthInput {
  ready(): boolean;
}

const health: ExtensionFactory<HealthInput, RequestHandler> = {
  name: 'extensionHealth',
  create: input => (_request, response) => {
    const ready = input.ready();
    response.status(ready ? 200 : 503).json({ data: { ready } });
  },
};

export function registerRedboxExtension(): RedboxExtension {
  return {
    apiVersion: 1,
    handlers: [health],
    routes: [{
      name: 'extensionHealth',
      method: 'get',
      path: '/example/health',
      handler: health.name,
      access: 'public',
    }],
  };
}

// Register this second declaration only in a higher-precedence provider.
// The original route and access policy stay in place.
export function healthOverride(): RedboxExtension {
  const replacement: ExtensionFactory<HealthInput, RequestHandler> = {
    ...health,
    replaces: true,
    create: input => {
      const handle = health.create(input);
      return (request, response, next) => {
        response.set('Cache-Control', 'no-store');
        return handle(request, response, next);
      };
    },
  };
  return { apiVersion: 1, handlers: [replacement] };
}

// Pass the result as bindings.handler for the two example providers.
export function bindHealth(input: HealthInput): NonNullable<ExtensionBindings['handler']> {
  return ({ declaration }: { declaration: ExtensionFactory<never, RequestHandler> }) => {
    if (declaration.name !== health.name) throw new Error('Unknown example handler');
    const factory = declaration as ExtensionFactory<HealthInput, RequestHandler>;
    return () => factory.create(input);
  };
}
