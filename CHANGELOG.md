# Changelog

## Unreleased

- Added a [Figshare synchronisation dashboard and record panel](support/wiki/Figshare-Queued-Synchronisation.md#enable-the-administration-page) for brand Admins with view and edit access. The [session API](support/wiki/Figshare-Administration-API.md) supports inspection, draft reconciliation, reviewed corrections and lost-reply recovery. Deploy matching core, Mongo storage and portal assets together. `figsharePublishing.administrationEnabled` defaults to false per brand and is independent of worker processing. Keep migration on the CLI and [rehearse rollback](support/specs/figshare-administration/release-checklist.md) before rollout.
- **Deployment required for existing record types.** Rebootstrap record types when adding or changing `workflowGuards`, `deleteRoles` or `integrationStatus`. With `appmode.bootstrapAlways` disabled, a restart reuses stored definitions and leaves new restrictions inactive. Follow the [workflow deployment steps](support/wiki/Configuring-Record-Workflows.md#deploying-guards-to-existing-record-types).
- Legacy harvest source signatures now use `redbox-legacy-harvest-source-v2` and include the caller's identity and roles in the active brand. No migration is needed. If normalisation or enrichment changed the stored metadata, replaying the original payload against a v1 signature causes one update. Plan for a new revision, audit entry and any configured save hooks or integrations. Subsequent identical submissions by the same actor with the same roles and merge mode are skipped. Exact matches to the stored metadata still skip the write.
- Workflow `transitionRoles` now require role IDs for the active brand. Custom callers of `hasTransitionRoleAuthorization(step, user, brand)` must pass the active brand as the third argument and supply user role objects with IDs. Omitted and empty transition role lists remain unrestricted.
- Add optional AWS Secrets Manager storage for registered branding-aware AppConfig credentials.
- **Upgrade action:** review hook `branded-config/<brand>/override/` files before deployment. Filename extensions are now removed from configuration keys, so previously dormant overrides take effect on every startup and can replace UI-edited settings. Remove obsolete overrides or update their values before upgrading. Legacy dotted/bracketed AppConfig rows are skipped with a warning rather than merged into the active configuration; migrate or remove them explicitly after reviewing their contents. See `support/wiki/AppConfig-Secrets.md` for details.
- **Breaking:** Dashboard profiles, record-type defaults and overrides were replaced by independent settings for every workflow stage and custom-view step, with a new editor (save, copy from, bulk copy to with preview, revision-checked writes) and API. Retired `/api/dashboard-config` operations return `410`. A one-time migration converts v5.0.1 configuration and stops on material differences; see [Configuring Dashboard Tables](support/wiki/Configuring-Dashboard-Tables.md#upgrading-from-v501).
- Added concurrent-record modification protection across browser, API v1/v2,
  datastream, internal-writer, and delete/restore/purge paths. Record types can
  use compatible `last-write-wins`, migration `observe`, or enforcing `strict`
  policy; supplied opaque ETags are always honored, successful writes advance
  server-owned revisions, and bundled Mongo storage provides atomic CAS plus
  permanent explicit-OID incarnation ownership. Generated forms are bound to
  the authoritative form/workflow fingerprint, conflicts use private typed
  projections, and unresolved in-memory browser work is protected on native
  navigation in the shipped bootstrap-only form host. An SPA host can opt into
  the same decision through the exported route guard, but must register it on
  its form route. This release also adds lifecycle recovery, bounded
  privacy-safe telemetry/counters, final revision/resolution audit fields, API
  contract updates, Bruno fixtures, and an operator rollout/rollback runbook.
  Tokenless legacy lifecycle and browser-create callers remain compatible in
  `last-write-wins` and `observe`; `strict` requires the applicable exact tag or
  authoritative browser form fingerprint. Supplied tokens are enforced in
  every mode. Public API datastream download and listing now enforce the same
  brand and view-access boundary as the metadata read, answering `404`/`403`
  instead of serving an inaccessible OID. Mongo startup also requires unique
  active, tombstone, and incarnation-ledger OID indexes before advertising the
  concurrency capability.
  Automatic browser rebasing now preserves edits made after its candidate
  snapshot or during asynchronous control replacement, and failed retries
  return to an export/reload/resubmit-capable state. A failed mandatory
  post-commit reload is reported as saved-with-warnings with deferred
  projection/index/audit reconciliation instead of as a clean save. Routine
  successful concurrency telemetry is emitted at INFO rather than WARN.
- Added authoritative server-side execution of form-defined validators across
  record create, metadata update, workflow transition, and awaited postSync
  secondary writes. The server independently resolves exact forms, conditional
  groups, sanitized JSONata context, named validation operations, advisory
  groups, authorization restrictions, and shadow/enforce rollout policy while
  preserving Angular's interactive validation UX and API v1 compatibility.
  Validation failures use safe field/pointer/lineage-aware save issues, and
  API/Angular clients can send optional server-owned `operation` intent.
  Rollout defaults to shadow and includes bounded privacy-safe structured logs,
  OpenTelemetry duration/outcome/error/timeout/configuration instruments, a
  per-record-type/operation/form/code shadow report, and durable fingerprinted
  mode-change audits. Explicit internal bypasses and the direct `createBatch`
  v1 batch bypass are synchronously and durably audited even when ordinary
  record auditing is disabled. Storage-service implementers must provide
  `createRecordAudit()` and return confirmed success.
- Added typed record-save outcomes with request correlation, item-level
  attachment completion, durable attachment mutation journaling, and
  persisted-warning indexing/audit handling. Added API v2 save contracts and
  form-level field-aware validation/focus behavior. `AttachmentMetadata` now
  supports `attachmentId`, `operation`, `mutationState`, `generation`,
  `isJournal` and `mutationFileId` for reconciliation. Save outcome messages use
  translatable language keys throughout the browser flow. Confirmed physical
  attachment delete tombstones are reaped after reconciliation.
- Audited English translation metadata and added a repeatable duplicate-key, placeholder, and plural-form check.
- Moved demo locale fixtures under `language-defaults/demo/` and excluded them from locale discovery and synchronisation.
- Extracted form upload, data-location, typeahead, navigation, and confirmation defaults into translatable keys.
- Extracted DOI and Figshare server-side error prefixes/messages into translation keys.
