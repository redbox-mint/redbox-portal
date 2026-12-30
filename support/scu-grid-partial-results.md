# Reading partial results in the record grid

A successful HTTP response can contain GraphQL `data` and `errors` together.
For example, an older record might store an object where the current form
declares a string. The title can still be readable when another cell fails.

## Trace a failed cell

1. Inspect the current result in the Grid and JSON views. Keep the error code,
   the response path and the OID of the affected row. A genuine null has no
   matching field error.
2. For a generated query, follow `records.nodes`, the zero-based row index and
   the field path. Resolve aliases through the catalogue's `selections` for
   the row's variant. A list index locates an item inside a structured field.
   A partially readable object can still contain useful sibling values.
3. Check the form and stage used by that record. Compare the stored shape
   with its [declared read shape](scu-grid-read-contracts.md). Reconcile the
   declaration or migrate the affected values, then run the query again.
4. Check that the warning has cleared and that the OIDs and expected values
   match. A partial preview cannot establish a complete export or count.

For example, a path of `["records","nodes",1,"metadata","person",0,"name"]`
points to the first person's name in the second returned row. `person` may be
a response alias. Do not use that string alone to identify a stored property.

## Generated and free-form queries

The generated grid accepts partial errors under `records.nodes[index]` with a
field path. A collection-level failure cannot be assigned to a cell. For a
free-form document, the root of each error path must identify a returned
object or list, including an aliased root such as `plans`. Invalid or unscoped
errors fail the request. Use the JSON view for a shape that cannot be mapped
to grid rows.

A custom `DataGridSource` can implement `rawResponse` to preserve the response
envelope. Keep the error list separate from application fields named `data`
or `errors`. Show only safe codes and response paths in diagnostics. Discard
late rows and errors after the user changes the running query or selection.

The Angular [service tests](../angular/projects/researchdatabox/data-grids/src/app/record-grid.service.spec.ts)
check error paths and generated aliases. The [component tests](../angular/projects/researchdatabox/data-grids/src/app/data-grids.component.spec.ts)
distinguish legitimate nulls, failed cells and stale responses in both views.
