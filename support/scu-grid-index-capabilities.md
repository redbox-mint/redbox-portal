# Filtering and sorting SCU metadata

ReDBox v6 reads record collections through the configured MongoDB or
PostgreSQL repository. The catalogue uses the effective forms for the selected
record type and workflow stages. Adding a Solr field, a `preIndex` transform
or a `gridIndexBindings` mapping does not enable a grid filter. Existing Solr
search consumers can still need those mappings.

## Check the selected stages

Run this document in the [record explorer](wiki/Record-GraphQL-Grids.md).
Replace the stage and property names with those declared in your installation.
Start with a single stage, then repeat for every stage the saved grid will use.

```graphql
query BusinessFields {
  recordFields(
    recordType: "rdmp"
    workflowStages: ["draft"]
    ids: ["metadata:/title", "metadata:/finalKeywords"]
  ) {
    revision
    fields {
      id scalarType cardinality availableInAllVariants
      selectable filterable operators sortable unavailableReason
    }
  }
}
```

Check `filterable` before offering an operator and check `sortable` before
offering a sort. A field can be readable in one stage and incompatible across
the full scope. Use the same stages and catalogue revision to execute the query.
Rediscover fields when the revision changes. For saved predicates and sorts,
`expectedCardinality` detects a change between a scalar and a list.

## Interpret the field shape

| Example property | What to check |
| --- | --- |
| `title` | A declared string supports exact comparison. Use the advertised text operators for other matches. |
| `finalKeywords` | A homogeneous string list exposes `LIST` cardinality. A matching element satisfies a filter. Ascending sort uses the minimum valid element and descending sort the maximum. |
| `scu-rdmp-data-classification-item-outcome` | Preserve hyphens in the field ID. Confirm the answer stays scalar in each selected form. |
| `dc:coverage_vivo:DateTimeInterval_vivo:start` | Preserve colons. Inspect the declared date format and stored values before requesting a range. |
| `irma-id` | A string in one form and an object in another cannot share a scalar filter. Narrow the scope or reconcile the read contracts. |
| `contributors` | A list of people can be selected as a group. The grid cannot filter its individual members. |

For scalar lists, two independent filters may match different elements. Use
one `between` predicate when both bounds must apply to the same element.
Nested lists, private properties and children of object lists have no independent
element filters. See [typed operands and pagination](wiki/Record-GraphQL-Grids.md#filters-and-pagination)
and [declaring structured fields](scu-grid-read-contracts.md).

The [business metadata tests](../packages/redbox-core/test/unit/record-graphql/business-index.test.ts)
cover scalar and list discovery. The [scalar-list tests](../packages/redbox-core/test/unit/record-graphql/scalar-lists.test.ts)
exercise revision checks, range matching, ordering and cursor keys. Verify
your own forms with an ordinary authorized account and representative records
before sharing a saved grid.
