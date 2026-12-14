# Figshare administration delivery checklist

[Design](design.md) · [Implementation plan](implementation-plan.md) · [Interactive prototype](../figshare-reliability/mocks/figshare-admin.html)

**Status** — Proposed. The mockups and existing CLI provide examples. All portal delivery tasks remain open. Complete each item with a link to its change and evidence for the stated acceptance checks. Use synthetic records in shared evidence.

## Phase 1 · Inspect and reconcile

- [ ] **FA-01 · Establish the baseline and action matrix** — Start here.
  - Record worker, CLI and deployment versions. Confirm pending metadata, observed versions, receipt states and operator flags. List each enabled command, input, read, local change and expected worker follow-up.
  - Capture the current CLI dry-run and apply results in controlled fixtures. Confirm disabled abandonment and the safety assumptions with the repository operator.
  - **Accept when** each row in the [command decisions](design.md#command-decisions) has a positive example or an explicit refusal and a named test fixture.

- [ ] **FA-02 · Extract typed administration decisions** — Requires FA-01.
  - Separate trusted actor resolution, loading, provider reads, validation, proposed effect and commit. Keep the existing CLI adapter. Replace browser-facing free-form failures with safe codes.
  - Move checks that currently run only during apply into shared decision functions and recheck them during commit.
  - **Accept when** equivalent CLI operations retain their outcomes, preview causes no business-state writes and invalid actions fail closed.

- [ ] **FA-03 · Define session authority and route contracts** — Requires FA-01.
  - Register strict admin schemas, session and brand policy, no-cache responses, CSRF, feature configuration and role checks. Provide a server-side guard for current record view and edit rights.
  - **Accept when** unauthenticated, disabled, wrong-brand, view-only and missing-CSRF requests fail before provider access. Reject spoofed identity, raw command flags, unknown actions and extra input fields.

- [ ] **FA-04 · Implement inspection and draft reconciliation** — Requires FA-02 and FA-03.
  - Return safe summaries, history, receipt choices, snapshot and action-specific block codes. Resolve missing rows and pending intent. Reconcile only in the original account context.
  - **Accept when** zero, one, many, wrong-owner and inaccessible matches are covered. No response includes provisional titles, tokens, policy bodies, raw provider errors or unowned identifiers. No mutation or enqueue occurs.

- [ ] **FA-05 · Embed the shared read-only panel** — Requires FA-04.
  - Build the Angular client and record panel. Integrate with Integration Status, translations, visibility rules, refresh and focus handling. Isolate all controls from record form values.
  - **Accept when** both a legacy record and an existing sync row are inspectable, an OID switch cannot reveal old data, and ordinary record submission, print, PDF and researcher views stay unchanged.

## Phase 2 · Preview, apply and resume

- [ ] **FA-06 · Store expiring previews** — Requires FA-02 and FA-03.
  - Add scoped preview IDs, immutable normalised inputs, evidence comparison, expiry, state transitions and cleanup indexes. Separate review expiry from outcome retention.
  - **Accept when** changed arguments, expired reviews, cross-user reuse, wrong OID, brand mismatch and an invalid snapshot cannot authorise a commit.

- [ ] **FA-07 · Implement guarded commits and audit recovery** — Requires FA-06.
  - Acquire the lease against the reviewed revision, handle absent rows and compare the target during CAS retries. Store a correction reference and restricted reason with the mutation. Implement outcome lookup after a lost response.
  - **Accept when** duplicate submits, two operators, a worker claim, a newer save, a changed binding and a crash between stores never produce two effects. Unresolved outcomes preserve evidence and do not replay.

- [ ] **FA-08 · Deliver ordinary resume end to end** — Requires FA-04 and FA-07.
  - Expose preview, apply and outcome routes. Increment only authorised sync work and preserve pending creation, publication, metadata and file evidence.
  - **Accept when** a reviewed resume increments work once, missing policy is refused at preview and apply, and no remote mutation runs in the HTTP handler.

- [ ] **FA-09 · Implement the shared review flow** — Requires FA-05 and FA-08.
  - Add reason input, before and after review, Edit, Cancel, Apply, stale handling and outcome refresh. Block writes on a dirty form. Restore focus and prevent duplicate submissions.
  - **Accept when** edits require a new preview, cancellation leaves no correction, a dropped response is resolved without resubmission and the UI distinguishes queued work from publication.

## Phase 3 · Recover interrupted operations

- [ ] **FA-10 · Confirm publication returns** — Requires FA-09.
  - Show request generation, submission time and previous version. Require permanent-return evidence for ambiguous attempts. Bind the decision to the reviewed submission on the server.
  - **Accept when** delayed visibility, lock changes and replaced attempts block reset. A verified reset clears just that request and a subsequent resume is a separate decision.

- [ ] **FA-11 · Confirm metadata settlement** — Requires FA-09.
  - Add a distinct settlement flow with stopped-worker and provider confirmation. Resolve the exact attempt internally.
  - **Accept when** a matching remote read or ordinary resume cannot clear a pending PUT, an old review fails after handover and a valid confirmation queues one fresh comparison.

- [ ] **FA-12 · Link and change article bindings** — Requires FA-09.
  - Provide article and owner account inputs, owner verification, current versus proposed binding and a relink warning. Validate legacy and authoritative uniqueness.
  - **Accept when** cross-account, duplicate, unresolved create, pending publication, pending metadata and active receipt cases are refused as applicable. A valid binding schedules observation without ownership transfer.

- [ ] **FA-13 · Repair managed uploads** — Requires FA-09.
  - Display safe receipt choices, verified descriptors and the stopped-uploader confirmation. Support binding completed files and resuming an interrupted upload.
  - **Accept when** wrong article, changed receipt, wrong size or MD5, pending delete, active uploader and missing policy are covered. A valid resume preserves the file ID and completed parts.

## Phase 4 · Operational dashboard

- [ ] **FA-14 · Build the authorised queue query** — Requires FA-04. Can proceed alongside phase 2.
  - Define grouping, stable cursors, exact ID lookup, title search, authorised counts and status precedence. Batch record access. Measure query plans and add required indexes.
  - **Accept when** pages remain bounded, pending work appears once, no hidden record affects visible totals or suggestions, and queue refresh performs zero Figshare calls.

- [ ] **FA-15 · Register the admin page and navigation** — Requires FA-03.
  - Add the Angular host, EJS shell, route, access policy, assets, translated navigation and existing-brand configuration instructions.
  - **Accept when** built assets load under a non-root portal path, direct access enforces the same permissions as navigation and disabling the feature removes both access paths.

- [ ] **FA-16 · Deliver the dashboard and record handoff** — Requires FA-09, FA-14 and FA-15.
  - Implement filters, counts, paging, empty/error states, OID lookup and shared record controls. Preserve list state across navigation. Integrate FA-10 through FA-13 as available.
  - **Accept when** an operator can locate a repair, open its record, apply a reviewed correction and return to the same filtered page with refreshed status.

## Phase 5 · Legacy migration

- [ ] **FA-17 · Build a scoped migration report** — Requires FA-12 and FA-14.
  - Split global duplicate detection from editable target selection. Persist paged findings with a report revision, actor, expected row evidence and expiry. Define supported storage capabilities.
  - **Accept when** more than 100 records, hidden cross-brand duplicates, already bound articles, missing IDs and unavailable reads are classified without writes to sync state or information leakage.

- [ ] **FA-18 · Implement resumable maintenance execution** — Requires FA-07 and FA-17.
  - Register a job that can run while normal workers are paused. Enforce brand exclusivity, exact report approval, fresh authorisation and per-row ownership. Persist link and quarantine results, stop requests and retry evidence.
  - **Accept when** restart after a partial commit, concurrent apply, changed rows, revoked access and an active lease cannot duplicate work or silently overwrite state. No provider mutation occurs.

- [ ] **FA-19 · Add migration review and progress controls** — Requires FA-16 and FA-18.
  - Add scan, paged findings, quarantine warning, pause acknowledgement, reason, apply, progress, stop and partial-result views. Gate separately from ordinary administration.
  - **Accept when** a stale report cannot be applied, leaving the page does not lose the job, and reopening shows committed, skipped, failed and remaining work accurately.

## Verification and release

- [ ] **FA-20 · Verify the integrated contracts and races** — Requires FA-10 through FA-13 and FA-16. Repeat for FA-19 before enabling migration.
  - Run the [verification commands](implementation-plan.md#verification-strategy). Add lifted portal tests, CLI parity checks, permission and redaction tests, race and lost-response fixtures, and a bounded preview protocol check where needed.
  - **Accept when** results identify actual executed suites, skips, environment and evidence for each action. No real credentials appear in fixtures or reports.

- [ ] **FA-21 · Complete accessibility and operator acceptance** — Requires FA-20 for each release slice.
  - Test keyboard-only navigation, focus return, screen readers, 360 px layout, long labels, dirty forms, stale tabs and expired sessions. Rehearse a delayed publish, interrupted upload and denied correction with a repository administrator.
  - **Accept when** operators can distinguish a safe retry from a required provider decision, and can explain what changes before committing.

- [ ] **FA-22 · Stage, document and release** — Requires FA-21 for the relevant slice.
  - Update the [runbook](../../wiki/Figshare-Queued-Synchronisation.md), API reference and support guidance. Record approved access, retention, pilot brand, staging evidence, monitoring and rollback ownership.
  - **Accept when** a pilot demonstrates controlled enablement and rollback without losing outstanding evidence. Enable migration only after a separate paused-worker rehearsal and review of its results.
