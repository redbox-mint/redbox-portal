# Figshare Administration — UI/UX Design Specification

**Status:** Implementation-ready design · **Date:** 15 December 2026  
**Authoritative behaviour:** [design.md](design.md) · [implementation-plan.md](implementation-plan.md) · [tasks.md](tasks.md)  
**Illustrative prototype:** [figshare-admin.html](../figshare-reliability/mocks/figshare-admin.html)  
**Scope:** UI surfaces for **FA-05**, **FA-09**, **FA-10**, **FA-11**, **FA-12**, **FA-13**, **FA-16**, and **FA-19**.

---

## 1. Design Principles & Portal Integration

This feature serves repository administrators investigating stuck or interrupted Figshare deposits—often under time pressure, during an incident, or while coordinating with Figshare Support or curators. Every screen is designed around three questions from [design.md](design.md):

1. **What happened?** (Redacted local state, observation timestamp, worker lease, active operation evidence.)
2. **What evidence is missing?** (Explicit blocking condition, `Unknown` / `Never observed` values, operator vs. worker provenance.)
3. **What will the next action change?** (Dry-run preview with before/after diff, queued-vs-completed distinction, and next manual step.)

### 1.1 Existing Portal Foundation (Reuse, Do Not Reinvent)

The portal runs **Bootstrap 5.3.9**, **Font Awesome** (`fa fa-*`, `fa-fw`), **Angular** standalone/control-flow syntax (`@if`, `@for`, `@switch`, signals), and a shared admin design system in [`assets/styles/admin.scss`](../../../assets/styles/admin.scss).

| Layer | Existing portal asset | How Figshare administration reuses it |
| --- | --- | --- |
| **Admin page shell** | `views/default/default/admin/layout/start.ejs` + `end.ejs` (same pattern as [`vocabularies.ejs`](../../../views/default/default/admin/integrations/figshare/vocabularies.ejs)) | Renders `<div class="rb-admin admin-layout">` with sidebar, skip link, `.rb-admin-main`, `.rb-admin-wrap` (max-width `1180px`), CSP nonce (`ngCspNonce`), and hashed Angular bundle scripts. |
| **Admin CSS tokens** | `.rb-admin` custom properties (`--admin-brand`, `--admin-panel`, `--admin-bg`, `--admin-ink`, `--admin-heading`, `--admin-muted`, `--admin-control-border`, `--admin-line`, `--admin-soft-line`, `--admin-surface`, `--admin-primary`, `--admin-danger`, `--admin-danger-ink`, `--admin-success`, `--admin-warning`, `--admin-radius`, `--admin-mono`) | Used directly inside `admin-figshare-sync`. **Important:** the shared record panel also mounts inside `IntegrationStatusComponent` (outside `.rb-admin`), so the shared panel stylesheet defines `.rb-fs-admin` with `var(--admin-*, <fallback>)` tokens so both hosts look identical. |
| **Admin layout classes** | `.rb-admin-crumbs`, `.rb-admin-page-header`, `.rb-admin-page-actions`, `.rb-admin-stats`, `.rb-admin-stat`, `.rb-admin-filter-bar`, `.rb-admin-field`, `.rb-admin-field-grow`, `.rb-admin-empty`, `.rb-admin-form-section`, `.rb-admin-form-section-header`, `.rb-admin-form-section-body`, `.rb-admin-form-grid`, `.rb-admin-hint`, `.rb-admin-ghost`, `.rb-admin-list-name`, `.rb-admin-mono`, `.rb-admin-code-wrap`, `.rb-admin-sub`, `.rb-admin-row-actions`, `.rb-admin-actions-col`, `.nav-tabs`, `.card`, `.card-header`, `.card-body`, `.card-footer`, `.table-responsive`, `.table-hover` | Direct reuse across dashboard, record panel, review flow, and migration tab. |
| **Portal Angular primitives** (`portal-ng-common`) | `I18NextPipe`, `HttpClientService` + `csrf.interceptor.ts`, `BaseComponent`, `AdminTabsDirective` (`rbAdminTabs`), `AdminAutoFilterDirective` (`rbAdminAutoFilter`), `AdminModalDirective` (`rbAdminModal`), `AdminDiscardDialogComponent` (`rb-admin-discard-dialog`), `AdminDateService` / `AdminDatePipe` (with timezone extension—see §1.3 & §9), `AdminCountPipe` (only when exact authorised totals are available). | Reused directly. **Do not** reuse `rb-admin-pager` or `rb-admin-list-footer` for cursor-paged lists where total page count is unknown—see §6.3 & §9. |
| **Record form host** | [`IntegrationStatusComponent`](../../../angular/projects/researchdatabox/form/src/app/component/integration-status.component.ts) | Embeds `<rb-figshare-admin-panel>` once per record inside the Integrations panel, below the researcher summary and separate from Technical Details. |
| **CSP constraint** | Portal CSP `style-src` disallows inline styles (see `form/src/styles.scss:58`). | **Never** use `style="..."` or `[style.*]` bindings (including progress bar widths—use native `<progress>` or stepped/CSS-class widths). All styling lives in component/global SCSS. |

### 1.2 Shared Status Visual Language & WCAG 2.2 AA Contrast

Never communicate state by colour alone. Every status badge, alert, and stat indicator combines **(1) a distinct Font Awesome icon**, **(2) a clear text label**, and **(3) a semantic surface/border token**.

| Semantic state | Portal classes | Icon (`aria-hidden="true"`) | Contrast & visual cue | Used for |
| --- | --- | --- | --- | --- |
| **Needs repair / Blocked** | `.badge.rb-admin-badge-danger` / `.alert.alert-danger` | `fa-exclamation-triangle` (or `fa-circle-exclamation`) | Darkened red ink (`color-mix(in srgb, --rb-danger 40%, --admin-ink)` ≈ `#7c1f28`) on 10% tint (`#fcf2f3`) — **≥7.5:1** on default theme; 1px border + triangle icon. | `repair_required`, `failed`, `configuration_error`, quarantine findings, apply errors. |
| **Waiting / Caution** | `.badge.rb-admin-badge-warning` / `.alert.alert-warning` | `fa-clock-o` (waiting) / `fa-exclamation-circle` (caution) | Darkened amber-charcoal ink (`color-mix(in srgb, --rb-warning 40%, --admin-ink)` ≈ `#5c4b14`) on 10% tint (`#fffdf2`) — **≥7.2:1**; never yellow text on white. | `waiting`, `retrying`, curation lock, active lease, dirty form lock, pause instructions, stale review. |
| **Queued / In progress** | `.badge.rb-admin-badge-info` / `.alert.alert-info` | `fa-hourglass-half` (queued) / `fa-spinner fa-spin` (running; respects `prefers-reduced-motion`) | Darkened info-ink (`color-mix(in srgb, --rb-info 40%, --admin-ink)` ≈ `#165260`) on 10% tint — **≥7.4:1**. | `queued`, `running`, `Queued, awaiting worker`, dry-run preview banner, migration running. |
| **Synced / Verified** | `.badge.rb-admin-badge-success` / `.alert.alert-success` | `fa-check-circle` | Darkened green ink (`color-mix(in srgb, --rb-success 40%, --admin-ink)` ≈ `#1f593f`) on 10% tint — **≥7.3:1**. | `synced`, unique draft match, verified file/binding, migration completed cleanly. |
| **Neutral / Unbound / Unknown** | `.badge.rb-admin-badge-neutral` (`.badge` default in `admin.scss`) | `fa-minus-circle` (no row) / `fa-question-circle` (unknown) | `--admin-muted` (`78%` ink on bg ≈ `#5c5c5c`) on `--admin-surface` (`#f5f5f5`) — **≥5.8:1**. | `no_row` (no Figshare sync row yet), `cancelled`, `Unknown`, `Never observed`. |

**Focus & touch targets (WCAG 2.2 AA):**
- Focus ring: `outline: 2px solid var(--admin-primary, #0d6efd); outline-offset: 3px;` on `:focus-visible` (matches `admin.scss:50`), with contrast ≥3:1 against both `--admin-bg` and `--admin-surface`.
- Non-text UI boundaries (inputs, checkboxes, selects, cards): `--admin-control-border: #858a93` (3.47:1 against `#fff`).
- Target size (WCAG 2.5.8): all buttons, checkboxes, disclosure summaries, and table row triggers have minimum hit area `≥32×32 px` (standard `.btn` is `36 px` tall; `.btn-sm` is `≥32 px` in `.rb-admin-row-actions`).
- Motion: wrap `.fa-spin` / `.fa-pulse` inside `@media (prefers-reduced-motion: reduce) { animation: none; }` and always pair spinners with visible text (`Loading…`, `Working…`).

