import path from 'node:path';
import { PageArtifacts } from '../../pages/Artifacts';
import { defaultBrandingImage } from './defaultBrandingImage';
import { integrationDeclarations } from '../../http/integrationRoutes';
import { portalIntegrationControllers } from './integrationHttpPlan';
import { mutationDeclarations } from '../../http/mutationRoutes';
import { portalMutationControllers, type MutationJobOwners } from './mutationHttpPlan';
import { deletedRecordSessionListRoute } from '../../api-routes/groups/deleted-records';
import { portalReadControllers, portalReadGuard } from './readHttpPlan';
import { portalIdentityControllers } from './identityHttpPlan';
import { identityAdministrationDeclarations } from '../../http/identityRoutes';
import { BrandingDeliveryCache } from '../../http/brandingDeliveryCache';
import { queryExplorerRoutes, recordGraphqlRoutes, recordQueryReadDeclarations, recordSchemaReadRoutes } from '../../http/readRoutes';
import type { ApiRouteSource } from '../../http/fastify/routes';
import type { PoliciesConfig } from '../../config/policies.config';
import { resolveExtensionsV2, type loadInstalledExtensionProvidersV2 } from '../../extensions/v2';
import { bindControllerFactory, type BoundControllerFactory } from '../../http/controllers';
import { recordController } from '../../http/controllers/webservice/RecordController';
import { coreRouteName, apiRouteRegistrations } from '../../http/fastify/routes';
import { coreRoutePrecedence } from '../../http/fastify/precedence';
import { nativePolicyNames } from '../../http/fastify/policies';
import { PortalRawHttp } from './rawHttp';
import { datastreamController } from '../../http/controllers/webservice/DatastreamController';
import { progressController } from '../../http/controllers/ProgressController';
import { progressSocketGrantRoute } from '../../http/express/progressOperations';
import { addDataStreamsRoute } from '../../api-routes/groups/records';
import { updateMetaRoute } from '../../api-routes/groups/records';
import type { ExtensionFactory } from '../../extensions';
import type { PortalApplicationContext } from './application';
import { portalHttpPlan, portalHttpSettings } from './httpPlan';
import { portalReferenceControllers } from './referenceHttpPlan';
import { coreFallbackReservedPrefixes } from '../../http/fastify/registry';
import { z } from 'zod';
import type {
  ProductionApiRouteOptions,
  ProductionExtensionResolutionOptions,
  ProductionRoutingOptions,
  ProductionNamespaceConfiguration,
} from './compositionInputs';

