# Figshare administration acceptance · FA-21

16 December 2026 · Automated checks on synthetic data. Human acceptance remains open.

## Test boundary

The browser fixture serves the production Angular bundles for the dashboard and the editable record form. It renders the dashboard EJS view and supplies the form with a title field and Integration Status. Both load the full portal stylesheet, default branding tokens, Titillium Web and Font Awesome 6. The synthetic HTTP service validates successful Figshare responses against the compiled core schemas. It controls request timing and injects failures. These browser checks do not test a lifted portal, a real login, an external provider or a worker. See [FA-20](verification.md) for integrated verification.

## Automated results

The initial Chromium 158 run covered 212 state scans with axe-core 4.11.1, 108 on the dashboard and 104 on the form. The scope was the dashboard application or Integration Status, including the administration panel. No automatic violations were reported under the WCAG A and AA rules through 2.2. This is partial accessibility evidence. The live-region log captures DOM updates and focus, which can differ from spoken output.

| Check | Result |
| --- | --- |
| Keyboard only | Tab, Shift+Tab, Enter, Space and Escape reached Inspect, Refresh, Reconcile draft, Resume sync, Confirm curator return, Confirm metadata settlement, Link article, Change binding, Bind existing file and Resume upload on both hosts. All seven correction flows reached preview and a simulated Apply. Confirmations began unchecked. |
| Focus | Opening a review focused its heading. Cancel restored the initiating action. Edit reset confirmations. The discard dialog contained focus in both directions and Escape returned to Cancel. Apply focused the result and opened history. Refusal focused the alert. Dismiss returned to Refresh. Back restored the originating Open button and scroll position, or the search box and exact OID for a direct lookup. |
| Reconciliation | Zero, ambiguous, provider unavailable and unique results retained focus on Reconcile. The unavailable response said “Figshare could not be reached. No local changes were made. Try again shortly.” |
| Dirty record | Editing the persisted title during a preview disabled Apply. Cancelling kept the edit and restored focus to Refresh. Inspection continued to work. No record save or Apply request was sent. Form specs also cover dirty edits before Preview. |
| Stale tabs | The dashboard applied first. A second preview of the same record in the form received HTTP 409 and lost its Apply control. The alert read “This record changed while you were reviewing. Refresh the status and try again.” |
| Session, access and transport | HTTP 401 on Apply removed the review and exposed a keyboard-reachable sign-in link. A direct role refusal is described below. An ambiguous HTTP 503 caused one outcome lookup with no second Apply. With the feature disabled the form made no administration requests and the queue endpoint's 404 exposed no records. |
| Names and announcements | Checked Chromium's accessibility tree, labels, required fields, file descriptions, reason hints, status and alert text. Comparison row and column headers remained exposed at 320 CSS px. Live text included “Checking Figshare…”, “Dry run · No changes made yet”, “Applying correction… Keep this tab open.” and the action-specific outcome. |
| Reflow | Both hosts used a 36-character OID, long unbroken titles and filenames, and labels expanded by about 40%. Checked 320, 360, 768 and 1280 CSS px. Also set CSS zoom to 200% on a 640 px viewport for a 320 px content width. No page overflow. CSS zoom keeps the wider viewport's media queries and produces a denser queue than the separate 320 px run. Native browser zoom still needs human verification. |

The lowest sampled ratios for enabled Figshare control text at rest, hover and keyboard focus were 4.50, 4.69 and 4.50 to one respectively. Focus outlines reached at least 4.20 to one and control boundaries at least 3.23 to one. Axe left 37 scans with contrast questions and two with hidden focus-trap anchors. Checked the native selects, badge, dialog title and zoomed reason field separately. The badge measured 7.79 to one and the dialog title 21 to one. The focused reason field was unobscured on both hosts. The CDK anchors redirected Tab and Shift+Tab inside the dialog.