### 1.3 Date, Timezone & Empty-Value Formatting

`design.md` requires **local dates with timezone** and explicit **`Unknown`** / **`Never observed`** labels, with **observation time** visually separate from **panel refresh time**.

- **Format helper (`AdminFigshareDatePipe` / `formatFigshareDateTime`):** Formats ISO timestamps in the browser's local timezone as `dd/MM/yyyy HH:mm <TZ>` (e.g. `15/12/2026 10:42 ACDT` or `15/12/2026 10:42 UTC+10:30` via `Intl.DateTimeFormat` with `timeZoneName: 'short'`), wrapped in `<time [attr.datetime]="iso">`.
- **Explicit fallbacks:**
  - Missing observation: `Never observed` (`figshare-admin-never-observed`)
  - Missing article ID: `None` (`figshare-admin-none`)
  - Unknown publication/state: `Unknown` (`figshare-admin-unknown`)
  - Missing next check: `None scheduled` (`figshare-admin-next-check-none`)
  - Inactive lease: `Inactive` (`figshare-admin-lease-inactive`); Active lease: `Active (expires {{time}})` (`figshare-admin-lease-active`)

---

## 2. Shared Component Architecture

All shared Figshare administration components and API client live under `angular/projects/researchdatabox/portal-ng-common/src/lib/figshare-admin/` and are exported from `portal-ng-common/src/public-api.ts`.

```text
portal-ng-common/src/lib/figshare-admin/
├── figshare-admin.models.ts              # Typed API contracts, reason codes, state enums
├── figshare-admin-api.service.ts         # Extends HttpClientService; session+CSRF, AbortController support
├── figshare-admin-date.pipe.ts           # Local dd/MM/yyyy HH:mm + short timezone
├── figshare-admin-status-badge.component.ts  # Shared icon+text+tone badge
├── figshare-admin-panel.component.ts     # FA-05: Shared record panel (embedded & dashboard modes)
├── figshare-admin-review.component.ts    # FA-09: Action form + dry-run preview + apply + outcome recovery
├── figshare-admin-action-forms/          # FA-10..FA-13: Typed sub-form presenters (no <form> tag!)
│   ├── publish-return-fields.component.ts
│   ├── metadata-settlement-fields.component.ts
│   ├── article-binding-fields.component.ts
│   └── managed-file-fields.component.ts
└── figshare-admin-panel.component.scss   # Self-contained tokens with var(--admin-*, fallback)
```

Dashboard host (`FA-15`, `FA-16`, `FA-19`):
```text
angular/projects/researchdatabox/admin-figshare-sync/src/app/
├── admin-figshare-sync.component.ts      # Page shell: breadcrumbs, header, Queue/Migration tabs
├── queue-tab.component.ts                # FA-16: Status summary, filters, OID lookup, cursor table
├── migration-tab.component.ts            # FA-19: Scan, findings, quarantine warning, apply/progress/stop
└── admin-figshare-sync.component.scss
```

### Critical Isolation Rules (Record Form Host)
1. **No nested `<form>` elements:** `rb-figshare-admin-panel` and `rb-figshare-admin-review` are mounted inside the record's `<form>` in `IntegrationStatusComponent`. Use `<div role="group">` / `<fieldset>` and explicit `type="button"` on **every** button. Submit via explicit `(click)` and `(keydown.enter)` handlers on text inputs only (never on `<textarea>`).
2. **Isolated control state:** Use standalone Angular signals/local component properties—never register controls with the parent `FormGroup` or Formly model.
3. **Host inputs:**
   - `@Input({ required: true }) oid!: string;`
   - `@Input() hostMode: 'embedded' | 'dashboard' = 'embedded';`
   - `@Input() hasUnsavedChanges = false;` (record form host passes dirty state; dashboard passes `false`).
   - `@Input() collapsedByDefault = true;` (`true` in form host, `false` in dashboard host).
   - `@Output() backToQueue = new EventEmitter<void>();` (dashboard mode only).
   - `@Output() stateChanged = new EventEmitter<FigshareAdminRecordSummary>();` (allows dashboard to refresh row status on return).
4. **OID or brand change:** Immediately abort any in-flight HTTP request (`AbortController`), clear summary, reconcile results, preview state, form drafts, and banners; ignore late responses whose OID/request sequence does not match the current one.
5. **Print / PDF exclusion:** In `IntegrationStatusComponent`, do not render `<rb-figshare-admin-panel>` when in print/PDF context, and add `@media print { rb-figshare-admin-panel { display: none !important; } }` as defence in depth.

---

## 3. Surface 1 — Record Panel (FA-05)

### 3.1 Placement & Collapsed/Expanded Behaviour

- **In `IntegrationStatusComponent` (`hostMode="embedded"`):**
  - Rendered **once per record**, inside `.rb-integration-status`, below the researcher integration list (and above or beside the Technical Details toggle), **only** when:
    1. Field is visible, not in PDF/print context, and record-type/integration filter allows `figshare`;
    2. Feature flag for Figshare administration is enabled for the brand;
    3. Current user holds the active brand's `Admin` role (verified again on the server on every request; non-admins never render the panel or trigger admin requests).
  - **Renders even when no Figshare sync row exists** (`displayIntegrations()` empty for Figshare), so an administrator can link a legacy article.
  - **Initial state:** Collapsed disclosure bar (`aria-expanded="false"`, `aria-controls="rb-fs-admin-body-<oid>"`). **Zero admin API requests fire while collapsed**—the first `GET /api/figshare-admin/records/:oid` fires on expand.
  - **Header bar (collapsed & expanded):**
    - Left: Wrench/shield icon (`fa-wrench`) + `Figshare administration` + (once loaded) status badge (`<rb-figshare-admin-status-badge>`).
    - Right: Expand/Collapse button (`type="button"`, `btn btn-sm btn-outline-secondary`) showing `Show controls` / `Hide controls` + chevron icon.
- **In `admin-figshare-sync` (`hostMode="dashboard"`):**
  - Rendered expanded by default inside a `.card` below a top bar containing `← Back to queue` button (restores filter state & scroll position).

### 3.2 Expanded Panel Anatomy (Top-to-Bottom Information Hierarchy)

1. **Dirty-form lock banner (embedded mode only, when `hasUnsavedChanges === true`):**
   - `.alert.alert-warning` (`role="status"`): *"This record has unsaved form edits. Inspection remains available, but corrections are disabled until you save or discard your edits."*
   - All mutation triggers (Resume, Confirm return, Confirm settlement, Link/Relink, Bind/Resume upload) are `disabled` with `aria-describedby` pointing to this banner. **Refresh** and **Reconcile draft** (read-only) remain enabled.
2. **Record identity & refresh meta strip:**
   - Record title (in dashboard mode; omitted or secondary in embedded mode where the form title is already visible), `OID` in `<code>`, and `Panel refreshed: <local time + TZ>` (`rb-admin-hint`).
   - Action toolbar:
     - **Refresh status** (`btn btn-outline-secondary`, `fa-refresh`): rereads local state (`GET /records/:oid`), never calls Figshare.
     - **Primary safest next action button** (contextual—see §3.3).
3. **Summary facts grid (`.rb-fs-facts`):**
   - 2×4 (desktop) / 2×2 (tablet) / 1-column or 2-column compact (360 px) `<dl>` grid:
     1. **Effective status:** `<rb-figshare-admin-status-badge>` (e.g., `Needs repair`, `Waiting`, `Queued`, `Synced`, `No sync row`)
     2. **Article ID:** `<code>12345678</code>` or `None`
     3. **Publication:** `Private draft` / `Pending` / `Published` / `Unknown` (+ `Embargoed` sub-label if `embargoed === true`)
     4. **Last Figshare observation:** `<time>` (`dd/MM/yyyy HH:mm TZ`) or `Never observed`
     5. **Next scheduled check:** `<time>` or `None scheduled`
     6. **Worker lease:** `Inactive` or `Active (until HH:mm TZ)`
     7. **Source intent:** `Up to date` / `Unimported save queued (gen N)` / `None`
     8. **Accessibility:** `Accessible` / `Inaccessible` / `Unknown` (shown only when binding exists)
