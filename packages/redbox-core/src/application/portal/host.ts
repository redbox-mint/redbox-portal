import { portalCompanion } from './rawHttp.js';
import { datastreamReadGuard } from '../../http/fastify/datastreamReads.js';
import { datastreamReadRoutes } from '../../http/datastreamRoutes.js';
import { compressPublicResponse } from '../../http/fastify/responseCompression.js';
import { relativeAssetPath, serveStaticAsset } from '../../http/fastify/assets.js';
import { sendPageError } from '../../http/fastify/pages.js';
import { httpReplySubmitted } from '../../http/fastify/errorBoundary.js';
import { requestContext } from '../../http/context.js';
import { applyPageHeaders, staticNamespace } from '../../pages/headers.js';
import { requestPathname } from '../../http/fastify/router.js';
import { emailTemplateControllerName } from '../../http/emailRoutes.js';
import { EMAIL_PREVIEW_CSP } from '../../utilities/EmailPreviewFrame.js';
import { integrationDeclarations } from '../../http/integrationRoutes.js';
import { integrationGuard } from '../../http/fastify/integrations.js';
import { mutationGuard } from '../../http/fastify/mutations.js';
import { mutationDeclarations } from '../../http/mutationRoutes.js';
import { recordQueryReadDeclarations } from '../../http/readRoutes.js';
import { identityAdministrationDeclarations } from '../../http/identityRoutes.js';
import { identityAdministrationGuard } from '../../http/fastify/identityAdministration.js';
import { schemaReadPrelude } from '../../http/fastify/readActions.js';
import { referenceReadDeclarations } from '../../http/referenceRoutes.js';
import { coreRouteName } from '../../http/fastify/routes.js';
import type { RouteBinding } from '../../http/fastify/routes.js';
import type { Application } from '../Application.js';
import { portalHttpSettings, type PortalMetadataContext } from './httpPlan.js';
import type { PersistenceOwner } from '../../persistence/owner.js';
import { recordMetadataBodyPrelude } from '../../http/controllers/webservice/RecordController.js';
import { createControllerHost } from '../../http/fastify/composition.js';
import { createNativePolicies, type NativePolicyInput } from '../../http/fastify/policies.js';
import { createNativeCsrf } from '../../http/fastify/csrf.js';
import { prepareNativeSessions, type NativeSessionConfiguration } from '../../http/fastify/session.js';
import {
  prepareNativeAuthentication,
  installNativeAuthenticationRoutes,
  createNativeAuthenticationActions,
  type NativeAuthentication,
  type NativeAuthenticationRoutesInput,
} from '../../http/fastify/authentication.js';
import type { NativeIdentityProvidersInput } from '../../http/fastify/identityProviders.js';
import type { HttpIdentity } from '../../authentication/HttpIdentity.js';
import type { FastifyPreparation } from '../../http/fastify/preparation.js';
import { ownerHttpLogger } from '../../http/fastify/logging.js';
import type {
  ProductionControllerHostOptions,
  ProductionPolicyInput,
  ProductionCsrfInput,
  ProductionAuthenticationRoutesInput,
} from './compositionInputs.js';

import { progressOperationRoutes, progressSocketGrantRoute } from '../../http/progressRoutes.js';
import { prepareCompanionRoutes } from '../../http/integrations/companion/fastify.js';

