# MCP reporting in the v6 portal

## HTTP and application boundaries

The default Fastify application selects the two reporting API contracts alongside record reads. Both resolve the authenticated actor through the active brand, role and path policies. Session requests to the query endpoint also pass through the portal’s API CSRF protection. The REST controller refreshes persisted identity, validates the typed request and returns the negotiated API envelope.

The [MCP portal binding](../../../packages/redbox-core/src/application/portal/mcp.ts) registers a resource endpoint, protected-resource discovery and the browser readiness endpoint. The browser status route requires a session. The remote protocol uses a separate OAuth resource server and accepts no portal session or API key as a substitute for an institution-issued access token. The resource and discovery URLs include the brand. Fastify owns parsing and response delivery, including for the SDK’s stateless Streamable HTTP transport.

The deployment switch and brand setting must both be enabled. Global startup configuration alone cannot opt a brand in. The portal checks the selected AppConfig on each request and loads the [ESM adapter](../../../packages/redbox-mcp/src/index.ts) lazily. A portal instance can reuse the per-brand remote key set while configuration remains unchanged. Each protocol request receives a new MCP server, transport and principal.

## Authentication and permissions

The institution manages registration, consent, PKCE and token issuance. ReDBox checks the configured issuer, audience, signature algorithm, expiry, scope, access-token marker and the administrator’s issuer, subject and username binding. The owner’s identity repository resolves the existing OIDC account and the current effective user. Setup checks linked OIDC aliases with that same resolver. Neither token roles nor browser-supplied identifiers establish reporting access.

The reporting service and storage provider apply the same permission model. The record must belong to the current brand and type. A view or edit grant to the username or a canonical role is required. Pending invitations and administrator status convey no automatic record access. Schema discovery additionally checks record-type grants and field visibility. Record detail uses the caller’s effective view projection and returns only registered fields.

## Query execution and verification

The transport exposes seven typed, read-only tools. Structured queries run through the selected MongoDB or PostgreSQL reporting provider. The service bounds groups, pages, filters, date ranges and output bytes. Full-text discovery requires an explicitly approved Solr core and a literal search phrase. Current record permissions are checked again before returning a hit. Structured analytics over full-text matches and bulk export remain outside this interface.

The connection page uses schema discovery to assess readiness without fetching records. Diagnostics identify invalid configuration paths only for canonical administrators. Tool errors expose stable codes and the audit trail omits bearer tokens, filter values, record contents and provider errors.

See the [operator guide](../../wiki/AI-Reporting-and-MCP.md) for configuration, examples and verification, the [core tests](../../../packages/redbox-core/test/reporting) for authorization and native HTTP contracts, and the [adapter tests](../../../packages/redbox-mcp/test) for transport and OAuth coverage.
