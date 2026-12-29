import { brandingUploadRoutes, resumableUploadRoutes } from '../../http/uploadRoutes';
import { datastreamReadRoutes } from '../../http/datastreamRoutes';
import { bindMcpComposition } from '../../http/fastify/composition';
import type { FastifyRequest } from 'fastify';
import type { HttpRouteRegistry } from '../../http/fastify/registry';
import { McpResourceOwner } from '../../http/fastify/mcpResourceOwner';
import { requestPathname } from '../../http/fastify/router';
import { createNativeMcpHttp } from './mcpNativeHttp';
import { selectNativeMcp, validateNativeMcp, validateNativeMcpRegistry, type NativeMcpPlan } from './mcpNativeOwner';
import { brandingDeliveryRoutes, fontDeliveryRoute, dynamicAssetRoutes } from '../../http/assetRoutes';
import { dynamicAssetController } from '../../http/controllers/AssetControllers';
import { pageRoutes } from '../../http/pageRoutes';
import { authenticationRoutes } from '../../http/authenticationRoutes';
import { portalEditorHttpPlan } from './editorHttpPlan';
import { namedQueryPageController, reportsPageController } from '../../http/controllers/BrowserControllers';
import { PortalPages, type PortalPageOptions } from './pageHttpPlan';
import { pageController, pageRootController } from '../../http/controllers/PageController';
import { resolveEffectivePolicies } from '../../http/express/policies';
import { portalHttpOwnerDeclarations, type HttpOwnerDeclaration } from '../../http/express/ownedRoutes';
import { progressSocketHttpOwners } from '../../http/express/progressSockets';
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
import type { ApiRouteSource, RouteRegistration } from '../../http/fastify/routes';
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
import { progressSocketGrantRoute, progressOperationRoutes } from '../../http/progressRoutes';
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
  /** Select the progress operations, Socket.IO channel and grant endpoint. */
  readonly progress?: boolean;
  readonly pages?: PortalPageOptions;
  readonly actions?: Readonly<Record<string, import('../../http/actions/configuredActions').ConfiguredAction>>;
  readonly policyConfiguration?: PoliciesConfig;
  readonly portals?: readonly string[];
  /** Bind concrete inputs offline; getters borrow initialized domain instances later. */
  bindings?(context: PortalApplicationContext): readonly BoundControllerFactory[];
}
// Only canonical setup/status GETs may enter the browser pipeline. Normalization
// is for terminal refusals only, never for granting access to a controller.
class PortalMcpOwner extends McpResourceOwner {
  constructor(private readonly plan: NativeMcpPlan, private readonly root: string) {
    super();
  }
  private browser(target: string) {
    const path = requestPathname(target) ?? target.split('?')[0];
    const matches = (value: string) => {
      const normalized = value.replaceAll('\\', '/').replace(/\/+/g, '/').toLowerCase();
      return normalized.startsWith(this.root.toLowerCase() + '/') &&
        /^\/[^/]+\/[^/]+\/admin\/mcp(?:\/status)?\/?$/.test(normalized.slice(this.root.length));
    };
    const decoded = path.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (matches(path) || matches(decoded)) return true;
    const parts: string[] = [];
    for (const part of decoded.replaceAll('\\', '/').split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    return matches('/' + parts.join('/'));
  }
  override reserves(target: string) {
    return super.reserves(target) || this.browser(target);
  }
  override owns(request: FastifyRequest, registry: HttpRouteRegistry) {
    const target = request.raw.url ?? '';
    if (!this.browser(target)) return super.owns(request, registry);
    const binding = registry.selectedBinding(request);
    const path = target.split('?')[0];
    const name = binding?.route.declaration.name;
    return !this.plan.enabled || request.raw.method !== 'GET' || binding?.kind !== 'action' ||
      (name !== 'mcpSetup' && name !== 'mcpStatus') || target.includes('#') ||
      !path.startsWith(this.root + '/') ||
      !/^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/admin\/mcp(?:\/status)?$/.test(path.slice(this.root.length));
  }
  override verify(registry: HttpRouteRegistry) {
    super.verify(registry);
    validateNativeMcpRegistry(this.plan, registry.snapshot(), this.root);
  }
}

function nativeMcp(plan: NativeMcpPlan, context: PortalApplicationContext, signal: AbortSignal, pages: () => PortalPages) {
  const owner = new PortalMcpOwner(plan, context.config.server.rootContext);
  const http = createNativeMcpHttp(context, plan.enabled, signal, pages, owner.dispatchResource);
  return {
    owner, signal, factory: plan.factory,
    createHandler: () => plan.createMcpResource(http.input),
    binding: plan.bind(http.input),
    visible: (name: string) => http.visible(plan.showMcp, name),
    observe: http.observe,
    setup: http.beforeActor(plan.showMcp, 'setup'),
    status: http.beforeActor(plan.showMcp, 'status'),
    afterAuth: http.afterAuth,
  };
}

/** One offline selection, shared unchanged with the host and application lifecycle. */
export async function resolvePortalInstallation(
  installed: Awaited<ReturnType<typeof loadInstalledExtensionProvidersV2>>,
  context: PortalApplicationContext & { readonly plans: readonly { readonly declaration: ExtensionFactory }[] },
  input: PortalFastifySelection,
  appPath: string,
  mcpEnabled: boolean,
  signal: AbortSignal
) {
  if (!Array.isArray(input.declarations) || !input.declarations.length)
    throw new TypeError('Native portal assembly requires an explicit nonempty conversion scope.');
  const progress = input.progress || input.declarations.some(route => route.controller === progressController.name);
  const plan = portalHttpPlan(context, input);
  const settings = portalHttpSettings(context.config, input);
  const upload = input.declarations.some(
    route => route.controller === addDataStreamsRoute.controller && route.action === addDataStreamsRoute.action
  );
  const brandingUpload = input.declarations.some(route =>
    brandingUploadRoutes.some(item => item.controller === route.controller && item.action === route.action)
  );
  const tusUpload = input.declarations.some(
    route => route.method === 'all' && resumableUploadRoutes.some(item => item.path === route.path)
  );
  const resumableInput = {
    rootContext: context.config.server.rootContext,
    get resumable() {
      return raw!.resumable;
    },
  };
  const brandingUploadInput = {
    log: context.log,
    faceMaxBytes: context.config.branding.typefaceFaceMaxBytes,
    get branding() {
      return context.data.reference.branding.get();
    },
    get logos() {
      return context.data.reference.logos.get();
    },
    get staging() {
      return context.data.disks.get().stagingDisk();
    },
    get multipart() {
      return raw!.multipart;
    },
    audit: (actor: { id: string; username: string }, action: string, details: { brandId: string }) =>
      context.data.users.get().addUserAuditEvent({ ...actor }, action, details),
  };
  // Bind the module offline, but select its resources only after route replacement.
  let raw: PortalRawHttp | undefined;
  let pages: PortalPages | undefined;
  const pageOwner = () => {
    if (!pages) throw new Error('Portal pages have not been bound');
    return pages;
  };
  const mcp = selectNativeMcp(installed, mcpEnabled, {
    pages: !!input.pages,
    companion: context.config.companion.enabled ? context.config.companion : undefined,
  });
  const native = mcp && nativeMcp(mcp, context, signal, pageOwner);
  const pageDeclaration = input.pages
    ? {
        name: 'portal-pages',
        requires: [
          context.data.reference.appConfigs.declaration.name,
          context.data.reference.entries.declaration.name,
          context.data.reference.translation.declaration.name,
          context.data.reference.branding.declaration.name,
          context.data.reference.forms.declaration.name,
          context.data.reference.types.declaration.name,
          context.data.reference.workflows.declaration.name,
          context.data.reference.dashboards.declaration.name,
          context.data.reference.reports.declaration.name,
          context.data.records.declaration.name,
          context.data.reference.logos.declaration.name,
          context.data.reference.dashboardConfig.declaration.name,
          context.data.users.declaration.name,
          context.data.reference.roles.declaration.name,
          context.data.reference.typeface.declaration.name,
          context.data.reference.sanitizer.declaration.name,
          context.providers.email.declaration.name,
          context.providers.security.declaration.name,
          'storage',
        ],
        create: pageOwner,
      }
    : undefined;
  const pageInput = {
    get rendering() {
      return pageOwner().rendering;
    },
    csrfToken: (request: import('fastify').FastifyRequest) => pageOwner().csrfToken(request),
  };
  const browser = input.pages
    ? {
        pages: pageInput,
        get authentication() {
          return pageOwner().authentication;
        },
      }
    : undefined;
  const editors = browser && portalEditorHttpPlan(context, plan.policyConfiguration, browser);
  const rawDeclaration =
    upload || brandingUpload || tusUpload || progress || context.config.companion.enabled
      ? {
          name: 'portal-raw-http',
          requires: [
            context.data.records.declaration.name,
            context.data.disks.declaration.name,
            context.data.datastream.declaration.name,
            context.data.progress.declaration.name,
            context.data.users.declaration.name,
            ...(tusUpload ? [context.data.reference.types.declaration.name, context.data.reference.workflows.declaration.name] : []),
            ...(brandingUpload
              ? [context.data.reference.logos.declaration.name, context.data.reference.branding.declaration.name]
              : []),
          ],
          create: () => raw!,
        }
      : undefined;
  const readTargets = new Set(
    input.declarations
      .filter(route =>
        [...recordQueryReadDeclarations, ...datastreamReadRoutes].some(
          read => read.method === route.method && read.path === route.path
        )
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
  if (browser) {
    for (const name of ['RecordController', 'ExportController', 'DashboardConfigController', 'ReportController'])
      mutationTargets.add(name);
    for (const name of ['UserController', 'VocabularyController', 'BrandingController']) integrationTargets.add(name);
    for (const name of ['AdminController', 'AppConfigController', 'GenerationModelAdminController', 'GenerationProfileAdminController'])
      identityTargets.add(name);
    readTargets.add('RecordAuditController');
  }
  if (tusUpload) mutationTargets.add('RecordController');
  for (const route of input.declarations)
    if (brandingUploadRoutes.some(item => item.controller === route.controller && item.action === route.action))
      integrationTargets.add(route.controller);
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
  const mutations = portalMutationControllers(
    formContext,
    new Set([...mutationTargets].filter(name => !identityTargets.has(name))),
    input.actions ?? {},
    jobs,
    uploadInputs,
    browser,
    tusUpload ? resumableInput : undefined
  );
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
    request => sessionActor?.(request),
    browser
  );
  const integrations = portalIntegrationControllers(context, integrationTargets, assetCache, (kind): ReturnType<typeof defaultBrandingImage> => {
    const artifacts = pages?.artifacts ?? new PageArtifacts(
      [path.resolve(appPath, 'views')],
      [path.resolve(appPath, '.tmp/public'), ...resolved.assets, path.resolve(appPath, 'assets')]
    );
    return defaultBrandingImage(artifacts, context.config.static_assets, context.data.reference.logos.get(), kind);
  }, browser, browser ? { get delivery() { return pageOwner().delivery; } } : undefined,
    brandingUpload ? brandingUploadInput : undefined);
  const reads = portalReadControllers(
    formContext,
    new Set(
      [...readTargets].filter(
        name => !identityTargets.has(name) && !mutationTargets.has(name) && !integrationTargets.has(name)
      )
    ),
    uploadInputs,
    browser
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
  // API-only installations pass the original registration array to the resolver.
  let coreRoutes = apiRouteRegistrations({
    declarations: [
      ...input.declarations,
      ...(progress
        ? [...progressOperationRoutes, progressSocketGrantRoute]
            .filter(route => !input.declarations.some(item => item.method === route.method && item.path === route.path))
            .map(route => ({ ...route, responses: {} }))
        : []),
    ],
    configuration: plan.policyConfiguration,
    provider: '@researchdatabox/redbox-core',
  } satisfies ProductionApiRouteOptions);
  const browserRoutes: RouteRegistration[] = [
    ...(editors?.routes ?? []),
    ...(input.pages
      ? [
          ...[...brandingDeliveryRoutes, fontDeliveryRoute, ...dynamicAssetRoutes].map(route => {
            const mandatory: [string, ...string[]] | undefined =
              route === fontDeliveryRoute
                ? undefined
                : route.controller === 'DynamicAssetController'
                  ? [
                      'nocache',
                      'brandingandportal',
                      'browseractor',
                      ...(route.action === 'get' ? [] : ['browserauthenticated', 'brandactor']),
                      'checkauth',
                    ]
                  : ['brandingandportal', 'browseractor', 'checkauth'];
            return {
              provider: '@researchdatabox/redbox-core',
              declaration: {
                ...route,
                name: coreRouteName(route.method, route.path),
                access: mandatory
                  ? { kind: 'policies' as const, names: mandatory }
                  : { kind: 'public' as const },
              },
              effectivePolicies:
                !mandatory
                  ? []
                  : [...new Set([...mandatory, ...resolveEffectivePolicies(route, plan.policyConfiguration)])],
              effectiveCsrf: route.controller === 'BrandingController' && route !== fontDeliveryRoute
                ? 'protect except GET/HEAD/OPTIONS'
                : 'none',
            };
          }),
          ...authenticationRoutes.map(route => ({
            provider: '@researchdatabox/redbox-core',
            declaration: {
              name: coreRouteName(route.method, route.path),
              ...route,
              access: { kind: 'public' as const },
            },
            effectivePolicies: [],
            effectiveCsrf:
              route.action === 'localLogin' || (route.action === 'logout' && route.method === 'post')
                ? 'protect'
                : 'none',
          })),
          ...pageRoutes.map(route => {
            const mandatory: [string, ...string[]] = route.action === 'figshareSyncIndex'
              ? ['nocache', 'brandingandportal', 'figsharevisibility', 'browseractor', 'figshareadminsession', 'brandactor', 'checkauth']
              : [
                  'nocache',
                  'brandingandportal',
                  'browseractor',
                  ...(route.access === 'public' ? [] : ['browserauthenticated', 'brandactor']),
                  'checkauth',
                  ...(route.controller === 'EmailTemplateAdminController' ? ['emailtemplateadmin'] : []),
                ];
            const effectivePolicies = [
              ...new Set([...mandatory, ...resolveEffectivePolicies(route, plan.policyConfiguration)]),
            ];
            return {
              provider: '@researchdatabox/redbox-core',
              declaration: {
                name: coreRouteName(route.method, route.path),
                method: route.method,
                path: route.path,
                controller: route.controller,
                action: route.action,
                access: {
                  kind: 'policies' as const,
                  names: mandatory,
                },
              },
              effectivePolicies,
              effectiveCsrf: 'protect except GET/HEAD/OPTIONS',
            };
          }),
          {
            provider: '@researchdatabox/redbox-core',
            declaration: {
              name: coreRouteName('all', '/'),
              method: 'all' as const,
              path: '/',
              controller: pageRootController.name,
              action: 'redirect',
              access: { kind: 'public' as const },
            },
            effectivePolicies: [],
            effectiveCsrf: 'none',
          },
        ]
      : []),
  ];
  // Browser pages precede crossed parameterized API aliases in retained Express.
  // Order the selected declarations by the frozen, source-derived precedence
  // graph; the router still proves each named overlap against find-my-way.
  if (input.pages) {
    const remaining = [...coreRoutes, ...browserRoutes];
    const ordered: RouteRegistration[] = [];
    while (remaining.length) {
      const index = remaining.findIndex(
        route =>
          !coreRoutePrecedence.some(
            edge =>
              edge.over === route.declaration.name &&
              remaining.some(candidate => candidate.declaration.name === edge.winner)
          )
      );
      if (index < 0) throw new TypeError('Core browser precedence contains a cycle.');
      ordered.push(...remaining.splice(index, 1));
    }
    coreRoutes = ordered;
  }
  const bindings = Object.freeze([
    ...(native ? [native.binding] : []),
    ...(metadataOnly
      ? [
          upload
            ? bindControllerFactory(datastreamController, uploadInputs!)
            : bindControllerFactory(recordController, plan.metadata),
        ]
      : []),
    ...(progress
      ? [
          bindControllerFactory(progressController, {
            get sockets() {
              return raw!.sockets;
            },
            get progress() {
              return context.data.progress.get();
            },
            get records() {
              return context.data.records.get();
            },
            audit: (actor, action, details) =>
              context.data.users.get().addUserAuditEvent({ ...actor }, action, details),
            log: context.log,
          }),
        ]
      : []),
    ...(browser
      ? [
          bindControllerFactory(dynamicAssetController, {
            get dynamic() {
              return pageOwner().dynamic;
            },
          }),
          ...(editors?.bindings ?? []),
          bindControllerFactory(pageController, pageInput),
          bindControllerFactory(namedQueryPageController, { browser }),
          bindControllerFactory(reportsPageController, { browser }),
          bindControllerFactory(pageRootController, {
            rootContext: context.config.server.rootContext,
            landingPath: context.config.page.landingPath,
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
          modules: [
            ...context.plans.map(plan => plan.declaration),
            ...(rawDeclaration ? [rawDeclaration] : []),
            ...(pageDeclaration ? [pageDeclaration] : []),
          ],
          controllers: [
            ...(input.pages
              ? [
                  ...(editors?.controllers ?? []),
                  pageController,
                  pageRootController,
                  namedQueryPageController,
                  reportsPageController,
                  dynamicAssetController,
                ]
              : []),
            ...(metadataOnly ? [recordFactory] : []),
            ...reads.controllers,
            ...reference.controllers,
            ...identities.controllers,
            ...mutations.controllers,
            ...integrations.controllers,
            ...(progress ? [progressController] : []),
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
  validateNativeMcp(mcp, resolved, bindings, routing.rootContext, native?.owner);
  const mcpSelection = native && bindMcpComposition(resolved.registry, mcpEnabled, native);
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
    downloads: Object.freeze(
      [...new Set(datastreamReadRoutes.flatMap(routesFor))].filter(route => route.declaration.method !== 'all')
    ),
    uploads: routesFor(addDataStreamsRoute),
    brandingUploads: Object.freeze([...new Set(brandingUploadRoutes.flatMap(routesFor))]),
    resumableUploads: Object.freeze(
      [...new Set(resumableUploadRoutes.flatMap(routesFor))].filter(route => route.declaration.method === 'all')
    ),
    progress: Object.freeze([...new Set([progressSocketGrantRoute, ...progressOperationRoutes].flatMap(routesFor))]),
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
  if (input.pages && editors) {
    pages = new PortalPages(
      formContext, appPath, resolved, input.pages, plan.policyConfiguration, assetCache, editors.close, native?.visible
    );
  }
  if (rawDeclaration)
    raw = new PortalRawHttp(
      context,
      httpOwners.uploads.length > 0 || httpOwners.brandingUploads.length > 0,
      httpOwners.progress.length > 0,
      httpOwners.resumableUploads.length > 0
    );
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
  const ownership = {
    declarations: portalHttpOwnerDeclarations(context.config, [
      ...progressSocketHttpOwners(new URL(context.config.server.publicUrl).origin, !!raw?.progress),
      ...(context.config.companion.enabled
        ? [
            {
              route: { method: 'all', path: context.config.companion.server.path + '/*transportPath' },
              csrf: 'none' as const,
              actorRequired: false,
              rawTarget: true,
              selected: true,
            },
          ]
        : []),
    ]).map(({ route, ...owner }): HttpOwnerDeclaration => ({
      ...owner,
      route: {
        method: route.method,
        path: route.path,
        controller: route.controller,
        action: route.action,
        policy: Array.isArray(route.policy) ? [...route.policy] : route.policy,
        reserved: route.reserved,
      },
    })),
    configuration: plan.policyConfiguration,
  };
  // Snapshot the owner rows independently of shared Express declarations.
  seal(ownership);
  seal(resolved);
  for (const binding of bindings) Object.freeze(binding);
  seal(plan.policyConfiguration);
  seal(namespaceConfiguration);
  return Object.freeze({
    ...resolved,
    downloadInput: reads.downloads,
    brandingUploadInput,
    ownership,
    mcp: mcpSelection,
    raw,
    pages,
    editors: editors && Object.freeze({
      boundary: Object.freeze(editors.boundary),
      withReporting: editors.withReporting,
    }),
    pageDeclaration,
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
      excluded: 'All other unselected core families',
    }),
  });
}
export type ResolvedPortalInstallation = Awaited<ReturnType<typeof resolvePortalInstallation>>;
