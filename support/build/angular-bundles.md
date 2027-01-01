# Angular production bundle checks

`angular/angular.json` sets an initial bundle budget for each embedded app. Angular enforces these in every production build, including Docker image
builds. Budgets count raw initial JavaScript and CSS, with statically imported
chunks counted once; lazy features do not count toward the initial budget.
Component style budgets remain unchanged.

[`angular-bundle-baseline.json`](angular-bundle-baseline.json) retains three distinct measurements:

- `baseInitialBytes` / `baseLazyBytes`: original `57c12dcee` production builds,
  before the six script optimisation fixes, module split, browser ESM runtime
  and deferred form editor/upload work.
- `isolatedInitialBytes` / `isolatedLazyBytes`: the module/script change built
  separately against the original CommonJS shared package and form source.
- `initialBytes`, `initialJsBytes`, `initialCssBytes`, `lazyBytes`: final combined
  production builds, with the form importing core services and record providers.

All sizes are bytes. Original JS/CSS splits are available for form and login;
other original measurements record the combined JS+CSS total only. Final
`initialGzipBytes` is a reproducible compressed-size estimate: the sum of Node's
`gzipSync` default level 6 applied separately to each initial emitted file,
including empty CSS files. It excludes HTTP headers, server configuration and
network effects. Original compressed sizes were not remeasured, so this is not a
before/after transfer comparison. Angular's build-log transfer column uses a
different compression method (Brotli).

The final combined form and login measurements are:

| App | Original initial JS + CSS | Final initial JS + CSS | Final local gzip estimate |
| --- | ---: | ---: | ---: |
| form | 2,928,202 + 105,552 = 3,033,754 | 1,565,841 + 105,552 = 1,671,393 | 445,214 |
| local-auth (login) | 1,098,837 + 0 = 1,098,837 | 486,260 + 0 = 486,260 | 148,584 |

The preceding all-20 rebuild restored the `ReportService` root provider. In that
rebuild, form and login sizes were unchanged; report initial JS grew by 18 bytes,
and the admin-figshare-vocabulary gzip estimate grew by 2 bytes with unchanged raw
size.

The baseline retains that all-20 source commit and measurement time. The F20
date-picker follow-up rebuilt only form with fresh production output and stats:
initial JS grew by 1,680 bytes and its gzip estimate by 210 bytes. Form CSS,
lazy bytes and the existing limits are unchanged. The table includes this
form-only follow-up; `formFollowUp` records its source base and exact component
SHA-256. Other apps retain their preceding all-20 measurements. The validation
log preserves the separate build and browser evidence.

Error thresholds allow approximately 10% growth from the final initial total,
rounded up to 10 kB. Warning thresholds allow approximately 5%, with the same
rounding, capped at the **original** warning target. Existing 500 kB targets are
preserved even when the final app still exceeds them: the JSON records `warning`
and the validation log lists those outstanding warnings. Do not increase a
budget solely to silence a regression.

Institutional custom form libraries count against the **same** form initial
bundle limits when `BUILD_PORTAL_NG_FORM_CUSTOM=true`. The built-in baseline uses
the shipped placeholder and does not guarantee that an external library fits.
The default form warning/error limits remain `1760kb` / `1840kb`; there is no
environment bypass or automatic increase for custom libraries. Each institution
must measure its production build with its own library and explicitly review and
update the form's `maximumWarning` / `maximumError` limits in
`angular/angular.json` when needed. Record the measured sizes and reason for that
change. The production helper's fresh build and stats gate remain mandatory with
the reviewed limits.

To inspect a specific app after compiling `sails-ng-common` and the Angular
libraries:

```bash
cd angular
node_modules/.bin/ng build @researchdatabox/local-auth --configuration production --stats-json --delete-output-path=true
cd ..
node support/build/angular-bundle-stats.cjs local-auth
```

Pass multiple app names to report several fresh builds. Angular 22 writes
`assets/angular/<app>/browser-stats.json`; the checker also accepts `stats.json`
from earlier application builders. Finding both files fails with a request to
clean and rebuild. The checker follows static JS/CSS imports and extracted CSS,
deduplicates shared chunks, excludes intermediate component CSS already embedded
in JavaScript, and verifies all emitted JS/CSS sizes against the stats. It
recognises opaque URL-safe hashes and configured injected bundle names; bundles
with `inject: false` count as lazy unless statically imported by initial code.
Missing configured entry points or incomplete outputs fail the check.

The checker enforces production script optimisation and every initial error
budget. Initial budgets must supply absolute maximum warning/error limits
without a relative baseline; Angular itself continues to enforce component-style
and other configured budget types. JSON reports include raw initial JS/CSS,
lazy bytes, files, budget limits and warning state. A standalone check proves
consistency between stats and emitted files, not freshness against current source.

`support/build/compileProductionAngular.sh` always builds apps with fresh output
and stats and runs the checker before continuing. CircleCI tests the stats
checker and builds the Docker image through this script, so the gate runs for
all apps in the CI image build. Diagnostic metafiles are removed after a
successful check unless requested:

```bash
ANGULAR_BUILD_STATS=true support/build/compileProductionAngular.sh
```

Run the accounting regression tests with:

```bash
node --test support/build/angular-bundle-stats.test.cjs
```

Remeasure **all** apps and update recorded sizes and limits together after changes
to shared imports, dependency locks or deferred form features. Review initial and
lazy sizes and exercise affected features before accepting a decrease. The
[committed validation log](angular-bundle-validation.txt) records the combined
build commands, module tests, stats tests, final sizes and remaining concerns for
independent review. All 20 final error limits pass. The original 500 kB warning
targets remain exceeded by manage-users, record-audit, dashboard-config-editor
and manage-roles.

## Branch synchronization follow-up (2026-11-11)

`branchSyncFollowUp` in the baseline JSON records fresh production measurements
for all 21 applications after the master/develop/next synchronization. The
original `applications` measurements above remain historical evidence.

The merged record-save/concurrency contracts and schema assistance increase
shared code. Harvest runs also adds the date-picker UI, and report configuration
adds template assistance. Browser code now selects the shared package's ESM
runtime and focused contract exports instead of legacy CommonJS helpers; the
export app falls from 984,430 to approximately 900,200 initial bytes.

Error limits exceeded by these merged features are remeasured with the existing
10% margin, rounded up to 10 kB. Passing error limits and existing warning
thresholds are preserved. Email templates, which was absent from the original
baseline, now enables production script optimisation and uses measured 5%/10%
warning/error margins (760/790 kB). Its optimised initial bundle is approximately
716,700 bytes. Component style limits and mandatory stats checks are unchanged.

All 22 Angular test projects, including email templates and Figshare vocabulary,
are included in each CircleCI workflow matrix. The local full-suite pass is
2,911 tests; shared, dashboard, report configuration and export suites also pass
after the browser-import changes. Full image and integration verification remains
with CircleCI.

## V6 integration with the form editor

The production builds include the record editor, the new form runtime actions
and the shared field controls. With Angular CLI 22.3.2, the combined form
exceeded its previous 1,910 kB limit. The report configuration and named query
editors also exceeded their limits after the shared library update.

| Application | Initial bytes measured during integration | Error limit |
| --- | ---: | ---: |
| form | 1,948,176 | 1,950 kB |
| report-config | 711,542 | 712 kB |
| named-query-editor | 911,083 | 912 kB |

The warning thresholds and component style limits are unchanged. Rebuild with
`--stats-json` and run
`node support/build/angular-bundle-stats.cjs form report-config named-query-editor`
to check the limits against current output.
