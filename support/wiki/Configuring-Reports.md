# Configuring reports

Open **Admin → Reports** at `/:branding/:portal/admin/reports`. Create a report
or open a saved one. Select a [named query](Configuring-Named-Queries.md), choose
output fields, then edit labels, order, filters and templates. Saved Solr reports
are read-only in this editor. For aggregate analytics and assistant access see
[AI reporting and MCP](AI-Reporting-and-MCP.md).

## Bindings and paths

Both database and GraphQL named queries use `reportSource: "database"` with
`databaseQuery.queryName`. The saved query determines the execution source.
The portal stores these definitions in the `reference` repository and reads
records from the selected MongoDB or PostgreSQL store. Database reports use
administrative, brand-scoped access and can include records the viewer cannot
open individually. Restrict report access accordingly. GraphQL preview, viewing
and export apply the authenticated viewer's record permissions on every page.

- Map a database output alias such as `projectTitle` to `metadata.projectTitle`.
  Use bracket notation for a literal dotted key. Check GraphQL mappings against
  the described row before selecting a column.
- Bind text filters by `paramName`. The date range's `database.fromProperty` and
  `database.toProperty` are parameter names such as `createdAfter` and
  `createdBefore`. Bind them to inputs accepting ISO timestamps. Day offsets
  are incompatible.
- Display and CSV templates receive the result row and `recordTableMeta`.
  Use `{{metadata.projectTitle}}` for scalar display and `{{recordTableMeta.val}}`
  for the selected CSV value. Scalar display leaves `val` undefined. Multivalue
  rendering supplies each item as `val`. CSV uses `exportTemplate`, then `template`
  as fallback. Hidden columns can still appear in exports.

## Preview and validation

Routes below use `/:branding/:portal/api/report-config` and the brand's report
configuration permissions (Admin by default). Creating, editing and deleting
definitions require the brand Admin role. Use a session with CSRF for POSTs.
API v2 wraps results in `data` and `meta`.

| Request | Purpose |
| --- | --- |
| GET `/named-query/:name/description` | Retrieve parameters, output fields and separate display and CSV contexts. Supply `property` and `multivalue=true` for a specific column. |
| POST `/validate` | Check unsaved report JSON without running or saving. Inspect `valid` and `diagnostics` even on HTTP 200. |
| POST `/preview` | Submit unsaved report JSON and filter parameters. Inspect real records, rendered cells, CSV samples and `truncationReasons`. |

Field suggestions and template warnings are advisory. Refresh after a query
change and review stale bindings. Treat `untrustedDisplayHtml` as untrusted
input. Use Angular's sanitising `[innerHTML]` binding and display raw values
and CSV samples as text. CSV samples include formula protection before quoting.

Preview accepts 128 KiB of input and returns up to 100 rows within 512 KiB.
GraphQL previews stop at 25 rows. Native bounded queries and rendering share a
five-second budget. For saved user/custom targets, related filters and relation
expansion, `deadlineEnforced: false` means the database read can outlast that
budget. Rendering remains bounded. Draft named-query preview refuses those paths.

## GraphQL reports

1. Enable [record collections](Record-GraphQL-Grids.md#enable-storage-collections).
   Publish a paged explorer query and choose **Create report from this query**.
   Select `records` with variable `first` and `after`, `nodes`, `hasNextPage`
   and `endCursor`. Map the two-part path to nodes and both continuation fields.
   Reports can use paged queries without a lookup search parameter binding.
2. Store the description's `queryVersion` in `databaseQuery.queryVersion`.
   It covers execution, bindings, mapping and paging. If it changes, refresh,
   review the columns and filters, accept the new version and save. A stale
   version can stop a running export with HTTP 409.
3. Open `/:branding/:portal/admin/report/:name` with report access
   (Librarians or administrators by default). The session
   GET routes under `/:branding/:portal/admin` take `name`. Use `getReport` for
   metadata and `getReportResults` for up to 25 rows in published order.
   Keep `start=0`, filters and page size fixed. If `pagination.hasNextPage`,
   send `pagination.nextCursor` as `cursor`. The total is null. Report cursors
   are viewer-specific and expire after an hour. Restart on HTTP 400.

`downloadReportCSV` rejects client cursors and starts at the beginning. Access,
data and order can change during traversal. The server rechecks the query
version and sends an attachment only after completing the export. Narrow the
query on HTTP 413 (size or page limits) or 408 (timeout). The
[export limits](../../packages/redbox-core/src/services/reports/graphql.ts)
under `recordGraphql.reportExport` are positive integers.

| Setting | Default | Maximum |
| --- | ---: | ---: |
| `maxRows` | 10000 | 100000 |
| `maxPages` | 400 | 4000 |
| `timeoutMs` | 30000 | 120000 |
| `maxBytes` | 16777216 | 67108864 |

Each export page holds up to 25 rows. Both the row and page ceilings apply.
The byte limit covers accumulated rows and the rendered CSV.