4. **Blocking condition & safest next action callout (`.rb-fs-guidance`):**
   - Rendered **first** before detail sections, using `.alert` with tone matching severity (`alert-danger` for repair/error, `alert-warning` for waiting/caution, `alert-info` for queued/active, `alert-success` for synced).
   - Structure:
     - Heading (`<h3>`): Concise condition title (e.g., `Publication outcome uncertain`, `Metadata update interrupted`, `Draft identity unresolved`, `No Figshare sync row`).
     - Body (`<p>`): Plain-English explanation of **what happened**, **what is unknown**, and **safest next action** (exact copy in §8).
     - Inline action row: Safest next action button first (`.btn-primary`), followed by secondary safe action if applicable (e.g., `Resume sync` as `.btn-outline-secondary` alongside `Confirm curator return`, visually distinct per `design.md`).
5. **Draft Reconciliation callout (shown when `create` is unresolved, or after clicking `Reconcile draft`):**
   - Explicit action button: `Reconcile draft` (`btn-primary` when unresolved create is the active blocker, `fa-search`). Helper text: *"Queries Figshare read-only under the original account and owner. Does not create a draft or change local state."*
   - **Result panel (`role="status"`, `aria-live="polite"`):**
     - **Unique verified match:** `.alert.alert-success` — *"One matching draft was found in the original account: Article `<code>12345591</code>`. No changes have been made yet."* + `Resume sync` button (`.btn-primary`) to verify and reuse it via the review flow.
     - **Zero matches:** `.alert.alert-warning` — *"No matching draft was found in the original account. The draft creation attempt has been left intact because a hidden or delayed draft may still exist. Do not create another draft; trace the request with Figshare Support."*
     - **Ambiguous (multiple matches):** `.alert.alert-danger` — *"Multiple possible drafts were found (`N` candidates). Automatic reconciliation cannot choose safely. Keep the record in repair and escalate to Figshare Support."*
     - **Provider unavailable / wrong owner / inaccessible:** `.alert.alert-danger` — mapped from reason code (§8).
   - **Redaction rule:** **Never** render a provisional title (may contain the create token), create token, or raw provider payload.
6. **Collapsible detail sections (`<details class="rb-admin-form-section">`):**
   - **Publication recovery** (shown when an unconfirmed `publish` operation exists; `open` by default when it is the active blocker):
     - Shows `Generation`, `Submitted` (local date + TZ), `Previous version`, `Observed version` (or `None observed`), and `Recorded outcome`.
     - Button: `Confirm curator return` (`btn-outline-danger` or `btn-primary` when primary blocker—visually distinct from `Resume sync`).
   - **Metadata recovery** (shown when `pendingMetadata` exists; `open` by default when it is the active blocker):
     - Shows `Article ID`, `Attempt` (redacted short reference if provided by server, or timestamp/status), `Lease state`.
     - Explains that a matching remote read alone does not prove the previous PUT has settled.
     - Button: `Confirm metadata settlement` (visually distinct from ordinary `Resume sync`).
   - **Article binding** (`open` by default when unbound/no row or draft matched):
     - Shows current verified `Article ID` and `Owner account ID` (or `No verified article binding.`).
     - Button: `Link article` (when unbound) or `Change binding` (when bound).
     - If blocked (unresolved create, active lease, pending publish/metadata, non-removed receipts): button is `disabled` with inline explanation from server block code (§8).
   - **Managed files** (shows count badge e.g. `Managed files (2)`; `open` by default when a file upload/delete requires repair):
     - Responsive table/list per receipt:
       - **Name** (`receipt.name`)
       - **Kind** (`Hosted file` / `External link`)
       - **Size** (human-readable bytes, e.g. `24.1 MB`, or `—` for links)
       - **File ID** (`<code>91022</code>` or `None`)
       - **State** (badge: `Initialising`, `Uploading`, `Completing`, `Available`, `Deleting`, `Removed`)
       - **Progress** (shown **only** if provider supplies part counts; omitted otherwise—per `design.md`)
       - **Verification outcome** (when checked: `Size & checksum verified` / `Not yet verified` — never show raw MD5/SHA-256 digest, storage path, signed URL, or internal receipt key!)
       - **Actions:** `Bind existing file` and/or `Resume upload` when eligible; when `state === 'deleting'`, actions disabled with inline note: *"Cannot reuse a file targeted by a pending deletion. Wait for deletion to complete, then resume."*
     - Empty state: *"No managed file receipts for this record."*
   - **Operation history** (collapsed by default; auto-opens after an applied correction):
     - Retention notice at top (`.rb-admin-hint`): *"Showing the most recent {{count}} local corrections (up to {{limit}} retained). This is not a complete audit log."*
     - **Two visually separated subsections** (or clear type pill + filter toggle) so **worker observations** are never confused with **operator decisions** (per `design.md`):
       1. **Operator corrections:** Timestamp (`<time>` local + TZ), Actor (`username`), Action label, Safe result (`Correction recorded · Sync queued`, etc.), Correction reference (`<code>`), and Restricted reason (or `No reason recorded (legacy entry)` in muted italic when absent).
       2. **Latest worker observation:** Timestamp (`Last observed` or `Never observed`), status/waiting reason, and safe error category if any.
     - Empty state: *"No administrator corrections have been recorded for this record."*

### 3.3 Record Panel State Table

| State | Trigger | Visual presentation | Enabled actions | Disabled / hidden |
| --- | --- | --- | --- | --- |
| **Collapsed (embedded)** | Initial render in record form | Single disclosure bar; no API call | Expand button | Body not rendered |
| **Loading** | Expanding panel / Refresh / OID change | `.rb-fs-loading` (`role="status"`, `aria-busy="true"`, spinner + `Loading Figshare administration status…`) | Collapse (embedded), Back to queue (dashboard) | All action buttons |
| **No sync row (`no_row`)** | `GET /records/:oid` returns no sync row | Info notice: *"No Figshare sync row exists for this record yet. You can link an existing Figshare article or save the record to start syncing."* | Refresh, Link article (if permitted & clean form) | Resume, Reconcile, Relink, File actions |
| **Active worker lease** | `leaseActive === true` | Warning callout: *"A worker is currently updating this record (lease until HH:mm TZ). Corrections are disabled until the lease is released."* | Refresh | All mutation actions (`disabled` + `aria-describedby`) |
| **Dirty record form** | `hasUnsavedChanges === true` (embedded) | Warning banner at top of panel | Refresh, Reconcile draft (read-only) | All mutation actions (`disabled`) |
| **Ready / Repairable** | `GET /records/:oid` succeeds, lease inactive, clean form | Full summary + blocking guidance + contextual primary CTA + detail sections | Permitted actions per server `availableActions` | Ineligible actions hidden or disabled with block reason |
| **Reconciling** | User clicks `Reconcile draft` | Button shows spinner + `Checking Figshare…` (`aria-busy="true"`) | Collapse / Back | Reconcile, Refresh, mutation triggers |
| **Load error (401/403/404/503/network)** | `GET /records/:oid` fails | `.alert.alert-danger` (`role="alert"`) with mapped message (§8) + `Retry` button (except 403/401 which prompts sign-in) | Retry / Sign in link | All mutation actions |
| **Config missing / disabled** | Server returns `feature_disabled` or `configuration_unavailable` | `.alert.alert-warning` explaining Figshare publishing config is unavailable for this record/brand | Refresh | All mutation actions |

### 3.4 Record Panel Responsive Layout

| Breakpoint | Layout behaviour |
| --- | --- |
| **360 px (Mobile)** | Single-column stack. Header wraps status badge below title if needed. `.rb-fs-facts` renders as a 2-column compact grid (`minmax(135px, 1fr)`), falling back to 1 column for long values (`overflow-wrap: anywhere`). Action buttons stack or flex-wrap full-width (`min-height: 40px`). Managed files table switches to stacked key-value cards or horizontal `.table-responsive` with sticky name column. |
| **Tablet (576–991 px)** | `.rb-fs-facts` renders as 2–3 columns (`repeat(auto-fit, minmax(170px, 1fr))`). Action buttons sit in a single wrapping row. |
| **Desktop (≥992 px)** | `.rb-fs-facts` renders as 4 columns. Header toolbar aligns right. In embedded record form, panel respects the form column width cleanly without horizontal overflow. |

