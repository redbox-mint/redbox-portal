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

Both `figsharePublishing.enabled` and `figsharePublishing.processing.enabled` must be true. Processing defaults to false to support controlled migration. Update existing brand AppConfig as well as hook defaults: stored AppConfig overrides package defaults.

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

Brands using the default sidebar now see **Integrations → Figshare synchronisation**. If the brand has saved its own sidebar, open **Admin → Site & content → Admin sidebar** and add the following item to the **Integrations** section. Keep the existing items and save. The portal adds the deployment, brand and portal path to the URL.

```json
{
  "id": "figshare-sync",
  "labelKey": "admin-nav-figshare-sync",
  "href": "/admin/integrations/figshare/sync",
  "requiredRoles": ["Admin"]
}
```

Only a signed-in Admin for this brand can use the page. Clearing the administration setting hides the link and returns a missing-page response for bookmarks. The queue is a placeholder. The separate `figsharePublishing.migrationEnabled` setting defaults to false and only shows the Migration placeholder. Continue to use the operator commands below.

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

The first sync-store index check builds a unique index on `namespaceKey` and `articleKey` in `figsharesync`. It derives the keys for existing bindings and preserves the original API URL and article fields. Equivalent URL spellings such as different host case, default ports and trailing slashes share one key. New worker, CLI and portal writes maintain it.

Enter an article ID as decimal digits from 1 through 9007199254740991 without leading zeros. Existing numeric IDs must be safe integers stored as Int32, Int64 or Double. The worker preserves their BSON types. Decimal128, fractional, unsafe and malformed IDs require repair. A padded value such as `055` reserves `55` while the row remains blocked. A conflicting historical `55` also remains blocked. If the identity cannot be determined, new bindings in that API can be refused until the evidence is reconciled.

If the log reports **Figshare binding conflict**, inspect all `figsharesync` rows with `bindingConflict: true` under the maintenance pause. Both sides of an existing collision are blocked, and the index reserves the disputed key. Verify the intended record, API, account, owner and article against the provider and check legacy references across brands. Resolve inconsistent or ambiguous stored IDs with the data owner. Keep unresolved rows blocked. After an approved repair, clear the affected rows’ derived keys and conflict markers together under the pause and rerun the index check. Verify the bindings and logs before resuming processing. The upgrade does not select a winner or change either article.

## Worker, files and publication

Every mutation checks lease ownership, current source generation, current configuration, current policy eligibility and the remote curation lock. Heartbeats run through slow HTTP calls and multipart parts. Losing ownership aborts transport where possible and prevents further checkpoints or mutations. Since a remote call can finish despite cancellation, the successor reconciles persisted operation evidence.

The worker records a metadata attempt before sending a PUT. A successor stops for repair if the previous PUT could still land. Even a matching read does not prove that transport has settled. The actual customised metadata payload is hashed, including customer overrides. Relevant remote fields are compared before sending updates; unmanaged custom fields are retained. Curation locks freeze metadata, files, embargo and publication together. Both automatic publish modes wait for confirmed upload completion; `manual` never submits publication.

Managed files have durable staged-content SHA256/MD5, size and ownership receipts. Receipts also record the datastream fingerprint (storage ETag, size and modification time), so later syncs skip staging and hashing an unchanged attachment; datastream services without fingerprints re-hash each time. Changed bytes under the same filename create a replacement; deliberate deselection deletes only receipt-owned remote files. A reselected file or link targeted by a pending delete cannot be reused while the old ID is visible. Inspect the receipt, wait for deletion to finish and resume. Once the old ID disappears the worker can create a replacement from the retained bytes or link. If the delete never completed, reconcile with provider support before binding a verified replacement under a different ID. Foreign files and uncertain upload initialisations are retained. A worker that still holds its lease may resume its own failed upload on retry. Uploads interrupted by a stopped process or lost lease are reported as needing repair, and need an explicit verified operator decision before resumption; age is not deletion authority.

Cleanup requires observed publication, no embargo on either read, a public hosted file matching the article ID, receipt file ID, size and computed MD5, an HTTP(S) download URL and matching current local SHA-256. Missing checksums defer cleanup. The worker checks the public descriptor and does not download the file. It conditionally replaces attachment references with URLs and keeps receipt references so the next sync retains the hosted files. If a form drops the receipt key, the worker tries to recover a unique hosted receipt by local ID or download URL before applying selection rules. Conflicting projected identities require repair. **Local attachment bytes are retained. Cleanup does not reclaim storage.**

