# Record explorer

Open `/:branding/:portal/admin/data-grids` with a brand Admin session. Follow
[Record GraphQL grids](../../../../support/wiki/Record-GraphQL-Grids.md) for
deployment, discovery, filter examples and cursor handling. Both visual queries
and editable GraphQL run through `POST /:branding/:portal/api/graphql`. MongoDB
and PostgreSQL use the selected record store directly.

## Working with results

Visual queries support 30 columns, ten AND conditions, one sort and 25 or 50
rows per page. **Edit columns** stages changes until **Apply and run**. Generated
GraphQL tracks these controls until **Unlink and edit** makes GraphQL authoritative.
After changing a query, run it again before relying on earlier results. Sorting,
filtering and cursor paging happen on the server. A page carries no exact total.

Use discovered IDs and selection fragments. Recheck type, cardinality and scope
on reopen. Select the parent of a repeating group to keep its values together
in a single cell. Use the detail dialog to inspect nested values. A missing
property, null, empty text, empty object, empty list, false and zero are distinct.
The [SCU examples](../../../../support/scu-grid/README.md) cover complex forms.

For custom GraphQL, select the result array path. Ambiguous flattened keys or
oversized mappings fall back to JSON. For automatic pagination select a direct
`records` page with `first` and `after` variables, `nodes`, `hasNextPage` and
`endCursor`. Select an unaliased `oid` directly on each node for record links.
Check partial-result warnings before using a page.

## Saved queries

The [Fastify actions](../../../../packages/redbox-core/src/http/actions/savedGrids.ts)
below use the base `/:branding/:portal/app/data-grids`. They require a brand
Admin browser session without an Authorization header. Send the current CSRF
token on writes. Scope comes from the route. API v2 wraps the result in `data`.

| Method and suffix | Request or result |
| --- | --- |
| GET base | `{grids, next}`, up to 100 entries. Continue with `?after=<next>`. |
| GET `/scopes/:recordType` | Available workflow stages |
| GET `/schema` | Read schema SDL. Optional `recordType` and, with it, `workflowStage`. |
| POST base | `{definition}` |
| GET `/:gridId` | Current definition, revision and publication links |
| PUT `/:gridId` | `{definition, revision}` |
| DELETE `/:gridId` | `{revision}` |

Example create body for a configured RDMP type

```json
{
  "definition": {
    "version": 1, "mode": "visual", "name": "Plan stages", "recordType": "rdmp",
    "columns": ["record:oid", "record:workflowStep"], "filters": [], "sort": null, "pageSize": 25
  }
}
```

The [service](../../../../packages/redbox-core/src/services/SavedGridService.ts)
accepts legacy visual definitions without `mode`. For `mode: "graphql"` supply
`version`, `name`, `document`, `variables` and `resultPath`. A save executes a
bounded read and rejects errors or a non-null continuation. The 64 KiB definition
is stored without results in the brand and portal's `reference` repository.
On a revision conflict, keep local edits and reopen the latest version before
retrying. Use `#grid=<id>` to reopen a source. Publishing or updating a
[named query](../../../../support/wiki/Configuring-Named-Queries.md) is a separate action.

## Focused checks

For Angular component tests, run from `angular/` with Chromium available.

```sh
CHROME_BIN=/usr/bin/chromium CI=true ./node_modules/.bin/ng test @researchdatabox/data-grids --watch=false
```

Run the core checks from the repository root with dependencies installed and
tests already compiled (`npm --workspace packages/redbox-core run test:compile`).

```sh
(
  cd packages/redbox-core
  ../../node_modules/.bin/mocha --no-config --fail-zero --timeout 15000 --require chai \
    --require ./dist-test/redbox-core/test/setup.js \
    dist-test/redbox-core/test/services/SavedGridService.test.js \
    dist-test/redbox-core/test/unit/record-graphql/scu-*.test.js
)
```

The [Fastify session and revision test](../../../../packages/redbox-core/test/http/fastify/SavedGridMongo.test.ts)
runs in `npm --workspace packages/redbox-core run test:http-integrations:fastify`
with disposable services at `HTTP_PILOT_TEST_MONGO_URL` and `HTTP_READ_SOLR_PORT`.
Solr is a dependency of that shared fixture. The
[record collection suite](../../../../packages/redbox-core/test/integration/RecordCollectionStorage.test.ts)
selects disposable databases independently through `PERSISTENCE_TEST_MONGO_URL`
and `REDBOX_PRISMA_POSTGRESQL_TEST_URL`. Unset URLs skip that provider.
