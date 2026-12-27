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
import { createControllerHost } from '../../http/fastify/composition';
import { createNativePolicies, type NativePolicyInput } from '../../http/fastify/policies';
import { createNativeCsrf } from '../../http/fastify/csrf';
import { prepareNativeSessions, type NativeSessionConfiguration } from '../../http/fastify/session';
import {
  prepareNativeAuthentication,
  installNativeAuthenticationRoutes,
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
  const policies = createNativePolicies({
    ...input.policies,
    rootContext,
    portals: settings.portals,
    loginPath: settings.loginPath,
    authenticate: request => {
      if (!authentication) throw new Error('Authentication has not been prepared');
      return authenticateIntegrationRequest(request, authentication);
    },
  } satisfies ProductionPolicyInput, admin);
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
    if (ownsIdentityValidation(route, resolved.controllerPlan.controllers)) return true;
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
    rawUploadRoutes: resolved.httpOwners.uploads,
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
    actionPreparation: resolved.actionPreparation,
    guards: async (binding, request, reply) => {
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
      resolveContext: undefined,
      parsers: {
        parserExclusions: [],
        flatFormPrefixes: resolved.raw?.companion ? [rootContext + portal.config.companion.route] : [],
      },
      prepare: async (app: FastifyPreparation) => {
        // Preserve the configured HTTPS header for the FM-023 routes, including
        // policy/parser denials. Full page/asset header conversion stays scoped
        // to its later task. Route identities come from executable declarations.
        const sessionNames = new Set(
          [...identityAdministrationDeclarations, ...mutationDeclarations, ...integrationDeclarations, ...recordQueryReadDeclarations]
            .map(route => coreRouteName(route.method, route.path))
        );
        const referenceNames = new Set([
          ...sessionNames,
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
              if (referenceName(request) !== undefined) reply.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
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
        app.addHook('onRequest', admin.beforeParsing);
        app.addHook('onSend', admin.onSend);
        if (jobPrivacy) prepareJobPrivacy(app);
        app.addHook('preValidation', admin.beforeAuthentication);
        authentication = await prepareNativeAuthentication(app, input.authentication());
        prepareIntegrationIdentity(app, authentication);
        prepareFormDelivery(app, owner, settings.session, authentication.actor);
        resolved.bindIdentityHost(authentication.actor, portal.generationModels, portal.generationProfiles);
        const { accounts } = authentication;
        app.get(rootContext + '/csrfToken', csrf.token);
        installNativeAuthenticationRoutes(app, authentication, {
          identity: input.authentication().identity,
          validContext: input.login.validContext,
          brandId: input.login.brandId,
          postLoginPath: input.login.postLoginPath,
          credentialFields: input.login.credentialFields,
          audit: input.login.audit,
          recordSuccessfulLogin: result => accounts.recordSuccessfulLogin(result),
          loginFailure: input.login.loginFailure,
          renderAuthenticationFailure: input.login.renderAuthenticationFailure,
          ...settings.login,
          sessionCookie: {
            name: portal.config.redboxSession.name ?? 'redbox.sid',
            ...portal.config.redboxSession.cookie,
          },
          csrf: csrf.protect,
        } satisfies ProductionAuthenticationRoutesInput);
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
