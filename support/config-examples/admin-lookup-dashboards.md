# Admin lookup dashboard actions

Admins use the shared admin header, breadcrumbs, filters and table presentation on
`/default/rdmp/dashboard/party`, `/default/rdmp/dashboard/activity` and
`/default/rdmp/dashboard/funding`. `/default/rdmp/admin/parties` remains an alias.
Other users keep the ordinary dashboard and existing access rules.

Record-type `dashboard.showAdd` and `dashboard.showImport` are independent boolean
options. Omit either option to retain its default. Party defaults to both actions
on; Activity and Funding have neither action because no Add or Import action is configured for them. Setting either option to true does not create an action or grant access. The existing Party CSV import and record routes retain
their authorization. With Import off, `?import=csv` displays the record list.

An institutional hook can merge the following into its existing record-type configuration,
using its normal `registerRedboxConfig()` registration:

```typescript
// Inside the hook's existing recordtype config:
party: {
  packageType: 'party',
  dashboard: {
    showAdminSideBar: true,
    showAdd: false,
    showImport: false,
  },
},
```

Preserve the hook's other Party settings when merging this fragment. Brand-specific
record-type overrides can use the same dashboard options; rendering reads the
persisted record type for the request's brand. Apply hook config changes through
the normal record-type bootstrap/migration process on existing installations.
No EJS override is needed. Setting
only `showAdd: false` retains Import; setting only `showImport: false` retains Add.

## Configuring another record type

The shared dashboard does not branch on record-type names. Core defaults live in
`sails.config.adminDashboard`, keyed by record type; persisted record-type
`dashboard` settings override those defaults for the active brand. Hooks may
register defaults through the normal config registration mechanism.

To opt another record type into the admin presentation, set `adminDashboard: true`
in its dashboard options. Set `titleKey` and `descriptionKey` for translated header
labels, and `addAction: { labelKey, path }` only when an authorized creation
workflow exists. Paths are relative to the active brand and portal. No action is
shown unless it is configured, regardless of `showAdd` or `showImport`.

`presentation` can supply translated records/empty-state/search labels, a count
noun, an icon, a `recordLinkColumn`, text filters (`name`, `path`, optional `mode`),
and a default sort (`variable`, `direction`). Omitted filters and sort settings use
the existing dashboard configuration. Filter arrays replace inherited defaults. `textFilters: []` disables interactive
text search while preserving configured base record filters. Admin text-filter
overrides accept `name`, `path` and optional `mode`; they use the entered text
literally and do not inherit workflow search templates. To use workflow filter
templates, omit `presentation.textFilters` and configure the filters through the
existing dashboard settings/template pipeline.

An `importAction` selects a registered import component and supplies its label,
path, back label and back path. The existing `party-csv-import` component retains
its own Party CSV API handling. Implemented import components are registered
with their supported record types; incompatible or unknown components are removed
from effective dashboard options before rendering. Hooks cannot relabel a Party
import as an import for another record type.

The `/admin/parties` alias respects the same effective `adminDashboard` setting as
`/dashboard/party`. Both preserve explicit `packageType`, `dashboardType` and
`titleLabel` URL parameters. Admin presentation does not change the data context. It applies only to standard
dashboards whose effective record type matches the requested lookup and whose
package type is omitted or matches it. Alternate modes, redirected record types
and different packages keep their parameters and use the ordinary dashboard
presentation, without lookup-specific actions or filters.

Multi-stage admin dashboards show the workflow stage in each visible heading and
respect per-stage heading visibility. Existing records without configured columns
show the dashboard column-configuration message rather than an empty-records state.
