Figshare V2 uses small Effect-powered runtime programs around a branded `figsharePublishing` config.

Patterns used here:

- keep transport adapters thin and supply concrete collaborators
- assemble dependencies in `runtime.ts`
- keep binding/config/state helpers pure where practical
- isolate external Figshare calls behind `http.ts`

Hosted file uploads stage source datastreams through `StorageManagerService` before
Figshare multipart upload. The default disk is `figshare-staging`, with object keys under
`figshare/`; both can be overridden via `figsharePublishing.assets.staging.disk` and
`figsharePublishing.assets.staging.keyPrefix`. Staged objects are deleted after a
successful upload by default, or retained on success when `cleanupPolicy` is
`retainForRetry`. Failed uploads always make a best-effort delete of the staged object.

The fs-era `tempDir` and `diskSpaceThresholdBytes` settings have been removed from the
config model; capacity failures now surface from the configured StorageManager disk.

Linked-file sync matches selected URLs against existing linked files' `download_url`
values. An unchanged link is reused and excluded from deletion, so pre-save,
post-save and subsequent saves do not try to create the same link again. Duplicate
selected rows with the same URL also reuse one result. Matching is exact: a changed
query string or path is a different link. If a new link cannot be created, existing
links are preserved and the sync reports failure. This does not change the
replacement strategy for an edited URL.

When selected data locations contain both hosted attachments and URLs, hosted
attachments take precedence, matching the 4.x integration. The URL entries remain
in the record for metadata bindings such as `Full Text URL`, but are not also sent
to Figshare as linked files. URL entries become linked files when there are no
hosted attachments, or when hosted-file publishing is disabled.

## Reviewed corrections

Use `applyFigshareAdmin` and `figshareAdminOutcome` with a refreshed session
principal, the route OID and the original preview ID. Only the winning claim
can acquire the reviewed revision. A first apply against reviewed absence
inserts the initial sync row with the admin lease in one operation. After
refusal it can remain with the default queued status, zero requests, no policy
or binding and no due time. Workers cannot claim it until real work arrives.
A fresh inspection must use the existing revision.

Creating a link or relink review verifies the article and records the provider
account, owner, article ID and API namespace privately, even when the operator
omits the owner. Apply compares the leased reads with that evidence. Both
preflight and apply allow one same-origin redirect from `/account` to
`/account/`. Other redirects during correction verification are refused.
A final reload checks the operator, permissions, record and configuration
after the provider response, including for publication resets.

A correction and its work increment share one sync CAS. The preview ID is
the correction reference. Only restricted administration history may include
the reason. An applying preview survives a lost response. Lookup can complete
it from the matching correction among the last 50 entries. If the evidence
is missing or unreadable, preserve the review for investigation and never
resubmit it automatically. The record and Figshare are separate from the
sync document. Their last verified reads do not lock out later saves or
provider changes, so the worker still checks eligibility before sending work.
