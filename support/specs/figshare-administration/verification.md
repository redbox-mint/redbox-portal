# Figshare administration verification · FA-20

16 December 2026 (Adelaide). Tested `feature/figshare-administration` at `c5ec44110` with the FA-20 tests. The [design](design.md) covers nine record actions and a queue. Migration remains CLI-only.

## Environment and execution

Ubuntu 24.04.4 ARM64, Node 24.22.1, npm 11.19.1, TypeScript 5.9.3, Mocha 12.0.3, fast-check 4.11.0. Portal 2.1.0, Sails 1.5.18, core 0.0.1-beta.9022, storage hook 1.5.3, core Mongo driver 7.10.0. Docker 29.1.3, disposable MongoDB 9.0.4 with `--ulimit nofile=65536:65536` and Solr 10.0.0. An existing container held 127.0.0.1 on port 27028, so FA-20 used 127.0.0.2 on that port. The FA-20 containers and network were removed after verification. All records, identities and provider data were synthetic. Controlled provider servers listened on loopback.

Angular 20.3.34, Karma 6.4.4, Chrome Headless 156.0.8078.4 and Playwright 1.66.0. Quint 0.35.0 used the TypeScript simulator, Apalache 0.62.4 and TLC. The first model invocation stopped before checking any model because Java was missing from PATH. The rerun used a locally extracted OpenJDK 21.0.13.1 and the checksum-verified Apalache archive.

Run from the repository root with installed dependencies and compiled packages. The commands below use the same shared lock and external timeout as the run. Set `CHROME_BIN` to the headless binary and include Node and Java on PATH. The disposable database must be running first.

```bash
lock=/home/ubuntu/work/figshare-admin-orchestration/heavy.lock
uri=mongodb://127.0.0.2:27028
export CODEX_CI=1 FIGSHARE_MODEL_KEEP_WORK=1
flock "$lock" timeout 1500 packages/redbox-core/node_modules/.bin/tsc -p packages/redbox-core/tsconfig.json
flock "$lock" timeout 1500 packages/sails-hook-redbox-storage-mongo/node_modules/.bin/tsc -p packages/sails-hook-redbox-storage-mongo/tsconfig.json
flock "$lock" timeout 1500 npm run validate:api-routes
flock "$lock" timeout 1500 env FIGSHARE_TEST_MONGO_URI="$uri" npm run test:core
flock "$lock" timeout 1500 env MONGO_TEST_URL="$uri" MONGO_CONCURRENCY_TEST_URL="$uri" npm run test:storage-mongo
flock "$lock" timeout 1500 npm run test:angular -- portal-ng-common
flock "$lock" timeout 1500 npm run test:angular -- form
flock "$lock" timeout 1500 npm run test:angular -- admin-figshare-sync
flock "$lock" timeout 1500 bash -c 'cd support/figshare/models && npm ci --ignore-scripts && npm test'
```

The two Docker lifts used `redbox-portal:mod-dev`, the compiled checkout, generated shims, integration bootstrap data, a subset of English defaults, mounted production dashboard assets, Passport and CSRF. Unrelated vocabulary imports were off. The fixture overrode the default brand’s publishing configuration and used real session sign-in. Each run asserted the database names in Sails. Sync used `redbox-portal`. Records and reviews used `redbox-storage` in the split run and `redbox-portal` in the shared run.

```bash
# Executed inside the portal container under the outer flock and timeout.
node --no-experimental-strip-types node_modules/.bin/mocha --config test/integration/.mocharc.js --fail-zero \
  test/bootstrap.test.ts .tmp/deployment.test.js \
  test/integration/services/FigshareAdminApi.test.ts test/integration/services/FigshareAdminPage.test.ts
```

The extra scratch test was the database placement assertion. For the two tracked suites, use the same Mocha command without `.tmp/deployment.test.js` in the [integration environment](../../wiki/ReDBox-Automated-Tests.md) with `RBPORTAL_TEST_CSRF=true`.

## Executed suites

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Route validation | 62 | 0 | 0 |
| Full core | 8,371 | 0 | 129 |
| CLI focused rerun, included in core | 53 | 0 | 0 |
| Mongo storage including concurrency | 407 | 0 | 0 |
| Lifted API, page and placement, split | 19 | 0 | 0 |
| Lifted API, page and placement, shared | 19 | 0 | 0 |
| Angular shared library | 407 | 0 | 0 |
| Angular form | 1,686 | 0 | 0 |
| Angular dashboard | 25 | 0 | 0 |
| Chromium dashboard smoke, one run per width | 3 | 0 | 0 |

Each lift includes 14 API cases, four page cases and one placement check. The core total includes 205 web contract and authority tests, 53 CLI cases, 45 guarded correction cases, eight validation and decision cases, 14 preview cases, 119 queued contract and worker cases and 27 managed asset cases. Storage includes five preview, two queue and 15 source intent tests. These are subsets of the totals above. The two package builds and focused TypeScript checks for the core tests and lifted portal tests passed.

The focused CLI command and the local verification helpers ran from the repository root. The scratch helpers are specific to this checkout and are outside the repository.

