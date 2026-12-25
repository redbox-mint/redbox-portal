import { integrationModule } from './integrationModule';
import type { Server } from 'node:http';
import type { RequestHandler, Router } from 'express';
import type { ApplicationModule, ApplicationInitialization } from '../application';
import type { PersistenceOwner } from '../persistence/owner';
import type { ExtensionFactory, ExtensionHostIntegration, ExtensionWork } from './contract';
import { ExtensionError } from './loading';
import type { ResolvedExtensions, ResolvedRegistration } from './resolution';

/** Compose the selected factory with its concrete, factory-specific input. */
export function bindExtensionFactory<Input, Output>(
  factory: ExtensionFactory<Input, Output>,
  input: Input
): () => Output {
  return () => factory.create(input);
}

export function bindExtensionWork<Input>(
  work: { run(input: Input): Promise<void> },
  input: Input
): () => Promise<void> {
  return () => work.run(input);
}

export interface ExtensionBindings {
  work?(registration: ResolvedRegistration<ExtensionWork>): () => Promise<void>;
  module(registration: ResolvedRegistration<ExtensionFactory>): () => ApplicationModule;
  handler?(registration: ResolvedRegistration<ExtensionFactory<never, RequestHandler>>): () => RequestHandler;
  integration?(
    registration: ResolvedRegistration<ExtensionFactory<never, ExtensionHostIntegration>>
  ): () => ExtensionHostIntegration;
  /** Host policy execution is mandatory for protected routes, never inferred from docs. */
  policies?(names: readonly string[]): RequestHandler;
}

function callable<T>(value: T, name: string): T {
  if (typeof value !== 'function') throw new ExtensionError('host', 'expected a function for ' + name);
  return value;
}

function checkedModule<T extends ApplicationModule>(instance: T, name: string): T {
  callable(instance?.initialize, name);
  callable(instance?.close, name);
  return instance;
}

/** Per-application wiring. Binding is offline; only selected factories ever run. */
export function composeExtensionApplication(
  owner: PersistenceOwner,
  resolved: ResolvedExtensions,
  bindings: ExtensionBindings,
  initialization: Omit<ApplicationInitialization, 'migrations' | 'extensionBootstrap'> & {
    readonly appVersion?: string;
  } = {}
) {
  if (resolved.modules.length && typeof bindings.module !== 'function')
    throw new ExtensionError('application', 'bind module factories');
  if (resolved.handlers.length && typeof bindings.handler !== 'function')
    throw new ExtensionError('host', 'bind HTTP handler factories');
  if (resolved.integrations.length && typeof bindings.integration !== 'function')
    throw new ExtensionError('host', 'bind server integration factories');
  if (resolved.routes.some(item => item.declaration.access !== 'public') && typeof bindings.policies !== 'function')
    throw new ExtensionError('host', 'bind route policy execution');
  if ((resolved.migrations.length || resolved.bootstrap.length) && typeof bindings.work !== 'function')
    throw new ExtensionError('application', 'bind migration and bootstrap operations before acquisition');
  const migrations = resolved.migrations.map(registration => ({
    name: registration.declaration.name,
    source: registration.provider,
    up: callable(bindings.work!(registration), registration.declaration.name),
  }));
  const work = resolved.bootstrap.map(registration => ({
    name: registration.declaration.name,
    requires: registration.declaration.requires,
    run: callable(bindings.work!(registration), registration.declaration.name),
    provider: registration.provider,
  }));
  const integrations = new Map<string, ExtensionHostIntegration>();
  const handlers = resolved.handlers.map(registration => ({
    name: registration.declaration.name,
    create: callable(bindings.handler!(registration), registration.declaration.name),
  }));
  const factories = resolved.modules.map(registration => {
    const name = registration.declaration.name;
    const create = callable(bindings.module(registration), name);
    return { name, create: () => checkedModule(create(), name) };
  });
  for (const registration of resolved.integrations) {
    const create = callable(bindings.integration!(registration), registration.declaration.name);
    const name = registration.declaration.name;
    factories.push(
      integrationModule(
        name,
        () => {
          const instance = checkedModule(create(), name);
          callable(instance.prepare, name);
          return instance;
        },
        integrations
      )
    );
  }
  // Offline extension discovery must not load the application or persistence graph.
  const { ApplicationRuntime }: typeof import('../application/Application') =
    module.require('../application/Application');
  const application = new ApplicationRuntime(owner, factories, {
    ...initialization,
    migrations: async () => {
      if (!migrations.length) return;
      const {
        initializeOwnedMigrationPersistence,
        getMigrationLedgerRepository,
      }: typeof import('../persistence/migration/runtime') = module.require('../persistence/migration/runtime');
      const { runApplicationMigrations }: typeof import('../application/migrations') =
        module.require('../application/migrations');
      await initializeOwnedMigrationPersistence(owner);
      await runApplicationMigrations(migrations, {
        ledger: getMigrationLedgerRepository(owner),
        appVersion: initialization.appVersion,
        context: {},
        log: { debug() {}, info() {}, warn: message => owner.log.warn(String(message)), error() {} },
      });
    },
    coreBootstrap: [...(initialization.coreBootstrap ?? []), ...work.filter(item => item.provider === 'core')],
    extensionBootstrap: work.filter(item => item.provider !== 'core'),
  });
  let preparing: Promise<void> | undefined;
  return {
    application,
    /** Supply directly to ExpressHost.prepare; its existing gate owns admission. */
    prepare(router: Router, server: Server): Promise<void> {
      if (application.status().state !== 'initialized')
        return Promise.reject(new ExtensionError('host', 'initialize application before HTTP preparation'));
      return (preparing ??= Promise.resolve()
        .then(async () => {
          const { httpAction }: typeof import('../http/express/action') = module.require('../http/express/action');
          const tracked = (handler: RequestHandler, name: string) => {
            callable(handler, name);
            return httpAction(async (req, res, next) => {
              await handler(req, res, next);
            });
          };
          const instances = new Map(handlers.map(item => [item.name, tracked(item.create(), item.name)]));
          // Resolve every gate before modifying the router, including public siblings of protected routes.
          const routes = resolved.routes.map(({ declaration: route }) => ({
            route,
            policies: route.access === 'public' ? [] : [tracked(bindings.policies!(route.access), route.name)],
          }));
          for (const instance of integrations.values()) await instance.prepare(server);
          for (const stage of ['beforeRoutes', 'afterRoutes'] as const) {
            if (stage === 'afterRoutes') {
              for (const { route, policies } of routes)
                router[route.method](route.path, ...policies, instances.get(route.handler)!);
            }
            for (const { declaration: middleware } of resolved.middleware)
              if (middleware.stage === stage) router.use(instances.get(middleware.handler)!);
          }
        })
        .catch(error => {
          application.quiesce();
          throw error;
        }));
    },
  };
}