---

## 4. Surface 2 — Shared Review & Apply Flow (FA-09)

Every mutation (ordinary `resume`, `reset-publish`, `confirm-metadata-settlement`, `link`, `relink`, `bind-file`, `resume-upload`) uses the exact same 2-step review protocol: **Step 1: Configure & Attest → Step 2: Dry-Run Preview & Apply**.

### 4.1 Presentation Mode & Focus Management

- **Presentation:** Inline review drawer/card rendered **inside** `rb-figshare-admin-panel` (replacing or expanding below the summary while keeping the record context visible—no nested modal inside the record form, avoiding z-index/backdrop fights with Formly modals). A stepper header shows `1. Details & reason` → `2. Review preview` → `Result`.
- **On open (Step 1):** Store a reference to the initiating button (`triggerEl`). Move focus to the Step 1 heading (`<h3 tabindex="-1">`, e.g. `Resume sync`) so screen readers announce the task context.
- **On Edit (Step 2 → Step 1):** Discard the server preview ID locally, **reset all attestation checkboxes to unticked** (per `design.md`: *"Edit invalidates the review and resets acknowledgements"*), preserve typed arguments and reason, and move focus to the Step 1 heading with a polite announcement (`Preview cleared. Re-confirm acknowledgements before previewing again.`).
- **On Cancel:** If the user has typed a reason/arguments or has an active preview, show `<rb-admin-discard-dialog>` (reusing `portal-ng-common`) or cancel immediately if untouched. Return focus to `triggerEl` (or panel Refresh button if `triggerEl` is no longer present).
- **On Apply completion:** Close review flow, refresh summary + open Operation History, announce outcome in `role="status"` live region, and move focus to the outcome banner heading (`tabindex="-1"`).

### 4.2 Step 1 — Action Arguments, Pause Guidance, Reason & Acknowledgements

1. **Action heading & plain-English impact summary** (`.alert.alert-info` for `resume`, `.alert.alert-warning` for recovery/binding actions).
2. **Runbook pause/drain callout (for repair actions):** Collapsible or concise info strip before repair actions: *"Before applying a repair, ensure Figshare processing is paused for this brand and active leases have drained."* (With a link to the operator runbook or AppConfig `figsharePublishing` settings where appropriate.)
3. **Action-specific fields** (FA-10..FA-13; detailed in §5).
4. **Action-specific attestation checkbox(es):**
   - Always rendered **initially unticked** (never preselected).
   - Uses Bootstrap `.form-check` with `<input type="checkbox" class="form-check-input">` and associated `<label class="form-check-label">`.
   - Required before `Preview correction` enables.
5. **Reason or support reference (`<textarea>`):**
   - Label: `Reason or support reference` (required indicator `(required)`).
   - `maxlength="400"`, `rows="3"`, live character counter (`{{trimmedLength}} / 400`).
   - Validation rules (matching `design.md` line 57):
     - Trimmed length must be `1–400` characters.
     - No ASCII control characters (except standard newlines if normalized, or disallow `\x00-\x1F` / `\x7F` per server schema—flag error inline with `aria-invalid="true"` and `aria-describedby`).
   - Privacy hint below textarea (`.rb-admin-hint`): *"Enter a support ticket number or brief summary of the decision. Do not include tokens, credentials, or private correspondence. This note is stored in the restricted administrator history."*
6. **Footer actions:**
   - `Cancel` (`type="button"`, `btn btn-outline-secondary`)
   - `Preview correction` (`type="button"`, `btn btn-primary`, `disabled` while form invalid, dirty record form, or preview request in flight; shows spinner + `Checking…` while running).

### 4.3 Step 2 — Dry-Run Preview (`POST /records/:oid/previews`)

Displays the server-verified preview without modifying any business state:

1. **Dry-run header badge:** `Dry run · No changes made yet` + expiry indicator (`Review expires at {{expiresAt}}` with live warning when `<2 minutes` remain and auto-transition to **Expired** state once `Date.now() >= expiresAt`).
2. **Target & Actor strip:**
   - `Record:` Title + `<code>OID</code>`
   - `Action:` Human-readable action name
   - `Applying as:` Server-returned actor display name / username + `Administrator`
3. **Before / Proposed After comparison table (`.rb-fs-diff`):**
   - 3-column table (`Field`, `Current`, `After apply`) showing only fields relevant to the action (e.g., `Status`, `Article ID`, `Owner account ID`, `Pending publication`, `Pending metadata`, `Receipt file ID / state`, `Queued work`).
   - At 360 px: stacked rows (`Field` header, `Current:` value, `After:` value).
4. **Verification checks & remaining uncertainty:**
   - Verified checks list (`.rb-admin-check.rb-admin-check-success` with `fa-check`): e.g. *"Permissions and brand verified"*, *"Article 12345678 verified under owner 40218"*, *"Size and MD5 matched receipt"*.
   - Warnings / remaining uncertainty (`.alert.alert-warning`): server-returned warnings (e.g., *"Processing may return to repair if Figshare rejects the next attempt."*).
5. **Work to be queued & subsequent manual step:**
   - Explicit box:
     - **Will queue:** e.g. `Sync work (+1) — worker will process on next run` OR `No work queued — publication request cleared only`.
     - **Next step:** e.g. `After applying, review the record and use Resume sync or save an eligible update when ready to publish again.`
6. **Recorded reason & attestations summary:** Read-only recap of the reason and confirmed attestations.
7. **Footer actions:**
   - `Cancel` (`btn btn-outline-secondary`)
   - `Edit` (`btn btn-outline-secondary` — returns to Step 1, invalidates preview, clears checkboxes)
   - `Apply correction` (`btn btn-primary` for `resume`, `link`, `bind-file`, `resume-upload`; `btn btn-danger` with explicit icon `fa-exclamation-triangle` for higher-impact overrides `reset-publish`, `confirm-metadata-settlement`, `relink` — see §9 conflict note). Disabled immediately on click to prevent double submission (`Applying…`).

### 4.4 Review & Apply Edge-Case States

| State | Trigger | UI presentation | Available actions |
| --- | --- | --- | --- |
| **Previewing** | `POST /previews` in flight | Controls disabled; `Preview correction` shows spinner + `Checking…` | Cancel (aborts request) |
| **Preview refused (400/422)** | Server rejects arguments or unmet evidence | Stay in Step 1; `.alert.alert-danger` (`role="alert"`) with mapped reason code + correlation ID; focus moves to alert | Fix inputs & retry preview, or Cancel |
| **Preview stale / conflict (409)** | Record, sync row, or lease changed since inspect | Discard preview; `.alert.alert-warning` (`role="alert"`): *"This record changed while you were reviewing. Refresh the status before starting a new preview."* | `Refresh status` (primary), `Cancel` |
| **Preview expired** | Client timer reaches `expiresAt` OR server returns `409 preview_expired` on apply | Disable `Apply correction`; `.alert.alert-warning`: *"This preview expired after 10 minutes. Refresh and run a new preview to apply."* | `Refresh status`, `Start new preview`, `Cancel` |
| **Denied (401 / 403 / 404)** | Session expired, role/edit access revoked, or CSRF failed | Discard preview; `.alert.alert-danger`: mapped message (§8). On 401, show `Sign in again` link (preserves OID in URL only—never reason/preview ID). | `Sign in again` / `Refresh status` / `Cancel` |
| **Applying** | `POST /apply` in flight | All buttons disabled; status banner `Applying correction… Do not close this tab.` | None (prevents duplicate submit) |
| **Lost response / network timeout** | `POST /apply` times out or drops connection | **Do NOT re-enable Apply or send a fresh command.** Show `.alert.alert-warning` (`role="alert"`): *"The connection dropped before the portal confirmed whether this correction was recorded. Check the outcome before retrying."* | `Check outcome` (calls `POST /records/:oid/outcome` with the same `previewId`) |
| **Outcome: `pending`** | `POST /outcome` returns `pending` | `.alert.alert-info`: *"This correction is still being processed. Wait a moment and check again."* | `Check outcome again` |
| **Outcome: `applied`** | `POST /apply` or `POST /outcome` returns `applied` | Close review; show `.alert.alert-success` (`role="status"`) with distinct queued-vs-completed wording (see below) + correction reference `<code>`. Refresh summary & open history. | `Dismiss` / continue |
| **Outcome: `rejected` / `expired`** | `POST /outcome` returns `rejected` or `expired` | Discard review; `.alert.alert-warning` with mapped reason code | `Refresh status` |
| **Outcome: `unresolved`** | `POST /outcome` returns `unresolved` (evidence aged out or unreadable) | `.alert.alert-danger` (`role="alert"`): *"The outcome of this correction could not be confirmed. Do not submit another correction automatically; refresh the record and check with support using reference `<code>previewId</code>`."* | `Refresh status` |

