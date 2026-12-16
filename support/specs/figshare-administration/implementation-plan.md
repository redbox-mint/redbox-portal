# Figshare administration implementation plan

**Proposed** · [Design and HTTP contract](design.md) · [Delivery checklist](tasks.md) · [Mockups](../figshare-reliability/mocks/figshare-admin.html)

Deliver in small, independently reviewable changes. Keep new web entry points disabled by default. The first useful release gives an authorised administrator inspection, draft reconciliation and ordinary resume from a record. Enable higher-impact repairs after their own tests, and migration last. The CLI remains usable throughout.

## Starting point

The current working tree contains changes for publication visibility, interrupted metadata PUTs, managed deletion and lost receipt references. Establish these as the baseline before enabling controls. In particular, verify the deployed worker understands `pendingMetadata`, `observedVersion` and the attempt-specific CLI flags. Drain incompatible workers before enabling repairs. Do not infer that an older worker has settled because a marker is absent.

| Existing source | Reuse | Work required |
| --- | --- | --- |
| [CLI](../../figshare/admin.js) and [admin service](../../../packages/redbox-core/src/services/figshare-v2/admin.ts) | Account, identity, permission, file and publication checks | Separate command verification from commit, provide typed results, move apply-only rules into shared preflight and preserve CLI output |
| [Sync model](../../../packages/redbox-core/src/model/storage/FigshareSyncModel.ts) and [store](../../../packages/redbox-core/src/services/figshare-v2/sync-store.ts) | Per-OID lease, revision CAS, exclusive binding and last 50 corrections | Add conditional admin acquisition, correction references, reason fields and outcome recovery |
| [Storage interface](../../../packages/redbox-core/src/StorageService.ts) and [Mongo adapter](../../../packages/sails-hook-redbox-storage-mongo/src/services/MongoStorageService.ts) | Scan and legacy lookup | Current scan is global. Add scoped iteration, permission-aware record hydration and bounded duplicate checks |
| [API route registry](../../../packages/redbox-core/src/api-routes/route-registry.ts) and [controller exports](../../../packages/redbox-core/src/controllers/index.ts) | Registered routes, validation, controller shims and response envelope | Add the protected administration group, controller, schemas, auth configuration and route tests |
| [Integration Status](../../../angular/projects/researchdatabox/form/src/app/component/integration-status.component.ts) and [admin components](../../../angular/projects/researchdatabox/portal-ng-common/src/lib/) | Existing record host, HTTP/CSRF client, dates, dialogs, tables and paging | Add shared record controls and the dedicated queue host. Keep admin state separate from record fields |

Follow the [architecture guide](../../wiki/Architecture-Overview.md), [service conventions](../../wiki/Services-Architecture.md) and [testing guide](../../wiki/ReDBox-Automated-Tests.md). Edit source packages and registrations. Leave pre-lift shims and built Angular bundles to the normal build. No new library is anticipated. Pin any required dependency exactly.

## Phase 1 · Read access and common service boundary

**FA-01–FA-05.** Establish a test fixture with two brands, an administrator in only one, a same-brand administrator without edit rights, a researcher, a disabled account and a record with no Figshare row. Include hidden draft and pending publication cases. Capture current CLI behaviour with and without `--apply`.

Extract the command decision into a typed module beside `admin.ts`. A decision describes the exact target, prerequisites, remote evidence, permissible changes and work to request. Use a closed set of reason codes. Keep the CLI's username lookup in its adapter. Resolve a fresh principal from the web session in a separate adapter. Share checks for current account status and record permissions. Keep raw records and provider data internal.

Introduce a web projection with safe receipt choices and an opaque snapshot. Add a webservice controller and a `figshare-admin` group under [api-routes/groups](../../../packages/redbox-core/src/api-routes/groups/). Register it in the registry and barrel. Follow the source-update example for brand role enforcement, session authentication and CSRF. Add role and page rules where required by the route loader. Avoid adding administrative fields to the general Integration Status endpoint.