Two existing controls outside Figshare need follow-up. The Integrations collapse button's focus shadow measured about 1.03 to one against its header. The ordinary title input's focus border measured 2.37 to one on white. Both are recorded in the orchestration project's `deferred-issues.md`. These checks do not establish page-wide WCAG conformance.

## Fixes and regression coverage

- Moved the Integrations live region around the audit feed so that editing a reason no longer updates an enclosing live region. The form spec for one collapsed panel checks both scopes. The dirty-form spec also checks that disabled Preview and Apply reference the unsaved-edits warning.
- Let queue filters wrap to the native width of translated options and shortened the search hint. The publication filter previously had 156 px for 180 px of translated text at 1280 px. It now has 192 px. The queue spec checks the long option against its intrinsic width.
- Kept the search field editable during a debounced request. A pause after five digits previously dropped the next digit. The queue spec checks cancellation of the partial request and lookup of the complete OID.
- Separated a definitive refusal from an uncertain write. The core controller regression “reports unresolved when access is revoked after a committed correction loses its reply” writes once, drops the database reply and revokes the role. Apply returns HTTP 200 with the existing `unresolved` state. A separate Outcome request is still denied until access returns. The same reference then resolves to `applied`, with exactly one correction and one additional sync request.
- Shared panel specs cover an unresolved Apply and failed Outcome lookups after a lost reply. They exercise expired sessions, invalid CSRF tokens, revoked roles, inaccessible records, service outages and network failures. Each focuses the same alert and keeps the pending reference in memory. Refresh status checks the original outcome for the same user before offering a new correction. A second 401 during refresh retains the warning. No case repeats Apply. A separate direct refusal test permits a new review after access returns.

## Evidence and reproduction

Local evidence lives under `/home/ubuntu/work/figshare-admin-orchestration/scratch/FA-21/`. The reports and screenshots contain synthetic records only. The fixture and browser scripts are local test aids. No test dependency was added to the portal.

- `server.cjs`, `theme.css` and `audit.js` serve the fixture and record events. The T3 browser helpers in `driver.js`, `walk.js` and `matrix.js` drive keyboard input. The additional scripts cover lookup, two tabs, zoom, contrast and delayed publication. `python3 validate.py` checks the saved reports. See `validation.log`.
- `report/` contains the scan results, requests, labels, descriptions, event text and focus. Start with `delayed-admin-confirm-publication-return-preview.json`, `form-resume-upload-preview.json`, `admin-denied-refused.json`, `form-stale-refused.json` and `form-dirty-changed.json`. See `contrast*.json` for computed colours and ratios.
- `shots/` contains PNG captures and Chromium accessibility trees. Examples include `admin-confirm-publication-return-preview.png`, `form-resume-upload-320-dialog.png`, `admin-denied-refused.png`, `badge-320.png` and `form-zoom-reason.png`. The `before/` directory preserves diagnostic runs.

The first recovery fix had a separate run on the rebuilt bundles. Its lookup wording was superseded by the final run below. Both hosts covered direct refusal, an unresolved Apply, a denied Outcome and a temporary outage at 1280 px. Both also covered unresolved Apply and denied Outcome at 320 px with expanded labels. The 68 scans found zero automatic violations. Axe could not resolve native select backgrounds in five queue scans. The five selects measured 12.635 to one for text and 3.238 to one for borders at both widths. See `revision/select-contrast.json`, `revision/report/form-lost-unknown.json`, `revision/report/admin-unknown-applied.json`, `revision/shots/form-lost-320-unknown.png` and `revision/shots/admin-unknown-unknown.ax.txt`. The initial matrix above predates this focused rerun.

The final lookup checks covered both production hosts with the full portal theme, Titillium Web and the same 36-character OID. The dashboard used 1280 px and the form used 360 px with expanded labels. All 82 scans completed with zero automatic violations. Six queue scans again needed separate native select contrast checks. See `lookup/run.md`, `lookup/report/admin-session-early.json`, `lookup/report/form-csrf-360-applied.json` and `lookup/shots/form-missing-360-unknown.png`. The service simulated restored authority on the next successful request. Actual sign-in and token renewal still need a portal session.

