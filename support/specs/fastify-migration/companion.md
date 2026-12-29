# Companion and progress sockets (FM-035)

Express remains the public default. The Fastify composition supports progress
and optional Companion on the same HTTP server. See [FM-035](evidence/FM-035.md)
for the provider matrix and [FM-036](evidence/FM-036.md) for shutdown checks.

## Boundary and ownership

The production installation selects `portal-raw-http` for active raw owners.
When enabled, Companion initializes before listening and borrows the host server.
Disabled mode reserves its namespace without constructing a provider app,
acquiring the process guard or registering a Companion upgrade owner. Progress
and portal uploads can still operate independently.

`http/integrations/companion` contains the provider loader, bounded logger,
transfer/socket owner, canonical popup action and native-to-Express handoff.
`http/express/companion*` retains compatibility re-exports and the existing Express
mount. Pure policy selection lives in `http/policyConfiguration`; native security
never executes Express authentication, session or policy middleware.

| Resource                                    | Acquire / admission                                                                                                                                  | Drain / close owner                                                                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP server and listener                    | FastifyHost, one listen after preparation                                                                                                            | FastifyHost's single retained transport-close attempt                                                                                          |
| Provider app and process guard              | CompanionUploads.initialize, at most once per process                                                                                                | portal-raw-http module; standalone callers register the same adapter directly as a persistence resource                                        |
| Provider WS dispatcher                      | Companion.socket borrows an EventEmitter implementing its pinned server-event requirement                                                            | CompanionUploads detaches the bridge listeners; no second HTTP Server, parser or listener exists                                               |
| Upgrade sockets                             | Same server's filtered upgrade listener; tracked transfer token (or existing bounded OAuth callback token shape) plus canonical Origin and readiness | CompanionUploads retains admitted sockets to drain deadline, then terminates; close detaches its dispatcher registration                      |
| HTTP/provider callbacks and transfer grants | Same host request lifetime, aliased onto the raw incoming request; public token/terminal/upload-start events                                         | Host and adapter join the same lease through response, disconnect, terminal event, connect timeout or documented deadline termination          |
| Sessions and cookies                        | Native session plugin/store; provider borrows session data/save API                                                                                  | First raw write awaits the native session commit, including provider mutations; pending commit remains HTTP/application-owned after disconnect |
| Domain, session and Mongo pools             | Existing production application modules                                                                                                              | Existing dependency-ordered application cleanup, retained across deadline/retry                                                                |

Production composition borrows the adapter lifecycle instead of registering a
second drain/close resource. A first-write barrier preserves raw write callbacks
and pipe backpressure while session persistence settles. It is private to this
provider boundary and grants no additional public Fastify/raw capability.
Hijack bypasses Fastify serialization/onSend; this barrier supplies session writes,
the shared error writer supplies safe faults, and native onResponse plus request
and module drains retain completion accounting. Shared guards perform URL-input
checks, canonical send-token generation and audit ordering for both transports.

All HTTP entry points pass host admission, native parsing, session/authentication,
trusted brand/portal selection, the retained configured policy chain and CSRF
before provider dispatch. The Express adapter runs in a separate
process as the raw-HTTP oracle. Canonical popup/CORS/COOP, body, status, framing and
representation headers are compared. Paths outside the selected integration only
assert namespace exclusion. Unhandled provider paths reach the outer portal
page fallback.

## Why Express remains

| Dependency                                                               | Required use                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| express 5.3.0 and its Request/Response types                             | Companion 7.3.0 returns an Express app and requires real Express request/response prototypes, routing, query parsing and response helpers. One private boundary app establishes these prototypes; it has no portal routes or security middleware. |
| Companion's express-interceptor, cookie-parser and Grant Express adapter | Provider OAuth callback responses, provider token cookies and OAuth session state. Replacing these internals is outside the public app/socket/emitter API.                                                                                        |
| express-session / connect-redis in Companion's package graph             | Companion's published standalone/package dependencies; the Fastify adapter starts neither. The portal native Mongo session store remains the only selected store. Redis and periodic-ping options are explicitly refused.                         |
| Existing first-party Express host and unrelated adapters                 | Retained development oracle/executable until cutover; they are outside the provider boundary. They are not mounted into Fastify by this integration.                                                                                                             |

Provider defaults remain those of the
pinned release. Optional URL-import configuration is explicitly forwarded by both
hosts (`enableUrlEndpoint`, `allowLocalUrls`, `streamingUpload`, `chunkSize`,
`clientSocketConnectTimeout`); normal defaults disable URL imports/local URLs.
The test deployment enables only disposable local source/destination services.
Metrics is selected explicitly by hydrated configuration (default false).

## Process lifetime and limits

Companion 7.3.0 has a singleton emitter/provider registry, an unreferenced daily cleanup
timer, internal upload workers/remote I/O and provider clients without public
complete-disposal handles. Its `socket` API exposes no WebSocketServer close
handle. All adapter-owned sockets/listeners are terminated/detached, but this does
not claim disposal of the provider's process globals. The bounded logger loader
checks the exact pinned version and module hash, and refuses prior unsafe imports.
Redis and periodic pings are rejected because they also lack owned close handles.

After full stop, start a **fresh process**. Never reset the process guard or reuse
the stopped adapter/application. A stop deadline closes admission and terminates
remaining adapter-owned sockets/grants, while an executing provider HTTP callback
or session write remains owned until it settles; Mongo dependencies cannot close
under it. Retry stop explicitly. A timed-out provider's internal remote I/O may
still require process termination; closing a socket is not proof it was cancelled.
Check natural process exit after owned cleanup in a separate production probe.
Verify the retained unlistened server and the native EventEmitter independently.
Keep metrics disabled and check that success and error use the same upload-start
token. Recheck the logging module digest and transfer grant controls.

## Routing and affinity

The shared dispatcher selects Engine.IO by raw prefix and Companion by parsed
namespace. Unknown or ambiguous upgrades close. Check canonical Origin on
polling, existing session IDs and upgrades. Keep grants, polling, upgrades,
callbacks and reconnects on the issuing process. Mongo sessions do not move
active transfers between replicas. Progress reconnects need fresh one-use
30-second grants. Companion can reconnect to a retained transfer on that process.

## Provider constraints

Keep `testDynamicOauthCredentials` disabled. For callbacks with Origin, use
`Sec-Fetch-Mode: navigate`. The provider rejects missing mode and CORS in
that context. Test callback consumption against the rotated login session and
reject replay. An HTTP 101 alone does not establish a usable callback socket.
Check a valid UUID, matching pong and normal close.

Direct Grant entry under a nonempty implicit root retains a 404 because Grant
matches originalUrl against server.path without implicitPath. Absolute-form
connect/callback HTTP requests also retain 404. Keep popup origins and redirects
canonical. Test provider clients against disposable upstreams. Institutional
OAuth and external provider availability remain outside this evidence.
