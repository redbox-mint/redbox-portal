# SCU catalogue and editor schema limits

The [reduced fixture](../../packages/redbox-core/test/fixtures/scu-grid.fixtures.ts)
reconstructs 16 form variants from [structural data](../../packages/redbox-core/test/fixtures/scu-grid-shapes.json).
It preserves field names, conditional shapes, nested objects and lists without
record values. These counts describe the fixture. A deployment can differ.

| RDMP stage | Catalogue fields |
| --- | ---: |
| `draft`, `hdrapproval` | 224 each |
| `submitted`, `active` | 228 each |
| `ended`, `closed`, `abandoned` | 230 each |
| All seven stages combined | 234 |

The combined catalogue includes fields present only in earlier stages. The
publication catalogue contains 166 fields. The [catalogue test](../../packages/redbox-core/test/unit/record-graphql/scu-catalogue.test.ts)
checks these counts, revision invalidation after a contract change and a
minimal collection query with distinct OIDs.

## When a large form exceeds a limit

* **Catalogue discovery.** The full RDMP catalogue exceeds the one-form
  fingerprint budget. The catalogue computes bounded fingerprints in parts.
  If discovery fails, narrow the stage selection and inspect the effective
  definitions for unusually large or deeply nested structures.
* **Editor assistance.** The complete schema can exceed the 256 KiB editor
  response limit even when individual types fit. Under the authenticated brand
  and portal, request `app/data-grids/schema?recordType=rdmp&workflowStage=draft`.
  This scopes editor assistance. Query execution still validates against the full
  read schema. The [scoped-schema test](../../packages/redbox-core/test/unit/record-graphql/scoped-schema.test.ts)
  covers an unrelated broken form.
* **Query execution.** The 200-field limit counts the most expensive executable
  branch among mutually exclusive concrete variants. Repeated fragments on
  the same type add to the cost. Abstract branches also count. Request fewer
  fields or smaller pages when the query or output exceeds its limit.

See the [six-contributor regression](../../packages/redbox-core/test/unit/record-graphql/scu-complex-query.test.ts),
the [SCU read examples](README.md) and [query limits](../wiki/Record-GraphQL-Grids.md#filters-and-pagination).