Build a shared Angular client and collapsed panel. Export through [public-api.ts](../../../angular/projects/researchdatabox/portal-ng-common/src/public-api.ts). Mount in the form only when the host permits it. Show the stored status, local refresh, history and read-only reconciliation. Use the same result mapping for eventual dashboard use. Add translated messages in [English defaults](../../../language-defaults/en/translation.json).

**Exit gate.** An authorised operator can distinguish no row, unimported work, active worker, unresolved creation and verified candidate. No state, counters or remote resources change. Researcher responses and form-save payloads are unchanged.

## Phase 2 · Reviewed corrections and ordinary resume

**FA-06–FA-09.** Implement the review protocol once before adding action-specific forms.

1. Persist previews in a dedicated collection with a unique opaque ID, principal and brand scope, target, expected evidence, normalised command, expiry, state and outcome. Use conditional transitions from ready to applying to applied or rejected. Expired ready entries cannot be claimed. Ambiguous applying entries require outcome resolution. Index expiry separately from inspection and history.
2. Add a store method for acquiring the admin lease against a known revision or creating an expected absent row. The worker's normal claim requires due work and is unsuitable here. Ensure a failed first-write path leaves no false binding or actionable request. Document any inert initialisation row. Check lease ownership and expected evidence on every commit attempt.
3. Write the correction and command reference in the same CAS as the work increment. After a crash, consult this evidence before completing the preview outcome. Prevent repeated increments after a lost response, double click or concurrent apply from another process. Handle matching CLI corrections and new source imports as conflicts.
4. Implement review, edit, cancel, submit and recovery from unknown outcome in the shared Angular panel. Keep typed arguments and reason in memory only. Close open previews on record changes. Use an explicit state for “queued, awaiting worker” and return focus to the initiating control.

**Exit gate.** Two simultaneous applies and a response lost after commit result in one durable correction and one work increment. An intervening save, permission change or lease acquisition gives a safe conflict. No administrator request sends a provider mutation.

## Phase 3 · Publication, metadata, article and file recovery

**FA-10–FA-13.** Add each command through the same service, routes and shared component.

- **Publication.** Resolve the reviewed submission server-side. Re-read the account article at apply. Preserve the request on version advancement, lock or uncertain verification. A successful reset clears only the reviewed operation. Test a version appearing after preview and an identical-looking replacement request with a different timestamp.
- **Metadata.** Carry the reviewed attempt ID internally. A generic resume must retain it. Require an explicit settlement decision and acknowledgement that the previous worker has stopped. Test stale confirmation, handover and a later fresh comparison against changed metadata.
- **Binding.** Validate identifiers as strings, owner-based reads, article identity, original API context and namespace-wide uniqueness. Reject changes blocked by outstanding evidence in both preview and apply. Do not expose the conflicting record. Treat unavailable uniqueness verification as a block.
- **Managed files.** Bind each choice to the current article and receipt fingerprint. Check file ID, size, MD5 source, status and deletion state again. Restrict web actions to their supported receipt states. Require stopped-uploader acknowledgement for resume. Cover mismatch, replaced receipt, active delete and completed upload.

**Exit gate.** Each command passes a positive and a refusal test against real Mongo and controlled HTTP. Preserve all previous race regressions and demonstrate that CLI and web produce the same work and binding effects for equivalent authorised inputs.

## Phase 4 · Operational dashboard

**FA-14–FA-16.** Start the query work after phase 1. Use the existing scoped record search for titles and direct lookup for exact OID or article IDs. Prototype query plans against representative brand sizes. Add a brand, status and OID index where justified. Preserve the existing global namespace/article uniqueness index. Avoid indexing raw reasons or provider responses.

Use a stable cursor with filter signature, access scope and last sort key. Resolve status from local state plus ready source intent in batches. A missing row remains accessible by authorised OID lookup. Recheck record access for each returned page. Only display exact totals if computed over the authorised set. Keep the UI usable with a continuation cursor and no total. Measure database requests per page and verify zero Figshare calls.

