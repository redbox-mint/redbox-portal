# Figshare administration design

**Proposed feature · 15 December 2026** · [Interactive mockups](../figshare-reliability/mocks/figshare-admin.html) · [Implementation plan](implementation-plan.md) · [Tasks](tasks.md)

## Purpose and boundaries

A repository administrator should be able to answer three questions from a record. What happened? What evidence is missing? What will the next action change? Today these questions often require shell access and copying identifiers from [admin.js](../../figshare/admin.js). Expose the enabled operations through the portal while keeping the CLI available for support and recovery.

The portal makes local corrections and requests work. Only the queued worker can mutate Figshare. A successful correction does not establish that the record is synchronised, published or eligible for a workflow transition. The existing [worker](../../../packages/redbox-core/src/services/figshare-v2/worker.ts), [recovery rules](../../figshare/models/README.md) and [operator runbook](../../wiki/Figshare-Queued-Synchronisation.md) remain authoritative.

The design excludes forced publication, abandonment of a possibly submitted draft, bypassing curation, lease stealing, ownership transfer, manual deletion, raw state editing and automatic settlement after a timeout. No changes to ordinary record-save semantics are proposed.

## Experience

### Entry points

1. **Record form.** Offer a collapsed Figshare administration panel beside the Figshare result in [Integration Status](../../../angular/projects/researchdatabox/form/src/app/component/integration-status.component.ts). Render once per record, independent of how many audit events exist. Honour field visibility, record-type integration scope and configured integration filters. Exclude PDF and print contexts. Offer the panel to eligible administrators even when no sync row exists, so a legacy article can be linked.
2. **Administration → Integrations → Figshare synchronisation.** Provide a searchable queue and a separate Migration tab. Opening a row loads the same record panel, with an explicit return to the previous filters and scroll position. Support direct lookup by OID even before first sync. Deep links carry the OID only. Never put reasons, credentials, preview identifiers or actions in URLs.
3. **Shared behaviour.** Use a common Angular component and API client in [portal-ng-common](../../../angular/projects/researchdatabox/portal-ng-common/src/lib/). The form host supplies the persisted OID and an unsaved-changes signal. The admin host supplies the selected OID. Neither supplies record metadata, identity or permission decisions.