### 4.5 Queued-vs-Completed Outcome Wording (Mandatory Distinction)

Per `design.md` line 59, **never** label a queued operation as completed or published:

| Action applied | Exact outcome banner copy (`role="status"`) |
| --- | --- |
| `resume` | **Correction recorded. Sync queued.** A worker will process this record on its next run. |
| `reset-publish` | **Publication request cleared.** No sync was queued. Review the record and resume sync or save an eligible update when ready. |
| `confirm-metadata-settlement` | **Metadata settlement recorded. Fresh comparison queued.** A worker will compare local and remote metadata on its next run. |
| `link` | **Article binding recorded. Observation queued.** No publication was requested. |
| `relink` | **Article binding updated. Observation queued.** File ownership stays unchanged and no publication was requested. |
| `bind-file` | **File binding recorded. Sync queued.** A worker will verify and continue synchronisation. |
| `resume-upload` | **Upload resume approved. Sync queued.** Completed parts will be skipped by the worker. |

---

## 5. Surface 3 — Per-Action Forms (FA-10 to FA-13)

All four sub-forms render inside Step 1 of `rb-figshare-admin-review` (above the shared Reason textarea and Cancel/Preview buttons).

### 5.1 FA-10 · Confirm Curator Return (`reset-publish`)

- **Context facts panel (`<dl class="rb-fs-facts">`):**
  - `Article ID`: `<code>{{articleId}}</code>`
  - `Request generation`: `{{publish.generation}}`
  - `Submitted`: `<time>{{publish.submittedAt | figshareAdminDate}}</time>`
  - `Previous version`: `{{publish.previousVersion}}`
  - `Observed version`: `{{publish.observedVersion ?? 'None observed'}}`
  - `Recorded outcome`: `{{publish.outcome}}`
- **Guidance callout:**
  - If `publish.outcome !== 'rejected'`: `.alert.alert-warning` — *"Publication may still complete. Check with the curator or Figshare Support first. If a newer version is already visible on Figshare, cancel this form and use Resume sync instead. Only confirm a return if this exact request can no longer publish."*
  - If `publish.outcome === 'rejected'`: `.alert.alert-info` — *"The worker recorded a definitive rejection for this publication request. Clearing this request does not send a new publication; use Resume sync or save a corrected record afterwards."*
- **Arguments:** None (the server binds the decision to the reviewed submission internally).
- **Acknowledgement checkbox:**
  - Required **only** when `publish.outcome !== 'rejected'` (per `design.md` line 44):
  - `[ ] The curator or Figshare Support has confirmed that this exact publication request (generation {{generation}}, submitted {{submittedAt}}) was permanently returned or rejected and can no longer publish.`
- **Preview before/after:** `Pending publication: Generation {{gen}} ({{outcome}}) → Cleared`; `Queued work: None (manual Resume or eligible save required)`.

### 5.2 FA-11 · Confirm Metadata Settlement (`confirm-metadata-settlement`)

- **Visual separation from ordinary Resume:** Distinct section heading (`Metadata recovery`), distinct button label (`Confirm metadata settlement` vs `Resume sync`), and warning callout explaining why ordinary Resume does not clear `pendingMetadata`.
- **Context facts panel:**
  - `Article ID`: `<code>{{articleId}}</code>`
  - `Metadata attempt`: `<code>{{pendingMetadata.attemptShort}}</code>` (redacted/display-safe identifier from server)
  - `Worker lease`: `Inactive` (blocked if active)
- **Guidance callout (`.alert.alert-warning`):**
  - *"A previous worker lost its lease during a metadata update. A matching read from Figshare alone does not prove the old request has settled. Confirm that the previous worker has stopped and Figshare has confirmed this PUT can no longer modify the article."*
- **Arguments:** None (the server resolves the exact attempt ID internally).
- **Acknowledgement checkboxes (both initially unticked, both required):**
  1. `[ ] The previous worker process has stopped and cannot complete this metadata update.`
  2. `[ ] Figshare Support or provider evidence confirms this metadata PUT can no longer change article {{articleId}}.`
- **Preview before/after:** `Pending metadata attempt: Active → Cleared`; `Queued work: Fresh metadata comparison queued (+1)`.

### 5.3 FA-12 · Link Article (`link`) & Change Article Binding (`relink`)

- **Current binding banner (for `relink` only):**
  - Side-by-side comparison card (`Current binding` vs `Proposed binding` previewed live as the user types):
    - `Current article ID`: `<code>{{binding.articleId}}</code>`
    - `Current owner account ID`: `<code>{{binding.ownerId}}</code>`
- **Input fields (`.rb-admin-form-grid`):**
  1. **Figshare article ID** (`input type="text" inputmode="numeric" pattern="[0-9]+" autocomplete="off"`):
     - Required; digits only, bounded length (1–20 digits); trimmed on blur.
     - For `relink`: must differ from current `binding.articleId` (inline error: *"Enter a different Figshare article ID to change the binding."*).
  2. **Owner account ID** (`input type="text" inputmode="numeric" pattern="[0-9]+" autocomplete="off"`):
     - Required when server summary indicates `ownerIdRequiredForLink === true` (owner-based reads enabled for unbound/different article); optional otherwise.
     - Inline help text (`.rb-admin-hint`, **mandatory** per `design.md` line 29): *"Use the numeric Figshare owner account ID, not an author user ID. Linking does not transfer article ownership."*
- **Relink acknowledgement checkbox (`relink` only, initially unticked, required per `design.md` line 29):**
  - `[ ] I have verified that article {{proposedArticleId || 'the new article'}} is the intended target and understand this replaces binding {{currentArticleId}} without transferring ownership or publishing.`
- **Preview before/after:**
  - Side-by-side `Current` vs `Proposed` table: `Article ID`, `Owner account ID`, `Remote publication state` (verified read-only), `Queued work: Observation queued (no publication)`.

### 5.4 FA-13 · Bind Existing File (`bind-file`) & Resume Upload (`resume-upload`)

- **Guidance callout:**
  - For `bind-file`: `.alert.alert-info` — *"Use Bind existing file when the file is already completed and available on Figshare. Size and computed MD5 will be verified against the stored receipt."*
  - For `resume-upload`: `.alert.alert-warning` — *"Use Resume upload only for an interrupted hosted upload after stopping the previous uploader. If the file is already completed on Figshare, use Bind existing file instead."*