Create an Angular host named `admin-figshare-sync` using the existing [admin view pattern](../../../views/default/default/admin/integrations/figshare/vocabularies.ejs). Wire [Angular workspace](../../../angular/angular.json), asset build, [page route](../../../packages/redbox-core/src/config/routes.config.ts), [sidebar defaults](../../../packages/redbox-core/src/configmodels/AdminSidebarConfig.ts), existing-brand navigation instructions and translations. Use the shared panel for every correction. Preserve selection and filters after refresh without persisting protected data in browser storage.

**Exit gate.** Accessible records are discoverable by the proposed filters, inaccessible records cannot be inferred from counts, and opening a record from either host produces the same permitted actions.

## Phase 5 · Maintenance migration

**FA-17–FA-19.** Extract a streaming planner from the current two-pass CLI migration. Keep global duplicate detection separate from brand-scoped access. Verify that existing storage adapters can support this safely. Disable web migration when they cannot.

Persist a job header and paged row results with unique job and OID keys. Run discovery outside an HTTP request. Bind each report to the principal, configuration, selection and immutable revision. Show proposed quarantine separately from successful binding. Never present an error reading the provider as proof that no article exists.

Apply in a maintenance executor available while normal sync consumers are paused. Require an explicit review and pause acknowledgement. Ensure one active apply per brand and one owner per row. Recheck the live global binding index and legacy references before every link. Reuse the same per-record commit protocol for quarantine and link. Preserve successful results across restart and cancellation. Record failures per row and aggregate them without copying raw documents into reports. Define report expiry and a cleanup process before enabling the tab.

**Exit gate.** A scan spanning more than 100 records, a conflicting binding in a different brand, permission revocation, a crash after commit and a stop request produce a correct report with no unauthorised changes or duplicate work.

## Verification strategy

Use disposable databases only. From the repository root with the normal project dependencies and compiled packages, run the following as the relevant phases land. The new Angular project command applies after phase 4.

```sh
npm run validate:api-routes
FIGSHARE_TEST_MONGO_URI=mongodb://127.0.0.1:27028 npm run test:core
MONGO_TEST_URL=mongodb://127.0.0.1:27028 npm run test:storage-mongo
npm run test:angular -- portal-ng-common
npm run test:angular -- form
npm run test:angular -- admin-figshare-sync
(cd support/figshare/models && npm ci --ignore-scripts && npm test)
```

Extend [worker tests](../../../packages/redbox-core/test/services/figshare-queued.test.ts) and [asset tests](../../../packages/redbox-core/test/services/figshare-managed-assets.test.ts). Add webservice contract tests and lifted portal tests for session, CSRF, role and route wiring. Use fast-check for payload validation, projection redaction and filter inputs. Keep the existing Quint models focused. Add a separate bounded model for preview and commit if the implementation introduces a second durable writer or an ambiguous retry protocol that the current models do not cover. Check “one preview, at most one committed effect” and “no invalidated preview changes the target”.

Verify browser paths at 360 px, tablet and desktop widths with keyboard navigation, screen reader status announcements, long translated strings and multiple tabs. Run the same flows with the feature disabled and from an unauthorised session. Confirm the admin UI never calls Figshare directly. Record commands, versions, pass counts, skips, staging evidence and remaining limitations in a feature verification note.

## Release and rollback

**FA-20–FA-22.** Deploy additive storage and services first. Older rows have no new fields and must remain readable. Enable read-only access for one staging brand. Enable resume, then recovery actions and the dashboard. Keep migration separately disabled until an authorised private staging rehearsal. Require evidence for actual provider return semantics, lost replies and file descriptors before claiming live compatibility.

Monitor preview, apply, conflict and unresolved counts by action, queue age, active lease conflicts and migration progress. Keep high-cardinality identifiers and support notes out of metrics. A spike in repeated corrections, unexplained new publications, unsafe duplicate bindings or data exposure triggers a pause. Disable affected endpoints and navigation together, stop maintenance jobs at a safe boundary, drain active operations, reconcile uncertain outcomes and retain all evidence. Roll back presentation independently. Never revert to a worker that ignores outstanding attempts, delete correction evidence or automatically undo committed migration rows.
