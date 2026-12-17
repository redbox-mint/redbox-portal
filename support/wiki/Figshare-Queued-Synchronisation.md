# Queued Figshare synchronisation

Eligible record saves now commit a protected `figshareSyncIntent` with the record. The save performs local validation; it does not create, update, upload or publish remotely. A Mongo dispatcher imports ready intents into `FigshareSync`, acknowledges only the imported generation, and sends ordinary `Figshare-SyncRecord` jobs containing only OID and brand ID. Missing or duplicate deliveries are recoverable from durable state.

```mermaid
flowchart LR
  Save[Validate and save] --> Intent[Atomic source intent]
  Intent --> Ready[Attachments and synchronous hooks complete]
  Ready --> Dispatch[Mongo dispatcher]
  Ready --> Wake[Post-save wake-up]
  Wake --> Worker[Worker acquires record lease]
  Dispatch --> Worker
  Worker --> Remote[Reconcile and synchronise Figshare]
  Remote --> Observe[Observe publication and access]
  Observe --> Project[Guarded links and workflow projection]
```

## Enablement and source hooks

For new source intents and worker processing, both `figsharePublishing.enabled` and `figsharePublishing.processing.enabled` must be true. Processing defaults to false to support controlled migration. Update existing brand AppConfig as well as hook defaults: stored AppConfig overrides package defaults.

Configure `validateFigshareRecord` as the pre-save hook and `wakeFigshareRecord` as the post-save hook. Use `requestFigshareCleanup` where only local reference cleanup is authorised. Keep the same business trigger conditions as the previous deployment. Old `createUpdateFigshareArticle`, `uploadFilesToFigshareArticle`, and `deleteFilesFromRedboxTrigger` names are compatibility aliases; they no longer mutate Figshare inline. Old job adapters discard record snapshots and wake existing durable obligations.

A hook with a requester-dependent `triggerCondition` needs a separate, user-independent `executionCondition`. For example:

```javascript
{
  function: 'sails.services.figshareservice.validateFigshareRecord',
  options: {
    policyId: 'publication-sync',
    triggerCondition: '<%= user.username !== "migration" && record.workflow.stage === "queued" %>',
    executionCondition: '<%= record.workflow.stage === "queued" %>'
  }
}
```

Without an explicit `policyId`, a hook's default ID is its event, phase and function name (for example `onUpdate.pre.validateFigshareRecord`), so rearranging other hooks keeps queued work eligible. Assign explicit `policyId` values when the same Figshare hook function appears more than once in a phase; a warning is logged until you do. Source authorisation is recorded at save time; workers resolve that policy against the current hook configuration and current record. The service identity is not used to reauthorise the original requester. Explicit maintenance writes preserve pending intent without originating new requests.

## Enable the administration page

Sign in as an Admin for the brand. Under **Admin → Integrations → Figshare publishing**, select **Enable Figshare administration for this brand** (`figsharePublishing.administrationEnabled`) and save. This setting defaults to false and does not start or pause the worker.

**Reload every process after changing the flag.** Saving persists the setting and updates only the process handling the save. Other processes retain their cached settings. Check any hook’s `branded-config/<brand>/override/` files for startup overrides, then drain and restart every portal process on every node. Startup reloads brand AppConfig. Verify each instance directly before returning it to service. Follow the same procedure for processing changes, including any separate worker processes. Keep consumers stopped during a maintenance pause.

Brands using the default sidebar now see **Integrations → Figshare synchronisation**. If the brand has saved its own sidebar, open **Admin → Site & content → Admin sidebar** and add the following item to the **Integrations** section. Keep the existing items and save. The portal adds the deployment, brand and portal path to the URL.

```json
{
  "id": "figshare-sync",
  "labelKey": "admin-nav-figshare-sync",
  "href": "/admin/integrations/figshare/sync",
  "requiredRoles": ["Admin"]
}
```

The flag opens the dashboard, record controls and all six [administration API routes](Figshare-Administration-API.md) together. There is no separate read-only role or per-action switch. Review **all** Admin grants for the brand before enabling it. Use an active account signed in to that brand. Queue rows, inspection, corrections and outcome checks also require current view **and** edit rights on the same-brand record. Access to technical audit details alone is insufficient.

