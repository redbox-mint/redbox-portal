# Figshare queued synchronisation: delivery and verification

## Baseline and scope

- Portal baseline: `master`, `69dd36e48dbd51cc576803b52b2fc1d8f3734247`; branch `feature/figshare-queued`.
- Companion CQU baseline: `feature/v5-refactor`, `5361c4b388b336065bf96001990707123888a75f`; branch `feature/figshare-queued` in its separate worktree.
- Design input: workspace `specs/figshare-queued-sync` (the request referred to `specs/figshare-queued`).
- Core dependency declarations: Agenda 6.2.5, `@agendajs/mongo-backend` 4.0.2 and the repository's `agenda-sqs-backend`. Record persistence uses the configured Sails Mongo datastore; the lifted test verified its native manager supports the required operations.
- Followed the repository agent guide and architecture/service/loader/coding/testing guidance. The implementation uses master's save path and does not depend on develop's general concurrency work.

## Entry points and save boundary

`validateFigshareRecord` and its old create/update alias perform local validation. `wakeFigshareRecord`, the old upload/sync aliases, old delayed publish/cleanup adapters and the legacy workflow scanner converge on durable work. They do not execute the old inline pipeline. Customer metadata overrides retain `makeClient` and `syncMetadata` extension points inside worker execution context.

Create commits initialising intent with the record and marks it ready only after attachment binding and synchronous post-hook persistence succeed. Update derives source intent after final pre-hooks; synchronous post-hook saves retain the intent and readiness token. Maintenance/projection writes do not originate intent. Incoming record snapshots cannot supply or overwrite protected intent/version fields.

## Automated evidence (2026-09-29)

| Check | Result |
| --- | --- |
| Core TypeScript compilation | Passed |
| Mongo storage TypeScript compilation | Passed |
| Full core suite with real Mongo Figshare tests | 2,217 passed; 14 skipped |
| Final focused worker/transport/status/receipt suite | 33 passed |
| Full Mongo storage suite with Mongo 7 | 233 passed |
| CQU compilation and unit suite | Passed; 262 tests passed on the v5-refactor base |
| Integration-status component, ChromeHeadless/Karma | 27 passed |
| Lifted portal Docker integration | Passed: model/shim/datastore registration, ready intent import, competing claims and conditional projection |
| CLI argument/help smoke check | Passed |
| Whitespace and implementation type-cast review | Passed; no new type-escape casts in implementation |

The final focused run includes two status/publication cases added after the full core run. Skipped core cases are not counted as verified. Tests used isolated Mongo databases and local controlled HTTP responses; no institution-owned article was created or published.

### Coverage by design phase

| Phases | Implementation and evidence |
| --- | --- |
| P0–P1 | `FigshareSyncModel`, registered Waterline shim and native `sync-store`; real Mongo CAS, duplicate initialisers, lease contention, stale owners and exclusive article binding |
| P2 | `RecordWriteOptions`, protected source intent in Mongo record writes and RecordsService save boundaries; concurrent source generations, initialising saves, hook failure, maintenance preservation, partial projections and primary/secondary expected-version conflicts |
| P3 | OID/brand jobs, Mongo recurrence and source import before acknowledgment; dropped delivery, replay, cooldown and archive predicate regression |
| P4–P5 | Distinct account/author identity fixtures, minimal create, exact token recovery, hidden create400, delayed visibility and changed CI; owner/token GET/DELETE/body placement and unmodified uploader credentials |
| P6 | Full-phase lease heartbeat, slow remote call and queue touch, lease loss, newer source save during update, current policy/config checks, curation freeze and quiet review waits |
| P7 | Content receipts, interrupted initialisation and explicit resumption, changed same-name bytes, deliberate deselection, foreign-file preservation, pending completion, embargo/public access, retained local bytes and post-cleanup selection identity |
| P8 | Compatibility adapters, cleanup-only mutation prohibition and guarded synchronous workflow persistence; real Mongo test documents later stale ordinary saves as the accepted master limitation |
| P9 | Live queued and terminal status without operation identities, researcher reload visibility, pending polling, bounded review/manual-publication audits and observed-publication event |
| P10 | Read-only inspect/reconcile/dry-run, wrong-context rejection, verified upload repair with lease exclusion, repeated conservative migration and uncertain-create quarantine |
| P11 | CQU source hooks/job registration/identity policy, preserved metadata override, updated lifecycle diagrams and core configuration/operator documentation |
| P12 | Automated regression evidence above; environment-specific release gates below remain open |