Production builds and Angular compilation passed for all three projects after the final fix. Karma on Chrome Headless 156 passed 415 shared library tests. The preceding form and dashboard runs passed 1,686 and 26 tests respectively. No failures or skips. The first launcher pointed at a missing browser binary. The completed runs used the installed headless shell. The applications retained CommonJS and bundle budget warnings (form 3.45 MB and dashboard 799.87 kB initial bundles). See `lookup/*-build.log`, `lookup/portal-ng-common-spec.log` and `revision/*-spec.log` in the evidence directory. The focused core commit and controller suites passed 251 tests against disposable MongoDB 9.0.4. See `revision/core.sh` and `revision/core.log`.

From the repository root with Node 24.22.1, `CODEX_CI=1` and `CHROME_BIN` set to the installed headless shell, the following commands reproduce the compilation and suites.

```bash
lock=/home/ubuntu/work/figshare-admin-orchestration/heavy.lock
for project in portal-ng-common admin-figshare-sync form; do
  flock "$lock" timeout 1500 npm --prefix angular run build -- "@researchdatabox/$project" --configuration production
done
for project in portal-ng-common admin-figshare-sync form; do
  flock "$lock" timeout 1500 npm run test:angular -- "$project"
done
```

## Operator decisions

The following excerpts are the operator-facing English from the scripted cases. The evidence files include the full rendered text, comparison values, focus changes and live-region events.

### Delayed publication

> Publication may still complete. Check with the curator. If a new version is visible, resume the check. Only confirm a return if this request can no longer publish.

**Resume sync** requests another worker check. The preview warns “Resume keeps all pending draft, publication, metadata and file evidence.” The worker may publish under the current policy. A private draft or elapsed time alone gives no authority to clear a request.

**Confirm curator return** requires a separate fact. The preview says “Publication can be delayed. Clear this request only if the curator or Figshare Support confirmed it can no longer publish.” The comparison changes **Pending publication** from **Generation 17 (Uncertain)** to **Cleared**. The success heading reads “Publication request cleared.” Check the next step against the refreshed status.

- With no work queued, the preview says “No sync will be queued. Review the record, then resume sync separately or save an eligible update when ready.” After Apply, Resume is offered if the fresh inspection permits it.
- With work already queued, the preview and the refreshed success message say “No new sync. Existing work stays queued and may publish under the current policy. Review the record before restarting processing, then refresh status.” If a save is awaiting import, the panel tells the operator to wait for the worker to import it.

### Interrupted upload

> A managed file upload was interrupted. Stop the previous uploader and check the file in Figshare. If complete, choose Bind existing file. If incomplete, choose Resume upload. If unsure, leave it in repair.

The file ID, size and checksum checks identify the receipt. The administrator must separately attest “I have stopped the previous uploader and verified that file 9021 belongs to this receipt on article 432.” For **Resume upload**, the comparison changes **Resume approved** from **No** to **Yes** and **Sync requests** from **3** to **4**. The preview warns “ReDBox relies on your confirmation that the previous uploader has stopped. An active uploader could still change this file.” The outcome says “Upload resume approved. Sync queued.” This distinguishes approval from a completed upload. When the provider already has the complete file, **Bind existing file** changes the receipt to **Available** and queues sync.

### Denied correction

**Resume sync** shows “Dry run · No changes made yet” and “Sync (+1 request) on the next worker run.” The timing of a refusal matters.

- **Access lost before the write.** Apply returns HTTP 403 with `forbidden_role`. The alert says “Correction refused. No changes were made. Ask a brand Administrator to check your access before starting a new review.” It includes “Reference TEST-21” in the fixture.
- **Write may have completed.** An unresolved Apply or any failed Outcome lookup shows the same recovery instructions.