- **Input fields:**
  1. **Managed receipt** (`<select class="form-select">` bound to server's opaque `receiptRef`—never raw `receipt.key` or storage path):
     - Option label: `{{name}} · {{formattedSize}} · {{stateLabel}}` (+ `· File {{fileId}}` if present, + `· {{uploadedParts}} of {{totalParts}} parts` **only** if provider supplies part counts).
     - Pre-selected if triggered from a specific receipt row in the Managed Files table.
     - Receipts in `deleting` or `removed` state are excluded (or disabled with explanation).
  2. **Figshare file ID** (`input type="text" inputmode="numeric" pattern="[0-9]+" autocomplete="off"`):
     - Required; digits only, bounded length (1–20 digits). Pre-filled with `receipt.fileId` if already known on the receipt.
- **Acknowledgement checkbox (`resume-upload` only, initially unticked, required):**
  - `[ ] I have stopped the previous uploader and verified that file {{fileId || 'ID'}} belongs to this receipt on article {{articleId}}.`
- **Preview before/after:**
  - Shows verified remote check outcomes (`File ID matches`, `File size matches ({{size}})`, `Checksum matches receipt` — **never** displays raw MD5/SHA-256 digest, signed URLs, or storage paths), `Receipt state` before/after (`uploading → available` for `bind-file`, or `uploading → resume approved` for `resume-upload`), and `Queued work: Sync queued (+1)`.

---

## 6. Surface 4 — Operational Dashboard (`admin-figshare-sync`, FA-16)

### 6.1 Navigation, Shell & URL Rules

- **Sidebar placement:** `Administration → Integrations → Figshare synchronisation` (`id: 'figshare-sync'`, `labelKey: 'admin-nav-figshare-sync'`, `requiredRoles: ['Admin']`, gated by feature flag, disabled by default).
- **EJS shell:** `views/default/default/admin/integrations/figshare/sync.ejs` following `vocabularies.ejs` (uses `layout/start.ejs`, `layout/end.ejs`, `<admin-figshare-sync ngCspNonce="...">`, loading image, hashed bundles).
- **Breadcrumbs (`.rb-admin-crumbs`):** `Admin / Integrations / Figshare synchronisation`.
- **Page header (`.rb-admin-page-header`):**
  - `<h1>`: `Figshare synchronisation`
  - `<p>`: `Monitor queued deposits and resolve interrupted Figshare requests.`
  - `.rb-admin-page-actions`:
    - Link to `Publishing settings` (`/admin/appconfig/edit/figsharePublishing`, `.btn.btn-outline-secondary`)
    - `Refresh` button (`.btn.btn-outline-secondary`, `fa-refresh`) — refreshes local queue only; **zero Figshare API calls**.
- **Top-level tabs (`.nav.nav-tabs`, `role="tablist"`, `rbAdminTabs`):**
  1. `Sync queue` (always shown when admin feature is enabled)
  2. `Migration` (shown **only** when migration feature flag is also enabled for the brand)
- **Deep linking & state preservation (`design.md` line 18):**
  - URL query parameter carries **OID only** (e.g. `?oid=abc123`).
  - **Never** put reasons, credentials, preview IDs, or actions in the URL or `localStorage`/`sessionStorage`.
  - Filter state, cursor history stack, and list scroll position are held in component memory so clicking `← Back to queue` from an opened record returns to the exact filtered page and scroll offset, and triggers a silent background refresh of that page so updated statuses appear immediately.

### 6.2 Queue Tab Layout

1. **Status summary bar (`.rb-admin-stats`):**
   - Four interactive filter tiles (`<button type="button" class="rb-admin-stat" [attr.aria-pressed]="...">`):
     - `All records`
     - `Needs repair` (red icon/dot + `fa-exclamation-triangle`)
     - `Waiting` (amber icon/dot + `fa-clock-o`)
     - `Synced` (green icon/dot + `fa-check-circle`)
   - **Unavailable / partial totals handling (`design.md` line 115):**
     - When exact authorised counts are returned: display the numeric count in `<b>{{count}}</b>`.
     - When counts are omitted/unavailable: omit the numbers (show `—` or hide the numeric row) and display an info note above the table: *"Exact totals are unavailable for the current scope. Showing authorised rows on this page."* Never fabricate or show unauthorised counts.
2. **Filter bar (`<form class="rb-admin-filter-bar" rbAdminAutoFilter>`):**
   - **Search / Direct OID lookup (`.rb-admin-field.rb-admin-field-grow`):**
     - Label: `Search title, OID, or article ID`
     - `<input type="search" class="form-control">` with placeholder `Title, OID, or Figshare article ID`.
     - **Direct OID lookup helper:** When the user enters an exact OID that has no sync row yet, the table empty state (or a dedicated inline prompt) offers `Inspect OID "{{query}}"` (`btn btn-outline-primary`) which opens the shared record panel directly for that OID (subject to server 404/access check).
   - **Status select (`.rb-admin-field`):** `All statuses`, `Needs repair`, `Failed`, `Configuration error`, `Waiting`, `Retrying`, `Queued`, `Running`, `Synced`, `Cancelled`. (Synchronised with the summary tiles when a grouped filter is chosen.)
   - **Operation select (`.rb-admin-field`):** `All operations`, `Publication`, `Metadata`, `Files`, `Binding`.
   - **Publication select (`.rb-admin-field`):** `All publication states`, `Private`, `Pending`, `Published`, `Unknown`.
   - **Error category select (`.rb-admin-field`):** `All categories`, `Repair required`, `Configuration`, `Provider / network`, `Permissions`.
   - **Clear filters button (`.btn.rb-admin-ghost`):** Shown whenever any filter or search query is active.
3. **Queue table (`.card` + `.table-responsive` + `.table.table-hover`):**
   - Card header: `<h2>Synchronisation queue</h2>` + live region (`role="status" aria-live="polite"`) showing either `{{total | adminCount: 'record'}}` (when exact total is available) or `Showing {{rows.length}} records on this page` (when total is omitted).
   - Partial-results notice (when `partial === true`): `.alert.alert-info` inside card explaining results are partial.
   - **Default ordering:** Actionable repairs first, then stable OID order within each group (`design.md` line 115).
   - **Columns:**
     1. **Record:** Record title as `.rb-admin-list-name` button (opens record panel) + `.rb-admin-sub` line with `<code>OID</code> · Figshare <code>articleId</code>` (or `No article ID`).
     2. **Status:** `<rb-figshare-admin-status-badge>` + `.rb-admin-sub` concise reason (e.g., `Publication uncertain`, `Under curation`, `Worker active`).
     3. **Operation / Publication:** Concise text (e.g., `Publication · Uncertain`, `Files · Private`).
     4. **Last observation:** `<time>` (local + TZ) or `Never observed`.
     5. **Actions (`.rb-admin-actions-col`, sticky right on `<992px`):** `Open` button (`.btn.btn-sm.btn-outline-secondary`, `aria-label="Open Figshare controls for {{oid}}"`).

### 6.3 Cursor Pagination Footer

Because the API uses opaque cursor pagination (`cursor`, `limit`, default `25`, max `100`) and may omit exact totals, render a `.card-footer` with:
- Left: Range/page indicator (`Page {{pageIndex}} · {{rows.length}} records`, or `Showing {{start}}–{{end}} of {{total}}` if exact total is available).
- Centre/Right:
  - Page size `<select class="form-select">` (`25`, `50`, `100` per page, labelled `Rows per page`).
  - Cursor navigation (`<nav aria-label="Queue pagination"><ul class="pagination">`):
    - `‹ Previous` (enabled when client cursor stack has a previous cursor)
    - `Next ›` (enabled when server returned a non-null `nextCursor`)

### 6.4 Queue Tab States & Responsive Behaviour

| State | Presentation |
| --- | --- |
| **Loading (initial / filter change)** | Spinner + `Loading Figshare synchronisation queue…` (`role="status"`, `aria-busy="true"`). Controls disabled while loading. |
| **Empty (no filters)** | `.rb-admin-empty` with `fa-check-circle` — *"No Figshare synchronisation records found for this brand."* + direct OID lookup input/hint (*"To link a legacy record that has not synced yet, enter its OID in the search box."*). |
| **Empty (filters active)** | `.rb-admin-empty` with `fa-filter` — *"No records match the current filters."* + `Clear filters` button + (if query looks like an OID) `Inspect OID "{{query}}"` button. |
| **Error (401/403/503/network)** | `.alert.alert-danger` (`role="alert"`) with mapped message + `Retry` button. |
| **Record open** | Replaces queue list with `<rb-figshare-admin-panel [oid]="selectedOid" hostMode="dashboard" [collapsedByDefault]="false" (backToQueue)="closeRecord()">`. Focus moves to record heading; on `backToQueue`, focus returns to the row's `Open` button (or OID lookup input) and scroll position is restored. |

- **360 px:** Summary tiles render 2×2 (`grid-template-columns: repeat(2, 1fr)`). Filter bar stacks vertically, all inputs/selects `width: 100%`. Table hides `Operation / Publication` and `Last observation` columns (or scrolls horizontally via `.table-responsive` with sticky `Open` action column).
- **Tablet (576–991 px):** Summary tiles 2×2 or 4-across; filter bar wraps into 2 rows; sticky right Actions column (`admin.scss:511`).
- **Desktop (≥992 px):** Summary tiles 4-across; filter bar in 1 row; full 5-column table inside `1180px` `.rb-admin-wrap`.

---

## 7. Surface 5 — Migration Tab (FA-19)

Gated separately by the migration feature flag. Disabled when the storage adapter does not support scoped migration (`design.md` / `implementation-plan.md`).

### 7.1 Lifecycle Views

1. **Idle / Ready to scan:**
   - Info banner (`.alert.alert-info`): *"Scan legacy records in this brand to classify existing Figshare article IDs before importing bindings. Scanning is read-only and makes no changes to records or Figshare."*
   - Pause reminder (`.alert.alert-warning`): *"Before applying a migration report, pause Figshare publishing workers for this brand and allow active leases to drain."*
   - Primary CTA: `Scan legacy records` (`btn btn-primary`, calls `POST /api/figshare-admin/migrations`).
   - If a previous scan or job exists for this brand, automatically load its latest status (`GET /migrations/:id`) so leaving and reopening the tab never loses progress (`tasks.md` FA-19).
2. **Scanning (HTTP 202 async job):**
   - Status card (`role="status"`, `aria-live="polite"`, `aria-busy="true"`):
     - Spinner + `Scanning legacy records…`
     - Counts scanned so far (e.g. `{{processed}} records scanned`) + `Refresh status` button (manual refresh + polite bounded polling of local job status—never polls Figshare directly from the browser).
3. **Report ready (Reviewed set):**
   - Report metadata bar: `Report revision: <code>{{reportRevision}}</code>`, `Scanned at: <time>{{completedAt}}</time>`, `Expires at: <time>{{expiresAt}}</time>`.
   - **Summary stat cards (`.rb-admin-stats`):**
     - `Verified links` (green)
     - `Duplicate IDs (quarantine)` (red)
     - `Uncertain drafts (quarantine)` (red)
     - `Already bound` (neutral)
     - `Unavailable evidence` (amber — *"Read errors are never treated as proof that no article exists."*)
     - `Skipped` (neutral)
   - **Quarantine warning banner (`.alert.alert-danger` when duplicate IDs or uncertain drafts > 0):**
     - *"{{quarantineCount}} records will be marked as Needs repair (quarantined) for manual reconciliation. Duplicate bindings may conflict with records in this or another brand; conflicting identities are not exposed. No articles will be published."*
   - **Paged findings table (`.card` + cursor pagination):**
     - Category filter tabs/select (`All findings`, `Quarantine`, `Verified links`, `Unavailable`, `Already bound`, `Skipped`).
     - Columns: `Record (OID & Title)`, `Article ID`, `Classification` (badge), `Proposed action` (`Import verified binding`, `Quarantine for repair`, `No change`, `Skip`), `Detail` (safe reason code text, never raw provider error or other brand's OID).
   - **Apply approval section (`.rb-admin-form-section`):**
     - Disabled if `reportExpired === true` (with banner: *"This report has expired. Run a new scan before applying."*) or if another migration apply is active for this brand.
     - Required unticked checkbox: `[ ] I have paused all Figshare publishing workers for this brand, reviewed the migration findings including quarantined records, and understand that stopping later cannot undo already committed rows.`
     - Required Reason textarea (`1–400` trimmed chars, no control chars): `Reason or change reference`.
     - Actions: `Run new scan` (`btn-outline-secondary`) and `Apply reviewed migration` (`btn-danger` with `fa-exclamation-triangle`, calls `POST /migrations/:id/apply` with `reportRevision`, `reason`, `pauseAcknowledged: true`).
4. **Applying / Progress view (HTTP 202 async maintenance job):**
   - Progress card (`role="status"`, `aria-live="polite"`):
     - Native `<progress class="rb-fs-progress" [value]="appliedCount" [max]="totalTargetCount">` (CSP-safe, no inline width style) + text `{{appliedCount}} of {{totalTargetCount}} records processed`.
     - Live breakdown badges: `Committed: N`, `Quarantined: N`, `Skipped: N`, `Failed: N`, `Remaining: N`.
     - **Stop button:** `Stop after current record` (`btn btn-outline-danger`, calls `POST /migrations/:id/stop` with `jobRevision`).
     - Once stop is requested: button disables with label `Stopping at safe boundary…` and info notice: *"Stop requested. Already committed rows remain saved; stopping cannot undo committed changes."*
5. **Completed / Stopped / Partial results view:**
   - **Clean completion:** `.alert.alert-success` — *"Migration finished. {{committed}} bindings imported, {{quarantined}} quarantined for review, {{skipped}} skipped."*
   - **Stopped or partial completion (`failed > 0` or `remaining > 0`):** `.alert.alert-warning` — *"Migration stopped with partial results. {{committed}} committed, {{quarantined}} quarantined, {{skipped}} skipped, {{failed}} failed, {{remaining}} remaining. Committed rows are preserved; review skipped or failed rows below."*
   - Paged results table with per-row outcome (`Committed`, `Quarantined`, `Skipped — busy`, `Skipped — changed`, `Skipped — access revoked`, `Failed`) and safe reason message.
   - Footer actions: `Back to sync queue`, `Run new scan` (for remaining/new records).

---

## 8. Server Reason Codes & Proposed Translation Keys

All user-facing text lives in `language-defaults/en/translation.json` under the `figshare-admin-*` namespace (no `@` prefix, matching `figshare-vocab-*` and `admin-*`).

### 8.1 HTTP Status & Common Error Code Mapping

| HTTP / Server code | Translation key | Exact English copy |
| --- | --- | --- |
| `400` / `invalid_input` | `figshare-admin-error-invalid-input` | `Some fields are invalid. Check the highlighted inputs and try again.` |
| `401` / `unauthenticated` | `figshare-admin-error-session-expired` | `Your session has expired. Sign in again to continue.` |
| `403` / `forbidden_role` | `figshare-admin-error-forbidden` | `You need the brand Administrator role to use Figshare administration.` |
| `403` / `csrf_invalid` | `figshare-admin-error-csrf` | `Your security token expired. Refresh the page and try again.` |
| `404` / `record_not_found` | `figshare-admin-error-not-found` | `This record could not be found or you do not have edit access to it.` |
| `409` / `stale_snapshot` | `figshare-admin-error-stale` | `This record changed while you were reviewing. Refresh the status before starting a new preview.` |
| `409` / `lease_active` | `figshare-admin-error-lease-active` | `A worker is currently updating this record. Wait for the lease to release or pause processing, then refresh.` |
| `409` / `preview_expired` | `figshare-admin-error-preview-expired` | `This preview expired after 10 minutes. Refresh the status and run a new preview.` |
| `409` / `preview_consumed` | `figshare-admin-error-preview-consumed` | `This preview has already been used. Refresh the status to see the latest result.` |
| `409` / `migration_active` | `figshare-admin-error-migration-active` | `Another migration job is already running for this brand.` |
| `422` / `evidence_unmet` | `figshare-admin-error-evidence-unmet` | `Required verification checks did not pass. Review the details below before trying again.` |
| `429` / `rate_limited` | `figshare-admin-error-rate-limited` | `Too many requests. Wait a moment and try again.` |
| `503` / `provider_unavailable` | `figshare-admin-error-provider-unavailable` | `Figshare could not be reached. No local changes were made. Try again shortly.` |
| `503` / `feature_disabled` | `figshare-admin-error-disabled` | `Figshare administration is not enabled for this brand.` |
| `503` / `storage_unsupported` | `figshare-admin-error-migration-unsupported` | `Web migration is unavailable for the current storage configuration.` |
| Correlation footer | `figshare-admin-error-correlation` | `Reference: {{correlationId}}` |

### 8.2 Domain Block & Waiting Reason Code Mapping

| Server code | Translation key | Blocking condition & safest next action copy |
| --- | --- | --- |
| `unresolved_create` | `figshare-admin-block-unresolved-create` | `A draft may already exist on Figshare. Run Reconcile draft under the original account before linking or creating anything.` |
| `uncertain_publication` | `figshare-admin-block-uncertain-publish` | `Publication may still complete. Check with the curator. If a new version is visible, resume the check. Only confirm a return if this request can no longer publish.` |
| `curation_locked` | `figshare-admin-block-curation-locked` | `This article is locked under Figshare curation. Wait for the curator to finish; changes and resets are blocked while locked.` |
| `newer_version_visible` | `figshare-admin-block-newer-version` | `A newer published version is already visible on Figshare. Use Resume sync to record the observation instead of clearing the request.` |
| `pending_metadata` | `figshare-admin-block-pending-metadata` | `A previous worker lost its lease during a metadata update. Confirm settlement with Figshare after stopping the old worker before allowing another write.` |
| `interrupted_upload` | `figshare-admin-block-interrupted-upload` | `A managed file upload was interrupted. Stop the previous uploader, verify the file on Figshare, then bind a completed file or resume the upload.` |
| `pending_file_delete` | `figshare-admin-block-pending-delete` | `This file is targeted by an unresolved deletion and cannot be reused. Wait for deletion to finish, then resume.` |
| `duplicate_binding` | `figshare-admin-block-duplicate-binding` | `This Figshare article ID is already bound to another record. Resolve the conflict before linking.` |
| `owner_id_required` | `figshare-admin-block-owner-required` | `Owner-based reads are enabled. Enter the numeric Figshare owner account ID (not an author user ID).` |
| `owner_mismatch` | `figshare-admin-block-owner-mismatch` | `The remote article owner does not match the supplied or verified owner account. Linking cannot transfer ownership.` |
| `account_mismatch` | `figshare-admin-block-account-mismatch` | `The configured Figshare API environment or account differs from the stored binding. Reconcile configuration before repairing.` |
| `missing_sync_policy` | `figshare-admin-block-missing-policy` | `No authorised source sync policy exists for this record. Save the record through an eligible workflow state first.` |
| `active_receipts_block_relink` | `figshare-admin-block-relink-receipts` | `Managed file receipts exist for the current article. Reconcile or remove those files before changing the article binding.` |
| `file_descriptor_mismatch` | `figshare-admin-block-file-mismatch` | `The remote file size or checksum does not match the stored receipt.` |
| `file_not_completed` | `figshare-admin-block-file-not-completed` | `This file is not completed on Figshare yet. Stop the previous uploader and use Resume upload instead of Bind existing file.` |
| `configuration_unavailable` | `figshare-admin-block-config-unavailable` | `Figshare publishing configuration is missing or incomplete for this record.` |

### 8.3 Core UI Labels & Navigation Keys (Summary)

- Navigation: `admin-nav-figshare-sync`: `"Figshare synchronisation"`
- Tabs: `figshare-admin-tab-queue`: `"Sync queue"`, `figshare-admin-tab-migration`: `"Migration"`
- Panel header: `figshare-admin-panel-title`: `"Figshare administration"`, `figshare-admin-panel-show`: `"Show controls"`, `figshare-admin-panel-hide`: `"Hide controls"`
- Actions: `figshare-admin-action-refresh`: `"Refresh status"`, `figshare-admin-action-reconcile`: `"Reconcile draft"`, `figshare-admin-action-resume`: `"Resume sync"`, `figshare-admin-action-reset-publish`: `"Confirm curator return"`, `figshare-admin-action-settle-metadata`: `"Confirm metadata settlement"`, `figshare-admin-action-link`: `"Link article"`, `figshare-admin-action-relink`: `"Change binding"`, `figshare-admin-action-bind-file`: `"Bind existing file"`, `figshare-admin-action-resume-upload`: `"Resume upload"`
- Review: `figshare-admin-review-preview-btn`: `"Preview correction"`, `figshare-admin-review-edit-btn`: `"Edit"`, `figshare-admin-review-cancel-btn`: `"Cancel"`, `figshare-admin-review-apply-btn`: `"Apply correction"`, `figshare-admin-review-dry-run`: `"Dry run · No changes made yet"`, `figshare-admin-review-check-outcome`: `"Check outcome"`
- Outcomes: `figshare-admin-outcome-resume`: `"Correction recorded. Sync queued."`, `figshare-admin-outcome-reset-publish`: `"Publication request cleared. Resume when ready."`, `figshare-admin-outcome-settle-metadata`: `"Metadata settlement recorded. Fresh comparison queued."`, `figshare-admin-outcome-link`: `"Article binding recorded. Observation queued."`, `figshare-admin-outcome-relink`: `"Article binding updated. Observation queued."`, `figshare-admin-outcome-bind-file`: `"File binding recorded. Sync queued."`, `figshare-admin-outcome-resume-upload`: `"Upload resume approved. Sync queued."`

---

## 9. Flagged Conflicts & Open Questions

Per the brief, conflicts between [`design.md`](design.md) (authoritative), [`figshare-admin.html`](../figshare-reliability/mocks/figshare-admin.html), and existing portal components are flagged here rather than silently resolved:

1. **Prototype vs. `design.md` — `relink` acknowledgement:** The interactive prototype omits an attestation checkbox for `relink`, whereas `design.md` (line 29) requires explicit acknowledgement alongside the old/new comparison. **Design follows `design.md`** (§5.3).
2. **Prototype vs. `design.md` — `reset-publish` when worker recorded definitive rejection:** The prototype always requires the return checkbox. `design.md` (line 44) waives external confirmation when the worker recorded `outcome === 'rejected'`. **Design follows `design.md`** (§5.1).
3. **Prototype vs. `admin.scss` — Red danger button on all Apply actions:** The prototype styles Apply as `.danger` for every action including `resume`. In `assets/styles/admin.scss:207`, `.rb-admin-danger-confirm` is scoped to destructive modal dialogs only. **Design uses `.btn-primary` for standard/additive actions** (`resume`, `link`, `bind-file`, `resume-upload`) and **`.btn-danger` for state overrides/bulk actions** (`reset-publish`, `confirm-metadata-settlement`, `relink`, `migrate`). Confirm whether engineering wants `.btn-danger` or `.btn-primary` for overrides in inline review panels.
4. **Existing `AdminDatePipe` vs. `design.md` timezone requirement:** `portal-ng-common`'s `AdminDateService` / `AdminDatePipe` formats `dd/MM/yyyy HH:mm` with **no timezone abbreviation**, whereas `design.md` (line 123) explicitly requires *"local dates with timezone"*. **Resolution needed in FA-05:** add a `figshareAdminDate` pipe (or optional `includeTimezone` parameter on `AdminDateService.format`) rather than altering all existing admin pages.
5. **Existing `rb-admin-pager` / `rb-admin-list-footer` vs. cursor pagination:** Both existing components require numeric `page`, `totalPages`, and `total`. `design.md` (line 115) requires opaque cursor pagination and graceful operation when exact authorised totals are omitted. **Design specifies a dedicated cursor-pager footer** reusing `.card-footer` and `.pagination` styles (§6.3).
6. **Web action key for metadata settlement:** `design.md` (line 103) states *"Represent ordinary resume and settlement as distinct web actions"*, while `admin.ts` uses `resume --settled-metadata`. Confirm exact API action enum string (`confirm-metadata-settlement` vs `settle-metadata`) during FA-02/FA-03 so FA-11 matches the backend schema.
7. **Runbook link target:** `design.md` (line 57) asks to *"Show pause and drain instructions from the runbook before repair."* Confirm whether the UI should render concise inline instructions only, or also link to an institutional/docs URL configured in brand settings.

## Orchestrator decisions on open questions

1. **Relink acknowledgement.** Follow `design.md`: relink requires an explicit acknowledgement next to the old and new comparison.
2. **Definitive rejection.** Follow `design.md`: when the worker recorded a definitive rejection, the return confirmation checkbox is not required.
3. **Apply button tone.** Use `.btn-primary` for resume, reconcile follow-up, link, bind-file and resume-upload. Use `.btn-danger` for confirmed-return, metadata settlement, relink and migration apply.
4. **Timezones.** Add an opt-in timezone display to the existing `AdminDateService` / `AdminDatePipe`. Don't create a separate pipe.
5. **Cursor paging.** Build a small cursor pager from the existing `.card-footer` and `.pagination` classes. Leave the numeric pagers unchanged.
6. **Web action identifiers.** Use one closed set everywhere (API, client, translations): `inspect`, `reconcile`, `resume`, `confirm-publication-return`, `confirm-metadata-settlement`, `link`, `relink`, `bind-file`, `resume-upload`, `migrate`. Map these to the CLI commands and options in the service adapter. `abandon` is rejected at the boundary.
7. **Runbook.** Show pause and drain instructions inline only. Don't add a configurable link.
