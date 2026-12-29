import type { createNativeAdminGuards, NativeAdminInput } from '../../../src/http/fastify/adminPolicies';
import type { PortalLoginSettings } from '../../../src/application/portal/httpPlan';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sinon from 'sinon';
import type { ExtensionResolutionV2Options, loadInstalledExtensionProvidersV2 } from '../../../src/extensions/v2';
import type { ControllerHostOptions } from '../../../src/http/fastify/composition';
import type { FastifyHostOptions } from '../../../src/http/fastify/FastifyHost';
import type { NativePolicyInput } from '../../../src/http/fastify/policies';
import type { NativeCsrfInput } from '../../../src/http/fastify/csrf';
import type { NativeParserOptions } from '../../../src/http/fastify/parsers';
import type { SafeHttpObservers } from '../../../src/http/fastify/responses';
import type { NativeAuthenticationRoutesInput } from '../../../src/http/fastify/authentication';
import type { prepareNativeAuthentication } from '../../../src/http/fastify/authentication';
import type { NativeIdentityProvidersInput } from '../../../src/http/fastify/identityProviders';
import type { apiRouteRegistrations, composeRoutes } from '../../../src/http/fastify/routes';
import type { composeHttpFallbacks } from '../../../src/http/fastify/fallbacks';
import type { composeHttpHooks } from '../../../src/http/fastify/hooks';
import type { composeControllers } from '../../../src/http/fastify/registration';
import type { HttpRouteRegistry, CoreNamespaceConfiguration } from '../../../src/http/fastify/registry';
import type { ResolvedPortalInstallation, PortalFastifySelection } from '../../../src/application/portal/installation';
import type { createPortalFastifyHost } from '../../../src/application/portal/host';
import { packed, fixture, login } from './pilotMongoFixture';

type Check = (value: unknown) => void;
const same =
  (expected: unknown): Check =>
  value =>
    assert.strictEqual(value, expected);
const equal =
  (expected: unknown): Check =>
  value =>
    assert.deepEqual(value, expected);
const callable: Check = value => assert.equal(typeof value, 'function');
/** Every accepted key has an assertion. Adding even an optional input to the
 * underlying API makes these tables fail tsc until its production selection is audited.
 */
