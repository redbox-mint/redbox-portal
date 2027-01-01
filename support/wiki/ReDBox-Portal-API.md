### Introduction to ReDBox Portal API

The ReDBox Portal API facilitates comprehensive data and metadata management, supporting a wide array of functions from record lifecycle management to user administration and communication tools. It's designed for seamless integration with external systems, enabling efficient automation of research data workflows.

### Creating an API User

1. **Access and Permissions**: Log into the ReDBox dashboard with admin rights and navigate to the user management interface.
2. **User Creation**: Add a new local user, specifying the role required for API access.
3. **Token Generation**: After the user is created. Generate a token for the user by clicking edit and then the Generate API Key button on the dialog that opens. This token serves as the bearer token for authenticating API requests.

### Record queries and browser administration

Use [Record GraphQL](Record-GraphQL-Grids.md) for authenticated read operations
and [named queries](Configuring-Named-Queries.md#first-page-lookup) for saved
lookups. The [report viewer](Configuring-Reports.md#graphql-reports) has
separate session routes for paging and CSV.

[Saved grids](../../angular/projects/researchdatabox/data-grids/README.md#saved-queries),
[email templates](Email-Template-Administration.md#browser-requests) and the
[Figshare administration API](Figshare-Administration-API.md) require a brand
Admin browser session and CSRF on mutations. A bearer token alone is insufficient.

### User Management API Additions

The Manage Users feature now exposes a small set of brand-admin endpoints for account administration:

- `GET /:branding/:portal/api/users/link/candidates`
- `GET /:branding/:portal/api/users/:id/links`
- `POST /:branding/:portal/api/users/link`
- `GET /:branding/:portal/api/users/:id/audit`
- `POST /:branding/:portal/api/users/:id/disable`
- `POST /:branding/:portal/api/users/:id/enable`

These endpoints are intended for brand-admin user management rather than general end-user automation. For behavior details and UI context, see the **[User Management](User-Management.md)** page.

### REST API Reference

For the full REST API reference, see the [REST API Documentation](REST-API-Documentation.md) page.

API endpoint response versions (`X-ReDBox-Api-Version`) are separate from extension
API2. Hook authors use typed Fastify controllers and explicit route declarations;
see the [API1 to API2 migration guide](../specs/fastify-migration/extension-api2.md).
The generated REST reference comes from the same executable API declarations.
Run `npm run doc:api` and `npm run docs:check` after changing them.

### Record schema contracts

When record schema contracts are enabled, API clients can resolve authenticated
caller-effective JSON Schema draft 2020-12 documents for create and partial
update metadata, revalidate private caches with strong ETags, discover exact
immutable schemas from record responses, and precondition updates against the
current whole-document schema identity. See the
[Record Schema Contract API](Record-Schema-Contract-API.md) for the exact routes,
headers, media types, statuses, diagnostics, and client workflow.

### Record save outcomes (API v2)

Record create and metadata-update requests negotiate API v2 with
`X-ReDBox-Api-Version: 2.0`. The response `meta` contains a typed save result:

- `saved`: primary metadata and all awaited follow-up work completed.
- `saved-with-warnings`: primary metadata committed, but one or more awaited
  attachment or post-save operations need attention. The record is still
  committed and is eligible for indexing and persistence audit.
- `not-saved`: the primary write was confirmed not to have been applied.
- `unknown`: the request reached the server, but primary persistence could not
  be confirmed; clients must not replay external side effects automatically.

Every result includes a `requestId`, safe `problems`, and attachment
`completion.items`. Attachment items are identified by the stable
`attachmentId`, so a later manual save can reconcile `prepared`, `pending`,
`incomplete`, or `unknown` journal entries without relying on a changed file
ID. Delete operations retain an applied tombstone in `AttachmentMetadata`.

API v1 keeps its existing success body shape. API v2 success responses use
`{ data, meta }`, where `data` is the saved storage response and `meta` is the
typed save result; v2 failures use `{ errors, meta }`. Early policy/contract
failures may carry an empty `meta: {}` because no save result exists yet; when
save-result metadata is present it retains the rich typed schema. The generated
OpenAPI contract documents both negotiated alternatives. V1 callers should
continue to use the legacy body and legacy save failures retain their historical
500 status. Clients using the v2 contract must not infer complete follow-up
processing from `success` alone.

### Authoritative validation operations

Record create, metadata update, and workflow transition accept the optional
case-sensitive `operation` query parameter:

```text
POST /:branding/:portal/api/records/metadata/:recordType?operation=submit
PUT  /:branding/:portal/api/records/metadata/:oid?operation=submit
POST /:branding/:portal/api/records/workflow/step/:targetStep/:oid?operation=publish
```

Request bodies are unchanged. The operation identifies server-owned business
intent; it is independent of CRUD method and workflow target. The server loads
the exact candidate form, resolves the operation and authorization policy, and
applies its exact blocking validation groups. If `operation` is omitted, the
server runs every blocking validator rather than retaining the form's
conditional/default group subset. Unknown or malformed names are rejected even
while record validation is in shadow mode.

Client `enabledValidationGroups` values are not an API authority input and
cannot weaken validation. Existing integrations may omit `operation`, but
workflow-specific clients should use a name advertised by the authorized form
or workflow metadata.

Public create, metadata update, and transition routes always enforce normal
object edit authorization. A targeted create also enforces the selected target
step's transition roles, and a transition enforces both current-record edit
access and the target role. Validation-operation roles and target allowlists
can only narrow those permissions.

API v2 validation failures use typed `not-saved` problems:

- blocking form errors: `kind: validation`, `phase: pre-save`, code
  `record-validation-failed`;
- form/configuration/expression/execution failures: `kind: system`,
  `phase: pre-save`, with a stable safe code;
- operation authorization: `kind: authorization` with
  `record-validation-operation-unauthorized`;
- invalid postSync candidate: primary save remains committed and the result is
  `saved-with-warnings`, `kind: system`, `phase: post-save`.

Issue objects may include safe validator class, bounded parameters, target
field, pointer, and lineage metadata. They never contain raw validator output,
record values, request parameters, or exception text. API v1 retains its
legacy body and status behavior.

The generated OpenAPI product documents the operation query and additive issue
schema. See [Generated Reference Documentation](Generated-Reference-Documentation.md)
for regeneration commands and
[Operating Authoritative Server-Side Form Validation](Server-Side-Form-Validation-Operations.md)
for rollout and repair procedures.

Global account mutations (profile/password, enable/disable and API token
rotation/revocation) cannot be performed by a brand administrator on another
account with foreign brand memberships. The account owner can use the existing
self routes. Brand role edits remain scoped to the selected brand and preserve
foreign memberships. Account linking requires both accounts to have no foreign
memberships because an alias authenticates as its global primary account.