For live checks, keep publishing enabled and verify the original API, token account and owner configuration. Missing or invalid settings can leave local inspection available with corrections blocked. Keep the CLI available for private evidence, recovery during a web outage and the [one-off migration](#operator-commands).

## Find and inspect a record

- **Dashboard.** Open **Integrations → Figshare synchronisation**. Start with **Needs repair** for failed, repair-required and configuration-error records. Filter by status, operation, publication or error category. Search by title fragment, exact article ID or exact OID. Clear filters and enter the OID to inspect a record before its first sync. Choose **Open** and return to the queue to continue triage.
- **Record.** On a saved record with a visible **Integration Status** field that includes Figshare, choose **Figshare administration → Show controls**. Check the record type’s `integrationStatus.roles` restrictions. An action-specific `integrationStatus.action` excludes the panel. It appears once, outside print and PDF views. With unsaved edits, inspect the saved state and decide whether to save or discard those edits before reviewing a correction. A save can itself request work. Refresh afterwards.
- **Read the evidence.** Compare the OID, article, pending save, lease, blocking reason and next check. **Refresh status** rereads local state. The last observation time tells you when the worker or a binding check saw the article. A panel refresh does not establish its current remote state. Compare the worker observation with **Operation history** for recent operator decisions.

Queue pages are in OID order and can include ready saves awaiting import. A partial page has no exact total. Choose **Next** when available, even on an empty page. Partial results reveal nothing about a specific hidden record. In particular, separate record and sync databases can require several bounded scans. An empty search is insufficient evidence that no article exists.

## Choose a safe action

Use the panel for routine single-record work. The [CLI equivalents](#operator-commands) expose private evidence and require the same operational precautions. Neither interface sends a Figshare mutation. **A worker can subsequently publish under the current policy.**

| Panel action | When to use it and what changes | CLI |
| --- | --- | --- |
| Refresh status | Inspect locally as often as needed. No work is queued. | `inspect` |
| Reconcile draft | Check an unresolved creation against the original account and owner. Only a unique verified match supports Resume. For zero, multiple or unavailable matches, retain the attempt and [escalate](#repair-a-draft-or-a-repeated-link). | `reconcile` |
| Resume sync | After fixing a failure, finding a unique draft or seeing a newer publication, request one fresh check under a stored sync policy. Unresolved attempts and receipts survive. The worker may return to repair. Without a policy, review the source hooks and make an eligible save once processing resumes. | `resume` |
| Confirm curator return | Clear only the reviewed publication request after a definitive worker rejection or confirmation from the curator or provider that this exact submission can never publish. A private read or elapsed time is insufficient. Wait out curation. A newer version blocks reset. Clearing the request adds no sync. Existing work stays queued and may publish under the current policy. Review the record before restarting processing, then refresh status. If nothing is queued, consider a separate Resume or corrected save. | `reset-publish` |
| Confirm metadata settlement | Stop the old worker and obtain provider confirmation that the exact pending PUT can no longer change the article. A matching read is insufficient. Both acknowledgements and a sync policy are required. Clears that attempt and queues a fresh comparison. | `resume --settled-metadata` |
| Link article | Bind an unbound record to an accessible, exclusive article. Supply the owner account ID for owner-based reads. This schedules observation if needed. | `link` |
| Change binding | Compare the current and different replacement IDs, verify the new owner and acknowledge the change. A new binding is blocked by unresolved creation, pending metadata, unobserved publication or any non-removed receipt. Ownership stays with Figshare. Only observation is requested. | `relink` |
| Bind existing file | For an interrupted hosted receipt, verify a completed file (`available` or `completed`), size and computed MD5. Marks it available, clears resume approval and queues sync. | `bind-file` |
| Resume upload | Stop the previous uploader first. Confirm that the incomplete file (`created`), size and supplied MD5 match. Approve that ID only and queue sync. The worker skips completed parts. | `resume-upload` |

For either file action the portal requires a stored sync policy and a hosted receipt in `initialising` or `uploading` with a known, unique file ID on the bound article. Preserve local bytes. If an ID is missing or disputed, or deletion can still land, stop and reconcile with support. A matching filename or checksum alone cannot establish ownership.

### Maintenance and review

1. Before a repair, coordinate a pause with the deployment operator. Quiesce affected record saves and independent legacy writers. Stop consumers across processes and drain jobs, leases, uploads and HTTP calls. Set `figsharePublishing.processing.enabled` to false for the affected brand and [reload all processes](#enable-the-administration-page). Saves during this pause do not create new Figshare intents. Account for any such changes before resuming. Lease expiry alone cannot settle an earlier call.
2. Refresh after the pause. Verify the evidence and enter a restricted reason or case reference (1–400 trimmed characters, no control characters). Keep correspondence, credentials, provisional titles and signed URLs out of this field. Only attest facts established for the exact request. Leave uncertain cases in repair.
3. Choose **Preview correction**. Check the actor, target, before and after values, warnings, queued work and next step. The ten-minute review holds no lease. Editing the details requires another preview. Choose **Apply correction** once and keep the tab open. Apply rechecks access, evidence and configuration under a record lease.
4. For an explicit stale, expired or busy refusal, wait for active work to finish, refresh and review afresh. For a missing reply, follow the recovery procedure below. After a confirmed correction, verify its effect and history. Restore processing and consumers only when safe. Follow the worker to the next observation or repair.

### Recover a lost Apply reply

Keep the tab open. The panel attempts **Outcome** lookup after an ambiguous failure. Use **Check outcome** when offered. The original operator must use the same brand, record and preview ID. The panel keeps pending references in memory and a full page reload loses them.

- After a refused Apply, use **Refresh status** before previewing again. For a retry of the same action, the panel keeps editable entries only when the target is unchanged. Confirm the checks again. If the refusal calls for another action, follow the instructions in the alert.
- If an approved upload is still queued, wait for the worker and refresh before deciding on another repair.
- **Correction refused** on a direct Apply role check means that request made no correction. Ask a brand Administrator to check access before a fresh review.
- **Applied** means a local correction was recorded. Check its reference and effect in history. Do not submit again.
- **Pending** can mean an unclaimed review or work in progress. Wait and check the same outcome again.
- **Rejected** or **expired** means this review cannot be applied. Address the refusal, refresh and preview again if still required.
- **Outcome unknown. Do not resubmit. Keep this tab open.** This can mean the write committed but recovery failed. A denial during Outcome lookup also leaves the original effect unknown. If access was lost, ask a brand Administrator to restore it. Use **Refresh status** in the same tab to check the original outcome again.

If the result stays unknown or the tab lost its reference, contact support. Preserve any displayed reference privately. Compare history and CLI inspection with the stored correction, lease, work counters and provider evidence. An absent outcome cannot prove failure. Never issue a replacement command while the original effect is unknown.

## Processing settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `processing.enabled` | false | Cutover/pause switch |
| `coalesceMs` | 5000 | Delay for the post-save acceleration job |
| `leaseMs` / `heartbeatMs` | 120000 / 20000 | Lease duration and full-phase renewal; lease must cover at least three heartbeats |
| `maxAttempts` / `retryBaseMs` | 5 / 60000 | Bounded exponential retry for real failures |
| `observationMs` | 120000 | Quiet readiness/publication polling |
| `cleanupMs` | 300000 | Initial cleanup deadline |
| `serviceUsername` / `serviceUserType` | empty | Per-brand local service identity with edit access; falls back to the configured workflow-transition identity |

When a millisecond observation/cleanup setting is absent, the existing `queue.publishAfterUploadDelay` / `uploadedFilesCleanupDelay` supplies it. Relative numeric millisecond, second, minute, hour, day and week strings are supported. Convert other legacy phrases to explicit millisecond settings before enabling processing.

The dispatcher recurs every 30 seconds on Mongo even when ordinary workers use SQS. Delays live in state, so they are not limited by SQS's delivery-delay ceiling. A short dispatch cooldown controls duplicate deliveries without consuming the obligation. Agenda history archival excludes active, unfinished and recurring jobs and rechecks that condition when deleting.

## Identity and impersonation

`impersonation.enabled` controls optional impersonation. Configure the CI identifier/email paths and the operation map (`create`, `recovery`, `read`, `metadata`, `assets`, `embargo`, `publish`) to `owner` or `token`. Owner lookup uses institutional ID first; exact email fallback is allowed only when that identifier is absent and `allowEmailFallback` is true. Ambiguous, conflicting or unmatched supplied identifiers fail closed. Figshare account `id` is used for impersonation; author `user_id` remains an author identity.

Creation first persists a unique provisional-title token and original API/account/owner context. It POSTs a minimal draft, verifies its identity, and saves the ID before replacing the provisional title with the customer's actual metadata. Recovery pages through the original owner's account and accepts only one exact verified token match. A hidden article created despite HTTP 400 retains the failed outcome and recovered identity. A corrected save updates that article. Missing visibility, a 404, or lease expiry never authorises a second create.

Bindings are exclusive by API namespace and article ID, independent of owner. CI changes do not transfer an article. Changing the API environment or token account requires reconciliation. JSON mutations carry impersonation in the body; GET/DELETE use query parameters. Account discovery uses the token identity. Binary uploader traffic receives neither API credentials nor impersonation parameters.

### Upgrading the exclusive binding index

Pause publication, worker and CLI activity across all brands and drain old processes before deploying the new writers. Keep independent writers of legacy article fields paused during migration and repairs. A legacy reference inserted after the last lookup is outside the atomic update of the sync row.

Startup only checks readiness. It cannot create indexes or backfill bindings. Back up both databases and stop all writers, including workers, portal instances and migration jobs. Use the deployment configuration and credentials for [offline index preparation](Persistence-Index-Preparation.md).

1. Run `npm run persistence:indexes -- --inspect`. In split deployments check the sync indexes in the core database and the scoped record and preview TTL indexes in the records database. Resolve duplicate identities and incompatible index definitions with the data owner before proceeding.
2. With writers still stopped, run `npm run persistence:indexes -- --ensure`. This creates missing indexes, including the unique partial index on `namespaceKey` and `articleKey` in `figsharesync`, and backfills existing bindings while preserving the original API URL and article fields.
3. Review binding conflicts and repeat inspection. An interrupted backfill can report `oid_1_namespaceKey_1` as missing even when the index exists. Rerun maintenance under the same pause. Restart with processing disabled only after inspection reports ready, then complete the legacy migration dry-run before enabling workers.

Equivalent URL spellings such as different host case, default ports and trailing slashes share one key. New worker, CLI and portal writes maintain it.

Enter an article ID as decimal digits from 1 through 9007199254740991 without leading zeros. Existing numeric IDs must be safe integers stored as Int32, Int64 or Double. The worker preserves their BSON types. Decimal128, fractional, unsafe and malformed IDs require repair. A padded value such as `055` reserves `55` while the row remains blocked. A conflicting historical `55` also remains blocked. If the identity cannot be determined, new bindings in that API can be refused until the evidence is reconciled.

If the log reports **Figshare binding conflict**, inspect all `figsharesync` rows with `bindingConflict: true` under the maintenance pause. Both sides of an existing collision are blocked, and the index reserves the disputed key. Verify the intended record, API, account, owner and article against the provider and check legacy references across brands. Resolve inconsistent or ambiguous stored IDs with the data owner. Keep unresolved rows blocked. After an approved repair, clear the affected rows’ derived keys and conflict markers together under the pause and rerun `--ensure` followed by `--inspect`. Verify the bindings and logs before resuming processing. The upgrade does not select a winner or change either article.

## Worker, files and publication

Every mutation checks lease ownership, current source generation, current configuration, current policy eligibility and the remote curation lock. Heartbeats run through slow HTTP calls and multipart parts. Losing ownership aborts transport where possible and prevents further checkpoints or mutations. Since a remote call can finish despite cancellation, the successor reconciles persisted operation evidence.

The worker records a metadata attempt before sending a PUT. A successor stops for repair if the previous PUT could still land. Even a matching read does not prove that transport has settled. The actual customised metadata payload is hashed, including customer overrides. Relevant remote fields are compared before sending updates; unmanaged custom fields are retained. Curation locks freeze metadata, files, embargo and publication together. Both automatic publish modes wait for confirmed upload completion; `manual` never submits publication.

Managed files have durable staged-content SHA256/MD5, size and ownership receipts. Receipts also record the datastream fingerprint (storage ETag, size and modification time), so later syncs skip staging and hashing an unchanged attachment; datastream services without fingerprints re-hash each time. Changed bytes under the same filename create a replacement; deliberate deselection deletes only receipt-owned remote files. A reselected file or link targeted by a pending delete cannot be reused while the old ID is visible. Inspect the receipt, wait for deletion to finish and resume. Once the old ID disappears the worker can create a replacement from the retained bytes or link. If the delete never completed, reconcile with provider support before binding a verified replacement under a different ID. Foreign files and uncertain upload initialisations are retained. A worker that still holds its lease may resume its own failed upload on retry. Uploads interrupted by a stopped process or lost lease are reported as needing repair, and need an explicit verified operator decision before resumption; age is not deletion authority.

Cleanup requires observed publication, no embargo on either read, a public hosted file matching the article ID, receipt file ID, size and computed MD5, an HTTP(S) download URL and matching current local SHA-256. Missing checksums defer cleanup. The worker checks the public descriptor and does not download the file. It conditionally replaces attachment references with URLs and keeps receipt references so the next sync retains the hosted files. If a form drops the receipt key, the worker tries to recover a unique hosted receipt by local ID or download URL before applying selection rules. Conflicting projected identities require repair. **Local attachment bytes are retained. Cleanup does not reclaim storage.**

Publication submission, acceptance and confirmed publication are separate. For an outstanding submission, the worker looks for a public article with a publication date and a safe integer version above the recorded previous version. If another publisher may have advanced the version, verify the event with the curator before resuming. A newer eligible save waits while an accepted request remains unconfirmed. A submitted or uncertain request needs repair if no newer publication is visible. The worker preserves the draft until it sees a newer published version, receives a definitive rejection followed by a corrected save, or an administrator confirms a permanent return. An unlocked private read alone cannot establish a return. Review/manual-publication/upload waits do not consume failure budgets or open audits on every poll. A logical sync has one audit context; terminal failures and confirmed publication have bounded events. The access-checked Integration Status endpoint overlays current queued/waiting/retrying state, including an unimported ready intent. Researchers can see pending Figshare status after reload, with publication and embargo details.

A successful account read returning a private article is an expected readiness wait, including while university staff process it manually. The legacy workflow-transition job delegates to the durable dispatcher; it does not write a failed audit for each unmet public-state check. Repeated checks leave the record queued and retain local attachment bytes. A recovered polling error is cleared when readiness is checked successfully, resetting that retry episode; a terminal failure of unfinished source synchronisation remains visible. Historical audits are retained, and neither a readiness check nor a waiting status approves or publishes an article.

Workflow transitions require confirmed publication, no unresolved upload or newer pending sync, current eligibility and current service permissions. Background snapshot writes carry an expected record version through every synchronous persistence step; attachment-changing background transitions are rejected before datastream effects. See [concurrent record modifications](Concurrent-Record-Modifications.md) for how the configured policy handles stale ordinary saves.

## Operator commands

Run from the deployed portal using its normal environment, config and dependencies:

```sh
node support/figshare/admin.js inspect --username ADMIN --oid OID
node support/figshare/admin.js reconcile --username ADMIN --oid OID
node support/figshare/admin.js migrate --username ADMIN [--owner-id ACCOUNT_ID]
node support/figshare/admin.js link --username ADMIN --oid OID --article-id ID [--owner-id ACCOUNT_ID]
node support/figshare/admin.js relink --username ADMIN --oid OID --article-id ID [--owner-id ACCOUNT_ID]
node support/figshare/admin.js bind-file --username ADMIN --oid OID --receipt KEY --file-id ID
node support/figshare/admin.js resume-upload --username ADMIN --oid OID --receipt KEY --file-id ID
node support/figshare/admin.js resume --username ADMIN --oid OID
node support/figshare/admin.js reset-publish --username ADMIN --oid OID [--confirmed-return SUBMITTED_AT]
node support/figshare/admin.js resume --username ADMIN --oid OID --settled-metadata ATTEMPT
```

Commands are dry-run by default. Add `--apply` to a reviewed correction. Run a fresh dry-run after any change. The CLI does not consume a portal preview or offer Outcome lookup. `inspect` and `reconcile` remain read-only. Use your own active administrator username. Single-record commands require the record brand’s Admin role and view and edit access. The CLI loads the normal application with queue startup disabled in that process. Pause workers across all deployed processes before migration or repair. An active lease blocks a correction. No command publishes or transfers ownership.

- `link` verifies accessible identity and exclusive binding. With owner-based reads, supply `--owner-id` for an unbound article or a different relink target. Use the Figshare owner account ID. The author user ID identifies an author separately. The command reads as that owner and checks the returned article owner before saving the binding. The CLI can re-verify the same article using the existing binding’s owner. Changing the current CI never changes that owner. A supplied owner conflicting with a verified binding is rejected. `relink` is the explicit alternative to change the article. Check the same blockers as for **Change binding** above.
- `resume` requests another sync under an existing authorised source policy. It clears the current error and preserves outstanding attempts and receipts.
- For an uncertain publication, use ordinary `resume` once the newer published version is visible. Only after the curator or provider confirms the exact request was permanently rejected or returned and cannot still publish, use `reset-publish --confirmed-return SUBMITTED_AT` with `state.publish.submittedAt` from `inspect`. A newer version or curation lock blocks reset. A recorded definitive rejection needs no confirmation flag. Reset sends no POST. Review any queued work before restarting processing because it may publish under the current policy. If nothing is queued, use a corrected save or resume when ready.
- For an outstanding metadata PUT, stop the old worker and confirm with the provider that the specific request can no longer change the article. Use `resume --settled-metadata ATTEMPT` with `state.pendingMetadata.attempt` from `inspect`. This clears that attempt and queues a fresh comparison. A plain resume preserves the evidence.
- Both flags are operator attestations. The tool checks identity and records the actor and attempt. It cannot verify the provider's decision. Keep the evidence with the support case. If settlement is unknown, leave the record in repair. Never infer settlement from elapsed time.
- `bind-file --receipt KEY --file-id ID` verifies a completed file's size and computed MD5 against the persisted receipt.
- `resume-upload --receipt KEY --file-id ID` checks size and supplied MD5 for an interrupted upload. Stop the previous uploader first. A completed descriptor uses computed MD5 and is marked available. The CLI can accept a missing or replacement receipt file ID and has fewer receipt and owner checks than the panel. Independently establish the article, owner, receipt, file identity and policy before either CLI file command. Never use it to bypass an unresolved panel refusal.

### Legacy migration

**Migration is CLI-only and scans across brands.** Neither `--oid` nor `--article-id` restricts it. A supplied `--owner-id` applies to every legacy article verification. Obtain approval covering the entire scan and pause all affected writers. Quarantine can affect records outside the operator’s edit grants.

**A clean dry-run cannot prove exclusivity.** Both migration passes skip brands with `figsharePublishing.enabled` off. The duplicate count groups legacy IDs by configured API URL after removing trailing slashes. Equivalent URLs with different host case or explicit default ports can fall into separate groups. Migration relies on that count and skips the broader legacy lookup used by single-record links.

Before `migrate --apply`, inventory legacy references at each brand’s configured `record.articleIdPath`, including disabled publishers. Reconcile them with existing sync bindings across all equivalent API namespaces. Check numeric, string and zero-padded forms of each ID together. If coverage, ownership or uniqueness is uncertain, keep migration paused and resolve it with the data owner. Repeat the dry-run after any change and review every result, including per-record failures.

Migration verifies accessible article identity and imports observed publication. It schedules observation without inferring file ownership from filenames or publishing legacy records. Records without an authorised source policy need an eligible save before sync or automatic workflow transition. On apply, quarantine for an uncertain legacy create or duplicate binding marks the row for repair and clears work due times without appending a correction. Preserve the migration report for reconciliation.

## Repair a draft or a repeated link

Pause processing for the affected brand, drain in-flight calls and preserve the intent, sync row, original API/account configuration, receipts and audit history. Use the commands above with the operator's own administrator username. Keep inspection output private. It may include the recovery token and account information.

1. Run `inspect` and `reconcile`. Both are read-only even with `--apply`. An old message suggesting `abandon-create` is obsolete. The command refuses to discard an attempt, including one created before this upgrade. A timeout, cancellation, HTTP error, empty account listing or 404 can all precede a visible draft.
2. For a single verified provisional title, check the original API, account and owner. Review `resume` without `--apply`, then repeat with `--apply` and restart processing for this brand. The worker checks the match again before binding. A corrected eligible save also reuses that draft. A resume can lead to publication under the current policy. A known pre-send refusal leaves no submitted attempt and needs only an eligible save or resume.
3. For no match, several matches, failed reads or an identity mismatch, keep the evidence. Restore the original access or ask the institutional repository administrator to trace the request with [Figshare Support](https://support.figshare.com/support/home). Supply the record reference, timestamps and private request evidence through an approved channel. Ask whether any request can still complete and which article it created. Repeat reconciliation after access or visibility changes. Avoid manual creation, relinking, deletion and direct database edits. Resume unrelated work once the affected record is in repair and further automatic actions are understood.
4. If no draft appears, keep the record in repair with an assigned support case. Authoritative confirmation of permanent failure needs a separate reviewed, audited correction tied to this attempt. This release has no override. If evidence was already cleared by an older worker, stop processing and compare the preserved history with institutional records before resuming.
5. For the former repeated-URL repair, verify the bound article and receipt file ID against the remote link. If they agree, dry-run and apply `resume` with the patched worker. Keep the original rows. Each eligible exact URL is processed once, including on a later save. Query strings and trailing slashes remain distinct. If the file or ID is missing, seek support. Never erase a receipt to force a POST. An unowned legacy link survives deselection.

## Monitoring and support

Assign a monitoring owner before enablement. Use restricted portal logs, the queue, correction history and the deployment’s monitoring tools. Arrange aggregate reporting for previews, applies, conflicts and unresolved results by action. HTTP status alone misses pending and unresolved results returned with 200. Do not record request or response bodies to collect metrics.

- Track age of pending source intents, overdue work, repeated repairs, retry episodes, active lease conflicts, provider rate limits and prolonged waits. Compare expected curation and manual-publication waits with the last observation and next scheduled check. Partial dashboard counts cannot measure the whole backlog.
- Watch for `Figshare intent import failed`, `Figshare delivery failed`, repeated recovery of initialising intents, `Figshare V2 request failed` and `Figshare binding conflict`. Check application errors against the [API codes](Figshare-Administration-API.md#error-codes). Keep identifiers, search terms and reasons out of metric labels and restrict access to logs and traces.
- In an approved private support case, record the brand, OID, operator, action, time with timezone, safe error code, correlation or correction reference and last verified observation. Keep the provider decision and scope there. Exclude raw CLI dumps and credentials. Escalate unsettled operations to the repository administrator and Figshare Support.
- Pause on unexplained publication, duplicate bindings, suspected exposure or a spike in repeated corrections. Notify the rollback owner. Preserve evidence before further investigation.

## Evidence and administration rollback

With split storage, the **records database** holds source intents with records and the `figshareadminpreview` collection. The **core database** holds `figsharesync`, including leases, bindings, attempts, receipts, work counters and corrections. Verify the deployed database names and indexes. Protect consistent backups of both stores, the audit history and local files even when both collections share a database.

Reviews expire after ten minutes. Claiming a review removes its stored inputs. Applying claims have a 24-hour recovery window from claim, and finished outcomes have 24 hours from completion. An expired unused review can disappear through Mongo TTL cleanup. Operation history retains up to 50 corrections per sync row, including restricted reasons where present. The history has no fixed time limit. Preserve required incident evidence promptly under the institution’s retention policy. Turning off the web feature does not pause TTL cleanup.

1. Stop new previews and corrections across the deployment, including CLI writes. If safe, have the original operators check outstanding outcomes. For suspected exposure, immediately isolate the affected administration routes from incoming traffic. For a worker or data incident, also apply the [maintenance pause](#maintenance-and-review).
2. Clear `figsharePublishing.administrationEnabled` for each affected brand. Keep traffic off every stale instance. **Drain in-flight requests before restarting every portal process on every node** to [reload AppConfig](#enable-the-administration-page). An Apply can fail when it rechecks authorisation or commit after its final check. Record the end of the drain, including any late preview issued. Verify on each instance that navigation and newly loaded form controls disappear and the bookmarked page and all six API routes return 404. Outcome is unavailable while disabled.
3. Reconcile every late or uncertain result. Use private CLI `inspect` and authorised storage support to compare evidence across both stores, including claims, outcomes, corrections and work counters. Account for legitimate completions, expiries and releases. Let leases release or expire naturally. Never delete a preview, clear a lease, edit an attempt or reset a counter to force a retry.
4. **Disabling the flag does not revoke unused previews.** If access and reviewed evidence still match, a quick re-enable can make an old preview usable again. When revocation matters, keep administration disabled for at least ten minutes after the last node has stopped accepting requests and all in-flight previews have drained. This wait expires unused reviews only. It cannot settle a claimed Apply or a provider call.
5. Roll back presentation independently, keeping compatible storage and workers. Disabling administration does not cancel queued work or reverse a recorded correction. On approved re-enablement, reload every process again. Have the original operator check **Outcome** with the original brand, record and preview ID while evidence is retained. Compare with `inspect` and history. Escalate unresolved cases without resubmitting. Resume processing only after the owner has reconciled outstanding effects and approved the worker version and settings.

## Cutover and rollback

For a web pilot, complete the [release checklist](https://github.com/redbox-mint/redbox-portal/blob/master/support/specs/figshare-administration/release-checklist.md) and rehearse [administration rollback](#evidence-and-administration-rollback). The following steps cover worker cutover.

1. Back up record and core databases. Record the deployed core, Mongo storage hook, CQU hook and stored per-brand AppConfig versions.
2. Pause old workers, schedules and source traffic as appropriate. Drain in-flight mutations; do not run old and new consumers concurrently against the same records.
3. Deploy core, matching Prisma storage package, generated contracts and migrated customer hook together with processing disabled. Verify service identity and account context. Prepare required indexes explicitly with writers stopped; startup only inspects them.
4. Run `node support/figshare/admin.js migrate --username ADMIN` without `--apply` and review the dry-run. Follow the [legacy migration checks](#legacy-migration), including disabled publishers and equivalent API URLs. Resolve duplicate legacy article IDs and uncertain creates before applying verified backfill. Legacy files without receipts remain unmanaged.
5. Enable one staging brand. Verify create-as-owner/update-as-token with distinct account/author IDs, hidden-create recovery, slow uploads, curation, review, manual publication, embargo access and workflow permissions against the institution's real Figshare environment.
6. Enable production processing only after staging acceptance. Observe queue/source lag, lease renewals, waiting reasons, retry episodes and repair-required records. Save latency should no longer include remote mutation time.

Before deploying these guards, drain older workers and settle outstanding HTTP calls. Older versions do not record metadata attempts. Avoid running mixed worker versions.

To pause or roll back, disable processing and stop consumers, wait for in-flight leases/calls to settle, and preserve all intents, bindings, checkpoints and receipts. Do not restore the old inline publisher over unresolved new operations. Inspect/reconcile them before resuming a compatible worker. Never delete sync state to force a retry.

See [worker verification](https://github.com/redbox-mint/redbox-portal/blob/master/support/figshare/VERIFICATION.md) and [administration verification](https://github.com/redbox-mint/redbox-portal/blob/master/support/specs/figshare-administration/verification.md) for automated evidence and the remaining environment-specific release gates.
