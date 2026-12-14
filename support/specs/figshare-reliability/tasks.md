# Figshare reliability tasks

Use the [implementation plan](implementation-plan.md) for the examples,
recovery decision, test commands and release checks. Local implementation and
verification are complete through FS-11. Release still needs the institutional
owner to accept the fail-closed policy, assess publication risk and complete
private staging. Hosted package and model checks passed. Scheduled exploration and replay from a hosted report remain outstanding.
Tick a task when its acceptance checks pass and append a link to the test,
decision or CI evidence. Keep failures reproducible with synthetic data.

**Start with FS-01 and FS-03.** The link fix can ship while the recovery
policy is being investigated. Neither investigation depends on adopting
fast-check or Quint.

## First fixes and recovery decision

- [x] **FS-01 · Reproduce duplicate links in the queued asset path** — No dependencies.
  - Add the two-row example to [figshare-managed-assets.test.ts](../../../packages/redbox-core/test/services/figshare-managed-assets.test.ts).
    Return a snapshot from each list operation. Record creates, deletes and receipts.
  - Confirm the first sync fails on the second row with the repair error. Check
    a single URL and two distinct URLs as controls. Keep the existing
    `syncAssetsPhase` test green. Submit the failing example with FS-02.
  - [Snapshot regression](../../../packages/redbox-core/test/services/figshare-managed-assets.test.ts)

- [x] **FS-02 · Process each eligible exact URL once** — Requires FS-01.
  - Update [managed-assets.ts](../../../packages/redbox-core/src/services/figshare-v2/managed-assets.ts).
    Preserve the source rows, exact URL comparisons, hosted-file precedence
    and verification of receipts from previous runs.
  - Verify one create and one receipt, zero additional mutations on repeat
    sync or partial deselection, and one owned deletion on final deselection.
    Check foreign links, missing remote files and lost responses.
  - Exercise the queued worker with two identical selected URLs. Confirm no
    terminal repair, no duplicate POST and no additional mutation on re-save.
  - [Queued worker and unchanged save](../../../packages/redbox-core/test/services/figshare-queued.test.ts)

