import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { capturePackedComposition } from './packedCompositionObserver.js';
import type { ExtensionResolutionV2Options, loadInstalledExtensionProvidersV2 } from '../../../src/extensions/v2.js';
import type { ControllerHostOptions } from '../../../src/http/fastify/composition.js';
import type { FastifyHostOptions } from '../../../src/http/fastify/FastifyHost.js';
import type { NativePolicyInput } from '../../../src/http/fastify/policies.js';
import type { NativeCsrfInput } from '../../../src/http/fastify/csrf.js';
import type { NativeParserOptions } from '../../../src/http/fastify/parsers.js';
import type { SafeHttpObservers } from '../../../src/http/fastify/responses.js';
import type { NativeAuthenticationRoutesInput } from '../../../src/http/fastify/authentication.js';
import type { prepareNativeAuthentication } from '../../../src/http/fastify/authentication.js';
import type { NativeIdentityProvidersInput } from '../../../src/http/fastify/identityProviders.js';
import type { apiRouteRegistrations, composeRoutes } from '../../../src/http/fastify/routes.js';
import type { composeHttpFallbacks } from '../../../src/http/fastify/fallbacks.js';
import type { composeHttpHooks } from '../../../src/http/fastify/hooks.js';
import type { composeControllers } from '../../../src/http/fastify/registration.js';
import type { HttpRouteRegistry, CoreNamespaceConfiguration } from '../../../src/http/fastify/registry.js';
import type {
  ResolvedPortalInstallation,
  PortalFastifySelection,
} from '../../../src/application/portal/installation.js';
import type { createPortalFastifyHost } from '../../../src/application/portal/host.js';
import { packed, fixture, login } from './pilotMongoFixture.js';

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
    const capture = capturePackedComposition();
    try {
      const f = await fixture(true, {
        routePrecedence: [],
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
        },
        companion: { enabled: false, route: '/selected-companion', server: { path: '/selected-companion-server' } },
      });
      try {
        assert('portal' in f);
        const bootstrap = capture.calls('createPortalFastifyApplication');
        const productionHost = capture.calls('createPortalFastifyHost');
        const load = capture.calls('loadInstalledExtensionProvidersV2');
        const resolve = capture.calls('resolveExtensionsV2');
        const api = capture.calls('apiRouteRegistrations');
        const routes = capture.calls('composeRoutes');
        const controllers = capture.calls('composeControllers');
        const hooks = capture.calls('composeHttpHooks');
        const fallbacks = capture.calls('composeHttpFallbacks');
        const registry = capture.calls('HttpRouteRegistry');
        const host = capture.calls('createControllerHost');
        const transport = capture.calls('FastifyHost');
        const policies = capture.calls('createNativePolicies');
        const bindSecurity = capture.calls('bindNativeRouteSecurity');
        const csrf = capture.calls('createNativeCsrf');
        const parsers = capture.calls('prepareNativeParsers');
        const errors = capture.calls('installSafeHttpErrors');
        const sessions = capture.calls('prepareNativeSessions');
        const authentication = capture.calls('prepareNativeAuthentication');
        const providers = capture.calls('prepareNativeIdentityProviders');
        const loginRoutes = capture.calls('installNativeAuthenticationRoutes');
        const selected = bootstrap[0].args[0];
        const resolved = f.nativePlan!.resolved;
        const configuration = f.portal.config;
        const resolver = resolve[0].args[1];
        const resolution = await resolve[0].returnValue;
        const composed = host[0].args[1];
        const security = composed.security;
        for (const calls of [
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
          bindSecurity,
          csrf,
          parsers,
          errors,
          sessions,
          authentication,
          providers,
          loginRoutes,
        ])
          assert.equal(calls.length, 1);
        assert.strictEqual(load[0].args[0], packed.application);
        inputs<NonNullable<Parameters<typeof loadInstalledExtensionProvidersV2>[1]>>(load[0].args[1], {
          includeDevDependencies: same(false),
          core: same(undefined),
        });
        assert.strictEqual(resolved.policyConfiguration, selected.http.policyConfiguration);
        const prepared = productionHost[0].args[1];
        inputs<PortalFastifySelection>(selected.http, {
          declarations: same(selected.http.declarations),
          routePrecedence: same(selected.http.routePrecedence),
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
        assert.strictEqual(resolve[0].args[0][1], (await load[0].returnValue).providers[0]);
        inputs<ResolvedPortalInstallation>(resolved, {
          routePlugins: callable,
          brandingUploadInput: value => {
            // The multipart getter is lazy when this installation has no upload routes.
            assert(value && typeof value === 'object' && 'faceMaxBytes' in value);
            assert.deepEqual(Object.keys(value).toSorted(), [
              'audit',
              'branding',
              'faceMaxBytes',
              'log',
              'multipart',
              'staging',
            ]);
            assert.equal(value.faceMaxBytes, configuration.branding.typefaceFaceMaxBytes);
          },
          downloadInput: value => {
            assert(value && typeof value === 'object');
            for (const key of ['records', 'datastream', 'log']) assert(key in value);
          },
          ownership: value => {
            assert(value && typeof value === 'object' && 'declarations' in value && 'configuration' in value);
            assert.strictEqual(value.configuration, resolved.policyConfiguration);
          },
          raw: same(undefined),
          pages: same(undefined),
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
            generationUploads: [],
            resumableUploads: [],
            progress: [],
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
        inputs<ExtensionResolutionV2Options>(resolver, {
          hookLoadPriority: equal(resolved.hookLoadPriority),
          bindings: same(resolved.bindings),
          routing: same(resolved.routing),
          orderRoutesByPrecedence: same(!!selected.http.routePrecedence?.length),
          coreRoutes: equal(
            api[0].returnValue.map((route: object) => ({
              ...route,
              effectiveCsrf: Reflect.get(route, 'declaration').api.action === 'updateMeta' ? 'apiProtect' : 'none',
            }))
          ),
          apiConfiguration: same(selected.http.policyConfiguration),
          fallbackReservedPrefixes: same(resolved.fallbackReservedPrefixes),
          namespaceConfiguration: same(resolved.namespaceConfiguration),
        });
        inputs<NonNullable<Parameters<typeof apiRouteRegistrations>[0]>>(api[0].args[0], {
          declarations: equal(selected.http.declarations),
          configuration: same(selected.http.policyConfiguration),
          provider: same('@researchdatabox/redbox-core'),
        });
        // Appending a selected integration route may create a new array; every
        // canonical API declaration itself still has exactly the selected identity.
        selected.http.declarations.forEach((declaration: object, index: number) =>
          assert.strictEqual(api[0].args[0].declarations[index], declaration)
        );
        // Every installed API must use the same selected configuration as core.
        for (const call of api.slice(1)) {
          inputs<NonNullable<Parameters<typeof apiRouteRegistrations>[0]>>(call.args[0], {
            declarations: equal([call.returnValue[0].declaration.api]),
            configuration: same(selected.http.policyConfiguration),
            provider: same('fm019-api2-pilot'),
          });
        }
        assert.strictEqual(routes[0].args[0], resolved.routeRegistrations);
        inputs<Parameters<typeof composeRoutes>[1]>(routes[0].args[1], {
          rootContext: same(configuration.server.rootContext),
          policyNames: same(module('http/fastify/policies').nativePolicyNames),
          legacyOrder: same(true),
          precedence: equal([
            ...module('http/fastify/precedence').coreRoutePrecedence.filter(
              (entry: { winner: string; over: string }) =>
                resolver.coreRoutes.some((route: object) => Reflect.get(route, 'declaration').name === entry.winner) &&
                resolver.coreRoutes.some((route: object) => Reflect.get(route, 'declaration').name === entry.over)
            ),
            ...selected.http.routePrecedence,
          ]),
        });
        const routePlan = await routes[0].returnValue;
        const fallbackPlan = fallbacks[0].returnValue;
        assert.strictEqual(resolved.routePlan, routePlan);
        assert.strictEqual(resolved.fallbackPlan, fallbackPlan);
        assert(resolved.registry.ownership);
        // Native captures join ownership during host preparation, after this
        // controller-security plan was bound; their handlers bind security separately.
        const guardedRoutes = [
          ...routePlan.routes,
          ...fallbackPlan.routes,
          ...resolved.registry.ownership.routes.filter(route => route.declaration.action !== 'native'),
        ];
        assert.equal(bindSecurity[0].args[0].routes.length, guardedRoutes.length);
        assert.equal(bindSecurity[0].args.length, 4);
        assert.deepEqual(bindSecurity[0].args.slice(0, 3), [
          { routes: guardedRoutes },
          policies[0].returnValue,
          csrf[0].returnValue,
        ]);
        assert.strictEqual(bindSecurity[0].args[1], policies[0].returnValue);
        assert.strictEqual(bindSecurity[0].args[2], csrf[0].returnValue);
        const pluginGuards = bindSecurity[0].args[3];
        callable(pluginGuards);
        for (const route of guardedRoutes) assert.equal(pluginGuards(route), undefined);
        const controllerArguments: Required<Parameters<typeof composeControllers>> = [
          resolved.controllerRegistrations,
          resolved.bindings,
          [...routePlan.routes, ...fallbackPlan.routes].map(route => route.declaration),
          resolved.moduleNames,
        ];
        assert.deepEqual(controllers[0].args, controllerArguments);
        for (const index of [0, 1, 3]) assert.strictEqual(controllers[0].args[index], controllerArguments[index]);
        assert(resolved.moduleNames.includes('PilotModule'));
        const hookArguments: Required<Parameters<typeof composeHttpHooks>> = [
          resolved.hookRegistrations,
          routePlan.targets,
        ];
        assert.deepEqual(hooks[0].args, hookArguments);
        for (const index of [0, 1]) assert.strictEqual(hooks[0].args[index], hookArguments[index]);
        const fallbackArguments: Required<Parameters<typeof composeHttpFallbacks>> = [
          resolved.fallbackRegistrations,
          routePlan,
          resolver.routing,
          resolved.registry,
        ];
        assert.deepEqual(fallbacks[0].args, fallbackArguments);
        assert.strictEqual(fallbacks[0].args[0], resolved.fallbackRegistrations);
        assert.strictEqual(fallbacks[0].args[1], routePlan);
        // The shared routing selection also supplies every fallback composition input.
        for (const key of Object.keys({ policyNames: true, rootContext: true } satisfies Record<
          keyof Parameters<typeof composeHttpFallbacks>[2],
          boolean
        >))
          assert.strictEqual(Reflect.get(fallbacks[0].args[2], key), resolver.routing[key]);
        assert.strictEqual(fallbacks[0].args[3], resolved.registry);
        const registryArguments: Required<ConstructorParameters<typeof HttpRouteRegistry>> = [
          configuration.server.rootContext,
          resolved.fallbackReservedPrefixes,
          resolved.namespaceConfiguration,
          routePlan.targets,
        ];
        assert.deepEqual(registry[0].args, registryArguments);
        for (const index of [1, 2, 3]) assert.strictEqual(registry[0].args[index], registryArguments[index]);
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
          hostname: same(configuration.server.hostname),
          port: same(configuration.server.port),
          stopDeadlineMs: same(configuration.server.stopDeadlineMs),
          trustProxy: same(configuration.server.trustProxy),
          owner: same(f.owner),
          routeRegistry: same(resolved.registry),
          logger: same(transport[0].args[1].logger),
          rawUploadRoutes: same(resolved.httpOwners.uploads),
          brandingUploadRoutes: same(resolved.httpOwners.brandingUploads),
          generationUploadRoutes: same(resolved.httpOwners.generationUploads),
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
        inputs<FastifyHostOptions>(transport[0].args[1], {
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
          policies: same(policies[0].returnValue),
          csrf: same(csrf[0].returnValue),
          observers: same(errors[0].args[1]),
          resolveContext: same(undefined),
          parsers: same(parsers[0].args[1]),
          prepare: callable,
        });
        inputs<NativeParserOptions>(security.parsers, { parserExclusions: equal([]), flatFormPrefixes: equal([]) });
        inputs<SafeHttpObservers>(security.observers, { observe: same(undefined), log: same(undefined) });
        inputs<NativePolicyInput>(policies[0].args[0], {
          branding: same(f.branding),
          pathRules: same(f.portal.data.reference.pathRules),
          portals: equal(['rdmp', 'research']),
          defaultUnauthenticatedRole: same(prepared.policies.defaultUnauthenticatedRole),
          figshareAdministrationEnabled: callable,
          authenticate: callable,
          emitRequestFailure: same(prepared.policies.emitRequestFailure),
          rootContext: same(configuration.server.rootContext),
          loginPath: same(configuration.auth.loginPath),
        });
        inputs<NativeCsrfInput>(csrf[0].args[0], {
          origins: equal([new URL(configuration.server.publicUrl).origin]),
          authenticateBearer: callable,
        });
        assert.strictEqual(sessions[0].args[1], f.owner);
        assert.strictEqual(sessions[0].args[2], configuration.redboxSession);
        assert.strictEqual(authentication[0].args[1].identity, f.identity);
        inputs<Parameters<typeof prepareNativeAuthentication>[1]>(authentication[0].args[1], {
          identity: same(f.identity),
          accounts: same(f.accounts),
          config: same(authentication[0].args[1].config),
          brand: same(authentication[0].args[1].brand),
        });
        const providerInputs = { accounts: true, config: true, brand: true } satisfies Record<
          keyof NativeIdentityProvidersInput,
          boolean
        >;
        for (const key of Object.keys(providerInputs))
          assert.strictEqual(providers[0].args[0][key], authentication[0].args[1][key]);
        const loginInput = loginRoutes[0].args[2];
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
          csrf: same(csrf[0].returnValue.protect),
          audit: same(prepared.login.audit),
          loginFailure: same(prepared.login.loginFailure),
          renderAuthenticationFailure: same(undefined),
        });
        // Actual requests prove that the audited plans, modules, hooks and policies
        // are installed, rather than merely being passed to an unused function.
        const auth = await login(f, true);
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
      capture.stop();
    }
  });
}
