# Preparing indexes for configured definitions

Back up the application database and stop all portal writers before upgrading an existing volume. Run these commands from the compiled application with the deployment's datastore configuration.

1. Run `npm run persistence:indexes -- --inspect`. Review missing and conflicting indexes and duplicate counts across all groups.
2. Resolve conflicts or duplicate managed identities before proceeding. Review affected links and historical records with the data owner. The command never drops indexes or deduplicates data.
3. Run `npm run persistence:indexes -- --ensure` and repeat inspection. Start the portal only after inspection reports ready.

Startup inspects indexes even when refresh is disabled. Empty volumes provision them through the Mongo initialization script. Existing installations with compatible partial indexes keep them. Each collection requires a unique index named `refresh_managed_definition` (or an equivalent index) filtered by `{ refreshManaged: true }`.

| Collection | Ordered ascending fields |
| --- | --- |
| recordtype | branding, name |
| workflowstep | recordType, name |
| form | name, branding |

The full unique record type key index remains required. Unmarked rows are outside the partial constraint. With `appmode.refreshConfiguredDefinitions` enabled, first lift reconciles legacy duplicates for the brand, preferring a managed row, then the oldest created time and finally the lowest ID. Workflow stages with the same name are consolidated before moving them to the surviving type. Form links are repaired before deleting redundant forms. If a lift fails, fix the reported cause and retry with a single instance before starting other writers. Removed definitions remain available for historical records.

Include all configured stage forms in the generated registry. Set `LOAD_DEFAULT_FORMS=true` when using the core Party or generated view-only forms. A missing configured form stops refresh to protect its stored write policy.

Refresh takes precedence over `bootstrapAlways`. With refresh off, leave `bootstrapAlways` off to keep existing definitions. Environment strings `true`, `yes` and `1` enable refresh after trimming and case normalization.
