# Figshare administration pilot and release checklist · FA-22

**Pending human sign-off. No institutional staging run, pilot or rollback has been recorded here.** Leave FA-22 open until authorised operators demonstrate the rehearsal below and approve the evidence. Use a restricted change record for identities, references and provider evidence. Put only approved links or redacted summaries here.

Read the [runbook](../../wiki/Figshare-Queued-Synchronisation.md), [API guide](../../wiki/Figshare-Administration-API.md) and [baseline](baseline.md). [FA-20 verification](verification.md) covers local tests with synthetic provider data. Record the outstanding human checks from [FA-21 acceptance](acceptance.md) separately.

## Decisions required before enablement

All entries are pending. Fill in the decision or evidence reference, approver and date with timezone.

| Decision | Approved value or restricted evidence reference | Approver and date |
| --- | --- | --- |
| Approved access, including current brand Admin grants, record rights, CLI operators and authority to attest provider or curator decisions | _____ | _____ |
| Retention period and access for reasons, confirmations, outcomes, backups, logs and private support cases, including disposal procedure | _____ | _____ |
| Pilot brand, portal, staging provider environment, authorised account scope and change window | _____ | _____ |
| Monitoring owner, cover, thresholds, alert destination and escalation path | _____ | _____ |
| Rollback owner, authority to stop consumers and procedure for resuming | _____ | _____ |
| FA-21 human acceptance and open issues | _____ | _____ |

The implementation allows ten minutes to claim a review and 24 hours to recover an applying claim or consult a finished outcome, measured from claim or completion respectively. Unused reviews can disappear at expiry. Up to 50 corrections per sync row retain restricted history without a time limit. Verify that these limits and the institution’s evidence handling meet the approved policy before enabling access.

## Rehearsal

Use private staging records and an institution-approved Figshare environment. Isolate the pilot from production publication and unrelated publishers. Record the operator, timestamp, expected result, actual result and evidence reference for each step. Stop on unexpected access, duplicate bindings, unexplained publication, repeated corrections or missing evidence.

### Prepare

- [ ] Record the actual portal, compiled core worker and CLI, Mongo storage and customer hook, dashboard and form assets, MongoDB, stored brand AppConfig and sidebar revisions. Verify compatible shims, indexes and read access to older rows. Drain older consumers and outstanding calls.
- [ ] Identify the core and record databases, including split storage. Verify a protected backup and recovery procedure for both, audit history, configuration and local bytes. Capture baseline counts and restricted examples of pending intents, bindings, attempts, leases, receipts, work counters and corrections. Confirm monitoring and alert delivery with the named owners.
- [ ] Keep `figsharePublishing.administrationEnabled` false everywhere. Verify no controls, no dashboard navigation and ordinary 404 responses for the page and six routes. Record the initial publishing and processing settings separately. Verify the CLI can privately inspect a test record.
- [ ] If needed, plan [CLI migration](../../wiki/Figshare-Queued-Synchronisation.md#legacy-migration) separately. The scan cannot be limited to the pilot brand. It skips disabled publishers and can count equivalent API URLs separately. Before `migrate --apply`, document independent reconciliation of legacy article references and sync bindings across all equivalent namespaces, including disabled publishers.

### Enable and verify one brand

- [ ] Enable administration only for the approved brand. Saving updates only one process’s cache. Check startup overrides, drain and restart each portal process to reload AppConfig. Verify the effective flag on every node, any saved sidebar and a second disabled brand. One flag exposes the whole web feature. Enforce the inspection-first sequence through operator coordination. If access must be technically restricted to fewer operators than the eligible Admins, keep the flag off until that is resolved.
- [ ] Inspect from the dashboard and saved record. Verify exact OID lookup before first sync, visible ready intents, restricted history, queue filters, partial and empty pages and return to the queue. Confirm inspection does not contact Figshare. Check hidden fields, dirty forms, print and PDF behaviour.
- [ ] Check anonymous, non-Admin, wrong-brand, view-only and revoked sessions. Verify missing CSRF refusals on each POST and no foreign record disclosure. Confirm a changed record, expired review and active lease prevent a correction.
- [ ] Follow the [maintenance pause](../../wiki/Figshare-Queued-Synchronisation.md#maintenance-and-review). Review and apply Resume first. Drop the Apply reply in a controlled staging test. Check Outcome with the original ID and verify exactly one correction and one work increment. Demonstrate that an ambiguous result is investigated without resubmission.
- [ ] Compare a direct role refusal on Apply with lost access during recovery after a possible commit. Verify the second case reports an unknown outcome. Restore access, choose **Refresh status** in the original tab and check the original result without another Apply.
- [ ] With independent cases, verify original API, owner and token account visibility, hidden and unique drafts, exclusive links and changed bindings. Check delayed publication, actual version and curation semantics, permanent return and late metadata replies. Require a real decision for the exact attempt before attesting settlement. Record unresolved cases and keep them blocked.
- [ ] Verify hosted file IDs, sizes, provider statuses and supplied versus computed MD5. Demonstrate stopped-uploader confirmation, interrupted resume, completed binding and pending-delete refusal. Restore compatible processing only when safe. Verify subsequent worker checks, publication or waiting state and retained bytes against the approved expectations.

### Roll back and account for outstanding work

- [ ] While still enabled, capture restricted examples of an unused preview, an in-flight or ambiguous Apply, a finished outcome and its sync correction. Record the active lease and pending provider evidence. Plan observations inside the relevant expiry windows. Stop new submissions and perform the [administration rollback](../../wiki/Figshare-Queued-Synchronisation.md#evidence-and-administration-rollback).
- [ ] Isolate the affected routes on all nodes, clear the administration flag and drain in-flight requests. Record when the last node stopped admitting requests and the last preview finished. Restart every portal process to reload AppConfig. Verify each instance hides navigation and controls on fresh loads and returns 404 for the page and every API route including Outcome.
- [ ] Use private CLI `inspect` to reconcile late results. An Apply may fail reauthorisation or commit after its final check. Demonstrate the independent worker pause across all processes, drain active operations and let owned leases release or expire. Do not delete, reclaim or replay outstanding work.
- [ ] Compare records and `figshareadminpreview` with core `figsharesync` and the baseline. Account for every claim, preview, outcome, correction, lease, attempt, receipt and counter change, including ordinary TTL expiry and lease release. Prove no unintended publication, duplicate work or unexplained evidence loss. Attach before and after evidence.
- [ ] Rehearse revocation. Disabling alone leaves unused previews valid if evidence and access still match on reopening. Wait at least ten minutes after all nodes stop admitting requests and previews finish draining. Record the interval and verify the old review has expired or aged out. This cannot establish the outcome of an in-flight Apply.
- [ ] Under approved temporary re-enablement, reload all processes and check Outcome as the original operator with the original brand, record and preview ID. Compare late results with `inspect` and correction history. Confirm the same committed reference and effect without another Apply. Reconcile unknown results privately and escalate outstanding decisions. Disable again, drain and restart all instances, verify the intended final settings and record who authorised any restart.

## Evidence and release decision

| Required record | Evidence or decision | Owner and date |
| --- | --- | --- |
| Private staging results, versions and provider confirmations | _____ | _____ |
| Pilot enablement, access checks, actions and observed monitoring alerts | _____ | _____ |
| Rollback rehearsal, evidence comparison and final configuration | _____ | _____ |
| Exceptions, unresolved operations, assigned follow-up and retest | _____ | _____ |
| Release decision and authorised rollout scope | _____ | _____ |

**Release remains pending** until the pilot and rollback owners account for all outstanding evidence and the release authority signs off.