/** Production Fastify portal assembly with explicit declarations and bindings. */
export async function createPortalFastifyHost(
  portal: PortalMetadataContext & {
    readonly installation: import('./installation.js').ResolvedPortalInstallation;
    readonly application: Application;
    readonly owner: PersistenceOwner;
    readonly data: { readonly users: import('./application.js').PortalApplicationContext['data']['users'] };
    readonly config: {
      readonly companion: import('../../config/companionDefaults.js').CompanionConfig;
      readonly server: import('../../configuration/deployment.js').DeploymentConfiguration['server'];
      readonly redboxSession: NativeSessionConfiguration;
      readonly auth: Pick<
        import('../../config/auth.config.js').AuthBootstrapConfig,
        'defaultBrand' | 'defaultPortal' | 'loginPath' | 'postLogoutRedir' | 'logoutOrigins'
      >;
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
  const policies = createNativePolicies({
    ...input.policies,
    figshareAdministrationEnabled: input.policies.figshareAdministrationEnabled ?? (() => false),
    rootContext,
    portals: settings.portals,
    loginPath: settings.loginPath,
    authenticate: request => {
      if (!authentication) throw new Error('Authentication has not been prepared');
      return authentication.authenticate(request);
    },
  } satisfies ProductionPolicyInput);
  const csrf = createNativeCsrf({
    origins: settings.origins,
    authenticateBearer: token => input.authentication().identity.bearer(token),
  } satisfies ProductionCsrfInput);
  if (resolved.pages) resolved.pages.csrfToken = csrf.generateToken;
  const trustProxy = settings.host.trustProxy;
  const compress = portal.config.server.compression?.enabled === true;
  const hostOptions = {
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
    generationUploadRoutes: resolved.httpOwners.generationUploads,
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
    actionPreparation: resolved.actionPreparation,
    staticAsset: resolved.pages
      ? (request, reply, beforeSend) =>
          serveStaticAsset(
            request,
            reply,
            resolved.pages!.artifacts,
            rootContext,
            {
              publicUrl: portal.config.server.publicUrl,
              sessionMaxAgeMs: portal.config.redboxSession.cookie?.maxAge,
              noCache: resolved.pages!.noCache,
            },
            beforeSend,
            compress
          )
      : undefined,
    pageNotFound: resolved.pages
      ? async (request, reply) => {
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
          for (const policy of [
            policies.nocache,
            policies.brandingandportal,
            policies.browseractor,
            policies.checkauth,
          ]) {
            await policy(request, reply);
            if (httpReplySubmitted(reply)) return;
          }
          const { actor, brand } = requestContext(request);
          if (actor && !actor.roles.some(role => role.brandId === brand.id)) return reply.code(403).send();
          if (Object.values(request.query as Record<string, unknown>).some(value => typeof value !== 'string'))
            return reply.code(400).send();
          return sendPageError(request, reply, resolved.pages!.rendering, () => csrf.generateToken(request), 404);
        }
      : undefined,
    guards: async (binding, request, reply) => {
      if (resolved.httpOwners.downloads.includes(binding.route))
        return datastreamReadGuard(request, reply, resolved.downloadInput, binding.route.declaration.action);
      if (resolved.httpOwners.integrations.includes(binding.route)) return integrationGuard(binding, request, reply);
      if (resolved.httpOwners.identities.includes(binding.route))
        return identityAdministrationGuard(binding, request, reply);
      if (resolved.httpOwners.mutations.includes(binding.route)) return mutationGuard(binding, request, reply);
      if (resolved.httpOwners.schemaReads.includes(binding.route)) return schemaReadPrelude(request, reply);
      if (resolved.httpOwners.metadataUpdates.includes(binding.route)) return recordMetadataBodyPrelude(request, reply);
    },
    security: {
      policies,
      csrf,
      observers: { observe: undefined, log: undefined },
      // Selected policies resolve brand/actor; raw owners prepare their context separately.
      resolveContext: resolved.pages
        ? async (binding, request) => {
            if (
              binding.route.declaration.controller === 'DynamicAssetController' &&
              binding.route.declaration.path === '/dynamic/:asset'
            )
              Object.assign(request.params as object, {
                branding: request.session.branding ?? portal.config.auth.defaultBrand,
                portal: request.session.portal ?? portal.config.auth.defaultPortal,
              });
          }
        : undefined,
      parsers: {
        parserExclusions: [],
        flatFormPrefixes: portalCompanion(resolved.raw) ? [rootContext + portal.config.companion.route] : [],
      },
      prepare: async (app: FastifyPreparation) => {
        app.addHook('onSend', async (request, reply, payload) => {
          const route = (request.routeOptions.config as { redboxRoute?: RouteBinding }).redboxRoute?.route.declaration;
          if (route?.controller === emailTemplateControllerName) {
            reply.header('Cache-Control', 'no-store');
            if (route.action === 'previewFrame') {
              reply.removeHeader('Content-Security-Policy-Report-Only');
              reply.headers({
                'Content-Security-Policy': EMAIL_PREVIEW_CSP,
                'X-Content-Type-Options': 'nosniff',
                'Referrer-Policy': 'no-referrer',
              });
            }
          }
          return payload;
        });
        if (resolved.pages)
          app.addHook('onRequest', async (request, reply) => {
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
                set: (name: string | Record<string, string>, value?: string) =>
                  typeof name === 'string' ? reply.header(name, value!) : reply.headers(name),
                removeHeader: name => reply.removeHeader(name),
              },
              {
                publicUrl: portal.config.server.publicUrl,
                sessionMaxAgeMs: portal.config.redboxSession.cookie?.maxAge,
                noCache: resolved.pages!.noCache,
              }
            );
          });
        if (resolved.pages)
          app.addHook('onSend', async (request, reply, payload) => {
            if (reply.statusCode === 404 && (request.method === 'GET' || request.method === 'HEAD')) {
              const path = relativeAssetPath(request.raw.url ?? request.url, rootContext);
              if (path && staticNamespace(path)) {
                reply.headers({
                  'Cache-Control': 'no-cache, no-store, must-revalidate',
                  Pragma: 'no-cache',
                  Expires: '0',
                });
              }
            }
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
        // Preserve the configured HTTPS header for the FM-023 routes, including
        // policy/parser denials. Full page/asset header conversion stays scoped
        // to its later task. Route identities come from executable declarations.
        const referenceNames = new Set(
          [
            ...referenceReadDeclarations,
            ...recordQueryReadDeclarations,
            ...datastreamReadRoutes,
            ...identityAdministrationDeclarations,
            ...mutationDeclarations,
            ...integrationDeclarations,
            ...progressOperationRoutes,
            progressSocketGrantRoute,
          ].map(route => coreRouteName(route.method, route.path))
        );
        const selectedReferenceNames = new Set(
          resolved.routePlan.routes
            .filter(route => referenceNames.has(route.declaration.name))
            .map(route => route.declaration.name)
        );
        if (selectedReferenceNames.size) {
          const sessionEndNames = new Set(
            [
              ...identityAdministrationDeclarations,
              ...mutationDeclarations,
              ...integrationDeclarations,
              ...datastreamReadRoutes,
            ].map(route => coreRouteName(route.method, route.path))
          );
          const referenceRequest = (request: import('fastify').FastifyRequest) => {
            const binding = (request.routeOptions.config as { redboxRoute?: RouteBinding }).redboxRoute;
            return !!binding && selectedReferenceNames.has(binding.route.declaration.name);
          };
          if (new URL(portal.config.server.publicUrl).protocol === 'https:')
            app.addHook('onRequest', async (request, reply) => {
              if (referenceRequest(request)) reply.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
            });
          app.addHook('onSend', async (request, reply, payload) => {
            const binding = (request.routeOptions.config as { redboxRoute?: RouteBinding }).redboxRoute;
            // Express's empty end is chunked while express-session awaits a
            // save/touch. A fresh untouched session instead ends with length 0.
            const sessionEnd =
              binding &&
              sessionEndNames.has(binding.route.declaration.name) &&
              request.session &&
              (request.session.isPersisted() || request.session.isModified() || settings.session.saveUninitialized);
            // Match production Express only for this conversion scope. The owned
            // empty stream still reaches send hooks as an absent entity, and a
            // replacement payload retains Fastify's ordinary length handling.
            if (
              referenceRequest(request) &&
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
        const sessions = await prepareNativeSessions(app, owner, settings.session);
        if (compress) app.addHook('onSend', compressPublicResponse);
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
        authentication = await prepareNativeAuthentication(app, input.authentication());
        app.get(rootContext + '/csrfToken', csrf.token);
        const authenticationInput = {
          identity: input.authentication().identity,
          validContext: input.login.validContext,
          brandId: input.login.brandId,
          postLoginPath: input.login.postLoginPath,
          credentialFields: input.login.credentialFields,
          audit: input.login.audit,
          loginFailure: input.login.loginFailure,
          renderAuthenticationFailure:
            input.login.renderAuthenticationFailure ??
            (resolved.pages
              ? async (request, reply, reason) => {
                  const params = request.params as Record<string, unknown>;
                  request.params = {
                    ...params,
                    branding: params.branding ?? request.session.branding ?? portal.config.auth.defaultBrand,
                    portal: params.portal ?? request.session.portal ?? portal.config.auth.defaultPortal,
                  };
                  await policies.brandingandportal(request, reply);
                  if (httpReplySubmitted(reply)) return;
                  await policies.browseractor(request, reply);
                  return sendPageError(
                    request,
                    reply,
                    resolved.pages!.rendering,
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
        if (resolved.pages)
          resolved.pages.authentication = createNativeAuthenticationActions(authentication, authenticationInput);
        else installNativeAuthenticationRoutes(app, authentication, authenticationInput);
        if (portalCompanion(resolved.raw))
          prepareCompanionRoutes(app, {
            uploads: portalCompanion(resolved.raw)!,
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
  } satisfies ProductionControllerHostOptions;
  const host = await createControllerHost(application, hostOptions, resolved.routePlugins(policies));
  return {
    host,
    resolved,
    policyConfiguration: resolved.policyConfiguration,
    scope: resolved.scope,
  };
}