Useful test sources:

- `packages/redbox-core/test/services/figshare-queued.test.ts`
- `packages/redbox-core/test/services/figshare-managed-assets.test.ts`
- `packages/redbox-core/test/services/RecordsService.test.ts`
- `packages/sails-hook-redbox-storage-mongo/test/integration/FigshareIntent.test.ts`
- `test/integration/services/FigshareQueued.test.ts`
- `angular/projects/researchdatabox/form/src/app/component/integration-status.component.spec.ts`

## Reproduction

Use Node 24 as pinned by the repository, install/build the repository packages, and run:

```sh
npm run test:core
MONGO_TEST_URL=mongodb://127.0.0.1:27028 npm run test:storage-mongo
FIGSHARE_TEST_MONGO_URI=mongodb://127.0.0.1:27028 npm run test:core
RBPORTAL_MOCHA_TEST_PATHS=test/integration/services/FigshareQueued.test.ts npm run test:mocha:mount
```

The Mongo environment variables must reference a disposable test Mongo server. Each real-Mongo fixture uses its own database. For frontend verification, run from `angular`:

```sh
CI=true npx ng test @researchdatabox/form --watch=false --browsers=ChromeHeadlessNoSandbox --include='**/integration-status.component.spec.ts'
```

The local lifted test used the repository mount compose profile under an isolated project name, with anonymous dependency volumes because the host dependencies were symlinked to another local checkout. No tracked dependency versions or lockfiles were changed for that setup.

## Open release gates

Processing remains disabled by default. Live institutional staging, production backfill/cutover and rollback drills were not performed. Before enabling a brand, validate real CI/account permissions, owner creation followed by token updates, asynchronous review/publication/version semantics, slow multipart completion, embargo download access, service-user workflow permissions and production queue/backend operation. Test long SQS work against the deployed backend; local queue mocks and Mongo fixtures do not prove real SQS visibility behaviour.

Migration intentionally leaves unknown legacy files unmanaged, requires explicit reconciliation for ambiguous create/binding evidence and does not publish. It schedules observation; a record without an authorised source policy needs an eligible save before sync or automatic workflow transition. Local attachment bytes remain retained. Ordinary stale foreground saves retain master's documented ability to overwrite a completed background workflow transition.

See the [operator runbook](../wiki/Figshare-Queued-Synchronisation.md) for deployment, migration, repair and rollback procedures.

## CQU development stack startup verification

Built `redbox-hook-cqu:figshare-queued-local` from the compiled feature worktrees and production form bundle; started Compose project `cqu-figshare-queued` with MongoDB, Solr and MinIO. The portal passed its health check and `/default/rdmp/home` returned HTTP 200. Running core worker/source-intent, Mongo storage and CQU configuration file hashes matched the worktree builds; the generated FigshareSync shim was present.

Startup found and fixed a credential-validation boundary: preparing source intent and local validation must not require a remote token while processing is disabled. Worker execution diagnoses a missing token as repair-required once processing is enabled. The targeted RecordsService/FigshareService regression suite passed 119 tests after this fix. The local stack uses an S3 SDK initializer because the legacy MinIO client download URL returned HTTP 410.

## CQU v5-refactor baseline update

