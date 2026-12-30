# Configuring named queries

A named query is a reusable, brand-scoped definition. Database queries run
against reviewed repository targets. GraphQL queries read the caller's
authorised records through [Record GraphQL](Record-GraphQL-Grids.md).
Both use the `reference` repository for definitions. For PostgreSQL, apply
[migrations](Configuration-Guide.md#postgresql-repository-selection) through
030 before using GraphQL sources. MongoDB uses the application datastore.

## Create and edit in Admin

Open **Admin → Named queries** at `/:branding/:portal/admin/named-query`.
Creating, updating and deleting definitions require the brand Admin role.
Choose a database target, write GraphQL or start from a saved explorer query.
A saved source is scoped to its brand and portal. The editor copies the
definition at the chosen revision. Review parameters, output mappings and a
real-data preview before saving. Later explorer edits require an explicit
update. If the source disappears, the published copy still runs independently.

Use **Used by** to review reports and other known consumers. Check hooks and
external clients separately. A breaking change to source, parameters, defaults
or lookup mappings requires review. Under `/:branding/:portal/api/named-query`,
POST `{definition}` to `/:name/review-update` and pass its confirmation in
`X-ReDBox-Named-Query-Confirmation` on PUT `/:name`. A changed draft or
intervening edit can return 409. Reload and review again. Refresh affected
[report bindings](Configuring-Reports.md#graphql-reports).

## Database source

Omitting `source` selects `database`. The historical `mongoQuery` property
accepts the supported expression subset on MongoDB and PostgreSQL. Targets
such as `record` and `user` own their brand constraints and projections.
Restrict administrative access. These queries do not generally apply per-record
view permissions. See [repository migration](Persistence-Migration.md) for
registering a reviewed target.

Example database definition for a configured RDMP record type

```json
{
  "collectionName": "record",
  "mongoQuery": { "metaMetadata.type": "rdmp" },
  "queryParams": {
    "title": { "type": "string", "path": "metadata.title", "queryType": "contains", "whenUndefined": "ignore" }
  },
  "resultObjectMapping": { "projectTitle": "record.metadata.title" },
  "expandRelations": false
}
```

The caller provides `title`. Omission with `ignore` removes the predicate.
Use `whenUndefined: "defaultValue"` with a typed `defaultValue` for a fallback.
A direct path keeps the source value. Handlebars such as
`{{record.metadata.title}}` produces text. Replace legacy executable Lodash
templates with direct paths or Handlebars. The example produces
`metadata.projectTitle` in the result row.

## GraphQL source

Use `source: "graphql"` with a `graphql` block and omit database fields.
Choose `fixed`, `consumer` or `omitted` for each non-paging variable.
Consumer names must be unique and match the declared type and nullability.
The server owns `first` and `after`. Leave both out of `variables`. Use arrays of
response key segments, including aliases. `resultPath` starts at GraphQL data,
and `mappings` start at each result row.

### First-page lookup

The [planByOid example](../config-examples/planByOid.json) matches a literal
OID prefix and uses the workflow stage as the display label. For a friendlier
label select a readable title using the current catalogue fragments. Bind a
String consumer parameter in the collection filters, map scalar `oid` and
`title`, and declare page paths. After saving as `planByOid`, use an
authenticated request with a nonempty prefix.

```http
GET /default/rdmp/api/report/namedQuery?queryName=planByOid&search=plan&start=0&rows=10
```

Filters arrive as scalar strings. GraphQL returns up to 25 records with
`summary.numFound: null`. Use `pagination.hasNextPage` to suggest refining the
search. Offset traversal, partial results and cursor export are unavailable
here. Use the dedicated [report viewer](Configuring-Reports.md#graphql-reports)
for further pages and CSV.

The form route `/:branding/:portal/query/vocab/:queryId` has a separate
[adapter](../../packages/redbox-core/src/vocabulary/FormVocabulary.ts).
It runs GraphQL lookups as the authenticated user in the current brand and
portal. The user needs a role in that brand and permission to view each
returned record. Empty or whitespace-only searches return an empty first
page without executing GraphQL.

Set `sourceType: "namedQuery"` on the form and use the alias from
`vocab.queries` as `queryId`. For a saved GraphQL lookup, keep
`querySource: "database"` to resolve the named query by name. Set the text
field's `property` to its `lookup.searchParameter` and leave
`resultObjectMapping` unset. The saved query supplies the mappings.
For example, `planOid` below uses the GraphQL example above. The
[database seed](../resources/development/bootstrap-data/namedqueries/listRDMPRecords.json)
for `planTitle` accepts the search text as `title`.

```json
{
  "planOid": {
    "querySource": "database",
    "databaseQuery": {"queryName": "planByOid"},
    "queryField": {"type": "text", "property": "search"}
  },
  "planTitle": {
    "querySource": "database",
    "databaseQuery": {"queryName": "listRDMPRecords"},
    "queryField": {"type": "text", "property": "title"}
  }
}
```

## Editor API and deployment

Under `/:branding/:portal/api/named-query/editor`, GET `/schema-targets`,
`/fields` or `/graphql-schema` for assistance. POST `{definition, guidance?}`
to `/describe` or `/validate` without execution. POST to `/preview` with optional
`parameters` to sample real records. Use the current session CSRF token.
Inspect `valid`, `diagnostics`, `truncated` and `truncationReasons`. Database
preview allows 100 rows within 512 KiB and refuses user/custom targets,
related filters and relation expansion. GraphQL preview requires a lookup
and obeys [collection limits](Record-GraphQL-Grids.md#filters-and-pagination).

For deployment, place one JSON definition per file under
`<bootstrap.bootstrapDataPath>/namedqueries/`. The filename without `.json`
is the name. GraphQL seeds are validated against the default portal schema.
Database seeds may also come from `namedQuery.queries` in a
[v6 configuration module](Configuration-Guide.md). Existing brand entries take
precedence, then file seeds, then configuration seeds. Use the editor to
update existing entries. Enabling a seed grants no route or record permission.
