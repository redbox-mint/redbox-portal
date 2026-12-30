# AI reporting and MCP

ReDBox provides a typed, permission-aware ReportingService in `packages/redbox-core`. Direct application callers, the REST API and the optional `@researchdatabox/redbox-mcp` adapter use the same engine. The portal uses the active record store (MongoDB or PostgreSQL) for structured analytics and Solr for literal full-text discovery. No model-generated database query is executed.

```mermaid
flowchart TD
    Client[ChatGPT / Gemini / Claude] --> MCP[MCP adapter]
    Embedded[Embedded ReDBox client] --> REST[Authenticated REST API]
    Direct[Direct service caller] --> Service[ReportingService]
    MCP --> Service
    REST --> Service
    Service --> Storage[Reporting provider]
    Service --> Search[Existing Solr search]
    Storage --> DB[(MongoDB or PostgreSQL)]
    Search --> Index[(Solr)]
```

The first milestone supplies schema discovery, counts, up to three grouping dimensions, UTC date histograms, filters, numeric opt-in metrics, literal phrase search and authorized record drilldown. It does not require a particular AI provider. Full-text queries combined with structured analytics, exports, and an embedded model interface are future work.

## Enable reporting

Both reporting and external MCP default to off. The v6 Fastify portal loads the ESM adapter on demand. Build it after core. Supply configuration through the [v6 configuration inputs](Configuration-Guide.md) and register forms through an API2 extension.

`REDBOX_MCP_ENABLED=true` is the authoritative deployment switch for external MCP and the connection page. Unset, empty, false, and unrecognized values leave them disabled, even if an extension sets `mcp.enabled: true`. Values are trimmed and compared case-insensitively with `true`. At startup, the portal resolves the environment value into `mcp.enabled`. Both navigation and the HTTP endpoints use this deployment setting. The brand’s own `mcp.enabled` must also be true. Configure the variable on the portal process/container and restart every portal instance after changing it. Existing authenticated REST reporting remains controlled independently by `reporting.enabled`.

While disabled, `/:branding/mcp`, protected-resource discovery and connection-page routes return 404, and the admin sidebar entry **Integrations → Connect your AI assistant** (`/:branding/:portal/admin/mcp`, Admin and Librarians only) is hidden. When enabled, invalid OAuth configuration or disabled reporting also keeps the remote endpoint unavailable.

1. Enable `reporting.enabled` and retain or reduce its configured limits.
2. Add an enabled `reporting` block to the existing record type. Supply `allowedRoles`, explicit form coverage, and explicitly enabled semantic fields.
3. Confirm that each metadata path belongs to the caller's effective **view** metadata contract in every covered form. Test schema discovery with each reporting role.
4. For external clients, configure institution OAuth as described below, then set `REDBOX_MCP_ENABLED=true` and restart the portal. Setting `mcp.enabled` in configuration alone does not enable external MCP.

Adapt [the typed example](../../packages/redbox-mcp/examples/reporting-config.ts) to the record type and workflow.

```ts
import type { RecordTypeReportingConfig } from '@researchdatabox/redbox-core';

export const reporting: RecordTypeReportingConfig = {
  enabled: true,
  allowedRoles: ['Researcher', 'Librarians', 'Admin'],
  forms: ['rdmp-reporting-view'],
  // Search is disabled by default. Opt in only with a verified safe full-text index:
  // searchCore: 'reporting-safe',
  // searchFullTextVisibleToAllReportingRoles: true,
  fields: [
    { id: 'created', label: 'Created date',
      description: 'Creation date; UTC ranges include start and exclude end.',
      path: 'metaMetadata.createdOn', type: 'date', operations: ['filter', 'histogram', 'read'] },
    { id: 'faculty', label: 'Faculty', description: 'Faculty responsible for the plan.',
      path: 'metadata.faculty', type: 'category', operations: ['filter', 'group', 'read'] },
    { id: 'workflowStage', label: 'Workflow stage',
      path: 'workflow.stage', type: 'category', operations: ['filter', 'group', 'read'] },
  ]
};
```