Reapplied the queued hooks, durable job registration and processing/impersonation configuration on CQU `feature/v5-refactor` at `5361c4b`. Contributor form defaults, null-safe metadata bindings and the CQU metadata override come from that base. A clean hook compilation and all 262 unit tests passed; the earlier master-based hook run had 302 tests. The portal implementation and its master baseline are unchanged.

Rebuilt `redbox-hook-cqu:figshare-queued-v5-local` and recreated the detached dev stack with the existing data mounts. Portal health passed and `/default/rdmp/home` returned HTTP 200. Container hashes matched the fresh CQU configuration/service build and the portal queued worker; both queued jobs were present and processing remained disabled.

## CI coverage enablement and master update (2026-10-01)

Merged current `master` at `0bc90811e` into the feature branch without conflicts. The Codecov report for `368f0e2fe` showed 37.35% patch coverage: CI had not configured `FIGSHARE_TEST_MONGO_URI` or `MONGO_TEST_URL`, so the durable worker and atomic storage integration suites were skipped despite being included in the test globs.

The core CI job now starts isolated Mongo 7.0, waits for its readiness and sets the worker test URI. The storage CI job now has its own Mongo service and test URL. Both suites reject missing database settings when `CI=true`, preventing silent skips from reappearing. Coverage thresholds and exclusions are unchanged.

Verification after the merge used Node 24.16.0 and a separate disposable Mongo instance, with controlled local HTTP responses and no Figshare UAT traffic. The core TypeScript build passed; the complete core suite passed 2,244 tests with 14 unrelated skips, including all 28 durable worker cases. The complete storage suite passed 233 tests. Oxlint passed across 607 files with zero warnings/errors, and the CircleCI YAML parsed with the expected database settings.

Local LCOV line coverage was 86.34% for the queued worker, 81.30% for the admin module, 96.83% for the sync store and 92.19% for MongoStorageService. Combining the local core and storage reports covered 83.82% of instrumented changed lines relative to current master. This local calculation is not the final Codecov result, which also merges the other CI reports and evaluates the new commit.


## CodeRabbit review remediation (2026-10-01)

