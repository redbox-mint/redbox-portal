# Record GraphQL grids

## Record explorer workspace

Open **Admin → Records and reporting → Record explorer** at
`/:branding/:portal/admin/data-grids`. Choose a record type and optional stage,
edit columns, add conditions and run the query. Inspect repeated values together
in a cell to preserve associations such as a person's name and email. Edits mark
earlier results stale. Switch between Grid and JSON to inspect the response.

Visual controls generate a read-only GraphQL document. **Unlink and edit** makes
the document and variables editable and locks the visual controls. Select the
array path for a custom result. Save stores the definition. Reopen it with
`#grid=<id>` or use **Publish as named query** to prepare a separate
[named query](Configuring-Named-Queries.md#create-and-edit-in-admin) for a
[report](Configuring-Reports.md). Publication requires named-query permission.

## Enable storage collections

Record GraphQL defaults to off. Set `REDBOX_RECORD_GRAPHQL_ENABLED=true` and
supply the same random `REDBOX_RECORD_GRAPHQL_CURSOR_SECRET` (32–4096 characters)
to each Fastify instance. The equivalent [configuration](Configuration-Guide.md)
keys are `recordGraphql.enabled` and `recordGraphql.cursorSecret`. Restart the
instances. Single-record reads need no cursor secret. Every collection page,
including the first, requires one.

The `record` repository executes collections in MongoDB or PostgreSQL. The
`reference` repository holds saved grids and named queries. Apply the
[PostgreSQL migrations](Configuration-Guide.md#postgresql-repository-selection)
in order, including 027 for saved grids and 030 for named-query sources.
Follow [index preparation](Persistence-Index-Preparation.md) for MongoDB.
Remove obsolete `recordGraphqlFields` and `recordGraphqlCaseInsensitivePrefixFields`
settings. Collections need no Solr mappings or reindex. Keep mappings used by
other search clients. A custom store must implement `executeRecordCollection`.

## Authenticated reads

Send JSON to `POST /:branding/:portal/api/graphql` under the deployment root.
Use a bearer token or authenticated session with a matching brand path **read**
rule (Admin by default). Browser clients should send the current CSRF token.
Route access alone grants no record access. The service rechecks each candidate
against the caller's current record permissions. Responses use
`application/graphql-response+json` and `Cache-Control: private, no-store`.
Check `errors` even on HTTP 200. A nullable metadata error can leave a readable
envelope in `data`. Never interpret a partial response as a complete export.
For HTTP 401 check authentication, for 403 check the brand read rule, and for
503 with `GRAPHQL_DISABLED` check the deployment switch.

```json
{"query":"query One($id:ID!){record(oid:$id){oid recordType workflowStep form}}","variables":{"id":"example-oid"}}
```

### Discover columns and capabilities

Run the following documents separately in the explorer or send each as the
JSON `query` string. Replace `rdmp` with a configured type. Start with a small
selection, then request up to 50 distinct IDs with `ids` to retrieve fragments.

```graphql
query Fields {
  recordFields(recordType: "rdmp") {
    revision
    variants { typeName workflowStage form }
    fields { id label scalarType cardinality selectable operators sortable unavailableReason }
  }
}
```

Use stable IDs such as `record:oid` and `metadata:/title`. Request
`selections { variant selection responsePath }` for a chosen field. Insert its
returned fragments inside `nodes { metadata { __typename ... } }` for metadata
or directly inside `nodes` for envelope fields. Match the variant and follow
the returned response path, including aliases. Never derive a GraphQL type name
from a storage path. See the [SCU examples](../scu-grid/README.md).

Scope both discovery and execution with the same `workflowStages`. Omitting
stages includes configured stages, including hidden steps. Filters and sorts
require a compatible field across the whole scope. Narrow the stages when
`availableInAllVariants` is false. Only declared readable fields participate.
[Write-only annotations](Record-Schema-Contract-Contributors.md#read-only-graphql-exposure)
exclude private paths across variants. UI visibility alone gives no privacy guarantee.

### Filters and pagination

```graphql
query Page($first: Int = 25, $after: String, $revision: String) {
  records(recordType: "rdmp", first: $first, after: $after, revision: $revision,
          filters: [{field: "record:oid", exists: true}],
          sort: [{field: "record:oid", direction: ASC}]) {
    nodes { oid workflowStep form }
    hasNextPage endCursor
  }
}
```

Pass the catalogue revision to detect drift. Start with `after: null`. When
`hasNextPage` is true, pass `endCursor` unchanged as `after`. Keep the caller,
brand, portal, scope, filters, sort and page size fixed. Cursors expire after
one hour. Restart on `INVALID_CURSOR` and rediscover fields on `CATALOGUE_CHANGED`.
Pages reflect live edits, deletions and permission changes. There is no total
or snapshot guarantee.

Combine up to ten filters with AND. Use one advertised operator per filter.

| Operator | Example operand |
| --- | --- |
| `eq`, `gt`, `lt` | `{number: 5}` or another matching typed value |
| `between` | `{from: {number: 1}, to: {number: 5}}` inclusive |
| `in` | `[{text: "A"}, {text: "B"}]` with up to 20 values |
| `contains`, `iprefix` | Nonempty literal string up to 256 UTF-8 bytes. Contains is case-sensitive. Prefix folds ASCII A–Z only. |
| `exists` | `false` matches absent, null or incompatible values |

Typed values contain exactly one of `text`, `number`, `boolean` or `dateTime`.
Use timestamps with seconds, timezone and up to three fractional digits.
For a scalar list, each predicate needs one matching element. Both bounds of
a range must match the same element. Ascending sort uses the minimum, descending
the maximum. Use `expectedCardinality` to detect a change between `LIST` and
`SCALAR`. Object groups and nested lists have no independent element filters.

The [query limits](../../packages/redbox-core/src/record-graphql/schema.ts)
allow one read operation, up to one collection and one catalogue, depth 12,
200 executable fields, 2,000 tokens, 64 KiB input, 256 KiB output and five
seconds. Introspection, batching and writes are disabled. The
[collection limits](../../packages/redbox-core/src/record-graphql/grid-types.ts)
allow 1–50 rows (default 25), three sorts and 200 candidates. Reduce the scope
or selection on a limit error. See the [workspace README](../../angular/projects/researchdatabox/data-grids/README.md)
for saved definitions and browser routes.
