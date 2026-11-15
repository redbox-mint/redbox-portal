# Extension API2 loading and replacement

FM-017 adds the API2 loading/composition path for the Fastify migration. The
production Express entrypoint continues to load API1 until cutover. API1 is rejected
by `loadInstalledExtensionProvidersV2` and `resolveExtensionsV2`, including declarations
containing only non-HTTP data. Trusted entrypoints and async registration must be
offline: importing packages and reading declarations must not acquire application
resources. The loader is not a JavaScript sandbox; it never runs factories or work.

Import `RedboxExtensionV2`, `loadInstalledExtensionProvidersV2` and
`resolveExtensionsV2` from `@researchdatabox/redbox-core/extensions`. Import
`defineController` and `bindControllerFactory` from `@researchdatabox/redbox-core/http`.

```ts
const greeting = defineController({
  name: 'GreetingController',
  actions: ['greet'],
  create: (input: GreetingInput) => new GreetingController(input),
});

export function registerRedboxExtension(): RedboxExtensionV2 {
  return {
    apiVersion: 2,
    controllers: [greeting],
    routes: [
      {
        name: 'example-greeting',
        method: 'get',
        path: '/greeting',
        controller: greeting.name,
        action: 'greet',
        access: { kind: 'public' },
      },
    ],
  };
}
```

Convert each API1 `handlers` factory to a controller factory with explicit actions
using Fastify request/reply methods. Replace `routes[].handler` with
`controller`/`action`, keeping the existing stable route name. Use explicit
`access: { kind: 'public' }`, `{ kind: 'policies', names: ['policyName'] }` or
`{ kind: 'deny' }`. An empty policy list cannot grant public access. Existing API
schemas remain referenced through `api`; the resolver normalizes and checks their
method/path/target/CSRF/policies. Application bindings supply concrete inputs through
`bindControllerFactory`; unknown/missing bindings fail before acquisition.

Subclass replacements use the original controller name and `replaces: true`, and
must preserve its action allowlist. Only the selected factory constructs an instance,
in the application's HTTP preparation stage. Controller replacement leaves the
route's URL, policies, executable validation source and CSRF unchanged. Validation
executes at the existing FM-016 action prelude position. To change route access or
validation, declare a complete route with the original stable name and
`replaces: true`. Missing targets and undeclared duplicates fail. Inspection retains
both the selected route and its `replaced` history, including the old/new policies,
CSRF and API validation source. No metadata is inferred from controller properties.

A replacement that omits `api` inherits the API source and executable validation
when access is unchanged. Changing access without supplying `api` or explicitly
setting `api: undefined` clears both. Core derives HEAD behavior and preserves
the author's stable name during API normalization. Frozen GET/HEAD and ALL-method
reservations retain their original owner and security metadata. Replace the
frozen HEAD route separately to change its action.

Select the CSRF adapter after resolving the API source.

- **Supplied or inherited API source.** Normalization determines the effective
  policy chain and `effectiveCsrf`, even when access changes and the replacement
  explicitly sets `csrf`. The source must agree with the route's method, runtime
  path, controller, action, access, declared CSRF flag and request validation.
  For example, the strict `addDataStreamsRoute` upload replacement supplies a
  full API source with tighter multipart validation and sets `csrf: false` on
  both declarations. Its API mount still selects the bearer-aware `apiProtect`.
- **No API source.** An explicit change to `csrf` clears the inherited adapter.
  When access changes, any explicit boolean clears it, even if the value stays
  the same. With no adapter, `true` selects `protect` and `false` or an absent
  flag selects no CSRF protection. Omitting `csrf` preserves the previous
  adapter even when access changes. Clearing `api` alone also preserves it.

Replace API1 `middleware` with [scoped named hooks and fallbacks](hooks.md).
API2 now accepts both collections with offline dependency/scope/replacement checks.
`afterRoutes` maps to unmatched dispatch when appropriate; it is not response observation.
Raw-server `integrations` are API1 HTTP contributions: move their ownership into a
scoped core integration, without exposing Fastify/server registration to an
extension. No Express middleware bridge is supplied.

Keep `modules` (including service factories), `config`, `forms`, `workflows`, `jobs`,
`configModels`, `contributors`, `migrations`, `bootstrap`, `views` and `assets`
unchanged. The common resolver retains module/work prerequisites, cycle rejection,
explicit replacements and package-relative path validation. Core is lowest priority;
the first `hookLoadPriority` entry is highest, with deterministic package ordering
for unlisted providers. Views/assets search highest first. CJS exports, ESM public
exports, top-level await and async registration remain supported.

Bundled development, PDF and Mongo storage hooks still return API1. FM-038 must
update their public declaration type/version and rebuild/qualify them. Their current
declarations contribute no HTTP handlers/routes/middleware/integrations, so no HTTP
conversion is needed at this revision. They remain unchanged for Express production.

HTTP route/fallback names share one offline target namespace with reserved core
owners; hook scopes resolve against it. `redbox.internal.*`, `portal.automatic-*`
and `core-native-http-*` are internal prefixes, forbidden in user route, fallback
and hook names and in scoped hook targets. See [hook semantics](hooks.md).

## Refreshed pilot checks

Check that a supplied or inherited API source determines `effectiveCsrf`.
Replace the source while keeping the flag unchanged and verify that the adapter
follows the new mount. Reject stale metadata. With no API source, check both
omitted and explicit `csrf` when access changes.

Discover contributions once, preserve selected binding identity and
reject sparse hook or fallback arrays. Keep diagnostics sanitized. The API2
pilot is opt-in. See [current qualification](pilot-pattern.md#current-qualification).

## Generator migration example (FM-037)

Run `redbox-dev-tools init demo --template v6` inside the extension directory.
The scaffold returns API2, with a public status GET and a protected greeting POST
(`csrf: true`). Non-HTTP module/work inputs remain explicit. To add a controller:

```sh
redbox-dev-tools --root . generate controller Catalogue --routes 'read:get:/:branding/:portal/catalogue:Admin'
redbox-dev-tools --root . generate method --file src/controllers/CatalogueController.ts --method publish --http POST --route '/:branding/:portal/catalogue/publish' --auth Admin
```

Generated `CatalogueInput` has named `read(request)` and `publish(request)`
operations. Supply them in `bindGeneratedControllers({ CatalogueController: {
read, publish } })` from the production application's `http.bindings` callback.
The scaffold already includes generated controllers/routes in registration.
The method generator updates the input interface, exposed actions and route,
including CSRF for mutations. `--public` explicitly selects public access;
omitting it selects ordered production authentication/brand/role policies.
Role rules are added to the scaffold's `auth.config.ts`. Callbacks read the live
Fastify request after hooks and allow typed failures to reach the safe host
boundary. Bind the example module and work through application `bindings`, and
borrow its greeting operation with `bindControllerFactory(exampleController,
{ example })`. Pass the resulting resolved application unchanged to
`createPortalFastifyHost`; the extension never registers a server itself.

API1 `RequestHandler`/`res.json` examples from the historical Sails-retirement
guide describe the preceding host. For API2 use `FastifyRequest`/`FastifyReply`,
`defineController`, explicit action allowlists and complete access declarations as
above. Generate JSON before calling `reply.send` so serialization errors remain
inside the action boundary. Source-linked generator qualification is FM-037;
clean packed-consumer qualification is FM-039.
