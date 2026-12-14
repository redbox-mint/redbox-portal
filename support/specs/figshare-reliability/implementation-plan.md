# Figshare synchronisation reliability plan

Proposed for `develop` at `ea01c2b67` on 15 December 2026. Track delivery in the
[task list](tasks.md). See the [verification record](../../figshare/VERIFICATION.md#figshare-reliability-review-15-december-2026) for results and rollout gates.

## Outcomes

1. A researcher can repeat a URL or save the same record again without triggering
   duplicate uploads or an unnecessary repair.
2. A lost response cannot silently turn into a second draft through ordinary
   retries, a newer save or an operator following the recovery instructions.
3. A maintainer can reproduce failures involving saves, workers, Figshare and
   operators, and tell which guarantees depend on Figshare behaviour.

Start with the link fix and the recovery investigation. Neither needs new
test tooling. Then add generated tests against the implementation and a small
Quint specification for the decisions that depend on incomplete information.
Keep the existing Mongo and controlled HTTP suites as the integration checks.

Read the [queued sync runbook](../../wiki/Figshare-Queued-Synchronisation.md),
[previous verification](../../figshare/VERIFICATION.md) and
[test guide](../../wiki/ReDBox-Automated-Tests.md). Paths below are relative to
the repository root. The [worker modules](../../../packages/redbox-core/src/services/figshare-v2/)
and [service tests](../../../packages/redbox-core/test/services/) are the main change areas.

## 1. Fix duplicate selected links (FS-01 and FS-02)

**Reproduced against TypeScript.** Tear and fast-check both reduced the failure
to two selected URL rows on an article with no files. The fast-check 4.11.0 run
used seed `1234`, path `0:1:4`, an array of zero to ten integers from zero to
five mapped to URLs, and two consecutive syncs per case. All 500 cases passed
when the harness removed duplicates. That control isolates the trigger. Keep
duplicates in the regression inputs.

```json
[
  { "type": "url", "selected": true, "location": "https://example.org/0" },
  { "type": "url", "selected": true, "location": "https://example.org/0" }
]
```

The existing [service test](../../../packages/redbox-core/test/services/FigshareService.test.ts)
exercises `syncAssetsPhase`. The worker calls
[`mirrorManagedAssets`](../../../packages/redbox-core/src/services/figshare-v2/managed-assets.ts).
That function fetches a snapshot, creates the first link and records its receipt.
The second row checks the new receipt against the old snapshot and throws
`Uncertain linked file initialisation requires repair`. The worker treats that
as terminal.

Add the example to [managed asset tests](../../../packages/redbox-core/test/services/figshare-managed-assets.test.ts).
Return a fresh copy of the file listing on each read. Record POSTs, DELETEs,
remote files and persisted receipts independently. In the queued link loop,
process each exact selected URL once per invocation, after eligibility and
hosted-file precedence are established. Keep the original rows for metadata.
Do not normalise paths, query strings or trailing slashes. Verify pre-existing
receipts on the first occurrence, including when the remote file is missing.

Check first sync, unchanged sync, removal of one copy and removal of the last
copy. Expect one create, one receipt, no further writes until final deselection,
then one deletion only for an owned link. A legacy link without a receipt must
survive. A lost create response must still block a blind second POST. Exercise
the worker too, checking it advances past assets without `repair_required`.

## 2. Resolve uncertain creation safely (FS-03 through FS-05)

**Model counterexample, pending implementation verification.** Quint simulation
and TLC found a path to two drafts for one record. The experiment allowed one
manual recovery and a delay between remote creation and account visibility.
It did not measure institutional Figshare consistency or execute the worker.

| Step | What actually happened | What ReDBox can observe |
| --- | --- | --- |
| Submit | Figshare commits the draft. The response is lost. | A saved create token and no verified article ID |
| Reconcile | The draft is still hidden. | No exact token match under the original account |
| Abandon | An operator applies `abandon-create`. | The local create evidence is cleared |
| Resume | A worker receives a fresh request. | No binding or create evidence |
| Create again | The second POST succeeds. | One bound article, two remote drafts |

### Reproduce the boundary

Extend the existing [queued worker harness](../../../packages/redbox-core/test/services/figshare-queued.test.ts).
Combine its delayed-visibility and abandonment cases. Keep the original article
in `articles` while `hideArticles` is true. Simulate a committed POST followed by
a dropped reply and separately the existing post-commit HTTP error. Run through
the real store, worker and [admin service](../../../packages/redbox-core/src/services/figshare-v2/admin.ts).
Capture the baseline trace before changing behaviour. Check both `resume` and a
new eligible save. Restore visibility before resume in one trace and after the
next worker attempt in another. Count all article POSTs and remote drafts,
including hidden ones. If the implementation blocks a trace, identify the guard
and correct the model.

Use two indistinguishable cases as the central test. A request never committed
and a committed but hidden draft can both return an empty list. The worker and
operator must get identical evidence in both cases. The fixture alone knows
which happened.

### Proposed recovery policy

| Evidence | Permitted outcome |
| --- | --- |
| Transport guard refused before sending | Clear only that unsent attempt. Allow a later eligible request. |
| Exactly one verified token match | Recover its ID under the persisted API, account and owner. Reuse the draft and preserve any prior failed outcome as required. |
| Multiple matches, wrong context, failed lookup or no visible match after possible submission | Retain evidence and expose actionable repair status. Reconciliation may read again. Block a fresh create. |
| Independent, authoritative evidence that the request cannot create a draft | Permit a reviewed, audited abandonment tied to that attempt, followed by a separate resume or save. |

**Before changing the CLI**, establish what evidence Figshare actually provides.
Check the API contract and institutional support process for request
status or idempotency guarantees. Record the source and scope of each guarantee.
Elapsed time, repeated empty listings, a 404 or an operator confirmation alone
cannot establish non-creation. The experimental stronger model read the actual
remote draft count. Production cannot assume access to that information.

If no authoritative mechanism exists, the proposed default is to refuse
ambiguous abandonment, preserve the token and direct the operator to reconcile
or seek institutional support. This can leave a genuine failed request in
repair. Document that trade-off and get the recovery policy agreed before
rollout. Treat any policy allowing an explicit duplicate risk as a separate
decision with its own audit trail and weaker guarantee. Avoid adding a bypass
as part of the testing work.

Keep inspect, reconcile and dry runs read-only. Recheck the same token, binding,
current permissions and lease at apply time. Preserve compatibility with
existing unresolved rows. Update worker guidance, [CLI help](../../figshare/admin.js),
operator instructions and tests together. Do not expose recovery tokens or
private account details in researcher-facing status.

## 3. Expand implementation coverage (FS-06 through FS-09)

Use [fast-check](https://fast-check.dev/docs/introduction/) inside the existing
Mocha suite. Pin the tested version `4.11.0` as a development dependency in
`packages/redbox-core` and update its lockfile. Keep helpers under
`packages/redbox-core/test/services/figshare-v2/`. Start each run and shrink
attempt with clean state. Compare observable results with simple rules
independent of the implementation. For example, derive expected links from the
input rows. The production selection helper is part of what the test exercises.

| Area | Vary or interrupt | Check after each relevant action |
| --- | --- | --- |
| Links and hosted assets | Duplicates, ignored rows, hosted precedence, same name with new bytes, interrupted multipart uploads | Exact links converge, unchanged content is reused, uncertain uploads are reconciled and foreign files survive |
| Intent and delivery | Overlapping saves, failed hooks, import before acknowledgement, dropped jobs, dispatch cooldown, two workers | Only ready work imports, old completion preserves newer work, at most one keyed pending delivery per brand and OID. Running and completed jobs are separate. |
| Leases and identity | Expiry during HTTP, late replies, changed investigator, wrong token account, duplicate owner matches | A stale owner cannot checkpoint or start another mutation. Reconcile in-flight effects under the original context. Fail closed on ambiguity. |
| Publication and cleanup | Lost publish reply, delayed version, newer save, curator return, lock, manual mode, embargo, changed local bytes | Distinguish acceptance from publication. No submission in manual mode or under lock. Only project verified accessible matching files. Retain local bytes. |

Use `fc.commands` and `fc.asyncModelRun` for short action sequences. For races,
pause at explicit request, response and checkpoint boundaries. Use the scheduler
only for promises the harness controls. Assert actual Mongo indexes, conditional
writes and Agenda behaviour in the existing disposable database suites. Keep
source generation separate from per-kind request counts. Verify
`processed <= requested` for sync, cleanup and observe independently.

Include a dedicated review of `reset-publish` and the newer-generation branch in
[worker.ts](../../../packages/redbox-core/src/services/figshare-v2/worker.ts).
Test a delayed successful publish alongside a genuine curator return. Preserve
legitimate resubmission and record any missing remote guarantee before changing
policy. Treat this as an investigation.

## 4. Check the recovery design (FS-10 and FS-11)

Keep one versioned [Quint](https://quint.sh/docs/getting-started) model under
`support/figshare/models/`. Use an isolated, locked tool package with
`@informalsystems/quint` pinned to `0.35.0` and the TLC backend. Record the Java
and Apalache versions used in CI. Avoid maintaining a second hand-written TLA+
specification of the same behaviour.

Start with one record, at most two attempts, one operator and one response loss.
Separate remote truth, listing visibility, stored create evidence and local
binding. Model commit and reply separately. Let only the invariant see hidden
drafts. If an absence signal is modelled, name its provider and state exactly
when the signal is trustworthy. Add a transition for an old request completing
after local cancellation. Check that ordinary recovery creates at most one
remote draft and that a binding always refers to a verified matching draft.

Retain the original unsafe rule as a negative test. Check that TLC finds the
expected counterexample and that the chosen policy passes exhaustive exploration
within the recorded bounds. Reach both successful recovery and unresolved repair
to rule out a model that simply disables progress. Separately check progress
under explicit assumptions about worker scheduling, eventual visibility and
successful reads. Without those assumptions, persistent uncertainty is allowed.
Record state counts, bounds, assumptions and any inconclusive result.

Translate each useful trace into a named deterministic Mocha test using the real
entry points. Map each model action to a fixture operation and compare the
resulting evidence, status and external calls. Keep a short trace-to-test index.
Expand to lease handover or publication in separate small models only if this
pilot reveals additional decisions worth checking.

## 5. Verification and release (FS-12 and FS-13)

After the repository's normal dependency setup, run from the root against a
disposable Mongo instance. The two environment variables select different suites.
The shell checks prevent an unset URI from silently skipping a suite.

```sh
(
  set -e
  : "${FIGSHARE_TEST_MONGO_URI:?Set a disposable worker test Mongo URI}"
  : "${MONGO_TEST_URL:?Set a disposable storage test Mongo URI}"
  export FIGSHARE_TEST_MONGO_URI MONGO_TEST_URL
  npm run compile:core
  npm --prefix packages/redbox-core test -- --grep '[Ff]igshare' --fail-zero
  npm --prefix packages/sails-hook-redbox-storage-mongo test -- --grep 'Atomic Figshare' --fail-zero
)
```

For the proposed model, run from `support/figshare/models/` after installation.
Use simulation for quick feedback and TLC for the finite-state check.

```sh
./node_modules/.bin/quint run Recovery.qnt --invariant=noDuplicates --backend=typescript --seed=1234
./node_modules/.bin/quint verify Recovery.qnt --invariant=noDuplicates --backend=tlc
```

Start pull requests with 100 cases per inexpensive property and 20 sequences
of up to 10 actions per stateful property. Measure runtime before increasing
these proposed budgets. Run stable regression examples on every change. Run
larger rotating seeds on a schedule and TLC when recovery rules or models change.
Report seed, shrink path, command replay path where applicable, tool versions,
test name and sanitised trace. Verify replay on a clean run. A timeout, tool
failure, skipped suite or unvisited critical branch is incomplete evidence.

Before releasing a behaviour change, run the full affected package suites,
record CI results and update the operator runbook in the wiki submodule. Use
authorised private staging records for checks that require real institution
permissions, listing behaviour, version visibility or download access. Keep
live credentials and publication out of routine CI. A staging observation alone
cannot establish a consistency guarantee.

Record residual risks and the affected version in [verification evidence](../../figshare/VERIFICATION.md).
If duplicate creation is suspected, pause processing for the affected brand,
retain intents, receipts and create evidence, and reconcile before resuming.
Check older-worker compatibility before rollback. Never automatically delete
suspected duplicate drafts or clear unresolved evidence during rollback.