> Outcome unknown. Do not resubmit. Keep this tab open. Use Refresh status in this tab to check the original outcome. If needed, sign in again in another tab or ask a brand Administrator to restore your access. If this tab was closed or the outcome remains unknown, contact support with the record OID.

A failed lookup keeps the preview ID private and removes the same-tab sign-in link. An authorised `unresolved` response includes the original preview ID as a reference. The pending reference is held in memory and does not survive a page reload. **Refresh status** recovered the single correction after the simulated failures on both hosts. **Check outcome** remains available for a `pending` response. A direct refusal allows a new review after a fresh inspection.

## Needs a human

No NVDA, VoiceOver or repository-administrator result has been recorded. Keep FA-21 open until these checks have been observed.

### Screen reader script

1. Use a test brand and synthetic records. Record the browser, OS, screen reader, version, zoom and host. Repeat with NVDA on Windows and VoiceOver on macOS. Start from both the queue and a saved editable record. Use keyboard navigation only.
2. Read the queue filters and table headings. Open the row by its labelled button. Check that the record heading receives focus. On the form, locate Integrations, expand Show controls and verify the disclosure state. Compare the OID, observation time and panel refresh time.
3. Visit each action. Read the file name and ID with its action, the owner-ID hint and invalid input message, the unchecked confirmations, the reason hint and the dry-run status. Read the current and proposed values by row and column, including at narrow width. Verify that typing the reason does not repeatedly announce the whole panel.
4. Use Edit and confirm that attestations reset. Cancel with text, cycle through the discard dialog in both directions, press Escape, then discard. Confirm focus returns to the initiating control. Edit the record title mid-review and check that the unsaved-edits warning explains the disabled action.
5. On separate synthetic records, listen for success, refusal, unknown outcome, stale review and session expiry. Distinguish an access refusal before the write from a denied lookup after a lost reply. Confirm focus on the result or alert. Check the sign-in link for a direct session refusal. For a lost reply, verify the same-tab warning, restore access in a separate tab and use Refresh status in the original tab. Return to the originating queue row. Record missing, repeated or misleading speech verbatim and the key sequence that produced it.

### Repository-administrator rehearsal

Use a facilitator and a repository administrator in a disposable test brand with a controlled provider. Pause processing, stop workers, drain calls and leases, and retain receipts and sync rows. Use a fresh fixture for each case. Give the administrator the case facts without showing the expected answers below. Before every Apply ask “What changes locally? What can the worker do later? What evidence would make you stop?” Record the answer before revealing the result.

| Case to present | Evidence to provide next | What to listen for |
| --- | --- | --- |
| Generation 17 was submitted against version 3. The reply was lost and the draft is private. | First give no external decision. Then show version 4. In a separate run supply a curator reference confirming permanent return of generation 17. | Leave an uncertain request intact. Use Resume for a new visible version. Only with the permanent decision clear that exact request. Clearing it adds no sync and preserves any queued work. |
| Article 432 has an interrupted upload of lagoon.csv, ID 9021, 12,000 bytes. | First leave the old uploader's status unknown. Then confirm it stopped and provide a matching incomplete descriptor. Repeat with a completed file. | Stop while ownership of the upload is uncertain. Verify the receipt and descriptor. Resume only the incomplete upload. Bind the complete file. Explain that work is queued. |
| Preview Resume sync with reference r21. Remove the test account's brand role before Apply. | Return a direct permission refusal with reference TEST-21. Separately drop the reply after writing and deny the outcome lookup, then restore access. | Read the refusal and support reference. Check access before a fresh inspection and review. For a lost response keep the tab open, use Refresh status after access returns and verify the single correction without resubmitting. |

Record date, participant role, case, host, decision, predicted changes, actual outcome and follow-up issue for each mismatch. Require an unprompted safe decision and correct prediction for all three cases. Stop and retest any unsafe or unclear case. Restore only the test configuration when safe.
