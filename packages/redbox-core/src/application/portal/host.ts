import { datastreamReadGuard } from '../../http/fastify/datastreamReads';
import { datastreamReadRoutes } from '../../http/datastreamRoutes';
import type { FastifyRequest } from 'fastify';
import { verifiedBrowser } from '../../http/fastify/observedIdentity';
import { editorDenied, editorFields, type Editor } from '../../http/fastify/editors';
import { ownsEditorValidation } from './editorHttpPlan';
import { serveStaticAsset } from '../../http/fastify/assets';
import { sendPageError } from '../../http/fastify/pages';
import { requestContext } from '../../http/context';
import { applyPageHeaders } from '../../pages/headers';
import { firstValueFrom } from 'rxjs';
import { UserModel } from '../../model/storage/UserModel';
import { createNativeAdminGuards } from '../../http/fastify/adminPolicies';
import { partyAdministrator } from '../../http/express/recordActions';
import { bulkDeletedRecordsRoute } from '../../api-routes/groups/deleted-records';
import { integrationDeclarations, reportingRoutes, figshareRecordRoutes } from '../../http/integrationRoutes';
import { integrationGuard, prepareIntegrationIdentity, prepareReportingParser, authenticateIntegrationRequest } from '../../http/fastify/integrations';
import { requestPathname } from '../../http/fastify/router';
import { GenerationLifetime } from '../../http/fastify/generationLaunch';
import { registerPersistenceResource } from '../../persistence/runtime';
import { mutationGuard, prepareRecordMutation, prepareJobPrivacy } from '../../http/fastify/mutations';
import { mutationDeclarations, queryAssistanceRoutes, partyImportRoutes, relatedRoutes, generationLaunchRoutes, exportJobRoutes } from '../../http/mutationRoutes';
import { recordQueryReadDeclarations } from '../../http/readRoutes';
import { identityAdministrationDeclarations } from '../../http/identityRoutes';
import { identityAdministrationGuard, ownsIdentityValidation } from '../../http/fastify/identityAdministration';
import { prepareFormDelivery } from '../../http/fastify/formDelivery';
import { validateApiRouteRequest } from '../../api-routes/validation';
import { refuseQuery } from '../../http/actions/queryRefusal';
import { selectPrivateParserFailure } from '../../http/fastify/parsers';
import { httpReplySubmitted } from '../../http/fastify/errorBoundary';
import { resolvedRequestContract } from '../../http/fastify/validation';
import { readAction, readRequest, schemaReadPrelude } from '../../http/fastify/readActions';
import { referenceReadDeclarations } from '../../http/referenceRoutes';
import { coreRouteName } from '../../http/fastify/routes';
import type { Application } from '../Application';
import { portalHostSettings, portalHttpSettings, type PortalLoginSettings, type PortalMetadataContext } from './httpPlan';
import type { PersistenceOwner } from '../../persistence/owner';
import { recordMetadataBodyPrelude } from '../../http/controllers/webservice/RecordController';
import { createControllerHost, mcpBrowserObserver } from '../../http/fastify/composition';
import { createNativePolicies, type NativePolicyInput } from '../../http/fastify/policies';
import { createNativeCsrf } from '../../http/fastify/csrf';
import { prepareNativeSessions, type NativeSessionConfiguration } from '../../http/fastify/session';
import {
  prepareNativeAuthentication,
  installNativeAuthenticationRoutes,
  createNativeAuthenticationActions,
  type NativeAuthentication,
  type NativeAuthenticationRoutesInput,
} from '../../http/fastify/authentication';
import type { NativeIdentityProvidersInput } from '../../http/fastify/identityProviders';
import type { HttpIdentity } from '../../http/express/identity';
import type { FastifyPreparation } from '../../http/fastify/preparation';
import { ownerHttpLogger } from '../../http/fastify/logging';
import type {
  ProductionControllerHostOptions,
  ProductionPolicyInput,
  ProductionCsrfInput,
  ProductionAuthenticationRoutesInput,
} from './compositionInputs';

