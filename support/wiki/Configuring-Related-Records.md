In ReDBox, the `relatedTo` configuration allows for the establishment of relationships between different types of records. This feature is critical for linking associated data, ensuring coherence and navigability within the platform, and facilitating richer data management workflows.

V6 configuration is explicit: put these section values in a deployment-owned data
module, select its absolute filename with `REDBOX_APPLICATION_CONFIG`, or return
them in a neutral extension declaration's `config`. See the [Configuration Guide](Configuration-Guide.md).
Section fragments below are merged into that object; files are never discovered
by their name or directory.
Place each relationship array at `recordtype.<type>.relatedTo`; it is not a
top-level deployment setting.

Related-record graph reads check access to each object and both endpoints of
each edge. [V6 client compatibility](V6-Client-Compatibility.md#hook-and-client-changes)

## Overview of `relatedTo`

The `relatedTo` attribute defines how different record types are connected within the system. For example, a data management plan (DMP) record might be related to multiple data records, or a publication record could be related to the dataset it references. By configuring these relationships, users can easily navigate between related records and maintain an organized data structure.

## Configuring `relatedTo`

The `relatedTo` configuration is defined within the `recordtype` settings for each specific record type. Here's how to structure your configuration:

```javascript
module.exports.recordtype = {
  "rdmp": {
    // Other rdmp configurations...
    "relatedTo": [
      {
        "recordType": "dataRecord",
        "foreignField": "metadata.rdmp.oid"
      }
    ]
  },
  "dataRecord": {
    // Other dataRecord configurations...
    "relatedTo": [
      {
        "recordType": "rdmp",
        "localField": "metadata.rdmp.oid",
        "foreignField": "oid"
      },
      {
        "recordType": "dataPublication",
        "foreignField": "metadata.dataRecord.oid"
      }
    ]
  },
  // Additional record types and configurations...
};
```

### Key Parameters in `relatedTo`

- **`recordType`**: Specifies the type of record that the current record type is related to. This should match the key used in the configuration of the related record type.

- **`localField`**: (Optional) The field within the current record that links to the related record. If omitted, the system assumes the records oid.

- **`foreignField`**: The field within the related record that corresponds to the ID or unique identifier in the current record.
- **`cardinality`**: The relationship multiplicity. ReDBox currently supports `many` for runtime traversal.
- **`direction`**: The direction of the relationship. ReDBox currently supports `outbound` for runtime traversal.

### Best Practices for Configuring Relationships

- **Explicit Definition**: Clearly define the relationship paths between records to avoid confusion and ensure accurate linkage.

- **Consistency**: Maintain consistent naming conventions for `localField` and `foreignField` across different record types to facilitate understanding and maintenance.

- **Bidirectional Links**: Where applicable, define reciprocal relationships in the configurations of both related record types to enable bidirectional navigation.

- **Validation**: Implement validation checks to ensure that related records exist before allowing the creation or update of a record, enhancing data integrity.

- **Documentation**: Document each relationship within your configuration to provide context and understanding for future administrators and developers.

## Example Use Case

Consider a scenario where a Research Data Management Plan (RDMP) needs to be linked to associated Data Records. By configuring the `relatedTo` section within the RDMP's configuration, you can specify that each RDMP relates to multiple Data Records based on a shared identifier (e.g., the RDMP's OID). Conversely, within the Data Record configuration, you would reference back to the RDMP to complete the bidirectional link.

Through these configurations, ReDBox can automatically maintain these associations, providing seamless navigation between RDMPs and their respective Data Records, and ensuring coherent data management practices are upheld.

---

By properly configuring the `relatedTo` attribute, you enhance the ReDBox platform's ability to manage complex data relationships, supporting comprehensive research data lifecycle management. If there are specific scenarios or additional details relevant to your project's use of related records, those details can be added to further tailor the documentation.

## Resolve current metadata from a related record

Use a reference when a plan should show the latest activity title and dates. Enable resolution on the plan's `relatedTo` entry and select only the source fields that consumers need. Existing relationships without `resolution` continue to work as links.

```ts
import type { RecordRelation } from '@researchdatabox/redbox-core';

export const primaryActivity: RecordRelation = {
  id: 'primaryActivity',
  recordType: 'related-activity',
  localField: 'metadata.primaryActivity',
  foreignField: 'redboxOid',
  cardinality: 'one',
  direction: 'outbound',
  resolution: { metadataFields: ['/title', '/startDate', '/endDate'] }
};
```

Each field is a JSON pointer relative to source metadata. The example stores one OID in `metadata.primaryActivity`. For several references such as `[{ oid: 'a' }, { oid: 'b' }]`, declare a separate relation with `cardinality: 'many'`, `oidProperty: 'oid'` and its own local field. Keep relation IDs stable across forms, validators and consumers.

Resolution is opt-in and one level deep. The server checks the brand, record type and access to each source. Browser reads also apply the source form's field visibility rules. Choosing a field in configuration does not grant read permission.

### Read and refresh

* Request `GET /:branding/:portal/api/records/resolved/:oid?relations=primaryActivity,activities` with the usual API credentials. Read `data.relatedMetadata.primaryActivity.records[0].metadata.title` after checking the outcome. Ordinary record reads remain unchanged.
* A form can refresh unsaved references through `POST /:branding/:portal/record/relatedMetadata/resolve` with its authenticated session and CSRF token. For an existing record, send `{"oid":"plan-oid","relations":["primaryActivity"],"references":{"primaryActivity":"activity-oid"}}`. For a new record replace `oid` with `recordType`. The server checks create access and derives the starting workflow. Reference keys must match requested relations. The server chooses the corresponding fields.
* Handle `resolved`, `empty`, `partial`, `unavailable`, `invalid` and `failed`. A missing or inaccessible source may produce the same result. Clear any previous display while loading and on an empty or unsuccessful result. Decide explicitly whether partial results are acceptable for an export or publication.

A request can select up to eight relations and 50 records per relation, with 200 source records per operation. Keep the projection small. The resolver also limits the size of the references, individual records and combined response, and applies a ten-second deadline.

### Try the development example

Enable the development hook, create a related activity with a title and dates, then use its OID on a related plan. Save the plan, change the activity title and reopen the plan. The display should show the new title. Check that the plan stores the reference and its own notes. The development hook declares the forms in `packages/redbox-hook-dev/src/form-config`. Its `src/config/related-record-examples.ts` contains the named query `relatedPlansByActivityDate`, an operation-specific PDF wait and examples for outbound email and DOI. The outbound examples are disabled.

See [populating a form](Form-Configuration-Recipe-Populate-From-Related-Record.md) and [using related records in services](Services-Architecture.md#related-record-consumers).