Reviewed all eight inline findings on [PR #4825](https://github.com/redbox-mint/redbox-portal/pull/4825).

- Pending Figshare status is remembered for the viewing session so a completion between polls remains visible to researchers. Other integrations retain their existing visibility rules.
- Explicit relinking to a different article clears an observed publication checkpoint after the existing publication/receipt uncertainty checks. The operation makes no remote mutations.
- Disabled processing no longer attempts to parse legacy Agenda delays. The user confirmed that unsupported phrases with enabled processing must preserve record saves and pause Figshare work with a configuration error. Source intent is retained, live status identifies the required setting, and no remote operation or failure audit occurs until an explicit millisecond delay is configured.
- Live mutations perform their full guard immediately before HTTP. Fixture and customer overrides retain boundary guards. Multipart PUTs are explicitly classified as asset operations. The suggested lease-only multipart check was not adopted because the design requires fresh generation, configuration, eligibility and curation checks before each mutation.
- Dispatcher imports isolate record errors and page by OID beyond paused records. Failed and paused intents remain pending; their presence does not prevent delivering other due work.
- Legacy hooks warn once per brand when publishing is configured but queued processing is disabled. No inline mutation path is restored during cutover.
- Workflow-transition intent is collected only after an authorised transition is applied. Ordinary update policies remain eligible independently.
- The user confirmed explicit owner account IDs for owner-based administrative link/relink reads. The CLI accepts `--owner-id`, reads the target in a read-only owner context, verifies the returned article and owner IDs, and rejects conflicting or missing owner evidence. The same verified article reuses its bound owner even after a CI change. Bound file repair reads also carry the persisted owner context. No remote mutation or ownership transfer is performed.

Local verification used Node 24.16.0, Mongo 7.0 in a separate disposable container and controlled HTTP fixtures. The initial review fixes passed 2,250 core tests with 14 unrelated skips, including 31 durable worker cases. The complete storage suite passed 234 tests and the status-panel Karma suite passed 28 tests. Core and storage TypeScript builds and Oxlint passed. Additional focused runs covered unsupported legacy delays during disabled-processing saves and failure isolation after both invalid configuration and a changed persisted brand. No Figshare UAT request or local-stack credential read was needed.

The previous pushed commit (`a654190db`) has successful CI checks and project coverage, while Codecov patch coverage is 67.15% against a 69.21% target. CI/Codecov results for these review changes require a new run after pushing.


After both policy confirmations, the complete core suite passed 2,258 tests with 14 unrelated skips, including all 38 controlled-Mongo worker cases. These cover both legacy delay settings, paused pending and imported work, recovery after correction, explicit-owner dry runs and apply operations, mismatched/missing ownership evidence, same-article owner reuse after a CI change, and relinking to a different owner. A focused final upload-repair test also verified that private file reads use the persisted owner. Core TypeScript, Oxlint, CLI syntax/help and translation JSON validation passed. No UAT article or credential was accessed for these controlled tests.

## Rebuilt-stack UAT verification after review remediation

The CQU image and production form bundle were rebuilt from the reviewed sources and the stack recreated with its existing data. The real worker created private UAT article `11544326`, mapped all three related materials and uploaded two attachments with matching remote sizes/MD5 and retained local SHA-256 hashes. Three additional observe-only cycles preserved the expected pending state, with one started and one successful audit entry, no failed entries and no repeated remote mutations. The authenticated portal audit drawer displayed the successful sync trace. Detailed E2E reports are retained locally and excluded from source control. The user authorised committing and pushing after this verification completed.

## Figshare reliability review, 15 December 2026

The affected baseline is portal develop at `ea01c2b67`, core `0.0.1-beta.9022`. This review covers the queued worker and administrator commands. The [task list](../specs/figshare-reliability/tasks.md) tracks release gates.

### Reproductions before changing production code

Fresh file snapshots in the [managed asset suite](../../packages/redbox-core/test/services/figshare-managed-assets.test.ts) reproduced “Uncertain linked file initialisation requires repair” on the second identical row. A single URL and two distinct URLs passed. Repeating an exact URL now results in one receipt and one remote link. Saving unchanged content on a published article sends no further mutations. Partial deselection keeps the link, final deselection removes only owned links.

The [Mongo and HTTP suite](../../packages/redbox-core/test/services/figshare-queued.test.ts) counted all POSTs, including those without replies. In the original drop and post-commit 400 cases the operator saw the same empty listing as a request which never committed. The table shows the dropped reply. The 400 started as failed. For that terminal case the fixture explicitly scheduled a reconciliation read by making sync due.

| Boundary on the old worker | Original token | Bound ID | State | POSTs | Drafts including hidden |
| --- | --- | --- | --- | ---: | ---: |
| Lost reply | kept | none | retrying | 1 | 1 |
| Empty retry | kept | none | repair_required | 1 | 1 |
| Reconcile and dry run | kept | none | repair_required | 1 | 1 |
| Applied abandon | cleared | none | repair_required | 1 | 1 |
| Resume or pending save | cleared | none | queued or repair_required | 1 | 1 |
| Worker completes | replaced | 52 | waiting | 2 | 2 |

Returning visibility before resume and returning it after the next save both produced duplicates. No guard rediscovered a draft once the token was discarded. Without a commit the same steps ended with two POSTs and one draft. Completing the first request after cancellation and retry also gave two drafts. The fixed traces retain the same token, issue one POST and bind 51 once visible. The never-committed case remains in repair. See the [model and trace index](models/README.md).

### Recovery decision for this branch

The [Figshare API v2 OpenAPI document](https://docs.figshare.com/swagger.json), inspected on 15 December 2026, describes `private_article_create` on POST /account/articles, a 201 result and 400, 403 and 500 responses. It specifies no creation idempotency key, request-status lookup, deadline after which a request cannot commit, or read-after-write bound for account listings. ArticleCompletePrivate describes account_id as the owning account. PublicFile lists computed_md5 as required. The [support route identified by the API](https://support.figshare.com/support/home) is an escalation channel. Neither the repository's prior institutional checks nor the available documentation provides an authoritative non-creation signal. No institution was contacted and no live credentials were used.

Only a refusal at the pre-send guard permits clearing an attempt. A matching private read must verify the exact provisional title, ID and owner under the original API and account. Retain failed outcomes and reuse a recovered draft on a subsequent authorised request. Missing, delayed, ambiguous, wrong-context and failed reads never authorise a new POST. The administrator can reconcile and resume a verified match. Otherwise preserve the evidence, assign a support case and recheck, including for existing repair rows. Even conclusive provider evidence of permanent failure would need a separately reviewed correction for that attempt. There is no override here. A genuinely lost request may remain blocked indefinitely. The institutional repository owner must accept that trade-off before rollout. Follow the [repair and rollback runbook](../wiki/Figshare-Queued-Synchronisation.md#repair-a-draft-or-a-repeated-link).

### Additional findings

- Generated cleanup case seed `1234`, path `8:0:0:0` shrank to two bytes and a public checksum mismatch. Matching ID and length alone permitted projection. The fixed check requires matching public computed MD5, article identity and no embargo on either view, and rechecks the local SHA-256. Missing checksums defer projection. The API descriptor is evidence of a download URL. Actual download access still needs staging verification.
- The three “characterises a lost publish reply” tests are a reproducible publication case. Drop an accepted reply, show the old private version, hold then release a curation lock. A newer eligible save or an applied reset followed by resume submits a second time before the first success becomes visible. A newer published version blocks reset. A genuine curator return also needs resubmission. An unlocked private read cannot distinguish the two cases. This review leaves publication policy unchanged. The integration maintainer and institutional curator must assess this before rollout and establish whether a definitive return or publication request status exists. Keep processing paused for affected records while the outcome is unknown.

### Replaying generated tests

The exact development pin fast-check 4.11.0 supplies shrinking and reproducible async command sequences in the existing Mocha runner. No live inputs are generated. Defaults are seed 1234, 100 inexpensive cases per property and 20 sequences of up to ten commands. The scheduled job uses a UTC date seed, 1000 cases and 100 sequences. Failures include a test name, seed, shrink path and synthetic example in the Mocha report. Use the same lockfile, tool versions, budget and one matching test. For example, from the portal root with a disposable Mongo URI exported, run

```sh
: "${FIGSHARE_TEST_MONGO_URI:?Set a disposable Mongo URI}"
FIGSHARE_FC_SEED=1234 FIGSHARE_FC_PATH=7:2:3:4:3 \
  npm --prefix packages/redbox-core test -- --grep 'generates exact URL' --fail-zero
FIGSHARE_FC_SEED=1234 FIGSHARE_FC_PATH=6:3:2:3:2 FIGSHARE_FC_COMMAND_PATH=c:B \
  npm --prefix packages/redbox-core test -- --grep 'generates delivery' --fail-zero
```

Temporarily removing the duplicate guard yielded the first path after four shrinks. A fresh process reproduced the same selected query URL with zero further shrinks. The deliberate fault was removed. The second path replayed a cleanup followed by a save after correcting a mismatched cleanup policy in the fixture. For a scheduled run also set FIGSHARE_FC_RUNS=1000 and FIGSHARE_FC_SEQUENCES=100. The [model driver](models/verify.sh) prints verifier versions and checks expected counterexamples.

### Local verification and release gates

Local changes through `6f324ea0f` on `bugfix/figshare-reliability`, including asset fix `b4a4d40a3` and draft recovery `0951cada7`. Node 24.22.1, MongoDB 7.0.48 in a disposable loopback container, Agenda 6.2.8 and controlled HTTP. No institution-owned drafts or publication actions. CircleCI uses MongoDB 9.0.4.

| Verification | Local result |
| --- | --- |
| Core and storage builds, Effect and targeted Figshare test type checks, CLI syntax and help | Passed after rebuilding sails-ng-common |
| Focused core, seed 20261215 and scheduled budgets | 513 passed, zero skipped, 58 s. Generated delivery sequences took 23.6 s. Default 20 took about 5 s |
| Full core with the package job’s Mongo settings | 8,076 passed, 66 pending outside the required Figshare suites |
| Extended core with reporting, generation retention and configured definitions enabled | 8,101 passed, 41 pending outside required Figshare suites. Retention loaded first |
| Atomic Figshare storage | 13 passed, zero skipped |
| Full storage with both MONGO_TEST_URL and MONGO_CONCURRENCY_TEST_URL | 398 passed, zero skipped. The optional concurrency fixture needed native collections and the current lifecycle operation arguments, fixed in `af1925e07` |
| Model with fresh npm and Apalache installs | 500 simulations passed, 31 distinct safe states, expected unsafe and reachability witnesses. See [versions, bounds and traces](models/README.md) |
| Verification failure controls | Missing either disposable URI, a skipped critical suite, an unknown invariant and an unexpectedly safe negative control each returned nonzero |

Combining optional Mongo suites exposed a shared Waterline adapter registering `archive` twice. All five retention tests passed alone. Load the retention suite first with `--file test/services/GenerationArtifactRetention.test.ts` when enabling both the configured-definition and generation Mongo tests in the same process. The generation adapter also requires a database name in its URI. Repeated database creation eventually exhausted the local Docker file descriptor limit. The disposable Mongo command now sets `--ulimit nofile=64000:64000`. Interrupted runs are excluded from the results above.

The default budget stays at 100 inexpensive cases and 20 delivery sequences. Mocha xUnit output from a local CI-mode run of the injected duplicate fault yielded the same seed and shrink path as the console run. A separate process replayed it with no further shrinking. The [CircleCI config](../../.circleci/config.yml) parsed locally and passed the CircleCI YAML language server schema. The hosted validator returned HTTP 403. [CircleCI pipeline 14979](https://app.circleci.com/pipelines/github/redbox-mint/redbox-portal/14979/workflows/8ba32425-0e7f-4c84-87a6-a0d68aa52beb) at `84841432e` passed the core and storage package jobs. Core had 8,076 passes, including all 513 Figshare cases, and 66 unrelated skips. Storage had 371 passes and 27 pending tests with the optional concurrency URI unset. The model step took 46 seconds on OpenJDK 21.0.13.1 with Quint 0.35.0 and Apalache 0.62.4. It exhausted 31 distinct states and reproduced all three expected counterexamples. FS-12 remains open for scheduled trigger confirmation and replay from a hosted report.

Review follow-up `385d63d2c` passed 516 focused tests locally with zero skips. The three new tests first failed for a mismatched article receipt, an uppercase receipt MD5 and a queued fixture create. Relink already refuses active receipts. The worker also stops before file mutations if inconsistent data would grant authority on another article. The fixture retains the provisional title, numeric ID and owner for the verification read.

FS-13 remains open for release approval and authorised private staging. The portal release maintainer must verify deployed versions, actual account and author IDs, ownership, impersonation, token listing visibility, a controlled late reply, file checksums, anonymous download and embargo behavior. The institutional repository owner must review the support path and risk of indefinite repair. The curator and integration maintainer must assess delayed publication before release. No staging observation establishes a provider guarantee. If duplicates are suspected, pause the affected brand, drain workers and preserve source intent, leases, receipts and token evidence. Reconcile before resuming. Check older worker and CLI compatibility before rollback, particularly the old abandon command. Never automatically delete a suspected duplicate or clear evidence.