The example form is illustrative: align its paths, form name and workflow coverage with the customer's authoritative RDMP forms. Existing RDMPs may store faculty elsewhere. Nested scalar paths work; arrays of category strings support grouping and filtering. Arrays of objects and multiple array grouping dimensions are outside this milestone.

Metadata is never automatically enabled by a form or Solr schema. Forms supply a visibility check for explicitly registered fields, not a list of all fields to publish. `enabled: false` disables a field; `allowedRoles` can further restrict it. Descriptions and labels are administrator-controlled semantic guidance. Paths, role restrictions and disabled fields are absent from public schema responses. Authorization, audit, integration and other internal paths cannot be registered. The only permitted paths outside `metadata` are `metaMetadata.createdOn` and `workflow.stage`.

With explicit field registration, some view components transform into display-only content with no metadata model. Those paths are conservatively excluded from reporting, even if a rendered HTML component displays them. The example retains model-bearing view fields explicitly. Schema discovery uses the static, role-pruned view contract. For form-derived reporting, see [catalogue allowlists and conditional fields](../../packages/redbox-mcp/README.md#form-derived-reporting-fields). Other template-only fields have no reportable metadata model. Record retrieval builds the effective form for the actual record. Missing/unusable forms fail closed. There is no raw metadata fallback.

A metadata filter, dimension or metric restricts its aggregate to records whose `metaMetadata.form` is in the configured coverage. Therefore an unfiltered count of visible records can exceed a faculty breakdown if older records use uncovered forms. Schema discovery reports `metadataFormCoverage`; choose complete, compatible coverage or document the subset. System date/stage reports do not require metadata coverage.

## Authorization

Every provider requires a ReportingPrincipal containing a brand, persisted effective user and populated persisted roles. Public clients cannot supply any part of it. REST refreshes the session/API-authenticated user ID. MCP maps a verified institution access-token identity to an existing OIDC user, refreshes linked-account identity and roles, and uses the URL brand's validated configuration. Disabled users and unresolved linked aliases cannot report.

All reporting providers match tenant, record type and current record ACLs before filtering or grouping. RecordsService grants visibility through either view **or edit** username permission, or either view **or edit** role permission. Role names resolve through the active brand's canonical roles; membership uses role IDs. There is no implicit administrator bypass. Pending invitations do not grant access. Record-type and field reporting roles are additional requirements. REST access also passes through `auth.rules` in `auth.config.ts`: the default reporting paths admit Researcher and Librarians, with Admin admitted by the generic API rule. If `reporting.allowedRoles` includes a custom role such as Reviewer, add an equivalent reporting-path rule for that role in the deployment configuration; changing `allowedRoles` alone does not grant REST route access. MCP uses its own verified-token boundary.

Consequently, ten visible Faculty A records and five inaccessible Faculty A records produce **Faculty A = 10**. Cross-brand records never contribute. Aggregate permissions come from the current record store. `get_record` and drilldown call RecordsService's view authorization before applying the existing form projection and returning registered `read` fields only. No raw record, permission list or metadata subtree is returned. Reporting's view projection can be stricter than the editable browser form.

Solr discovery applies tenant/type/ACL filters and quotes user text as a literal phrase. Current RecordsService permissions are rechecked for every hit, including the lookahead used to determine truncation. Index totals are omitted (`total: null`) because stale index permissions cannot safely establish an authoritative count. Pages can be short when stale/deleted hits are discarded; offsets refer to index candidates. `truncated` is true when an additional authorized hit is found, otherwise null because completeness is unknown. No inaccessible hit count or presence flag is exposed. Full-text discovery follows the deployment's existing `full_text` indexing semantics. A match can therefore confirm text from any indexed field on an accessible record, including fields absent from the caller's view form. Reporting field allowlists constrain structured filters and returned values, not full-text matches. Search is disabled by default. To enable it, explicitly set `searchCore` and `searchFullTextVisibleToAllReportingRoles: true` on the record type only after verifying the core excludes every field that any allowed reporting role must not search. Changing allowed roles or view contracts requires rechecking that assertion. Without both settings, search fails with `FORBIDDEN` before contacting Solr. Structured reporting does not use the full-text index.

## Queries and drilldown

Discover fields first with `get_reporting_schema({recordType: 'rdmp'})`. MCP tools accept semantic IDs only:

| Tool | Example arguments |
| --- | --- |
| `count_records` | `{recordType:'rdmp', filters:[{field:'created',operator:'between',start:'2026-01-01',end:'2027-01-01'}]}` |
| `group_records` | Same filters, plus `groupBy:['faculty']` |
| `time_series` | `{recordType:'rdmp',dateHistogram:{field:'created',interval:'month',start:'2026-01-01',end:'2027-01-01'}}` |
| `group_records` | `{recordType:'rdmp',groupBy:['workflowStage']}` |
| `search_records` | `{recordType:'rdmp',text:'machine learning'}` |
| `list_records` | Same aggregate filters, plus `{field:'faculty',operator:'eq',value:'Faculty A'}` for a selected group |
| `get_record` | `{recordType:'rdmp',oid:'<returned-oid>'}` |

Filters support scalar equality, bounded `in`, date `between`, and `missing`. Filters combine with AND. `missing: true` matches missing/null values and scalars with the wrong declared type, consistently with the null grouping bucket; for dates it matches values that cannot be converted to a date, and for category arrays it matches arrays with no valid string values, including empty arrays. False excludes those values. Dates accept calendar dates or ISO timestamps with explicit timezone. Date `eq` and `in` compare exact instants; a calendar date means midnight UTC, not the entire day. To match a day, use `between` with that date as start and the following date as the exclusive end. All ranges include start and exclude end; use **2027-01-01** to include all of 2026. Histograms return occupied UTC day/month/year buckets. Compare years with two counts or a yearly histogram.

Grouping defaults to a count. Numeric fields must explicitly allow `sum` or `average`:

```json
{"operation":"group","recordType":"rdmp","groupBy":["faculty","workflowStage"],
 "metrics":[{"operation":"count"},{"operation":"sum","field":"funding","id":"totalFunding"}],
 "sort":{"by":"count","direction":"desc"},"pagination":{"limit":20,"offset":0}}
```

The field registry must enable `funding` for this example. Missing/malformed scalar dimensions form a null group. Numeric sums ignore missing/non-numeric values; averages use numeric values only. One category-array dimension counts a record once per distinct string value, with a null bucket for missing/empty arrays; group counts can add up to more than the number of records.

Results include `total`, `returned`, `offset`, and `truncated` for paging. Group totals count groups, record totals count authorized records. A result exceeding the byte limit fails explicitly; it is never silently cut. Repeat requests with bounded offsets to retrieve additional pages. Counts and pages use live data, not a persistent reporting snapshot; concurrent record updates can change successive results.

## Direct and REST access

Inside the portal, the application’s [reporting binding](../../packages/redbox-core/src/application/portal/reporting.ts) supplies the service and resolves the authenticated identity. The following example uses the same public identity resolver with the server’s trusted identity source.

```ts
import {
  resolveReportingIdentity,
  type ReportingIdentitySource,
  type ReportingApi,
} from '@researchdatabox/redbox-core';

export async function countPlans(
  reporting: ReportingApi,
  identities: ReportingIdentitySource,
  authenticatedBrandName: string,
  authenticatedUserId: string
) {
  const principal = await resolveReportingIdentity(identities, authenticatedBrandName, { id: authenticatedUserId });
  return reporting.execute(principal, {
    operation: 'count',
    recordType: 'rdmp',
    filters: [{ field: 'created', operator: 'between', start: '2026-01-01', end: '2027-01-01' }]
  });
}
```

The authenticated REST API exposes two routes.

- `GET /:branding/:portal/api/reporting/schema/:recordType`
- `POST /:branding/:portal/api/reporting/query`

The POST body is the same typed DSL with `operation` (`count`, `group`, `time_series`, `records`, `search`, `get_record`). They use existing ReDBox authentication, role policy, request validation, CSRF/session conventions and versioned response envelopes. Normal API version negotiation can select v2; these are not a separate `/api/v2` routing tree. Existing OpenAPI generation includes the endpoints. An eventual embedded client can call this API using its current authenticated ReDBox session.

## Connect your AI assistant

When MCP is enabled for a brand, Admin and Librarians users in that brand can choose **Connect your AI assistant** in Admin → Integrations, or open `/:branding/:portal/admin/mcp`. The page renders inside the admin layout and sidebar. Both endpoints enforce persisted, canonical Admin or Librarians roles for the requested brand. Anonymous requests follow the standard login redirect; other signed-in users receive 403. There are no legacy user routes or redirects. Its session-only status endpoint is `GET /:branding/:portal/admin/mcp/status`; bearer/API-key middleware is not used for these browser routes.

The page checks deployment configuration, reporting enablement, the refreshed effective user's OIDC identity, and authorized schema discovery. It offers only record types whose reporting schema the user can access. Disabled users, other brands and anonymous requests cannot access setup data. Canonical brand administrators additionally see configuration field paths needing attention; raw configuration values and error messages are never included. Readiness checks request schemas, not record counts or contents.

Choose Claude Code, Codex CLI, ChatGPT desktop, Claude (one guide for web and desktop), ChatGPT web, or generic MCP instructions. Copyable commands/configuration use the configured public resource URL. The verification prompt calls `get_reporting_schema` for an authorized record type without retrieving records. A successful call from the assistant confirms the actual connection; the portal does not claim to know the assistant's authentication state.

Supply only **public** OAuth client registration details in the brand’s `mcpSetup` AppConfig. For example, a single-brand application configuration can include the following object under `brandingConfigurationDefaults.mcpSetup`.

```js
const mcpSetup = {
  clients: {
    codex: {
      clientId: 'redbox-local-assistants',
      callbackUrl: 'http://127.0.0.1:52344/callback',
      callbackPort: 52344,
    },
    claudeCode: { clientId: 'redbox-claude-code', callbackPort: 8080 },
    claude: { clientId: 'redbox-claude-connectors' },
  },
  // Optional link to an institution-published ChatGPT plugin.
  chatgptPluginUrl: 'https://chatgpt.com/your-institution-plugin',
};
```

Omit unused registrations and the plugin link. Client IDs and callbacks must match actual institution registrations; these examples do not create registrations or plugins. With no client ID configured, the institution must support the client's automatic registration or published client identity. Secrets, access tokens and refresh tokens are rejected by the setup configuration schema and never included in snippets. Confidential client credentials must be provisioned separately through the institution/client's supported workflow.

Codex CLI and ChatGPT desktop share local Codex configuration. Their computer must reach the portal and OAuth issuer. Claude desktop's **remote connectors**, like Claude web's connectors, connect from Anthropic's cloud and require public reachability on HTTPS port 443; configuring a local stdio server is a separate mechanism. Hosted ChatGPT uses an institution-published plugin and cloud-reachable HTTPS or an administrator-configured supported secure tunnel. The page explains these prerequisites and links current official instructions. It cannot provision accounts, institutional OAuth clients, workspace approvals, firewall access, or hosted plugins.

Instruction sources, checked November 2026: [OpenAI MCP setup](https://learn.chatgpt.com/docs/extend/mcp), [Claude Code MCP](https://code.claude.com/docs/en/mcp), and [Claude remote connectors](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp). Revalidate client registration, callbacks, consent, schema discovery, and provider network reachability in each target client before a deployment pilot.

## Institution OAuth and remote MCP

The MCP adapter exposes `/:branding/mcp` through stateless Streamable HTTP and `GET /.well-known/oauth-protected-resource/:branding/mcp` for protected-resource discovery. It is a resource server; it does not operate an authorization server or central customer service.

Configure the institution authorization server for authorization-code flows with PKCE S256, client registration suitable for the chosen MCP clients, appropriate consent, the `redbox.reporting` scope, and an access-token audience of **exactly** the brand's endpoint, for example `https://redbox.customer.edu.au/default/mcp`. Publish OAuth/OIDC authorization-server discovery and JWKS. Existing customer OIDC issuer/claim mappings can be reused if that issuer supports this resource/audience and clients. Browser OIDC login configuration alone does not create those capabilities.

Configure the following values for each brand.

- HTTPS `resourceUrl` equal to `https://<host>[:port]/<brand>/mcp`, exact `issuer`, and trusted `jwksUrl`.
- `enabled: true` and an explicit existing `brand` matching the URL brand, required `scope`, and an `identityClaim` matching the existing OIDC username convention (for example `preferred_username`), including the same lowercase setting if used.
- `identityBindings`: administrator-verified `{ issuer, subject, username }` entries binding exact verified token `iss` and `sub` to an existing ReDBox OIDC username. Use the normalized stored username. No bindings are trusted by default; unbound tokens fail authentication even when their username claim matches an account. Verify these mappings through the institution identity administrator; never populate them from untrusted token claims.
- Allowed signing algorithms (`RS256`, `ES256`, `PS256`), optional explicit browser origins, and request byte limit.

Every protocol request authenticates independently. Tokens require verified signature, issuer, intended audience, expiry, issued-at and subject, plus scope and an explicit access-token indicator (`at+jwt`, or a Bearer/access claim for generic JWTs). ID tokens, opaque tokens, proprietary ReDBox API keys, cookie-only remote access and caller role claims are rejected. No account provisioning or email-based matching occurs. Opaque-token introspection and additional identity providers need a separate reviewed authentication adapter; leave the endpoint disabled until the institution meets this boundary.

Unauthenticated calls receive a Bearer challenge pointing to that brand's protected-resource metadata. Tokens are never forwarded to another backend. TLS may terminate at a reverse proxy: preserve the configured public **Host**, forward authorization, route both endpoint and metadata, and retain ReDBox's same-origin/explicit-origin checks. External endpoints use the root `/<brand>/mcp`; deployments using another application root need corresponding proxy routing. Clients that obtain OAuth tokens can use the endpoint; product-specific connector availability and client-registration compatibility depend on the institution/client configuration.

### Brand isolation

The URL selects an existing brand. The portal reads that brand’s `mcp` and `mcpSetup` from AppConfig. It never selects another brand based on a token claim or tool argument. A single-brand deployment can use `brandingConfigurationDefaults: { mcp: { ...settings, enabled: true, brand: 'default' }, mcpSetup: { clients: {} } }`. Supply the complete [MCP settings](../../packages/redbox-mcp/examples/reporting-config.ts), including the verified identity bindings. Inherited settings apply only to the named brand.

The deployment switch `REDBOX_MCP_ENABLED=true` and the brand's `mcp.enabled: true` are both required. Unknown, unconfigured, disabled, and incorrectly bound brands return 404, including their setup pages; enabled brands with invalid OAuth configuration return 503 from MCP and show configuration readiness guidance to signed-in users. Disabling a brand takes effect on the next request, including after its HTTP handler was cached. Other enabled brands continue operating.

For two brands, `alpha` and `beta`, use `/alpha/mcp` and `/beta/mcp`, with corresponding distinct token audiences and discovery URLs. Each can configure its own issuer, JWKS, scope, allowed origins and public client registrations. An access token issued only for `/alpha/mcp` cannot authenticate `/beta/mcp`. Identity resolution refreshes persisted effective users and roles in the selected brand, rejects mismatched principal brands, and reporting always applies that brand's canonical roles, record tenant filter and record ACLs. Existing global OIDC usernames are selected only through explicit issuer/subject bindings; copying a binding to a different issuer does not authorize its identities. Token roles and brand claims never select the brand or grant permissions.

The connection page uses its URL brand for readiness and instructions, including brand-specific public OAuth registrations. It shows the active brand and uses distinct names such as `redbox_reporting_alpha` and `redbox_reporting_beta`, allowing both connections in one assistant configuration. The unbranded `/mcp` and discovery routes are not registered.

Run [the official SDK client example](../../packages/redbox-mcp/examples/client.ts) with `REDBOX_MCP_URL` and a securely supplied `REDBOX_MCP_ACCESS_TOKEN`. It demonstrates the milestone tools without logging the token. This example uses a previously obtained access token; OAuth acquisition is performed by the institution/client, not a custom ReDBox API-key flow.

Protocol references: [official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk), [current MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).

## Limits, audit and indexes

Defaults: page size 100, groups 100, offset 10,000, filters 20, dimensions 3, date range 3,660 days, Mongo timeout 5 seconds, search results 50, output 64,000 bytes; default requested page size is 20. Administrators can reduce limits. Validation caps increases (timeout at most 30 seconds, output at most 1 MB). Mongo uses `allowDiskUse: false`; Solr uses its query deadline and a bounded HTTP timeout. Overlarge results fail with `LIMIT_EXCEEDED`; unavailable providers fail closed.

ReportingService emits structured `reporting` events with user/brand IDs, source channel, MCP tool, record type, semantic fields, operation, elapsed time, returned/count result size and success/error code. Authentication failures emit safe `mcp-auth` events. SDK input-validation failures also emit reporting failure events; malformed/oversized HTTP bodies emit `mcp-request` events without their contents. Do not enable request middleware that logs bearer headers or returned metadata. Service logs omit prompts, search phrases, filter values, record contents and backend error messages. Use the deployment's existing namespaced logging/retention configuration.

For MongoDB, evaluate a compound index on tenant, type and creation time. Existing OID and single-field indexes remain useful. Date filters use `$convert` because deployed records can mix ISO strings, offset timestamps and BSON dates: the tenant/type prefix can narrow the scan, but the converted date predicate will not generally use the date range part of that index. Inspect representative data rather than assuming date index coverage.

An administrator can use `explain('executionStats')` against a pipeline produced by `compileReportingPipeline` in trusted development code. The pipeline must include an actual authenticated test principal; no public explain or pipeline tool is exposed. Compare documents/keys examined and execution time for realistic authorized users and covered forms. Consider compound tenant/type/form/dimension indexes for frequently configured scalar reports and ACL indexes for the deployment's username/role branches. Avoid compound indexes containing multiple array fields (parallel-array multikey restrictions), and do not automatically create customer-specific dimension indexes. Test size/timeout settings under realistic load before enabling reporting.

## Verification

From the repository root, install the workspace dependencies and compile the
server and tests after source changes. Then run the
[local reporting checks](../integration-testing/verify-reporting.sh).

```bash
npm run compile:server
npm --workspace packages/redbox-core run test:compile
bash support/integration-testing/verify-reporting.sh
```

The last command starts MongoDB on a random loopback port with Docker and
removes the container and its data on exit. To use an existing disposable
MongoDB server, set `REDBOX_REPORTING_MONGO_URL` before running it. The tests
create and remove their own UUID-named databases.

The [core reporting tests](../../packages/redbox-core/test/reporting) exercise
Fastify REST routes, configuration gates, permissions and MongoDB aggregation.
The MCP tests use the official client, signed local test tokens, loopback HTTP
and in-memory transports. The checks run without enabling MCP on a portal.
The [PostgreSQL runner](../../packages/redbox-core/test/persistence/postgresql-jobs.sh)
covers the PostgreSQL provider separately.

For the MCP package alone, run `npm --workspace packages/redbox-mcp test`.
That command skips the MongoDB case unless `REDBOX_REPORTING_MONGO_URL` is set.
Before deployment, verify OAuth registration, role grants, schema discovery
and representative queries against your own forms.