import { ExpressHost } from '../../http/express/ExpressHost';
import { createPortalApplication, type PortalApplicationOptions } from './application';
import { PortalHttp, type PortalHttpOptions } from './http';
import { progressOperationRoutes, progressSocketGrantRoute } from '../../http/progressRoutes';
import { prepareCompanionRoutes } from '../../http/integrations/companion/fastify';

/** One production runtime, listener and signal boundary. Construction performs no acquisition. */
export async function createPortalHost(options: PortalApplicationOptions & PortalHttpOptions) {
  let http: PortalHttp;
  const portal = await createPortalApplication({
    ...options,
    hostModules: [
      ...(options.hostModules ?? []),
      { name: 'portal-http', create: () => (http = new PortalHttp(portal, options)) },
    ],
  });
  const { config } = portal;
  const host = new ExpressHost(portal.application, {
    owner: portal.owner,
    ...portalHostSettings(config.server),
    prepare: (router, server) => http.prepare(router, server),
  });
  return { ...portal, host };
}

/** Native production portal assembly. The existing executable continues to use
 * createPortalHost until cutover. Require an explicit conversion scope: the API
 * declaration set alone is not the full API/browser/integration inventory. */
export async function createPortalFastifyHost(
  portal: PortalMetadataContext & {
    readonly generationModels?: ReturnType<typeof import('./generationModels').portalGenerationModels>;
    readonly generationProfiles?: ReturnType<typeof import('./generationProfiles').portalGenerationProfiles>;
    readonly backgroundExports?: import('./mutationHttpPlan').MutationJobOwners['exports'];
    readonly generationLaunch?: ReturnType<typeof import('./generationLaunch').portalGenerationLaunch>;
    readonly installation: import('./installation').ResolvedPortalInstallation;
    readonly application: Application;
    readonly owner: PersistenceOwner;
    readonly data: Pick<import('./application').PortalApplicationContext['data'], 'users'> & {
      readonly reference: Pick<import('./application').PortalApplicationContext['data']['reference'],
        'branding' | 'roles' | 'appConfigs' | 'pathRules' | 'translation'>;
    };
    readonly config: {
      readonly companion: import('../../config/companionDefaults').CompanionConfig;
      readonly server: import('../../configuration/deployment').DeploymentConfiguration['server'];
      readonly redboxSession: NativeSessionConfiguration;
      readonly page: Pick<import('../../configuration/portal').PortalConfiguration['page'], 'noCache'>;
      readonly auth: PortalLoginSettings;
      readonly custom?: { readonly bodyParser?: unknown } | Record<string, unknown>;
      readonly generation: { readonly provider: { readonly maxRequestBytes: number } };
    };
  },
  input: {
    authentication(): NativeIdentityProvidersInput & { readonly identity: HttpIdentity };
    readonly login: Omit<
      NativeAuthenticationRoutesInput,
      | 'identity'
      | 'csrf'
      | 'rootContext'
      | 'defaultBrand'
      | 'defaultPortal'
      | 'postLogoutPath'
      | 'logoutOrigins'
      | 'sessionCookie'
      | 'recordSuccessfulLogin'
    >;
    readonly policies: Omit<NativePolicyInput, 'authenticate' | 'rootContext' | 'portals' | 'loginPath'>;
    /** Owned domain preparation; no listener exists at this point. */
    prepare?(): Promise<void>;
  }
) {
  const { application, owner } = portal;
  const rootContext = portal.config.server.rootContext;
  const resolved = portal.installation;
  const { pages, editors, mcp } = resolved;
  const observeMcp = mcpBrowserObserver(resolved.registry);
  if (!!observeMcp !== !!mcp) throw new TypeError('Missing native MCP ownership.');
  const browserMcp = (request: FastifyRequest) => {
    const name = resolved.registry.routeName(request);
    return !!mcp && (name === 'mcpSetup' || name === 'mcpStatus');
  };
  const editorRoutes = new Set(
    resolved.routePlan.routes.filter(route => editors && ownsEditorValidation(route, resolved.controllerPlan.controllers))
  );
  const editorScopes = new WeakMap<FastifyRequest, {
    branding: string;
    portal: string;
    sessionPortal: string | undefined;
  }>();
  const settings = portalHttpSettings(portal.config, { portals: resolved.portals });
  let authentication: NativeAuthentication | undefined;
  const csrf = createNativeCsrf({
    origins: settings.origins,
    authenticateBearer: token => input.authentication().identity.bearer(token),
  } satisfies ProductionCsrfInput);
  const ref = portal.data.reference;
  const admin = createNativeAdminGuards({
    rootContext, portals: settings.portals, csrf, pathRules: ref.pathRules,
    emailBodyParser: portal.config.custom?.bodyParser,
    modelBytes: portal.config.generation.provider.maxRequestBytes,
    sessionActor: request => {
      if (!authentication) throw new Error('Authentication has not been prepared');
      return authentication.actor(request);
    },
    adminId: (id, name) => {
      const brand = ref.branding.get().getBrandById(id);
      return brand?.name === name && String(brand.id) === id ? ref.roles.get().getAdmin(brand)?.id : undefined;
    },
    figshareEnabled: (name, id) => {
      const brand = id === undefined ? ref.branding.get().getBrand(name) : ref.branding.get().getBrandById(id);
      return brand?.name === name && (id === undefined || brand.id === id) &&
        ref.appConfigs.get().getAppConfigurationForBrand(name)?.figsharePublishing?.administrationEnabled === true;
    },
    async userById(id) {
      const account = await firstValueFrom(portal.data.users.get().getUserWithId(id));
      return account && Object.assign(new UserModel(), account);
    },
    translate: (brand, language, key) => ref.translation.get().t(key, undefined, language, brand),
    diagnostic: correlationId => portal.log.error('Figshare administration request failed', { correlationId }),
  }, {
    sessionMaxAgeMs: portal.config.redboxSession.cookie?.maxAge,
    noCache: portal.config.page.noCache,
  });
  const reportFailure = editors?.withReporting(input.policies.emitRequestFailure) ?? input.policies.emitRequestFailure;
  const policies = createNativePolicies({
    ...input.policies,
    emitRequestFailure: mcp
      ? async (request, event, source) => {
          if (!browserMcp(request)) await reportFailure(request, event, source);
        }
      : reportFailure,
    rootContext,
    portals: settings.portals,
    loginPath: settings.loginPath,
    authenticate: request => {
      if (!authentication) throw new Error('Authentication has not been prepared');
      return authenticateIntegrationRequest(request, authentication);
    },
  } satisfies ProductionPolicyInput, admin);
  if (pages) pages.csrfToken = csrf.generateToken;
  const trustProxy = settings.host.trustProxy;
  // These concrete actions validate their live inputs after private authorization.
  // Keep generic contract validation for replacements, including controller-only overrides.
  const privateActions = [...reportingRoutes, ...figshareRecordRoutes, ...partyImportRoutes,
    ...relatedRoutes, bulkDeletedRecordsRoute];
  const coreControllers = new Set(resolved.controllerPlan.controllers
    .filter(entry => entry.provider === 'core').map(entry => entry.declaration.name));
  const jobActions = [...generationLaunchRoutes, ...exportJobRoutes];
  const selectedJobs = resolved.httpOwners.mutations.filter(({ declaration }) =>
    jobActions.some(source => source.controller === declaration.controller && source.action === declaration.action));
  const jobPrivacy = resolved.routePlan.routes.some(({ declaration }) =>
    jobActions.some(source => source.controller === declaration.controller && source.action === declaration.action));
  const needsGeneration = selectedJobs.some(({ declaration }) =>
    declaration.controller === 'GenerationController' && coreControllers.has(declaration.controller));
  const needsExports = selectedJobs.some(({ declaration }) =>
    declaration.controller === 'ExportController' && coreControllers.has(declaration.controller));
  const actionValidationRoutes = resolved.routePlan.routes.filter(route => {
    const target = route.declaration;
    if (editorRoutes.has(route) || ownsIdentityValidation(route, resolved.controllerPlan.controllers)) return true;
    return route.provider === '@researchdatabox/redbox-core' && !route.replaced &&
      coreControllers.has(target.controller) && (jobActions.some(source =>
        source.method === target.method && source.path === target.path &&
        source.controller === target.controller && source.action === target.action &&
        target.api?.request === ('request' in source ? source.request : undefined)) ||
      privateActions.some(source =>
        source.method === target.method && source.path === target.path &&
        source.controller === target.controller && source.action === target.action &&
        // Bulk parses a fixed schema. All other private actions consume the resolved contract.
        (source !== bulkDeletedRecordsRoute || source.request === target.api?.request)));
  });
  const host = await createControllerHost(application, {
    actionValidationRoutes,
    mcp,
    owner,
    hostname: settings.host.hostname,
    port: settings.host.port,
    stopDeadlineMs: settings.host.stopDeadlineMs,
    trustProxy: typeof trustProxy === 'number' ? (_address, hop) => hop < trustProxy : trustProxy,
    logger: ownerHttpLogger(owner),
    routeRegistry: resolved.registry,
    controllers: resolved.controllerRegistrations,
    bindings: resolved.bindings,
    moduleNames: resolved.moduleNames,
    composition: resolved,
    ownership: resolved.ownership,
    rawUploadRoutes: resolved.httpOwners.uploads,
    brandingUploadRoutes: resolved.httpOwners.brandingUploads,
    brandingUploadInput: resolved.httpOwners.brandingUploads.length ? () => resolved.brandingUploadInput : undefined,
    rawUploadInput: resolved.httpOwners.uploads.length ? () => resolved.raw!.uploadInput() : undefined,
    prepareIntegrations: async server => {
      await resolved.raw?.prepare(server, () => application.status().ready);
    },
    routes: resolved.routeRegistrations,
    hooks: resolved.hookRegistrations,
    fallbacks: resolved.fallbackRegistrations,
    fallbackReservedPrefixes: resolved.fallbackReservedPrefixes,
    namespaceConfiguration: resolved.namespaceConfiguration,
    routing: resolved.routing,
    actionPreparation: editorRoutes.size === 0 ? resolved.actionPreparation : {
      applies: binding => editorRoutes.has(binding.route) || resolved.actionPreparation.applies(binding),
      async run(binding, request, reply) {
        if (!editorRoutes.has(binding.route)) return resolved.actionPreparation.run(binding, request, reply);
        // Recheck the same session and tenant after beforeAction, immediately
        // before handing live inputs to the selected core editor.
        const { controller, action } = binding.route.declaration;
        const kind: Editor = controller === 'SavedGridController' ? 'grid' : action === 'previewFrame' ? 'frame' : 'email';
        const scope = editorScopes.get(request);
        const params = editorFields(request.params);
        if (!scope || params.branding !== scope.branding || params.portal !== scope.portal ||
            request.session?.branding !== scope.branding || request.session.portal !== scope.sessionPortal ||
            !verifiedBrowser(request))
          return editorDenied(request, reply, kind);
        const { brand, portal } = requestContext(request);
        if (brand.name !== scope.branding || portal !== scope.portal)
          return editorDenied(request, reply, kind);
        return policies[kind === 'grid' ? 'gridadmin' : 'emailtemplateadmin'](request, reply);
      },
    },
    staticAsset: pages
      ? (request, reply, beforeSend) => {
          // Leave private email misses to the terminal handler after malformed
          // capture checks. A public artifact cannot claim this namespace.
          if (editors?.boundary.reportingPath(request) === '/app/email-templates') return;
          return serveStaticAsset(
            request,
            reply,
            pages.artifacts,
            rootContext,
            {
              publicUrl: portal.config.server.publicUrl,
              sessionMaxAgeMs: portal.config.redboxSession.cookie?.maxAge,
              noCache: pages.noCache,
            },
            beforeSend
          );
        }
      : undefined,
    pageNotFound: pages
      ? async (request, reply) => {
          if (editors?.boundary.emailFallback(request, reply)) return reply;
          const raw = requestPathname(request.raw.url ?? '/');
          if (raw === undefined || !['GET', 'HEAD'].includes(request.method)) return;
          if (
            rootContext &&
            (raw.slice(0, rootContext.length).toLowerCase() !== rootContext.toLowerCase() ||
              raw[rootContext.length] !== '/')
          )
            return;
          const relative = raw.slice(rootContext.length);
          const assetNamespace = /^\/(?:[^/]+\/[^/]+\/)?(?:js|styles|images|fonts|angular|icons)(?:\/|$)/.test(
            relative
          );
          if (resolved.registry.protects(raw) && !assetNamespace) return;
          // Retained final page policies validate the two decoded tenant segments
          // even on a static miss. The tail never selects a filesystem artifact.
          const match = /^\/([^/]+)\/([^/]+)(?:\/.*)?$/.exec(relative);
          if (!match) return;
          try {
            request.params = { branding: decodeURIComponent(match[1]), portal: decodeURIComponent(match[2]) };
          } catch {
            return reply.code(400).send();
          }
          for (const name of ['nocache', 'brandingandportal', 'browseractor', 'checkauth']) {
            await policies[name](request, reply);
            if (httpReplySubmitted(reply)) return;
          }
          const { actor, brand } = requestContext(request);
          if (actor && !actor.roles.some(role => role.brandId === brand.id)) return reply.code(403).send();
          if (Object.values(request.query ?? {}).some(value => typeof value !== 'string'))
            return reply.code(400).send();
          return sendPageError(request, reply, pages.rendering, () => csrf.generateToken(request), 404);
        }
      : undefined,
    guards: async (binding, request, reply) => {
      if (resolved.httpOwners.downloads.includes(binding.route))
        return datastreamReadGuard(request, reply, resolved.downloadInput,
          binding.route.declaration.action, binding.route.declaration.controller === 'RecordController');
      if (resolved.httpOwners.integrations.includes(binding.route)) return integrationGuard(binding, request, reply);
      if (resolved.httpOwners.identities.includes(binding.route))
        return identityAdministrationGuard(binding, request, reply);
      if (resolved.httpOwners.mutations.includes(binding.route)) {
        await mutationGuard(binding, request, reply, {
          pathRules: ref.pathRules, rootContext,
          isAdmin: (brand, user) => partyAdministrator(ref.roles.get(), portal.data.users.get())(brand, user),
        });
        if (httpReplySubmitted(reply)) return reply;
        // Assistance requires a positive grant before reporting private contract errors.
        const { controller, action } = binding.route.declaration;
        if (queryAssistanceRoutes.some(row => row.controller === controller && row.action === action)) {
          const valid = validateApiRouteRequest(readRequest(request), resolvedRequestContract(request));
          if (!valid.valid)
            return readAction(request, reply, async facts =>
              refuseQuery(facts, 400, { code: 'INVALID_REQUEST' }), undefined, true);
        }
        return;
      }
      if (resolved.httpOwners.guardedReads.includes(binding.route))
        return resolved.guardRead(binding, request, reply);
      if (resolved.httpOwners.schemaReads.includes(binding.route)) return schemaReadPrelude(request, reply);
      if (resolved.httpOwners.metadataUpdates.includes(binding.route)) return recordMetadataBodyPrelude(request, reply);
    },
    security: {
      policies,
      csrf,
      observers: { observe: undefined, log: undefined },
      // Selected policies resolve brand/actor; raw owners prepare their context separately.
      resolveContext: pages
        ? async (binding, request) => {
            if (editorRoutes.has(binding.route)) {
              const { branding, portal } = editorFields(request.params);
              // Both editors allow another configured portal within the original
              // session brand. Capture the decoded scope before extension hooks.
              if (typeof branding === 'string' && typeof portal === 'string' &&
                  request.headers.authorization === undefined && request.session?.branding === branding)
                editorScopes.set(request, { branding, portal, sessionPortal: request.session.portal });
            }
            if (
              binding.route.declaration.controller === 'DynamicAssetController' &&
              binding.route.declaration.path === '/dynamic/:asset'
            )
              request.params = {
                ...(request.params && typeof request.params === 'object' ? request.params : {}),
                branding: request.session.branding ?? portal.config.auth.defaultBrand,
                portal: request.session.portal ?? portal.config.auth.defaultPortal,
              };
          }
        : undefined,
      parsers: {
        parserExclusions: [],
        flatFormPrefixes: resolved.raw?.companion ? [rootContext + portal.config.companion.route] : [],
      },
      prepare: async (app: FastifyPreparation) => {
        // The Figshare records boundary checks visibility before freshness headers.
        const figshareNames = new Set(figshareRecordRoutes.map(route => coreRouteName(route.method, route.path)));
        if (pages)
          app.addHook('onRequest', async (request, reply) => {
            const name = resolved.registry.routeName(request);
            if (name && figshareNames.has(name)) return;
            const raw = requestPathname(request.raw.url ?? '/');
            if (raw === undefined) return;
            if (
              rootContext &&
              (raw.slice(0, rootContext.length).toLowerCase() !== rootContext.toLowerCase() ||
                (raw.length > rootContext.length && raw[rootContext.length] !== '/'))
            )
              return;
            const relative = raw.slice(rootContext.length) || '/';
            applyPageHeaders(
              { path: relative },
              {
                set: (name: string | Record<string, string>, value?: string) => {
                  if (typeof name !== 'string') return reply.headers(name);
                  if (value === undefined) throw new TypeError('Missing page header value');
                  return reply.header(name, value);
                },
                removeHeader: name => reply.removeHeader(name),
              },
              {
                publicUrl: portal.config.server.publicUrl,
                sessionMaxAgeMs: portal.config.redboxSession.cookie?.maxAge,
                noCache: pages.noCache,
              }
            );
            if (name === undefined && (request.method === 'GET' || request.method === 'HEAD'))
              return admin.beforeStaticRead(request, reply, relative);
          });
        if (pages)
          app.addHook('onSend', async (request, reply, payload) => {
            if (
              payload === undefined &&
              request.method !== 'HEAD' &&
              reply.statusCode >= 400 &&
              (!request.session ||
                (!request.session.isPersisted() &&
                  !request.session.isModified() &&
                  !settings.session.saveUninitialized))
            ) {
              reply.removeHeader('Transfer-Encoding').header('Content-Length', '0');
            }
            return payload;
          });
        // API-only selections still need the HTTPS header on parser and policy denials.
        // Preserve the selected APIs' own session-dependent empty response handling.
        const sessionNames = new Set(
          [...identityAdministrationDeclarations, ...mutationDeclarations, ...integrationDeclarations, ...recordQueryReadDeclarations, ...datastreamReadRoutes]
            .map(route => coreRouteName(route.method, route.path))
        );
        const referenceNames = new Set([
          ...sessionNames,
          ...[...progressOperationRoutes, progressSocketGrantRoute].map(route => coreRouteName(route.method, route.path)),
          ...referenceReadDeclarations.map(route => coreRouteName(route.method, route.path)),
        ]);
        const selectedBindings = new Set(
          resolved.routePlan.bindings
            .filter(binding => referenceNames.has(binding.route.declaration.name))
            .map(binding => binding.method + ' ' + binding.route.declaration.name)
        );
        if (selectedBindings.size) {
          // Public route metadata is a snapshot. The registry verifies the registration
          // symbol and method, including HEAD, before we check the selected plan.
          const referenceName = (request: import('fastify').FastifyRequest) => {
            const name = resolved.registry.routeName(request);
            return name !== undefined && selectedBindings.has(request.method + ' ' + name) ? name : undefined;
          };
          if (new URL(portal.config.server.publicUrl).protocol === 'https:')
            app.addHook('onRequest', async (request, reply) => {
              const name = referenceName(request);
              if (name && (!pages || figshareNames.has(name)))
                reply.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
            });
          app.addHook('onSend', async (request, reply, payload) => {
            const name = referenceName(request);
            // Express's empty end is chunked while express-session awaits a
            // save/touch. A fresh untouched session instead ends with length 0.
            const sessionEnd =
              name !== undefined && sessionNames.has(name) &&
              request.session &&
              (request.session.isPersisted() || request.session.isModified() || settings.session.saveUninitialized);
            // Match production Express only for this conversion scope. The owned
            // empty stream still reaches send hooks as an absent entity, and a
            // replacement payload retains Fastify's ordinary length handling.
            if (
              name !== undefined &&
              !sessionEnd &&
              request.method !== 'HEAD' &&
              reply.statusCode >= 400 &&
              payload === undefined
            ) {
              reply.removeHeader('Transfer-Encoding');
              reply.header('Content-Length', '0');
            }
            return payload;
          });
        }
        await input.prepare?.();
        if (needsExports && !portal.backgroundExports) throw new Error('Export routes require application background exports');
        if (needsGeneration && !portal.generationLaunch) throw new Error('Generation routes require application launch services');
        const lifetime = needsGeneration ? new GenerationLifetime() : undefined;
        resolved.bindGeneration(portal.generationLaunch, portal.backgroundExports, lifetime);
        if (lifetime) {
          // Quiesce before the existing HTTP request and retained follow-up drains.
          registerPersistenceResource(owner, 'http-generation', {
            quiesce: () => lifetime.quiesce(),
            close: () => lifetime.close(),
          });
          lifetime.prepare(app);
        }
        const sessions = await prepareNativeSessions(app, owner, settings.session);
        resolved.raw?.bindAuthentication(async credential => {
          const identity = input.authentication().identity;
          if (credential.authorization !== undefined) {
            const match = /^Bearer (.+)$/i.exec(credential.authorization);
            return match ? identity.bearer(match[1]!) : false;
          }
          if (!credential.sessionId) return false;
          const saved = await sessions.readAccepted(credential.sessionId);
          if (
            !saved ||
            !Object.hasOwn(saved, 'authenticationVersion') ||
            Reflect.get(saved, 'authenticationVersion') !== 6
          )
            return false;
          const passport = Object.hasOwn(saved, 'passport') ? Reflect.get(saved, 'passport') : undefined;
          const id =
            passport && typeof passport === 'object' && Object.hasOwn(passport, 'user')
              ? Reflect.get(passport, 'user')
              : undefined;
          return typeof id === 'string' ? identity.session(id) : false;
        });
        const mutations = new Set(resolved.httpOwners.mutations);
        const mutationBindings = new Map<string, typeof resolved.routePlan.bindings[number]>();
        for (const binding of resolved.routePlan.bindings) {
          if (!mutations.has(binding.route) || (binding.kind !== 'action' && binding.kind !== 'implicit-head')) continue;
          mutationBindings.set(binding.method + ' ' + binding.route.declaration.name, binding);
        }
        // The public request has a metadata snapshot. Recover the sealed binding
        // through the registry instead of comparing the snapshot by identity.
        app.addHook('onRequest', async (request, reply) => {
          const name = resolved.registry.routeName(request);
          if (!name) return;
          const binding = mutationBindings.get(request.method + ' ' + name);
          if (!binding) return;
          const target = binding.route.declaration;
          if (target.controller === 'GenerationController' && target.action === 'getProvenance') {
            // Partial installations may omit the literal route which normally wins.
            // Match the wire spelling before decoding, just like the private parser.
            const path = (requestPathname(request.raw.url ?? '/') ?? '/').slice(rootContext.length);
            if (/^\/[^/]+\/[^/]+\/record\/(?:type|wfsteps|form|integrationstatus|metadata|default|delete|search)\/generation-provenance\/?$/i.test(path))
              return reply.callNotFound();
          }
          // Only the registered mutation binding (including its implicit HEAD)
          // can select export privacy before the native parser runs.
          if (exportJobRoutes.some(source =>
            source.method === target.method && source.path === target.path &&
            source.controller === target.controller && source.action === target.action &&
            name === coreRouteName(source.method, source.path)))
            selectPrivateParserFailure(reply);
          prepareRecordMutation(binding, request, reply);
        });
        if (resolved.httpOwners.integrations.some(route => route.declaration.controller === 'webservice/ReportingController'))
          prepareReportingParser(app, rootContext);
        app.addHook('onRequest', editors?.boundary.beforeParsing(admin.beforeParsing) ?? admin.beforeParsing);
        if (editors) app.addHook('onSend', editors.boundary.onSend);
        app.addHook('onSend', admin.onSend);
        if (jobPrivacy) prepareJobPrivacy(app);
        app.addHook('preValidation', admin.beforeAuthentication);
        authentication = await prepareNativeAuthentication(app, input.authentication());
        prepareIntegrationIdentity(app, authentication);
        if (observeMcp) {
          const { actor } = authentication;
          app.addHook('preValidation', async request => {
            if (browserMcp(request)) observeMcp(request, actor(request));
          });
          app.addHook('onSend', async (request, reply, payload) => {
            if (browserMcp(request)) reply.header('Cache-Control', 'no-store');
            return payload;
          });
        }
        prepareFormDelivery(app, owner, settings.session, authentication.actor);
        resolved.bindIdentityHost(authentication.actor, portal.generationModels, portal.generationProfiles);
        const { accounts } = authentication;
        app.get(rootContext + '/csrfToken', csrf.token);
        const authenticationInput = {
          identity: input.authentication().identity,
          validContext: input.login.validContext,
          brandId: input.login.brandId,
          postLoginPath: input.login.postLoginPath,
          credentialFields: input.login.credentialFields,
          audit: input.login.audit,
          recordSuccessfulLogin: result => accounts.recordSuccessfulLogin(result),
          loginFailure: input.login.loginFailure,
          renderAuthenticationFailure:
            input.login.renderAuthenticationFailure ??
            (pages
              ? async (request, reply, reason) => {
                  const params = request.params && typeof request.params === 'object' ? request.params : {};
                  request.params = {
                    ...params,
                    branding: ('branding' in params ? params.branding : undefined) ?? request.session.branding ?? portal.config.auth.defaultBrand,
                    portal: ('portal' in params ? params.portal : undefined) ?? request.session.portal ?? portal.config.auth.defaultPortal,
                  };
                  await policies.brandingandportal(request, reply);
                  if (httpReplySubmitted(reply)) return;
                  await policies.browseractor(request, reply);
                  if (httpReplySubmitted(reply)) return;
                  return sendPageError(
                    request,
                    reply,
                    pages.rendering,
                    () => csrf.generateToken(request),
                    403,
                    {
                      message: 'error-auth',
                      detailedMessage:
                        reason === 'authorized-email-denied'
                          ? reason
                          : 'There was an issue with your user credentials, please try again.',
                    }
                  );
                }
              : undefined),
          ...settings.login,
          sessionCookie: {
            name: portal.config.redboxSession.name ?? 'redbox.sid',
            ...portal.config.redboxSession.cookie,
          },
          csrf: csrf.protect,
        } satisfies ProductionAuthenticationRoutesInput;
        if (pages)
          pages.authentication = createNativeAuthenticationActions(authentication, authenticationInput);
        else installNativeAuthenticationRoutes(app, authentication, authenticationInput);
        if (resolved.raw?.companion)
          prepareCompanionRoutes(app, {
            uploads: resolved.raw.companion,
            rootContext,
            path: portal.config.companion.route,
            appUrl: portal.config.server.publicUrl,
            trustProxy: typeof trustProxy === 'number' ? (_address, hop) => hop < trustProxy : trustProxy,
            defaultBrand: portal.config.auth.defaultBrand,
            defaultPortal: portal.config.auth.defaultPortal,
            policies,
            policyConfiguration: resolved.policyConfiguration,
            csrf,
            audit: (actor, action, context) => portal.data.users.get().addUserAuditEvent(actor, action, context),
          });
      },
    },
  } satisfies ProductionControllerHostOptions);
  return {
    host,
    resolved,
    policyConfiguration: resolved.policyConfiguration,
    scope: resolved.scope,
  };
}