```bash
flock "$lock" timeout 1500 env FIGSHARE_TEST_MONGO_URI="$uri" npm --prefix packages/redbox-core test -- \
  --no-config --node-option no-experimental-strip-types --require ts-node/register/transpile-only \
  --require chai --require test/setup.ts --timeout 20000 --fail-zero test/services/figshare-admin-cli.test.ts

s=/home/ubuntu/work/figshare-admin-orchestration/scratch/FA-20
flock "$lock" timeout 1500 packages/redbox-core/node_modules/.bin/tsc -p "$s/tsconfig.json" --noEmit
flock "$lock" timeout 1500 node_modules/.bin/tsc -p "$s/integration.json" --noEmit
flock "$lock" timeout 1500 bash "$s/lift-verified.sh"
flock "$lock" timeout 1500 bash "$s/lift-shared-verified.sh"
flock "$lock" timeout 1500 node "$s/smoke.cjs"
```

### Core skips

No Figshare case was pending. The full core command enabled the Figshare database fixture only. The following groups account for every pending case.

| Count | Suite and reason |
| ---: | --- |
| 16 | Harvest retention (6), indexes (7) and run service (3) require `HARVEST_MONGO_TEST_URL`. |
| 50 | Declared relations (17), named-query preview (3), date comparisons (20), source persistence (5) and report assistance (5) require `NAMED_QUERY_TEST_MONGO_URL`. Three deadline cases also opt into Mongo failpoints. |
| 19 | Reporting aggregation requires `REDBOX_REPORTING_MONGO_URL`. |
| 4 | Configured definitions require `RECORD_DEFINITION_TEST_MONGO_URL`. |
| 2 | Generation retention requires `REDBOX_GENERATION_MONGO_URL`. |
| 28 | The two live Solr suites require `VOCAB_SOLR_TEST_URL` (14) and `SOLR_TEST_URL` (14). The portal’s Solr container was separate. |
| 3 | One each for the static cache production-output path (`REDBOX_ANGULAR_BROWSER_OUTPUT`), SCU email repository and fixture (`SCU_EMAIL_REPO`, `SCU_EMAIL_FIXTURE`) and local S3 (`ONI_TEST_S3_ENDPOINT`). |
| 7 | Source-level `it.skip` covers two RAID contributor cases requiring complex configuration, two Trigger template cases with no further reason stated and three Workspace HTTP cases with Axios mocking limitations. |

### Bounded checks

The [Quint runner](../../figshare/models/verify.sh) passed five exhaustive safety checks, 13 examples, all 11 expected counterexample checks and 500 seeded Recovery simulations. Zero unexpected failures or skips. Recovery also passed its temporal progress check.

| Model | Distinct safe-run states | Examples | Expected counterexamples |
| --- | ---: | ---: | ---: |
| Recovery | 31 | 0 | 3 |
| Publish | 47 | 1 | 3 |
| Handover | 74 | 3 | 2 |
| Cleanup | 24 | 4 | 1 |
| Preview | 154 | 5 | 2 |

[Preview](../../figshare/models/Preview.qnt) explored two callers, expiry, source import, lease loss, competing work, crash and eviction. TLC generated 505 states to depth 10 and exhausted the queue. The safety invariant includes `atMostOnce` and `noInvalidatedWrite`. The deliberately unsafe transitions yielded a counterexample for each. These results apply within the model bounds.

## Evidence by action

The [lifted API tests](../../../test/integration/services/FigshareAdminApi.test.ts) exercise the HTTP paths below. The [controller suite](../../../packages/redbox-core/test/controllers/webservice/FigshareAdminController.test.ts) adds refusal, redaction, schema and drift cases. The [CLI suite](../../../packages/redbox-core/test/services/figshare-admin-cli.test.ts) runs the actual argument parser and JSON adapter with a simulated Sails bootstrap and the source service. Its seven “matches the reviewed web effect” cases restore the same starting row or absence for each interface. They compare work counters, scheduling, policies, binding, operation evidence and receipts, allowing wall-clock and audit-format differences.