The [prototype](../figshare-reliability/mocks/figshare-admin.html) demonstrates the queue, [record view](../figshare-reliability/mocks/figshare-admin.html#record), [confirmation](../figshare-reliability/mocks/figshare-admin.html#confirmation) and [migration report](../figshare-reliability/mocks/figshare-admin.html#migration). Its sample counts, user, receipt progress and remote checks are illustrative. Show upload part counts only when the provider actually supplies them. The production form uses the embedded panel instead of the prototype's record navigation tab.

### Record panel

- The summary shows record title and OID, article ID, effective status, publication and embargo, last observation, next check, lease state and a concise reason for waiting or repair. Use explicit “Unknown” and “Never observed” values. Label an observation with its time, separate from the time the panel refreshed.
- Show the blocking condition first, followed by the safest available next action. Example for a private article after a lost reply — “Publication may still complete. Check with the curator. If a new version is visible, resume the check. Only confirm a return if this request can no longer publish.”
- **Refresh** rereads local state. **Reconcile draft** explicitly queries Figshare. Show zero, unique verified match, ambiguous or unavailable. A unique match offers Resume. No match leaves the attempt intact. Never render a provisional title, which can contain the create token.
- **Publication and metadata recovery** show the generation, timing and observed version when available. The administrator confirms the external fact using an initially unticked checkbox. The service determines the exact attempt. Keep ordinary Resume visually distinct from Confirm settlement.
- **Article binding** compares existing and proposed IDs. Ask for a numeric owner account ID when owner-based reads require it. Explain that an author user ID is different. Relink shows the old and new article side by side and requires explicit acknowledgement.
- **Managed files** lists receipt name, kind, size, file ID, state and available actions. Select a receipt from this record. Show verified size and checksum match as outcomes. Keep the actual digest, storage path, signed URLs and receipt key private. Explain why a deleting file cannot be reused.
- **Operation history** shows local corrections with timestamp, actor, action, safe result and restricted reason. Separate worker observations from operator decisions. Show the retention limit and label legacy entries without reasons. Avoid presenting a complete audit trail where only recent corrections are available.

The panel never submits the surrounding form. Use buttons with explicit types, isolated controls and no nested HTML form. With unsaved changes, keep inspection available and disable correction preview and apply until the user saves or discards their edits. Never save, discard or replace the open record automatically. If the record changes remotely, invalidate any review and offer refresh. On OID or brand change clear all state, cancel reads and ignore late responses. A pending write may already have committed. Check its outcome before offering a retry.

### Command decisions

All mutations require the shared access, preview and lease checks below. The UI can hide irrelevant actions and must explain temporary blocks. Recompute eligibility on the server even if a client sends a previously enabled action.

| Portal action | Existing command or option | Required evidence and effect |
| --- | --- | --- |
| Inspect / refresh | `inspect` | Read a redacted local summary. No row creation, enqueue or remote request. |
| Reconcile draft | `reconcile` | Use the original API, account, owner and creation evidence. Verify a unique match read-only. An empty listing never permits another POST. |
| Resume sync | `resume` | Existing authorised source policies are required. Request fresh sync work and retain unresolved evidence. Explain that processing may return to repair. |
| Confirm curator return | `reset-publish --confirmed-return` | Require unobserved publication, matching request, accessible binding, no visible newer publication and no curation lock. Require external confirmation of permanent return or rejection unless the worker recorded definitive rejection. Clear only this attempt. Offer a separate Resume or corrected save. |
| Confirm metadata settlement | `resume --settled-metadata` | Require matching outstanding PUT and article, stopped old worker, provider confirmation that the call can no longer land, and authorised sync policy. Clear the exact pending PUT and queue a fresh comparison. A matching read alone is insufficient. |
| Link article | `link` | No unresolved draft creation. Verify remote ID, account, owner, API namespace and exclusivity, including legacy references. Bind and request observation. |
| Change binding | `relink` | Require a different verified target. Block outstanding metadata, unobserved publication, unresolved creation or any non-removed receipt. Preserve ownership rules. |
| Bind existing file | `bind-file` | Require a hosted receipt for the bound article, exact file ID, available descriptor, matching size and computed MD5. Block a pending delete. Record the verified binding and queue sync. |
| Resume upload | `resume-upload` | Require a stopped uploader, interrupted hosted receipt, matching ID, size and supplied MD5, authorised policy and no pending delete. Prefer Bind for a completed file. Approve the verified file only and queue sync. |
| Migrate legacy records | `migrate` | Review a scoped report, then apply the reviewed set through a resumable maintenance job. Verify each row again. |
| Abandon draft | Disabled CLI operation | Omit the control and reject the action at the API boundary. |

**Operator trust.** A checkbox records the administrator's assertion. It cannot establish what Figshare did. Ask for the provider or curator reference and the decision, never a token or correspondence containing private data. If evidence is unavailable, leave the record in repair. The model results assume truthful confirmations and no unrelated publisher advancing the version.

### Review and apply

1. Select an action, enter its arguments and a reason or support reference. Require 1–400 trimmed characters, no control characters, and action-specific acknowledgements. Show pause and drain instructions from the runbook before repair. Never preselect an attestation.
2. Preview runs current checks without updating the record, sync row, work counters or Figshare. Display the target, before and proposed after values, checks, remaining uncertainty, work to be queued, and any subsequent manual step. Display who is applying the change. Edit invalidates the review and resets acknowledgements.
3. Apply accepts only the reviewed intent. Disable repeated submission. Show a distinct result such as “Correction recorded. Sync queued.” or “Publication request cleared. Resume when ready.” Refresh the summary and history. Never label a queued operation as completed.
4. On denial, lease acquisition failure, expiry or drift, discard the review and explain what must be refreshed. On a lost response query the outcome using the same preview ID. Never silently submit a fresh command.

Example — RB-1042 has an uncertain generation 17 request based on version 3. An administrator previews a confirmed return. Version 4 becomes visible before apply. Apply must reject the correction, preserve the attempt and offer observation through Resume. If version 3 is still visible and no external decision exists, the administrator must leave the request unresolved.

## Service and API design

### Authority and separation

Keep [RecordAuditController](../../../packages/redbox-core/src/controllers/RecordAuditController.ts) and the [researcher summary](../../../packages/redbox-core/src/services/figshare-v2/status.ts) free of administration data. The existing technical-details role is insufficient. Use a separate session-only, brand Admin endpoint. Use the [source update route](../../../packages/redbox-core/src/api-routes/groups/figshare-source-update.ts) and [controller](../../../packages/redbox-core/src/controllers/webservice/FigshareVocabularyController.ts) as patterns for validation, CSRF and brand checks.

Resolve the user from the authenticated session and reload the active account. Require the route brand's Admin role, record brand equality and current view and edit access. Check before returning identifiers or contacting Figshare and again at apply. Enforce the same checks for dashboard rows, operation history and migration results. A non-admin does not initiate admin requests through normal navigation. A forged request still fails. No browser-supplied username, role, brand ID, policy, provider URL, request timestamp, attempt ID or `apply` flag is authoritative.

Extract typed inspection, verification, decision and commit functions from [admin.ts](../../../packages/redbox-core/src/services/figshare-v2/admin.ts). Keep the CLI adapter and flags compatible. Never invoke the CLI from HTTP or forward arbitrary command options. The current CLI returns raw state on inspection, performs some checks only at apply and scans across brands during migration. Share the underlying rules and use purpose-specific web projections. Keep command validation identical across preview and commit wherever possible.

### Proposed HTTP contract

Base path `/:branding/:portal/api/figshare-admin`. Use the existing API response envelope, strict request schemas and no-store responses. Require session authentication on every route and CSRF on every POST, including remote reads. GET has no side effects.

| Method and suffix | Request | Response payload |
| --- | --- | --- |
| GET `/records` | Optional query, status, operation, publication, error category, cursor and limit | Authorised summary rows, continuation cursor and scoped counts if available |
| GET `/records/:oid` | Current OID | Redacted summary, opaque snapshot, available actions and block codes, receipt choices, recent history |
| POST `/records/:oid/reconcile` | Snapshot | Match outcome and verified article ID when unique |
| POST `/records/:oid/previews` | Snapshot, action, typed arguments, reason and acknowledgements | Opaque preview ID, expiry, verified differences, warnings and next steps |
| POST `/records/:oid/apply` | Preview ID only | Correction reference, committed effect and fresh summary or refresh instruction |
| POST `/records/:oid/outcome` | Preview ID only | Pending, applied, rejected, expired or unresolved |
| POST `/migrations` | Start scoped scan | HTTP 202 and job ID |
| GET `/migrations/:id` | Cursor and limit | Progress, authorised counts, findings, expiry and reviewed report revision |
| POST `/migrations/:id/apply` | Report revision, reason and pause acknowledgement | HTTP 202 and job ID. Repeated requests return the same run. |
| POST `/migrations/:id/stop` | Job revision | Stop requested at next safe row boundary |

Example preview body for an uncertain publication. The snapshot is an opaque server reference, unrelated to any Figshare token.

```json
{
  "snapshot": "opaque-view-reference",
  "action": "confirm-publication-return",
  "arguments": {},
  "acknowledgements": { "permanentReturn": true },
  "reason": "Repository support case FS-483 confirmed permanent return"
}
```

Use a discriminated union. Accept only the fields meaningful to that action. Article and file IDs are positive digit strings with bounded length. Receipt choices use an opaque reference bound to the inspected record. Represent ordinary resume and settlement as distinct web actions. Return stable, translated error codes and a correlation reference. Use 400 for invalid structure, 401 for expired sessions, 403 for missing role or CSRF, a uniform 404 for missing or inaccessible records, 409 for stale or busy state, 422 for unmet evidence, 429 for limits and 503 for unavailable dependencies. Never echo upstream error bodies, another record's OID, credentials or stack traces.

### Concurrency, retries and audit

- Store short-lived server-side previews with an unpredictable identifier, actor, brand, OID, action, normalised inputs, reason, attestations, evidence fingerprint and expiry. Proposed lifetime is ten minutes. Bind the inspected snapshot to the record version, source generation, sync revision or explicit absence, binding, relevant operation or receipt, policy and effective configuration. Keep secret material out of the browser and logs. Enforce expiry in code independently of TTL cleanup.
- On apply, atomically claim an unconsumed preview. Reauthorise and compare the reviewed state. Acquire the existing per-record lease conditionally on the expected revision and expired lease. Account for the lease's own revision increment. For an absent row, initialise only on apply with an exclusive insert and reject a competing initialisation. Do not hold a lease during human review.
- Under the lease recheck the record, configuration and provider evidence, including publication visibility and curation. Bound network time and renew or stop before lease expiry. Use [FigshareSyncStore.change](../../../packages/redbox-core/src/services/figshare-v2/sync-store.ts) with owner and expected evidence in every CAS retry. Abort on drift. Always release only the owned lease. Record and sync documents have separate lifetimes. The worker still verifies current eligibility before remote writes.
- Atomically append a correction reference, preview ID, actor, time, safe action details, reason and attestation type with the local mutation. Preserve the existing bounded recent history. Retain the exact attempt server-side for support. Keep detailed reasons out of researcher history, analytics and request logs. Record rejected attempts separately with safe codes.
- Treat the sync correction as commit evidence if the preview store update fails. A replay returns the recorded outcome without incrementing counters again. Never automatically reclaim an ambiguous in-progress apply. If evidence has aged out or cannot be read, report unresolved and require investigation. Proposed outcome retention is 24 hours, with sensitive preview inputs removed on completion or expiry.

### Queue and migration

**Queue.** Default to actionable repairs first, then stable OID order within each group. Support title, OID and article ID search, status totals and operation filters. Page by opaque cursor, default 25 and maximum 100. Apply brand and access checks before returning rows, counts, matches or suggestions. Use indexed sync-state queries and batched record loading. Use authorised record search for titles. Fold unimported ready intents into the effective status and deduplicate OIDs. If exact authorised counts or search are unavailable, label partial results and omit unavailable totals. Avoid fetching the entire database or contacting Figshare on list refresh.

**Migration.** Use a dedicated maintenance job independent of paused publishing workers. Persist actor, brand, progress, immutable report revision, per-row expected evidence and result. Limit to one active apply per brand. Scan in batches using stable OID continuation. Check namespace and article uniqueness across all relevant records, including inaccessible ones, without exposing their identities. Only include editable records of the selected brand in the report. Separate verified links, duplicate IDs, uncertain creates, already correct rows, unavailable evidence and skipped rows.

Apply only the reviewed set after explicit approval. Recheck permissions, binding uniqueness, record version, lease and current evidence per row, including quarantine writes. Skip changed or busy rows and report why. Never infer ownership from filenames or discard outstanding operations. Reuse verified link and quarantine logic. Preserve the worker's operation evidence and avoid publishing. Record each row's job ID and outcome atomically with its correction so retries skip committed rows. Stop between rows on operator request or lost authority. Resume remaining rows only after revalidation. New records require a new scan. Report partial completion honestly. Stopping or disabling the feature cannot undo committed rows.

## Usability and release decisions

Use the current admin design system, translated labels, local dates with timezone and text alongside status colours. Keep forms usable at 360 px, label inputs, associate errors, announce outcomes and restore focus after review. Provide loading, empty, missing configuration, stale, paused, disconnected and unavailable states. Do not poll remote Figshare automatically.

Proposed defaults are a brand-level disabled feature, separately enabled migration, ten-minute reviews, 24-hour outcome lookup and a required restricted support reason. Confirm retention, institutional authority for external attestations, maintenance-job execution during a worker pause and the target queue size before rollout. Keep the CLI available during rollout and rollback. See [delivery gates](implementation-plan.md#release-and-rollback).