Publication submission, acceptance and confirmed publication are separate. A newer eligible save waits while an accepted request remains unconfirmed. A submitted or uncertain request needs repair if no newer publication is visible. The worker preserves the draft until it sees a newer published version, receives a definitive rejection followed by a corrected save, or an administrator confirms a permanent return. An unlocked private read alone cannot establish a return. Review/manual-publication/upload waits do not consume failure budgets or open audits on every poll. A logical sync has one audit context; terminal failures and confirmed publication have bounded events. The access-checked Integration Status endpoint overlays current queued/waiting/retrying state, including an unimported ready intent. Researchers can see pending Figshare status after reload, with publication and embargo details.

A successful account read returning a private article is an expected readiness wait, including while university staff process it manually. The legacy workflow-transition job delegates to the durable dispatcher; it does not write a failed audit for each unmet public-state check. Repeated checks leave the record queued and retain local attachment bytes. A recovered polling error is cleared when readiness is checked successfully, resetting that retry episode; a terminal failure of unfinished source synchronisation remains visible. Historical audits are retained, and neither a readiness check nor a waiting status approves or publishes an article.

Workflow transitions require confirmed publication, no unresolved upload or newer pending sync, current eligibility and current service permissions. Background snapshot writes carry an expected record version through every synchronous persistence step; attachment-changing background transitions are rejected before datastream effects. **Master still allows a later stale ordinary save to overwrite a workflow transition.** This change does not introduce general optimistic concurrency.

## Operator commands

Run from the deployed portal using its normal environment, config and dependencies:

```sh
node support/figshare/admin.js inspect --username ADMIN --oid OID
node support/figshare/admin.js reconcile --username ADMIN --oid OID
node support/figshare/admin.js migrate --username ADMIN
node support/figshare/admin.js link --username ADMIN --oid OID --article-id ID [--owner-id ACCOUNT_ID]
node support/figshare/admin.js resume --username ADMIN --oid OID
node support/figshare/admin.js reset-publish --username ADMIN --oid OID --confirmed-return SUBMITTED_AT
node support/figshare/admin.js resume --username ADMIN --oid OID --settled-metadata ATTEMPT
```

Commands are dry-run by default; add `--apply` to a reviewed correction. `inspect` and `reconcile` remain read-only. They require a current administrator; per-record operations also check edit access. The CLI loads the normal application with queue startup disabled in that process. Pause workers across all deployed processes before migration/repair; leases additionally reject repairs against active workers. No command publishes or transfers ownership.

- `link` verifies accessible identity and exclusive binding. With owner-based reads, supply `--owner-id` for an unbound article or a different relink target. Use the Figshare owner account ID, not the author user ID. The command reads as that owner and checks the returned article owner before saving the binding. An existing verified binding supplies the owner for the same article; changing the current CI never changes that owner. A supplied owner conflicting with a verified binding is rejected. `relink` is the explicit alternative for an existing different article; unresolved publication or managed receipts block an unsafe change.
- `resume` requests another sync under an existing authorised source policy. It preserves create/publish/upload uncertainty and previous failure history.
- For an uncertain publication, use ordinary `resume` once the newer published version is visible. Only after the curator or provider confirms the exact request was permanently rejected or returned and cannot still publish, use `reset-publish --confirmed-return SUBMITTED_AT` with `state.publish.submittedAt` from `inspect`. A newer publication or curation lock blocks reset. A recorded definitive rejection needs no confirmation flag. Reset sends no POST. Use a corrected save or resume afterwards.
- For an outstanding metadata PUT, stop the old worker and confirm with the provider that the specific request can no longer change the article. Use `resume --settled-metadata ATTEMPT` with `state.pendingMetadata.attempt` from `inspect`. This clears that attempt and queues a fresh comparison. A plain resume preserves the evidence.
- Both flags are operator attestations. The tool checks identity and records the actor and attempt. It cannot verify the provider's decision. Keep the evidence with the support case. If settlement is unknown, leave the record in repair. Never infer settlement from elapsed time.
- `bind-file --receipt KEY --file-id ID` verifies a completed file's size and computed MD5 against the persisted receipt.
- `resume-upload --receipt KEY --file-id ID` verifies size and supplied MD5 and explicitly permits resuming that upload. Stop the previous uploader first. Completed parts are skipped; no second file is initialised.
- `migrate` scans legacy IDs/states, reports duplicate bindings and uncertain creates, verifies accessible article identity and imports observed publication. Repeated runs preserve receipts and identities. It schedules observation without inferring file ownership from filenames or publishing legacy records. Records without an authorised source policy need an eligible save before sync or automatic workflow transition. Uncertain creates and duplicate bindings are quarantined for operator reconciliation.