function inputs<T>(actual: object, checks: Record<keyof T, Check>) {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(checks).sort());
  for (const [key, check] of Object.entries<Check>(checks)) check(Reflect.get(actual, key));
}
export function productionCompositionInputCases() {
  it('supplies every production resolver/host/security input explicitly from the selected installation', async () => {
    const requireInstalled = createRequire(packed.directory + '/package.json');
    const module = (name: string) =>
      requireInstalled(packed.directory + '/node_modules/@researchdatabox/redbox-core/dist/' + name + '.js');
    const sandbox = sinon.createSandbox();
    const bootstrap = sandbox.spy(module('application/portal/application'), 'createPortalFastifyApplication');
    const productionHost = sandbox.spy(module('application/portal/host'), 'createPortalFastifyHost');
    const load = sandbox.spy(module('extensions/v2'), 'loadInstalledExtensionProvidersV2');
    const resolve = sandbox.spy(module('extensions/v2'), 'resolveExtensionsV2');
    const api = sandbox.spy(module('http/fastify/routes'), 'apiRouteRegistrations');
    const routes = sandbox.spy(module('http/fastify/routes'), 'composeRoutes');
    const controllers = sandbox.spy(module('http/fastify/registration'), 'composeControllers');
    const hooks = sandbox.spy(module('http/fastify/hooks'), 'composeHttpHooks');
    const fallbacks = sandbox.spy(module('http/fastify/fallbacks'), 'composeHttpFallbacks');
    const registry = sandbox.spy(module('http/fastify/registry'), 'HttpRouteRegistry');
    const host = sandbox.spy(module('http/fastify/composition'), 'createControllerHost');
    const transport = sandbox.spy(module('http/fastify/FastifyHost'), 'FastifyHost');
    const admin = sandbox.spy(module('http/fastify/adminPolicies'), 'createNativeAdminGuards');
    const policies = sandbox.spy(module('http/fastify/policies'), 'createNativePolicies');
    const bindSecurity = sandbox.spy(module('http/fastify/policies'), 'bindNativeRouteSecurity');
    const csrf = sandbox.spy(module('http/fastify/csrf'), 'createNativeCsrf');
    const parsers = sandbox.spy(module('http/fastify/parsers'), 'prepareNativeParsers');
    const errors = sandbox.spy(module('http/fastify/responses'), 'installSafeHttpErrors');
    const sessions = sandbox.spy(module('http/fastify/session'), 'prepareNativeSessions');
    const authentication = sandbox.spy(module('http/fastify/authentication'), 'prepareNativeAuthentication');
    // The CommonJS re-export in integrations is a getter. Spy on the defining module.
    const integrationIdentity = sandbox.spy(module('http/fastify/observedIdentity'), 'prepareIntegrationIdentity');
    assert.strictEqual(module('http/fastify/integrations').prepareIntegrationIdentity, integrationIdentity);
    const forms = sandbox.spy(module('http/fastify/formDelivery'), 'prepareFormDelivery');
    const providers = sandbox.spy(module('http/fastify/identityProviders'), 'prepareNativeIdentityProviders');
    const loginRoutes = sandbox.spy(module('http/fastify/authentication'), 'installNativeAuthenticationRoutes');
    try {
      const f = await fixture(true, {
        policyConfiguration: { '*': true, ProbeController: { read: false } },
        server: {
          rootContext: '/composition',
          trustProxy: true,
          stopDeadlineMs: 23456,
          publicUrl: 'https://selected.example.invalid',
        },
        session: { name: 'composition.sid', collection: 'compositionSessions' },
        portals: ['rdmp', 'research'],
        auth: {
          loginPath: 'selected-login',
          postLogoutRedir: '/selected-logout',
          logoutOrigins: ['https://logout.example.invalid'],
        } satisfies Pick<PortalLoginSettings, 'loginPath' | 'postLogoutRedir' | 'logoutOrigins'>,
        companion: { enabled: false, route: '/selected-companion', server: { path: '/selected-companion-server' } },
      });
      try {
        assert('portal' in f);
        const selected = bootstrap.firstCall.args[0];
        const resolved = f.nativePlan!.resolved;
        const configuration = f.portal.config;
        const resolver = resolve.firstCall.args[1];
        const resolution = await resolve.firstCall.returnValue;
        const composed = host.firstCall.args[1];
        const security = composed.security;
        for (const spy of [
          bootstrap,
          productionHost,
          load,
          resolve,
          routes,
          controllers,
          hooks,
          fallbacks,
          registry,
          host,
          transport,
          policies,
          admin,
          bindSecurity,
          csrf,
          parsers,
          errors,
          sessions,
          authentication,
          integrationIdentity,
          forms,
          providers,
          loginRoutes,
        ])
          assert.equal(spy.callCount, 1);
        assert.strictEqual(load.firstCall.args[0], packed.application);
        inputs<NonNullable<Parameters<typeof loadInstalledExtensionProvidersV2>[1]>>(load.firstCall.args[1], {
          includeDevDependencies: same(false),
          core: same(undefined),
        });
        assert.strictEqual(resolved.policyConfiguration, selected.http.policyConfiguration);
        const prepared = productionHost.firstCall.args[1];
        inputs<PortalFastifySelection>(selected.http, {
          declarations: same(selected.http.declarations),
          progress: same(false),
          pages: same(undefined),
          actions: same(undefined),
          policyConfiguration: same(resolved.policyConfiguration),
          portals: equal(resolved.portals),
          bindings: callable,
        });
        inputs<Parameters<typeof createPortalFastifyHost>[1]>(prepared, {
          authentication: callable,
          login: same(prepared.login),
          policies: same(prepared.policies),
          prepare: same(undefined),
        });
        assert.deepEqual(resolved.hookLoadPriority, ['a-replacement']);
        assert.deepEqual(
          resolved.providers.map(p => p.name),
          ['core', 'fm019-api2-pilot', 'z-base', 'a-replacement']
        );
        assert.strictEqual(resolve.firstCall.args[0][1], (await load.firstCall.returnValue).providers[0]);
        inputs<ResolvedPortalInstallation>(resolved, {
          brandingUploadInput: value => {
            assert(value && typeof value === 'object');
            for (const key of ['branding', 'logos', 'staging', 'multipart', 'log', 'faceMaxBytes', 'audit']) assert(key in value);
          },
          downloadInput: value => {
            assert(value && typeof value === 'object');
            for (const key of ['records', 'datastream', 'log']) assert(key in value);
          },
          ownership: value => {
            assert(value && typeof value === 'object' && 'declarations' in value && 'configuration' in value);
            assert(Array.isArray(value.declarations) && value.declarations.length > 0);
            assert.strictEqual(value.configuration, resolved.policyConfiguration);
          },
          mcp: same(undefined),
          raw: same(undefined),
          bindIdentityHost: callable,
          bindGeneration: callable,
          guardRead: callable,
          pages: same(undefined),
          editors: same(undefined),
          pageDeclaration: same(undefined),
          assetCache: value => assert(value instanceof module('http/brandingDeliveryCache').BrandingDeliveryCache),
          rawDeclaration: same(undefined),
          actionPreparation: value => {
            assert(value && typeof value === 'object' && 'applies' in value && 'run' in value);
            assert.equal(typeof value.applies, 'function');
            assert.equal(typeof value.run, 'function');
          },
          httpOwners: equal({
            downloads: [],
            uploads: [],
            brandingUploads: [],
            resumableUploads: [],
            progress: [],
            guardedReads: [],
            schemaReads: [],
            identities: [],
            integrations: [],
            mutations: [],
            metadataUpdates: resolved.routePlan.routes.filter(
              route =>
                route.declaration.controller === 'webservice/RecordController' &&
                route.declaration.action === 'updateMeta'
            ),
          }),
          providers: same(resolution.providers),
          modules: same(resolution.modules),
          moduleNames: same(resolution.moduleNames),
          migrations: same(resolution.migrations),
          bootstrap: same(resolution.bootstrap),
          views: same(resolution.views),
          assets: same(resolution.assets),
          controllerRegistrations: same(resolution.controllerRegistrations),
          routeRegistrations: same(resolution.routeRegistrations),
          hookRegistrations: same(resolution.hookRegistrations),
          fallbackRegistrations: same(resolution.fallbackRegistrations),
          controllerPlan: same(resolution.controllerPlan),
          routePlan: same(resolution.routePlan),
          hookPlan: same(resolution.hookPlan),
          fallbackPlan: same(resolution.fallbackPlan),
          registry: same(resolution.registry),
          bindings: same(resolver.bindings),
          routing: same(resolver.routing),
          policyConfiguration: same(resolver.apiConfiguration),
          portals: equal(selected.http.portals),
          hookLoadPriority: equal(resolver.hookLoadPriority),
          fallbackReservedPrefixes: same(resolver.fallbackReservedPrefixes),
          namespaceConfiguration: same(resolver.namespaceConfiguration),
          scope: equal({
            included: resolver.coreRoutes.map((route: object) => Reflect.get(route, 'declaration').name),
            excluded: 'All other unselected core families',
          }),
        });
        assert.equal(resolved.httpOwners.metadataUpdates.length, 1);
        const update = resolved.httpOwners.metadataUpdates[0]!;
        assert(resolved.routePlan.routes.includes(update));
        assert.equal(update.effectiveCsrf, 'apiProtect');
        assert(!update.effectivePolicies.includes(false));
        assert(resolved.routePlan.bindings.some(binding => binding.route === update && binding.kind === 'action'));
        inputs<ExtensionResolutionV2Options>(resolver, {
          hookLoadPriority: equal(resolved.hookLoadPriority),
          bindings: same(resolved.bindings),
          routing: same(resolved.routing),
          coreRoutes: same(api.firstCall.returnValue),
          apiConfiguration: same(selected.http.policyConfiguration),
          fallbackReservedPrefixes: same(resolved.fallbackReservedPrefixes),
          namespaceConfiguration: same(resolved.namespaceConfiguration),
        });
        inputs<NonNullable<Parameters<typeof apiRouteRegistrations>[0]>>(api.firstCall.args[0], {
          declarations: equal(selected.http.declarations),
          configuration: same(selected.http.policyConfiguration),
          provider: same('@researchdatabox/redbox-core'),
        });
        // Appending a selected integration route may create a new array; every
        // canonical API declaration itself still has exactly the selected identity.
        selected.http.declarations.forEach((declaration: object, index: number) =>
          assert.strictEqual(api.firstCall.args[0].declarations[index], declaration)
        );
        // Every installed API must use the same selected configuration as core.
        for (const call of api.getCalls().slice(1)) {
          inputs<NonNullable<Parameters<typeof apiRouteRegistrations>[0]>>(call.args[0], {
            declarations: equal([call.returnValue[0].declaration.api]),
            configuration: same(selected.http.policyConfiguration),
            provider: same('fm019-api2-pilot'),
          });
        }
        assert.strictEqual(routes.firstCall.args[0], resolved.routeRegistrations);
        inputs<Parameters<typeof composeRoutes>[1]>(routes.firstCall.args[1], {
          rootContext: same(configuration.server.rootContext),
          policyNames: same(module('http/fastify/policies').nativePolicyNames),
          legacyOrder: same(true),
          precedence: equal(
            module('http/fastify/precedence').coreRoutePrecedence.filter(
              (entry: { winner: string; over: string }) =>
                resolver.coreRoutes.some((route: object) => Reflect.get(route, 'declaration').name === entry.winner) &&
                resolver.coreRoutes.some((route: object) => Reflect.get(route, 'declaration').name === entry.over)
            )
          ),
        });
        const routePlan = await routes.firstCall.returnValue;
        const fallbackPlan = fallbacks.firstCall.returnValue;
        assert.strictEqual(resolved.routePlan, routePlan);
        assert.strictEqual(resolved.fallbackPlan, fallbackPlan);
        // Rebuild the pre-listen ownership table. The live registry now also contains
        // native handlers captured during preparation, after security was bound.
        const { StaticOwnershipTable }: typeof import('../../../src/http/fastify/staticOwnership') =
          module('http/fastify/staticOwnership');
        assert(resolved.registry.ownership instanceof StaticOwnershipTable);
        const ownership = new StaticOwnershipTable(
          resolved.ownership.declarations,
          resolved.policyConfiguration,
          configuration.server.rootContext,
          resolved.routePlan,
          resolved.fallbackPlan.routes
        );
        const selectedRoutes = [...resolved.routePlan.routes, ...resolved.fallbackPlan.routes];
        const deferred = ownership.routes.filter(route => !selectedRoutes.includes(route));
        const grids = deferred.filter(route => route.declaration.controller === 'SavedGridController');
        const emails = deferred.filter(route =>
          route.declaration.controller === 'EmailTemplateAdminController' && route.declaration.action !== 'page'
        );
        assert.equal(grids.length, 7);
        assert.equal(emails.length, 17);
        const guarded = deferred.map(route => {
          const required = grids.includes(route)
            ? ['nocache', 'brandingandportal', 'browseractor', 'gridadmin', 'namedquerymutationcsrf', 'checkauth']
            : emails.includes(route)
              ? ['nocache', 'brandingandportal', 'browseractor', 'emailtemplateadmin', 'checkauth']
              : undefined;
          if (!required) return route;
          const extra = route.effectivePolicies.filter(policy => policy === false || !required.includes(policy));
          return { ...route, effectivePolicies: [...required, ...extra] };
        });
        assert.deepEqual(bindSecurity.firstCall.args, [
          { routes: [...selectedRoutes, ...guarded] },
          policies.firstCall.returnValue,
          csrf.firstCall.returnValue,
          undefined,
        ]);
        assert.strictEqual(bindSecurity.firstCall.args[1], policies.firstCall.returnValue);
        assert.strictEqual(bindSecurity.firstCall.args[2], csrf.firstCall.returnValue);
        const controllerArguments: Required<Parameters<typeof composeControllers>> = [
          resolved.controllerRegistrations,
          resolved.bindings,
          [...routePlan.routes, ...fallbackPlan.routes].map(route => route.declaration),
          resolved.moduleNames,
        ];
        assert.deepEqual(controllers.firstCall.args, controllerArguments);
        for (const index of [0, 1, 3])
          assert.strictEqual(controllers.firstCall.args[index], controllerArguments[index]);
        assert(resolved.moduleNames.includes('PilotModule'));
        const hookArguments: Required<Parameters<typeof composeHttpHooks>> = [
          resolved.hookRegistrations,
          routePlan.targets,
        ];
        assert.deepEqual(hooks.firstCall.args, hookArguments);
        for (const index of [0, 1]) assert.strictEqual(hooks.firstCall.args[index], hookArguments[index]);
        const fallbackArguments: Required<Parameters<typeof composeHttpFallbacks>> = [
          resolved.fallbackRegistrations,
          routePlan,
          resolver.routing,
          resolved.registry,
        ];
        assert.deepEqual(fallbacks.firstCall.args, fallbackArguments);
        assert.strictEqual(fallbacks.firstCall.args[0], resolved.fallbackRegistrations);
        assert.strictEqual(fallbacks.firstCall.args[1], routePlan);
        // The shared routing selection also supplies every fallback composition input.
        for (const key of Object.keys({ policyNames: true, rootContext: true } satisfies Record<
          keyof Parameters<typeof composeHttpFallbacks>[2],
          boolean
        >))
          assert.strictEqual(Reflect.get(fallbacks.firstCall.args[2], key), resolver.routing[key]);
        assert.strictEqual(fallbacks.firstCall.args[3], resolved.registry);
        const registryArguments: Required<ConstructorParameters<typeof HttpRouteRegistry>> = [
          configuration.server.rootContext,
          resolved.fallbackReservedPrefixes,
          resolved.namespaceConfiguration,
          routePlan.targets,
        ];
        assert.deepEqual(registry.firstCall.args, registryArguments);
        for (const index of [1, 2, 3]) assert.strictEqual(registry.firstCall.args[index], registryArguments[index]);
        assert.deepEqual(resolved.namespaceConfiguration, {
          companion: { route: '/selected-companion', server: { path: '/selected-companion-server' } },
        });
        inputs<CoreNamespaceConfiguration>(resolved.namespaceConfiguration, {
          companion: equal({ route: '/selected-companion', server: { path: '/selected-companion-server' } }),
        });
        for (const path of ['/selected-companion', '/selected-companion-server']) {
          assert(resolved.fallbackReservedPrefixes.includes(path));
          assert(resolved.registry.namespaces().some(entry => entry.path === '/composition' + path));
        }
        inputs<ControllerHostOptions>(composed, {
          ownership: same(resolved.ownership),
          mcp: same(undefined),
          hostname: same(configuration.server.hostname),
          port: same(configuration.server.port),
          stopDeadlineMs: same(configuration.server.stopDeadlineMs),
          trustProxy: same(configuration.server.trustProxy),
          owner: same(f.owner),
          routeRegistry: same(resolved.registry),
          logger: same(transport.firstCall.args[1].logger),
          // This pilot selects metadata and extension routes only. Replacements must
          // retain generic request validation even when their controller is overridden.
          actionValidationRoutes: equal([]),
          rawUploadRoutes: same(resolved.httpOwners.uploads),
          brandingUploadRoutes: same(resolved.httpOwners.brandingUploads),
          brandingUploadInput: same(undefined),
          rawUploadInput: same(undefined),
          prepareIntegrations: callable,
          composition: same(resolved),
          controllers: same(resolved.controllerRegistrations),
          bindings: same(resolved.bindings),
          moduleNames: same(resolved.moduleNames),
          routes: same(resolved.routeRegistrations),
          hooks: same(resolved.hookRegistrations),
          fallbacks: same(resolved.fallbackRegistrations),
          fallbackReservedPrefixes: same(resolved.fallbackReservedPrefixes),
          namespaceConfiguration: same(resolved.namespaceConfiguration),
          routing: same(resolved.routing),
          guards: callable,
          pageNotFound: same(undefined),
          staticAsset: same(undefined),
          actionPreparation: same(resolved.actionPreparation),
          security: same(security),
        });
        inputs<FastifyHostOptions>(transport.firstCall.args[1], {
          hostname: same(configuration.server.hostname),
          port: same(configuration.server.port),
          stopDeadlineMs: same(configuration.server.stopDeadlineMs),
          trustProxy: same(configuration.server.trustProxy),
          owner: same(f.owner),
          routeRegistry: same(resolved.registry),
          logger: same(composed.logger),
          prepare: callable,
        });
        inputs<NonNullable<ControllerHostOptions['security']>>(security, {
          policies: same(policies.firstCall.returnValue),
          csrf: same(csrf.firstCall.returnValue),
          observers: same(errors.firstCall.args[1]),
          resolveContext: same(undefined),
          parsers: same(parsers.firstCall.args[1]),
          prepare: callable,
        });
        inputs<NativeParserOptions>(security.parsers, { parserExclusions: equal([]), flatFormPrefixes: equal([]) });
        inputs<SafeHttpObservers>(security.observers, { observe: same(undefined), log: same(undefined) });
        inputs<NativePolicyInput>(policies.firstCall.args[0], {
          branding: same(f.branding),
          pathRules: same(f.portal.data.reference.pathRules),
          portals: equal(['rdmp', 'research']),
          defaultUnauthenticatedRole: same(prepared.policies.defaultUnauthenticatedRole),
          authenticate: callable,
          emitRequestFailure: same(prepared.policies.emitRequestFailure),
          rootContext: same(configuration.server.rootContext),
          loginPath: same(configuration.auth.loginPath),
        });
        assert.strictEqual(policies.firstCall.args[1], admin.firstCall.returnValue);
        inputs<NativeAdminInput>(admin.firstCall.args[0], {
          rootContext: same(configuration.server.rootContext),
          portals: equal(['rdmp', 'research']),
          pathRules: same(f.portal.data.reference.pathRules),
          emailBodyParser: same(configuration.custom?.bodyParser),
          modelBytes: same(configuration.generation.provider.maxRequestBytes),
          csrf: same(csrf.firstCall.returnValue),
          sessionActor: callable,
          adminId: callable,
          figshareEnabled: callable,
          userById: callable,
          translate: callable,
          diagnostic: callable,
        });
        inputs<NonNullable<Parameters<typeof createNativeAdminGuards>[1]>>(admin.firstCall.args[1], {
          sessionMaxAgeMs: same(configuration.redboxSession.cookie?.maxAge),
          noCache: same(configuration.page.noCache),
        });
        inputs<NativeCsrfInput>(csrf.firstCall.args[0], {
          origins: equal([new URL(configuration.server.publicUrl).origin]),
          authenticateBearer: callable,
        });
        assert.strictEqual(sessions.firstCall.args[1], f.owner);
        assert.strictEqual(sessions.firstCall.args[2], configuration.redboxSession);
        assert(sessions.calledBefore(authentication) && authentication.calledBefore(integrationIdentity));
        assert(integrationIdentity.calledBefore(forms) && forms.calledBefore(loginRoutes));
        assert.strictEqual(sessions.firstCall.args[0], authentication.firstCall.args[0]);
        assert.strictEqual(integrationIdentity.firstCall.args[0], authentication.firstCall.args[0]);
        assert.strictEqual(integrationIdentity.firstCall.args[1], await authentication.firstCall.returnValue);
        assert.strictEqual(loginRoutes.firstCall.args[0], authentication.firstCall.args[0]);
        assert.strictEqual(loginRoutes.firstCall.args[1], await authentication.firstCall.returnValue);
        assert.strictEqual(forms.firstCall.args[0], authentication.firstCall.args[0]);
        assert.strictEqual(forms.firstCall.args[1], f.owner);
        assert.strictEqual(forms.firstCall.args[2], configuration.redboxSession);
        assert.strictEqual(forms.firstCall.args[3], (await authentication.firstCall.returnValue).actor);
        assert.equal(typeof f.portal.generationLaunch, 'function');
        assert.equal(typeof f.portal.generationModels, 'function');
        assert.equal(typeof f.portal.generationProfiles, 'function');
        assert.strictEqual(authentication.firstCall.args[1].identity, f.identity);
        const selectedAuthentication = prepared.authentication();
        assert.strictEqual(selectedAuthentication.identity, f.identity);
        assert.strictEqual(selectedAuthentication.accounts, f.accounts);
        inputs<Parameters<typeof prepareNativeAuthentication>[1]>(authentication.firstCall.args[1], {
          identity: same(f.identity),
          accounts: same(f.accounts),
          config: same(selectedAuthentication.config),
          brand: callable,
        });
        const providerInputs = { accounts: true, config: true, brand: true } satisfies Record<
          keyof NativeIdentityProvidersInput,
          boolean
        >;
        for (const key of Object.keys(providerInputs))
          assert.strictEqual(providers.firstCall.args[0][key], authentication.firstCall.args[1][key]);
        const loginInput = loginRoutes.firstCall.args[2];
        inputs<NativeAuthenticationRoutesInput>(loginInput, {
          identity: same(f.identity),
          rootContext: same(configuration.server.rootContext),
          defaultBrand: same(configuration.auth.defaultBrand),
          defaultPortal: same(configuration.auth.defaultPortal),
          validContext: same(prepared.login.validContext),
          brandId: same(prepared.login.brandId),
          postLoginPath: same(prepared.login.postLoginPath),
          postLogoutPath: same(configuration.auth.postLogoutRedir),
          logoutOrigins: same(configuration.auth.logoutOrigins),
          credentialFields: equal(['username', 'password']),
          sessionCookie: equal({ name: configuration.redboxSession.name, ...configuration.redboxSession.cookie }),
          csrf: same(csrf.firstCall.returnValue.protect),
          audit: same(prepared.login.audit),
          recordSuccessfulLogin: callable,
          loginFailure: same(prepared.login.loginFailure),
          renderAuthenticationFailure: same(undefined),
        });
        // Actual requests prove that the audited plans, modules, hooks and policies
        // are installed, rather than merely being passed to an unused function.
        const authenticate = sandbox.spy(f.accounts, 'authenticateLocal');
        const record = sandbox.spy(f.accounts, 'recordSuccessfulLogin');
        const auth = await login(f, true);
        assert.equal(authenticate.callCount, 1);
        assert.equal(record.callCount, 1);
        assert.strictEqual(record.firstCall.args[0], await authenticate.firstCall.returnValue);
        const invalid = await fetch(f.url + '/default/rdmp/institution/publish', {
          method: 'POST',
          headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token, 'Content-Type': 'application/json' },
          body: '{"title":""}',
        });
        assert.equal(invalid.status, 400, 'The replacement must retain generic validation');
        await invalid.text();
        const response = await fetch(f.url + '/default/rdmp/institution/publish', {
          method: 'POST',
          headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token, 'Content-Type': 'application/json' },
          body: '{"title":"selected"}',
        });
        assert.equal(response.status, 200, await response.text());
        assert.equal(response.headers.get('x-pilot-guarded'), 'true');
        const denied = await fetch(f.url + '/installed-probe');
        assert.equal(denied.status, 403);
        assert.equal(denied.headers.get('x-installation-hook'), null);
        await denied.text();
        const fallback = await fetch(f.url + '/installed-fallback/child');
        assert.equal(fallback.status, 200);
        assert.equal(fallback.headers.get('x-installation-hook'), 'selected');
        assert.deepEqual(await fallback.json(), { reached: true });
      } finally {
        await f.close();
      }
    } finally {
      sandbox.restore();
    }
  });
}
