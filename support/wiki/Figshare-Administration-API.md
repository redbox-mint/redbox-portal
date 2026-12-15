# Figshare administration API

The record panel and dashboard use the **Figshare administration** group in the [generated REST reference](https://redbox-mint.github.io/redbox-portal/api/). See the [operator guide](Figshare-Queued-Synchronisation.md#choose-a-safe-action) for the decisions required before a correction. Migration is CLI-only.

Use the portal deployment prefix followed by `/:branding/:portal/api/figshare-admin`. The brand must have `figsharePublishing.administrationEnabled` set to true. Use an active browser session with the brand’s Admin role. A bearer token alone is insufficient. Current view and edit rights on each same-brand record are required, including for history and Outcome.

Send no GET body. Send JSON (`Content-Type: application/json`) and the session’s `X-CSRF-Token` on every POST, including read-only checks. Leave out unlisted body and query fields. Encode the OID as one path segment (1–256 characters excluding whitespace, controls, slash and backslash). Keep snapshots, receipt references, preview IDs and reasons out of URLs and logs.

Successful responses use HTTP 200 with `{ data, meta }` and `Cache-Control: private, no-store`. The following table describes `data`. A 200 response alone cannot establish that a correction committed.

| Method and path below the base | Input | Result |
| --- | --- | --- |
| GET `/records` | Optional [queue parameters](#queue-parameters) | `rows`, `partial`, `nextCursor` and optional `total` and `counts`. |
| GET `/records/:oid` | OID only | Local `summary`, opaque `snapshot`, `publish`, `pendingMetadata`, `metadata`, `actionBlocks`, `availableActions`, `receipts` with `receiptRef` and boolean `resumeApproved` and `history` with up to 50 corrections and a separate worker observation. An accessible unsynchronised record can have `hasSyncRow: false`. |
| POST `/records/:oid/reconcile` | `{ "snapshot": "…" }` from inspection | Read-only Figshare check. `outcome` is `none`, `unique` with `articleId`, or `ambiguous` with `count`. Nothing is bound or queued. |
| POST `/records/:oid/previews` | [Correction request](#correction-request) | `previewId`, ISO `expiresAt`, `actor`, `target`, `action`, `before`, `after`, `checks`, `warnings`, `work` and `nextStep`. Checks can read Figshare. The review holds no lease and queues no work. |
| POST `/records/:oid/apply` | `{ "previewId": "…" }` only | Claims the review and rechecks access and evidence under a record lease. Returns `state` of `applied`, `pending` or `unresolved`. Expiry and rejection use HTTP errors here. |
| POST `/records/:oid/outcome` | Same `{ "previewId": "…" }`, operator, brand and OID | The same three states plus `expired` or `rejected` with `code`. Can recover a committed result from correction history. Never submits work. |

## Queue parameters

All parameters are optional strings. Omit unused filters. Search and paging use local evidence, including ready saves awaiting import.

| Parameter | Accepted values |
| --- | --- |
| `query` | Nonblank, at most 256 characters before trimming, no control characters. Exact OID (also before first sync), exact article ID or substring of the redacted title using Unicode NFC and locale-independent lowercase. |
| `status` | `queued`, `running`, `waiting`, `retrying`, `synced`, `failed`, `repair_required`, `cancelled`, `configuration_error` or `needs_repair` (failed, repair required or configuration error). |
| `operation` | `publication`, `metadata`, `files`, `binding` |
| `publication` | `private`, `pending`, `published`, `unknown` |
| `errorCategory` | `repair`, `configuration`, `provider`, `permissions` |
| `limit` | Decimal 1–100 without leading zeros. Defaults to 25. |
| `cursor` | Omit on the first request. Pass the previous non-null `nextCursor` unchanged with the same user, brand, roles, filters and limit. Restart after changing scope or filters. |

Rows are in OID order and include `oid`, `title`, `hasSyncRow`, `status`, `articleId`, `publication`, `observedAt`, `blockingReason`, `operation` and `errorCategory`. Access is checked again on each request. Pages are a live view.

**Follow only `nextCursor` for continuation.** Even an empty page may have another cursor. Stop when it is null. Never send a literal null cursor. **`partial: true` means exact totals are unavailable.** A bounded scan may include inaccessible candidates. The flag reveals neither their identity nor whether they matched. A fallback to exact search or the final page of a longer scan can still be partial with a null cursor. Only an exhaustive first page supplies `total`. It also supplies `counts` (`all`, `needsRepair`, `waiting`, `synced`) when no status filter was used. Treat missing counts as unknown.

## Correction request

Every preview requires `snapshot` from the current inspection, `action`, `arguments`, `acknowledgements` and a restricted `reason` (1–400 characters after trimming, no C0 or C1 controls or DEL). Send both objects even when empty. Only acknowledge independently verified facts. The server resolves the exact attempt.

| `action` | `arguments` fields | `acknowledgements` fields |
| --- | --- | --- |
| `resume` | `{}` | `{}` |
| `confirm-publication-return` | `{}` | `permanentReturn: true` unless the worker recorded a definitive rejection, when `{}` suffices |
| `confirm-metadata-settlement` | `{}` | `workerStopped: true` and `providerConfirmed: true` |
| `link` | `articleId`, optional `ownerId` | `{}` |
| `relink` | Different `articleId`, optional `ownerId` | `changeBinding: true` |
| `bind-file` | `receiptRef`, `fileId` | `{}` |
| `resume-upload` | `receiptRef`, `fileId` | `uploaderStopped: true` |

Use positive decimal ID **strings** without leading zeros. Article IDs are bounded by 9007199254740991. Owner and file inputs allow up to 20 digits. For owner-based reads supply the Figshare owner account ID. The file ID must match the stored safe integer on the selected interrupted hosted receipt. Copy the opaque receipt reference from the same inspection. If `resumeApproved` is true, the receipt is still `uploading` and the summary status is `queued`, wait for the worker before deciding whether to repair the file again. After a refusal, inspect again before previewing. A lease can change the snapshot and receipt references even when no correction was made.

## Apply and Outcome recovery

Apply once within the ten-minute review window. For a lost reply, check Outcome promptly with the original ID. A pending result can include an unclaimed review. Wait and check again. An applied result includes `correctionRef`, `refresh: true` and `effect` of `sync_queued`, `article_bound` or `publication_cleared`. Inspect again to check subsequent worker progress. Refresh and review afresh after a confirmed rejection or expiry.

Distinguish a refused request from an unknown outcome.

- A direct HTTP 403 `forbidden_role` from Apply refuses that request. Recheck the operator’s access.
- If Apply may already have committed and its recovery check fails, including through lost access, Apply can return HTTP 200 with `{ "data": { "state": "unresolved" }, "meta": {} }`. Missing, out-of-scope or aged-out evidence can also yield `unresolved`.
- An HTTP 403 `forbidden_role` from Outcome denies lookup. The earlier correction may have committed. Restore access and check Outcome with the original ID. The panel’s **Refresh status** in the original tab performs this check for a pending submission. [Investigate unknown results](Figshare-Queued-Synchronisation.md#recover-a-lost-apply-reply) without resubmitting Apply.

## Error codes

Administration errors return `errors[]` with `code` and translated `title`, plus `meta.correlationId` and `X-Correlation-ID`. Use the code for decisions. Disabled routes return the ordinary missing-route 404 before session or CSRF checks. Do not assume that response uses the administration envelope.

| HTTP | Codes | Response |
| --- | --- | --- |
| 400 | `invalid_input` | Check fields, IDs and cursor scope. |
| 401 | `unauthenticated` | Restore the operator’s session. |
| 403 | `csrf_invalid`, `forbidden_role` | Check session CSRF and current brand Admin membership. |
| 404 | `record_not_found` | Missing, foreign and inaccessible records are indistinguishable. |
| 409 | `stale_snapshot`, `lease_active`, `preview_expired` | Wait out active work and refresh. A review may have already disappeared, yielding unresolved instead. |
| 422 | `missing_sync_policy`, `metadata_mismatch`, `unresolved_create`, `evidence_unmet` | Verify policy, original request and evidence before proceeding. |
| 422 | `account_mismatch`, `owner_mismatch`, `owner_id_required`, `article_inaccessible`, `article_mismatch` | Verify API, account, owner and article access. |
| 422 | `no_binding`, `same_article`, `relink_required`, `pending_metadata`, `uncertain_publication`, `active_receipts_block_relink`, `duplicate_binding` | Check the binding and outstanding operations across the namespace. |
| 422 | `pending_file_delete`, `file_identity_unknown`, `receipt_mismatch`, `file_descriptor_mismatch`, `file_id_mismatch`, `file_not_completed`, `file_completed` | Reconcile the receipt and descriptor before choosing Bind or Resume upload. |
| 422 | `no_publication`, `return_unconfirmed`, `newer_version_visible`, `curation_locked` | Preserve the submission. Check the current version and curator decision. |
| 429 | `rate_limited` | Back off before further provider checks. |
| 503 | `configuration_unavailable`, `provider_unavailable`, `action_unavailable`, `service_unavailable` | Check settings and dependencies. Resolve any ambiguous Apply through Outcome first. |