## Repair a draft or a repeated link

Pause processing for the affected brand, drain in-flight calls and preserve the intent, sync row, original API/account configuration, receipts and audit history. Use the commands above with the operator's own administrator username. Keep inspection output private. It may include the recovery token and account information.

1. Run `inspect` and `reconcile`. Both are read-only even with `--apply`. An old message suggesting `abandon-create` is obsolete. The command refuses to discard an attempt, including one created before this upgrade. A timeout, cancellation, HTTP error, empty account listing or 404 can all precede a visible draft.
2. For a single verified provisional title, check the original API, account and owner. Review `resume` without `--apply`, then repeat with `--apply` and restart processing for this brand. The worker checks the match again before binding. A corrected eligible save also reuses that draft. A resume can lead to publication under the current policy. A known pre-send refusal leaves no submitted attempt and needs only an eligible save or resume.
3. For no match, several matches, failed reads or an identity mismatch, keep the evidence. Restore the original access or ask the institutional repository administrator to trace the request with [Figshare Support](https://support.figshare.com/support/home). Supply the record reference, timestamps and private request evidence through an approved channel. Ask whether any request can still complete and which article it created. Repeat reconciliation after access or visibility changes. Avoid manual creation, relinking, deletion and direct database edits. Resume unrelated work once the affected record is in repair and further automatic actions are understood.
4. If no draft appears, keep the record in repair with an assigned support case. Authoritative confirmation of permanent failure needs a separate reviewed, audited correction tied to this attempt. This release has no override. If evidence was already cleared by an older worker, stop processing and compare the preserved history with institutional records before resuming.
5. For the former repeated-URL repair, verify the bound article and receipt file ID against the remote link. If they agree, dry-run and apply `resume` with the patched worker. Keep the original rows. Each eligible exact URL is processed once, including on a later save. Query strings and trailing slashes remain distinct. If the file or ID is missing, seek support. Never erase a receipt to force a POST. An unowned legacy link survives deselection.

## Cutover and rollback

1. Back up record and core databases. Record the deployed core, Mongo storage hook, CQU hook and stored per-brand AppConfig versions.
2. Pause old workers, schedules and source traffic as appropriate. Drain in-flight mutations; do not run old and new consumers concurrently against the same records.
3. Deploy core, matching Mongo storage package, model shims and customer hook together with processing disabled. Verify service identity and account context. Ensure new Mongo indexes can be created.
4. Run and review migration dry-run. Resolve duplicate legacy article IDs and uncertain creates; apply verified backfill. Legacy files without receipts remain unmanaged.
5. Enable one staging brand. Verify create-as-owner/update-as-token with distinct account/author IDs, hidden-create recovery, slow uploads, curation, review, manual publication, embargo access and workflow permissions against the institution's real Figshare environment.
6. Enable production processing only after staging acceptance. Observe queue/source lag, lease renewals, waiting reasons, retry episodes and repair-required records. Save latency should no longer include remote mutation time.

Before deploying these guards, drain older workers and settle outstanding HTTP calls. Older versions do not record metadata attempts. Avoid running mixed worker versions.

To pause or roll back, disable processing and stop consumers, wait for in-flight leases/calls to settle, and preserve all intents, bindings, checkpoints and receipts. Do not restore the old inline publisher over unresolved new operations. Inspect/reconcile them before resuming a compatible worker. Never delete sync state to force a retry.

See [implementation verification](../figshare/VERIFICATION.md) for automated evidence and the remaining environment-specific release gates.
