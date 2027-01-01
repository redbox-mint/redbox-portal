# Reading structured SCU metadata in a grid

The record explorer derives its catalogue from the effective form definitions.
It cannot infer the shape of an expression's output by inspecting records.
Declare structured values on the form and limit the exported properties to
those approved for the intended readers. These declarations affect reads.
They do not change what a save accepts.

## Fields populated by expressions

A hidden SimpleInput can carry an object or list even when its component would
normally imply a string. Set `readShape` on the effective persisted field.
For a reusable field, update its definition. Keep the existing model,
validators, component and expressions. Check each draft, queued, published and
retired form that can supply the field.

The following example uses the property names from the
[publication selection test](../packages/redbox-core/test/unit/record-graphql/scu-complex-query.test.ts).
Narrow the person fields before deployment. A directory may hold personal
information that should remain private.

```ts
import type { MetadataReadShape } from '@researchdatabox/sails-ng-common';

const strings = (names: string[]): Record<string, MetadataReadShape> =>
  Object.fromEntries(names.map(name => [name, { type: 'string' }]));

// Explicit export allowlist. Additional directory fields remain unselectable.
const person: MetadataReadShape = {
  type: 'object',
  properties: strings([
    'name', 'email', 'text_full_name', 'username', 'role', 'orcid',
    'honorific', 'ID', 'given_name', 'family_name', 'full_name_honorific'
  ])
};
const people: MetadataReadShape = { type: 'array', items: person };

const publicationReadShapes: Record<string, MetadataReadShape> = {
  contributor_author: person,
  contributor_ci: person,
  contributors: people,
  contributors_data_manager: people,
  contributors_external: people,
  contributors_supervisor: people,
  'scu-data-publication-data-classification-item-outcome-details': {
    type: 'array',
    items: {
      type: 'object',
      properties: strings(['classification', 'metadataTag'])
    }
  }
};
```

For example, assign `publicationReadShapes.contributor_ci` to the
`contributor_ci` field's `readShape`. Select the contributors group to keep
each person's values together. The classification details expression returns
a list of objects. An omitted `metadataTag` can yield a null without making
the other properties unreadable.

A native question tree with `answersMax: 1` stores a scalar radio answer.
Multiple-choice answers use lists. Visibility conditions alone do not change
the answer type. Explicit shapes support strings, numbers, integers, booleans,
objects with named properties and arrays with an item declaration. Private
paths stay excluded when a declaration changes the surrounding shape.

## Lookup types sharing a generated form

For metadata that has no form control, declare `readMetadata` at the top
level of the form. Key each entry by exact record type. The following example
uses the `strings`, `person` and `people` definitions above.

```ts
const lookupReadMetadata = {
  party: {
    properties: strings([
      'text_full_name', 'fullName', 'given_name', 'family_name',
      'email', 'orcid', 'staff-number'
    ]),
    identity: 'text_full_name',
    defaultColumns: ['text_full_name', 'email', 'orcid']
  },
  activity: {
    properties: {
      ...strings(['title', 'irma-id', 'coversheet-id', 'status', 'description']),
      contributor_ci: person
    },
    identity: 'title',
    defaultColumns: ['title', 'irma-id', 'status']
  },
  funding: {
    properties: strings(['provider-id', 'provider-name']),
    identity: 'provider-name',
    defaultColumns: ['provider-name', 'provider-id']
  },
  'jira-ts': {
    properties: {
      ...strings(['workspaceTitle', 'jiraStatus', 'rdmpOid']),
      contributors: people
    },
    identity: 'workspaceTitle',
    defaultColumns: ['workspaceTitle', 'jiraStatus', 'rdmpOid']
  }
};
```

Assign the `party` entry to `party-1.0-draft`. Give `generated-view-only`
the `activity`, `funding` and `jira-ts` entries. These examples assume scalar
identifiers. In particular, check `irma-id` before declaring it a string.
Exclude authorization data and internal label caches.

Choose a declared top-level scalar for `identity` and an ordered list of
declared scalar names for `defaultColumns`. Query `identity` and `defaultColumn`
on the discovered fields. Hints require compatible selectable fields across
the selected stages. They give a new grid sensible starting columns while
preserving the user's saved selection. The identity hint does not create
a title or change the record OID.

After updating the stored brand-specific forms, repeat discovery for each
stage and then the combined scope. Check that selecting a person returns the
expected object shape, and that a missing value can be distinguished from a
[field error](scu-grid-partial-results.md). See the
[read-authoring tests](../packages/redbox-core/test/unit/record-graphql/read-authoring.test.ts)
and [filter and sort rules](scu-grid-index-capabilities.md).
