# Admin lookup dashboard actions

Admins use the shared admin header, breadcrumbs, filters and table presentation on
`/default/rdmp/dashboard/party`, `/default/rdmp/dashboard/activity` and
`/default/rdmp/dashboard/funding`. `/default/rdmp/admin/parties` remains an alias.
Other users keep the ordinary dashboard and existing access rules.

Record-type `dashboard.showAdd` and `dashboard.showImport` are independent boolean
options. Omit either option to retain its default. Party defaults to both actions
on; Activity and Funding have neither action because core has no corresponding
creation or CSV-import workflows. Setting either option to true does not create a
workflow or grant access. The existing Party CSV import and record routes retain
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