| Action | Positive and refusal evidence | CLI comparison |
| --- | --- | --- |
| Inspect | “rejects GET payloads” checks absence without row creation. “inspects locally” hides the draft token and makes no provider call. A foreign record returns the same 404 code as absence even with explicit grants. | `inspect` reads raw evidence privately. Both reads leave state unchanged. |
| Reconcile | “inspects locally and reconciles a unique draft” checks only the owner-scoped GETs and unchanged state. The controller hides ambiguous IDs and rejects stale snapshots and owner drift. | `reconcile` preserves hidden and visible drafts. |
| Resume | “queues one resume” holds the leased account read open, checks a duplicate sees pending and confirms one correction, one increment and the retained PUT. Missing policy and provider rate limiting refuse the change. | `resume` |
| Confirm publication return | “rechecks the account article” clears only the reviewed submission without queueing. A newer version prevents reset. The controller also checks the curation lock. | `reset-publish --confirmed-return` |
| Confirm metadata settlement | “requires both attestations” refuses a replaced PUT, clears the reviewed attempt and queues one comparison. The [worker suite](../../../packages/redbox-core/test/services/figshare-queued.test.ts) compares afresh after handover. | `resume --settled-metadata` |
| Link | “links and changes an article” checks absent-row review, owner evidence, observation and Outcome. Missing owner evidence prevents the link. | `link` |
| Relink | The same test refuses an unchanged target and a competing brand’s late claim without exposing its OID. A verified replacement schedules observation only. | `relink` with a different target |
| Bind file | “recovers a lost resume-upload response” switches to Bind after completion, verifies computed MD5, clears approval and queues sync. A missing stored ID blocks repair. | `bind-file` with a known ID |
| Resume upload | The client drops the Apply body after success headers. Outcome returns the same correction ID. Mongo shows one increment and one correction. Completed descriptors cannot resume. The [asset suite](../../../packages/redbox-core/test/services/figshare-managed-assets.test.ts) rejects transferring approval to another descriptor. | `resume-upload` with a stopped uploader and interrupted file |
| Queue | “hides a foreign record” compares the full exact-OID result before and after insertion. “inspects locally” checks title redaction. The controller’s authorised queue group covers cursor scope, permission changes, partial scans and both storage layouts. | No CLI queue equivalent |

The [baseline](baseline.md) records historical differences. The web interface requires an actual change for relink, a known interrupted hosted receipt for file repair and explicit attestations where applicable. CLI compatibility cases include same-ID relink, completed upload handling and six migration scenarios. Disabled draft abandonment remains refused.

## Shared controls and failure recovery

- The [page tests](../../../test/integration/services/FigshareAdminPage.test.ts) check navigation, a disabled brand, a librarian, unauthenticated access and non-root asset URLs. All six API routes exercise the disabled gate, missing session, researcher denial and foreign record or queue exclusion. Every POST also rejects missing or invalid CSRF.
- The existing fast-check properties in the controller and [command tests](../../../packages/redbox-core/test/services/figshare-admin-decision.test.ts) cover arbitrary extra fields, action names, identifier types, filter limits, query values and generated secret markers in projections. The [default budget](../../../packages/redbox-core/test/services/figshare-v2/properties.ts) is seed 1234, 100 runs per ordinary property and 20 for stateful properties.
- [Preview tests](../../../packages/redbox-core/test/services/figshare-admin-preview.test.ts) exercise database deadlines, expired and altered reviews, revoked access and competing claims. [Commit tests](../../../packages/redbox-core/test/services/figshare-admin-commit.test.ts) cover sixteen submits, two operators, worker takeover, a lost sync write reply, crash recovery from the correction and evidence eviction. A stale or expired review cannot change the target. Recovery never resubmits an ambiguous claim.
- The [panel specs](../../../angular/projects/researchdatabox/portal-ng-common/src/lib/figshare-admin/figshare-admin-panel.component.spec.ts) expect portal URLs, exact POST bodies and CSRF, then verify no unmatched Angular HTTP requests. They cover stale tabs, expiry, lost replies and changed identity. The [queue specs](../../../angular/projects/researchdatabox/admin-figshare-sync/src/app/queue-tab.component.spec.ts) check filtered return, browser history, lost Apply and changed status. The [form specs](../../../angular/projects/researchdatabox/form/src/app/component/integration-status.component.spec.ts) check dirty forms, unchanged submission, print and visibility gates.

### Browser checks

A local Playwright harness loaded the production dashboard bundle (`main-PQ3LFDHH.js`) and EJS shell with the full portal theme and Titillium Web. It intercepted every request, rejected unexpected origins and supplied synthetic portal responses. At 360, 768 and 1280 px, keyboard filtering, paging, opening a 36-character OID and returning restored focus and scroll without page overflow. Long translated labels were enabled. Each width also received 401, 403 and disabled-route 404 responses. The queue showed the expected safe message and no rows or panel. No off-origin requests occurred. Header controls measured 21:1 text at rest and focus, 19.602:1 on hover, 4.501:1 focus outline and 3.469:1 boundary contrast.

These checks cover the queue and inspection in a production bundle. The [Angular client](../../../angular/projects/researchdatabox/portal-ng-common/src/lib/figshare-admin/figshare-admin-api.service.ts) builds its URLs from the portal base and uses only the administration routes and the current-user endpoint. Angular HTTP tests checked the correction destinations. The lifted tests independently verified server behaviour. The shared library and form runs preceded concurrent FA-21 edits to those projects. The dashboard run included the FA-21 filter-wrapping spec. These counts describe the sources tested at each step.

## Remaining acceptance work

FA-21 still needs human keyboard and screen-reader checks of announcements and focus, multiple live tabs, session expiry and an operator rehearsal of delayed publication, interrupted upload and denied correction. FA-22 still needs institutional access and retention approval, staging with private provider data, actual curator return and version semantics, late replies, file descriptors, deployment compatibility, monitoring and rollback evidence. These local checks cannot establish provider settlement or that another uploader has stopped.