- [x] **FS-03 · Replay the hidden-draft sequence** — No dependencies.
  - Extend [figshare-queued.test.ts](../../../packages/redbox-core/test/services/figshare-queued.test.ts)
    with committed-but-hidden and never-committed requests. Preserve hidden
    articles in the fixture. Exercise the real admin dry run and apply paths.
  - Cover a lost response and a post-commit error, visibility returning at
    different times, a subsequent `resume` and a new eligible save.
  - Record token retention, binding, status, POST count and total remote drafts
    before and after each step. Identify any guard that prevents the model
    trace. Keep a deterministic regression for the selected policy with FS-05.
  - [Baseline HTTP and Mongo traces](../../figshare/VERIFICATION.md#reproductions-before-changing-production-code)

- [x] **FS-04 · Decide what permits abandonment** — Requires FS-03.
  - Check Figshare's documented guarantees and available institutional support
    evidence. Record how to handle a pending request that can still complete.
  - Document permitted actions for unsent, hidden, uniquely matched, ambiguous
    and conclusively failed attempts. Identify how an operator can progress
    when a draft never appears. Record the decision and residual risk.
  - Acceptance requires a usable recovery procedure even when authoritative
    evidence is unavailable. An empty listing alone cannot authorise an
    automatic retry of a possibly committed create.
  - [Provider evidence and decision](../../figshare/VERIFICATION.md#recovery-decision-for-this-branch)

- [x] **FS-05 · Enforce the agreed recovery policy end to end** — Requires FS-04.
  - Align [admin.ts](../../../packages/redbox-core/src/services/figshare-v2/admin.ts),
    [worker.ts](../../../packages/redbox-core/src/services/figshare-v2/worker.ts),
    [identity.ts](../../../packages/redbox-core/src/services/figshare-v2/identity.ts),
    CLI guidance and the [operator runbook](../../wiki/Figshare-Queued-Synchronisation.md).
    Include handling for existing uncertain records and guidance for records
    already in repair after duplicate URLs.
  - Verify no fresh POST for an unresolved hidden draft, successful recovery
    when it appears, and a permitted retry for a known unsent request. Exercise
    wrong owner, multiple matches, changed token and concurrent lease acquisition.
  - Confirm dry runs make no changes. Applied corrections must be attributable
    to the operator. Check that user-facing status gives a safe next action.
  - [Operator procedure](../../wiki/Figshare-Queued-Synchronisation.md#repair-a-draft-or-a-repeated-link)

## Generated implementation tests

- [x] **FS-06 · Introduce repeatable fast-check tests** — No dependencies.
  - Pin `fast-check` to `4.11.0` in the [core development dependencies](../../../packages/redbox-core/package.json)
    and update the package lock. Explain the dependency in the change description.
  - Add a small Mocha helper for run budgets and seed/path replay. Reset
    fixtures between generated cases and shrink attempts. Demonstrate that
    an intentionally failing example shrinks and replays in a fresh process.
    Remove the deliberate fault before merging.
  - [Shrinking and replay results](../../figshare/VERIFICATION.md#replaying-generated-tests)

- [x] **FS-07 · Exercise asset reconciliation and cleanup** — Requires FS-02 and FS-06.
  - Generate selected, ignored and repeated URLs, query variants, hosted files
    and foreign remote files. Include same-name changed content, interrupted
    initialisation, multipart failures and repeated synchronisation.
  - Assert the final remote set and mutation counts independently. Check that
    only owned files are removed, local bytes survive and cleanup waits for
    verified matching public access without embargo. Save minimal failures
    as fixed examples.
  - [Generated asset and fixed cleanup tests](../../../packages/redbox-core/test/services/figshare-managed-assets.test.ts)

- [x] **FS-08 · Exercise saves, delivery and worker handover** — Requires FS-06.
  - Generate bounded sequences of overlapping saves, hook failure, import,
    lost acknowledgement, dispatch, dropped delivery, expiry and late completion.
    Pause at controlled requests or checkpoints instead of sleeping.
  - Assert request counters and pending work per kind, single pending delivery
    per key and rejection of stale writes. Demonstrate recovery after the last
    transient fault by driving dispatch and workers until the expected outcome.
  - Replay representative races against real Mongo and Agenda. Cover the
    [storage intent suite](../../../packages/sails-hook-redbox-storage-mongo/test/integration/FigshareIntent.test.ts)
    as well as the worker. Check that independent records can progress.
  - [Generated delivery commands](../../../packages/redbox-core/test/services/figshare-v2/delivery.ts)

- [x] **FS-09 · Exercise identity, publication and workflow outcomes** — Requires FS-06.
  - Vary account and author IDs, owner changes, ambiguous matches and API
    context. Verify the correct actor by operation and no API credentials on
    binary upload requests.
  - Combine a lost publish reply with delayed public visibility, newer saves,
    `reset-publish`, curation locks and a real curator return. Record the
    evidence allowing each resubmission. File a reproducible case for any
    unresolved ambiguity and assess it before release.
  - Verify manual mode never submits, quiet polling preserves retry budgets,
    workflow waits for confirmed publication and a concurrent edit survives
    a stale background projection.
  - [Publication findings](../../figshare/VERIFICATION.md#additional-findings)

## Formal model and implementation agreement

- [x] **FS-10 · Check the bounded create-recovery model** — Requires FS-03 and FS-04.
  - Add `Recovery.qnt` and a pinned, isolated tool setup under
    `support/figshare/models/`. Document installation, simulation, TLC checks
    and the model bounds. Keep remote truth separate from observable evidence.
  - Reproduce the unsafe abandonment trace as a negative control. Check the
    selected policy for duplicate drafts and invalid bindings. Show reachable
    successful recovery and unresolved repair, plus progress under the stated
    fairness and visibility assumptions. Record results and limitations.
  - [Exhaustive and temporal checks](../../figshare/models/README.md#scope-and-results)

- [x] **FS-11 · Replay model findings against ReDBox** — Requires FS-05 and FS-10.
  - Map each significant trace to a named controlled HTTP and Mongo test.
    Include delayed success after local cancellation. Compare persisted
    evidence, caller-visible decisions and external requests at each step.
  - Resolve discrepancies in the model or implementation. Keep the mapping
    with the model so changes to worker or admin behaviour can be reviewed
    against it. Document any untestable external assumptions.
  - [Trace index](../../figshare/models/README.md#trace-to-implementation)

## Continuous verification and handoff

- [ ] **FS-12 · Run repeatable checks in CI** — Requires FS-07 through FS-09 and FS-11.
  - Use the [existing CircleCI jobs](../../../.circleci/config.yml) for package
    tests. Add a focused model check and scheduled exploration with recorded
    seeds. Measure runtime, tune the initial budgets and retain sanitised
    failure traces with replay instructions.
  - Demonstrate a clean replay from CI output. Confirm a missing Mongo URI,
    skipped critical suite, failed verifier or unexpected negative-control
    result cannot produce a passing verification report.
  - [CircleCI jobs](../../../.circleci/config.yml) and [outstanding hosted checks](../../figshare/VERIFICATION.md#local-verification-and-release-gates)

- [ ] **FS-13 · Record release evidence and recovery guidance** — Requires FS-12
  for the full programme. Apply the relevant checks to earlier fixes when shipped.
  - Run focused and full affected suites. Record commit, environment, test
    counts, skips, replay results, model bounds and unresolved assumptions in
    [verification evidence](../../figshare/VERIFICATION.md).
  - Verify the operator instructions against an isolated fixture. Record
    authorised private staging observations separately, or explicitly identify
    outstanding staging checks. Include pause, evidence preservation,
    reconciliation and rollback steps.
  - Close only when both initial findings have a recorded disposition,
    regression coverage and an owner for any remaining operational risk.
  - [Local results and release gates](../../figshare/VERIFICATION.md#local-verification-and-release-gates)
