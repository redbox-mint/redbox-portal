# SCU grid examples

The [reduced SCU fixture](../../packages/redbox-core/test/fixtures/scu-grid.fixtures.ts)
retains form shapes and workflow variants without record values. Adapt these
examples to the effective forms in your brand. Use the
[record GraphQL setup](../wiki/Record-GraphQL-Grids.md#enable-storage-collections)
for either MongoDB or PostgreSQL.

## Read fields across stages

Check the record envelope before adding metadata. Each row should have its own
record OID. The example uses the seven configured RDMP stages in the fixture.

```graphql
query Plans {
  records(recordType: "rdmp", first: 2) {
    nodes { oid workflowStep }
    hasNextPage endCursor
  }
}
```

Request only the selections you need. If the full editor schema exceeds 256 KiB,
scope the Admin request to `app/data-grids/schema?recordType=rdmp&workflowStage=draft`
under the brand and portal. This limits schema assistance only. Execution still
validates against the complete read schema.

```graphql
query PlanTitle {
  recordFields(recordType: "rdmp", workflowStages: ["draft"], ids: ["metadata:/title"]) {
    revision
    fields { id selectable operators sortable selections { variant selection responsePath } }
  }
}
```

Use the returned title fragments in the draft collection. If a metadata field
fails, inspect the GraphQL error path and retain readable sibling cells. Check
the stored form and declared shape before treating a null as an absent value.

## Declare a structured field

For expression-populated fields, merge `readShape` into the effective field
definition, including the reusable definition when present. Keep the model,
validators and expressions. Apply compatible shapes in draft, queued, published
and retired publication forms. Only include properties approved for display.

```ts
import type { MetadataReadShape } from '@researchdatabox/sails-ng-common';

const person: MetadataReadShape = {
  type: 'object',
  properties: { name: { type: 'string' }, orcid: { type: 'string' } }
};
const people: MetadataReadShape = { type: 'array', items: person };
const publicationFields = [
  { name: 'contributor_ci', readShape: person },
  { name: 'contributors', readShape: people }
];
```

Select the complete contributors group to keep each name with its ORCID.
Filtering individual people inside that group is unsupported. For an example
with six contributor fields, see the [multi-stage query test](../../packages/redbox-core/test/unit/record-graphql/scu-complex-query.test.ts).

## Describe a lookup form

Merge the appropriate type into the form's top-level `readMetadata`. For
example, a shared generated view can describe funding independently of activity.

```json
{
  "readMetadata": {
    "funding": {
      "properties": {
        "provider-id": {"type": "string"},
        "provider-name": {"type": "string"}
      },
      "identity": "provider-name",
      "defaultColumns": ["provider-name", "provider-id"]
    }
  }
}
```

[Refresh the stored forms](../wiki/Configuring-Record-Workflows.md#refreshing-stored-definitions),
then check `metadata:/provider-name` in discovery
before adding an `iprefix` filter. No Solr companion field is required. These
declarations preserve write restrictions and leave save validation unchanged.
The [catalogue test](../../packages/redbox-core/test/unit/record-graphql/scu-catalogue.test.ts)
and [read authoring tests](../../packages/redbox-core/test/unit/record-graphql/read-authoring.test.ts)
cover discovery, schema size and private descendants.

## Troubleshooting a grid

* [Read shapes and lookup defaults](../scu-grid-read-contracts.md) cover the six contributor fields and generated lookup forms.
* [Filter and sort capabilities](../scu-grid-index-capabilities.md) explain scalar lists and incompatible workflow stages.
* [Partial results](../scu-grid-partial-results.md) show how to trace a failed cell by its response path.
* [Catalogue and schema limits](catalogue-schema.md) describe the reduced SCU fixture and how to narrow editor assistance.
