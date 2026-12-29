# ReDBox MCP reporting

An installable ReDBox extension exposing ReportingService through the official MCP TypeScript SDK v2 and stateless Streamable HTTP. ReportingService lives in redbox-core and works directly or through the REST API. The adapter contains no database query generation.

The package is included in this repository's production dependency graph. Reporting and MCP default to off. Enable fields explicitly in each record type and configure institution OAuth, then set **`RBPORTAL_MCP_ENABLED=true`** on the portal process/container and restart it. Each brand must also set its own `mcp.enabled: true`. Unset or false keeps all MCP endpoints and connection pages disabled. The portal rejects invalid flag values at startup. Reporting REST access remains independently controlled by `reporting.enabled`.

Each enabled brand exposes `/:branding/mcp` and `/.well-known/oauth-protected-resource/:branding/mcp`. Its `mcp` and public `mcpSetup` settings come from the application-owned brand resolver. The configured `brand`, resource URL path and token audience must all match that brand. Global OAuth settings and the unbranded `/mcp` endpoint are not used. Multiple brands can have distinct issuers, clients and origins on one deployment.

Users with the Admin or Librarians role can open **Connect your AI assistant** from Admin → Integrations (`/:branding/:portal/admin/mcp`). The page shows the current brand, generates a distinct connection name per brand, and provides readiness checks, public connection settings, instructions for Claude Code, Codex CLI, ChatGPT desktop and web, Claude (web and desktop) and generic clients, and a schema-only verification prompt. The session-only status endpoint is `GET /:branding/:portal/admin/mcp/status`. Both browser endpoints refresh persisted brand roles and require Admin or Librarians; other signed-in users receive 403 and anonymous users follow the standard login redirect. No legacy user routes or redirects are registered. It uses institutional OAuth and never generates ReDBox API keys or stores assistant credentials.

See [the reporting guide](../../support/wiki/AI-Reporting-and-MCP.md) for configuration, authorization, query examples, limitations and deployment steps, and [architecture findings](../../support/specs/mcp-reporting/design.md) for the design rationale.

Tools: `get_reporting_schema`, `count_records`, `group_records`, `time_series`, `search_records`, `list_records`, `get_record`. Every operation requires a server-resolved ReDBox principal. No identity, brand, database path, raw query or pipeline arguments are accepted.

The remote endpoint accepts OAuth JWT **access tokens** intended for the exact configured resource URL. The institution authorization server supplies PKCE, client registration, discovery and consent; ReDBox supplies protected-resource metadata and validates tokens using configured JWKS. Existing ReDBox API tokens and browser cookies do not authenticate this external endpoint. Existing authenticated REST calls support embedded clients.

Development (after compiling core):

```bash
npm run compile:mcp
npm run test:reporting                    # Docker test image + isolated Mongo
REDBOX_REPORTING_MONGO_URL=mongodb://127.0.0.1:27017 npm run test:reporting:local
```

The native tests create and delete UUID-named databases only. Mongo-dependent tests explicitly skip without the environment variable; the Docker target requires Mongo and exercises them. HTTP tests use the standard MCP client, signed test JWTs, and local HTTP confined to the test server.

A runnable client example is available with development dependencies installed:

```bash
export REDBOX_MCP_URL=https://redbox.customer.edu.au/default/mcp
# Supply REDBOX_MCP_ACCESS_TOKEN securely through your environment.
npm --prefix packages/redbox-mcp run example:client
```

[Example configuration](examples/reporting-config.ts) must be adapted to the customer's existing forms, paths and workflow. It does not automatically change records or enable reporting.

### Form-derived reporting fields

Set `source: 'catalogue'` in a record type's `reporting` configuration to derive
fields from its configured workflow forms. The default, `exposure: 'allowlist'`,
exposes only the canonical IDs or metadata pointer prefixes listed in `include`.
An empty allowlist exposes no fields. Use `exposure: 'all-safe'` to opt in to all
eligible fields, and use `exclude` to remove individual fields or prefixes.

For example, include `record:createdOn` to retain the semantic reporting ID
`created`. Include `metadata:/title` to expose a read-only title. Use an override
keyed by canonical ID to retain an existing semantic ID or explicitly enable
supported analytics operations. `workflowStages` can narrow coverage, which
otherwise includes all configured workflow steps. The reporting schema includes
the covered stage names and a revision. Unfiltered counts and lists include all
authorized records of the type. Records outside the covered forms and stages
return null for catalogue metadata fields.

A metadata field must be visible to the caller in every covered form that declares
it. Partial-variant fields and related display targets are read-only.
`includeConditionalReadFields: true` opts in to read-only conditional fields whose
visibility rules the server can evaluate (supported `QuestionTreeComponent` rules);
records with inactive question-tree branches return null for those answers. Fields
governed by client-side visibility expressions, visibility behaviours, or `runTemplate`
actions with `applyResults: true` fail closed and are excluded from reporting.

Direct top-level metadata fields keep their literal name when valid and not reserved
by an envelope alias; nested, escaped, or envelope-colliding metadata fields receive
stable canonical-path-hashed IDs so adding fields or enabling envelope aliases never
changes the meaning of an existing reporting ID. Use `overrides` to assign custom
semantic IDs.

Existing `source: 'explicit'` configurations and configs that omit `source`
continue to use configured `fields` and `forms` and preserve `metaMetadata.createdOn`
without falling back to `dateCreated` (while sharing static view visibility checks
for unconditional fields on question-tree forms and failing closed on client-side
visibility expressions/behaviours). Full-text search in either mode requires a
configured `searchCore` and `searchFullTextVisibleToAllReportingRoles: true`.

## Native application integration

Use `@researchdatabox/redbox-mcp/extension` for provider discovery. The package root exports the same registration function and the standalone SDK helpers. Supply a tenant-bound identity resolver to `new McpAuthenticator(config, resolve, keys?)` and pass that authenticator to `reportingMcpHttpHandler(config, reporting, auth, audit?)`. The package never infers a repository or a current tenant from global state. For browser requests the host owns session verification, login, CSRF protection and page rendering.