export interface PortalFastifySelection {
  readonly declarations: readonly ApiRouteSource[];
  /** Select the owned Socket.IO progress channel and its grant endpoint. */
  readonly progress?: boolean;
  readonly actions?: Readonly<Record<string, import('../../http/actions/configuredActions').ConfiguredAction>>;
  readonly policyConfiguration?: PoliciesConfig;
  readonly portals?: readonly string[];
  /** Bind concrete inputs offline; getters borrow initialized domain instances later. */
  bindings?(context: PortalApplicationContext): readonly BoundControllerFactory[];
}
/** One offline selection, shared unchanged with the host and application lifecycle. */
export async function resolvePortalInstallation(
  installed: Awaited<ReturnType<typeof loadInstalledExtensionProvidersV2>>,
  context: PortalApplicationContext & { readonly plans: readonly { readonly declaration: ExtensionFactory }[] },
  input: PortalFastifySelection,
  appPath: string
) {
  if (!Array.isArray(input.declarations) || !input.declarations.length)
    throw new TypeError('Native portal assembly requires an explicit nonempty conversion scope.');
  const plan = portalHttpPlan(context, input);
  const settings = portalHttpSettings(context.config, input);
  const upload = input.declarations.some(
    route => route.controller === addDataStreamsRoute.controller && route.action === addDataStreamsRoute.action
  );
  // Bind the module offline, but select its resources only after route replacement.
  let raw: PortalRawHttp | undefined;
  const rawDeclaration =
    upload || input.progress || context.config.companion.enabled
      ? {
          name: 'portal-raw-http',
          requires: [
            context.data.records.declaration.name,
            context.data.disks.declaration.name,
            context.data.datastream.declaration.name,
            context.data.progress.declaration.name,
            context.data.users.declaration.name,
          ],
          create: () => raw!,
        }
      : undefined;
  const readTargets = new Set(
    input.declarations
      .filter(route =>
        recordQueryReadDeclarations.some(read => read.method === route.method && read.path === route.path)
      )
      .map(route => route.controller)
  );
  const uploadInputs = upload
    ? {
        log: context.log,
        rootContext: context.config.server.rootContext,
        get records() {
          return context.data.records.get();
        },
        get storage() {
          return context.data.storage();
        },
        get recordTypes() {
          return context.data.reference.types.get();
        },
        get workflows() {
          return context.data.reference.workflows.get();
        },
        get schemas() {
          return context.data.reference.schema.get();
        },
        get datastream() {
          return context.data.datastream.get();
        },
        get multipart() {
          return raw!.multipart;
        },
      }
    : undefined;
  const identityTargets = new Set(
    input.declarations
      .filter(route =>
        identityAdministrationDeclarations.some(
          identity => identity.method === route.method && identity.path === route.path
        )
      )
      .map(route => route.controller)
  );
  const mutationTargets = new Set(
    input.declarations
      .filter(
        route =>
          mutationDeclarations.some(write => write.method === route.method && write.path === route.path) &&
          !(route.controller === updateMetaRoute.controller && route.action === updateMetaRoute.action)
      )
      .map(route => route.controller)
  );
  const integrationTargets = new Set(
    input.declarations
      .filter(route => integrationDeclarations.some(item => item.method === route.method && item.path === route.path))
      .map(route => route.controller)
  );
  // Selection precedes application initialization. Borrow its owned launch service only at request time.
  type Launch = ReturnType<typeof import('./generationLaunch').portalGenerationLaunch>;
  let launch: Launch | undefined;
  let exportService: MutationJobOwners['exports'] | undefined;
  let lifetime: MutationJobOwners['lifetime'] | undefined;
  const jobs: MutationJobOwners = {
    get exports() {
      if (!exportService) throw new Error('Background exports have not been bound');
      return exportService;
    },
    get generation() {
      if (!launch) throw new Error('Generation launch has not been bound');
      return launch;
    },
    get lifetime() {
      if (!lifetime) throw new Error('Generation lifetime has not been bound');
      return lifetime;
    },
  };
  const formContext = {
    ...context,
    get generationLaunch() { return launch; },
  };
  // The browser administration factories extend the FM-026 factories, including their FM-023 reads.
  const mutations = portalMutationControllers(formContext,
    new Set([...mutationTargets].filter(name => !identityTargets.has(name))), input.actions ?? {}, jobs, uploadInputs);
  type GenerationAdmin = Required<import('../../http/actions/generationModels').GenerationAdminInput>;
  type SessionActor = import('../../http/fastify/adminPolicies').NativeAdminInput['sessionActor'];
  let sessionActor: SessionActor | undefined;
  let generationAdmin: GenerationAdmin | undefined;
  const services = () => {
    if (!generationAdmin) throw new Error('Generation administration owners have not been bound');
    return generationAdmin;
  };
  const assetCache = new BrandingDeliveryCache();
  const identities = portalIdentityControllers(
    context,
    new Set([...identityTargets].filter(name => !integrationTargets.has(name))),
    assetCache,
    {
      get models() { return services().models; },
      get profiles() { return services().profiles; },
    },
    request => sessionActor?.(request)
  );
  const integrations = portalIntegrationControllers(context, integrationTargets, assetCache, (kind): ReturnType<typeof defaultBrandingImage> => {
    const artifacts = new PageArtifacts(
      [path.resolve(appPath, 'views')],
      [path.resolve(appPath, '.tmp/public'), ...resolved.assets, path.resolve(appPath, 'assets')]
    );
    return defaultBrandingImage(artifacts, context.config.static_assets, context.data.reference.logos.get(), kind);
  });
  const reads = portalReadControllers(
    formContext,
    new Set(
      [...readTargets].filter(
        name => !identityTargets.has(name) && !mutationTargets.has(name) && !integrationTargets.has(name)
      )
    ),
    uploadInputs
  );
  const reference = portalReferenceControllers(
    formContext,
    new Set(
      input.declarations
        .map(route => route.controller)
        .filter(name => !readTargets.has(name) && !identityTargets.has(name) && !mutationTargets.has(name) && !integrationTargets.has(name))
    )
  );
  const recordFactory = upload ? datastreamController : recordController;
  const metadataOnly =
    input.declarations.some(route => route.controller === recordController.name) &&
    !readTargets.has(recordController.name) &&
    !mutationTargets.has(recordController.name);
  const coreRoutes = apiRouteRegistrations({
    declarations: [...input.declarations, ...(input.progress ? [{ ...progressSocketGrantRoute, responses: {} }] : [])],
    configuration: plan.policyConfiguration,
    provider: '@researchdatabox/redbox-core',
  } satisfies ProductionApiRouteOptions);
  const bindings = Object.freeze([
    ...(metadataOnly
      ? [
          upload
            ? bindControllerFactory(datastreamController, uploadInputs!)
            : bindControllerFactory(recordController, plan.metadata),
        ]
      : []),
    ...(input.progress
      ? [
          bindControllerFactory(progressController, {
            get sockets() {
              return raw!.sockets;
            },
            log: context.log,
          }),
        ]
      : []),
    ...reference.bindings,
    ...reads.bindings,
    ...identities.bindings,
    ...mutations.bindings,
    ...integrations.bindings,
    ...(input.bindings?.(context) ?? []),
  ]);
  const selected = new Set(coreRoutes.map(route => route.declaration.name));
  const routing = Object.freeze({
    rootContext: context.config.server.rootContext,
    policyNames: nativePolicyNames,
    legacyOrder: true,
    precedence: Object.freeze(
      coreRoutePrecedence.filter(entry => selected.has(entry.winner) && selected.has(entry.over))
    ),
  } satisfies ProductionRoutingOptions);
  // Reserve configured integration namespaces even while their transports are
  // outside this conversion scope. Never silently reserve the default paths.
  const namespaceConfiguration = z
    .object({
      companion: z.object({ route: z.string(), server: z.object({ path: z.string() }) }),
    })
    .parse({ companion: context.config.companion }) satisfies ProductionNamespaceConfiguration;
  const fallbackReservedPrefixes = coreFallbackReservedPrefixes(namespaceConfiguration);
  const resolved = await resolveExtensionsV2(
    [
      {
        name: 'core',
        root: appPath,
        declaration: {
          apiVersion: 2,
          modules: [...context.plans.map(plan => plan.declaration), ...(rawDeclaration ? [rawDeclaration] : [])],
          controllers: [
            ...(metadataOnly ? [recordFactory] : []),
            ...reads.controllers,
            ...reference.controllers,
            ...identities.controllers,
            ...mutations.controllers,
            ...integrations.controllers,
            ...(input.progress ? [progressController] : []),
          ],
        },
      },
      ...installed.providers,
    ],
    {
      hookLoadPriority: installed.hookLoadPriority,
      bindings,
      coreRoutes,
      routing,
      apiConfiguration: plan.policyConfiguration,
      fallbackReservedPrefixes,
      namespaceConfiguration,
    } satisfies ProductionExtensionResolutionOptions
  );
  // API metadata can be deliberately removed by a complete route replacement.
  // Transport/prelude ownership follows the final executable action target,
  // including inherited actions on a selected controller subclass.
  const routesFor = (target: { readonly controller: string; readonly action: string }) =>
    Object.freeze(
      resolved.routePlan.routes.filter(
        route =>
          !route.effectivePolicies.includes(false) &&
          route.declaration.controller === target.controller &&
          route.declaration.action === target.action
      )
    );
  const httpOwners = Object.freeze({
    uploads: routesFor(addDataStreamsRoute),
    progress: routesFor(progressSocketGrantRoute),
    metadataUpdates: routesFor(updateMetaRoute),
    guardedReads: Object.freeze(
      [deletedRecordSessionListRoute, ...queryExplorerRoutes, ...recordGraphqlRoutes].flatMap(routesFor)
    ),
    schemaReads: Object.freeze(recordSchemaReadRoutes.flatMap(routesFor)),
    mutations: Object.freeze([
      ...new Set(
        mutationDeclarations
          .filter(
            route => !(route.controller === updateMetaRoute.controller && route.action === updateMetaRoute.action)
          )
          .flatMap(routesFor)
      ),
    ]),
    integrations: Object.freeze([...new Set(integrationDeclarations.flatMap(routesFor))]),
    identities: Object.freeze([...new Set(identityAdministrationDeclarations.flatMap(routesFor))]),
  });
  if (rawDeclaration) raw = new PortalRawHttp(context, httpOwners.uploads.length > 0, httpOwners.progress.length > 0);
  // Seal declaration/plan data in place to retain exact factory identities.
  // Class instances (Zod schemas and the request registry) own their runtime state;
  // bindings close over borrowed inputs, which are never traversed or frozen.
  const seen = new WeakSet<object>();
  function seal(value: unknown): void {
    if (
      !value ||
      typeof value !== 'object' ||
      seen.has(value) ||
      (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    )
      return;
    seen.add(value);
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value)))
      if ('value' in descriptor) seal(descriptor.value);
    Object.freeze(value);
  }
  seal(resolved);
  for (const binding of bindings) Object.freeze(binding);
  seal(plan.policyConfiguration);
  seal(namespaceConfiguration);
  return Object.freeze({
    ...resolved,
    raw,
    assetCache,
    guardRead: portalReadGuard(context),
    bindIdentityHost(actor: SessionActor, models?: GenerationAdmin['models'], profiles?: GenerationAdmin['profiles']) {
      if (sessionActor && sessionActor !== actor) throw new Error('Identity host already bound');
      if (identityTargets.has('GenerationModelAdminController') || identityTargets.has('GenerationProfileAdminController')) {
        if (!models || !profiles) throw new Error('Generation administration requires both application owners');
        if (generationAdmin && (generationAdmin.models !== models || generationAdmin.profiles !== profiles))
          throw new Error('Generation administration owners already bound');
        generationAdmin = { models, profiles };
      }
      sessionActor = actor;
    },
    bindGeneration(service: Launch | undefined, exports?: MutationJobOwners['exports'], hostLifetime?: MutationJobOwners['lifetime']) {
      if ((launch && launch !== service) || (exportService && exportService !== exports) ||
          (lifetime && lifetime !== hostLifetime)) throw new Error('Mutation job owners already bound');
      launch = service;
      exportService = exports;
      lifetime = hostLifetime;
    },
    rawDeclaration,
    httpOwners,
    actionPreparation: { applies: integrations.hasPreparation, run: integrations.prepareRequest },
    bindings,
    routing,
    policyConfiguration: plan.policyConfiguration,
    portals: Object.freeze([...settings.portals]),
    fallbackReservedPrefixes,
    namespaceConfiguration,
    hookLoadPriority: Object.freeze([...installed.hookLoadPriority]),
    scope: Object.freeze({
      included: Object.freeze([...selected]),
      excluded: 'All other core families, including the unresolved FM-034 TUS GET/fallthrough splits',
    }),
  });
}
export type ResolvedPortalInstallation = Awaited<ReturnType<typeof resolvePortalInstallation>>;
